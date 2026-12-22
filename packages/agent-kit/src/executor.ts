/**
 * 通用工具执行器：超时、取消、有界 TTL 缓存、输出校验与 trace 钩子。
 * 这里不接触任何 Agent SDK；runtime 适配层（如 AI SDK）负责把结果包成它的工具形态。
 */
import type { ToolExecutionOptions, ToolSpec } from './tool.js';

export interface ToolTraceHooks {
  onToolStart?(spec: ToolSpec, input: unknown, toolCallId: string): void;
  onToolEnd?(
    spec: ToolSpec,
    input: unknown,
    result: { ok: boolean; error?: string; latencyMs: number; toolCallId: string },
  ): void;
}

export class ToolTimeoutError extends Error {
  constructor(
    readonly toolId: string,
    readonly timeoutMs: number,
  ) {
    super(`工具 ${toolId} 执行超时（${timeoutMs}ms）`);
  }
}

export class ToolAbortedError extends Error {
  constructor(message = '工具执行已取消') {
    super(message);
  }
}

export interface ToolRunnerOptions {
  defaultTimeoutMs?: number;
  /** TTL 缓存最大条目数（默认 200）；缓存按 LRU 淘汰，避免长进程无限增长。 */
  cacheMaxEntries?: number;
  /** 可注入共享结果缓存（跨 run/工具实例复用只读工具结果）；缺省新建进程内缓存。 */
  cache?: ToolResultCache<unknown>;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CACHE_MAX_ENTRIES = 200;

/** 有界 TTL/LRU 缓存；可用于工具结果或分页结果池，调用方负责在写操作后 clear。 */
export class ToolResultCache<T = unknown> {
  private readonly entries = new Map<string, { expiresAt: number; value: T }>();
  private readonly maxEntries: number;

  constructor(options: { maxEntries?: number; now?: () => number } = {}) {
    this.maxEntries = Math.max(1, Math.floor(options.maxEntries ?? DEFAULT_CACHE_MAX_ENTRIES));
    this.now = options.now ?? Date.now;
  }

  private readonly now: () => number;

  get(key: string): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (this.now() >= entry.expiresAt) {
      this.entries.delete(key);
      return undefined;
    }
    // 命中刷新 LRU 顺序：删后重插移到队尾。
    this.entries.delete(key);
    this.entries.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T, ttlMs: number): void {
    if (!Number.isFinite(ttlMs) || ttlMs <= 0) return;
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldest = this.entries.keys().next().value as string | undefined;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.entries.set(key, { expiresAt: this.now() + ttlMs, value });
  }

  clear(): void {
    this.entries.clear();
  }
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    const encoded = JSON.stringify(value);
    return encoded === undefined ? 'null' : encoded;
  }
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  return `{${Object.keys(record)
    .filter((key) => record[key] !== undefined)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

function isFailureOutput(output: unknown): boolean {
  if (output === null || typeof output !== 'object' || Array.isArray(output)) return false;
  const error = (output as Record<string, unknown>).error;
  return typeof error === 'string' && error.length > 0;
}

function safeCacheIf(predicate: (output: unknown) => boolean, output: unknown): boolean {
  try {
    return predicate(output) === true;
  } catch {
    return false;
  }
}

function errMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch {
    return String(err);
  }
}

function isTimeoutReason(reason: unknown): boolean {
  return (
    reason instanceof Error &&
    (reason.name === 'TimeoutError' || /timeout/i.test(reason.message))
  );
}

export class ToolRunner {
  private readonly cache: ToolResultCache;
  private readonly defaultTimeoutMs: number;

  constructor(
    private readonly hooks: ToolTraceHooks = {},
    options: ToolRunnerOptions = {},
  ) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cache =
      options.cache ??
      new ToolResultCache({ maxEntries: options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES });
  }

  async run(spec: ToolSpec, input: unknown, options: ToolExecutionOptions): Promise<unknown> {
    const startedAt = Date.now();
    this.hooks.onToolStart?.(spec, input, options.toolCallId);

    // 写工具即使误配 cacheTtlMs 也永不缓存；工具以顶层 error 字段报告失败时不写缓存。
    const cacheKey = !spec.mutates && spec.cacheTtlMs ? `${spec.id}:${this.cacheKey(input)}` : null;
    if (cacheKey) {
      const hit = this.cache.get(cacheKey);
      if (hit !== undefined) {
        this.hooks.onToolEnd?.(spec, input, {
          ok: true,
          latencyMs: Date.now() - startedAt,
          toolCallId: options.toolCallId,
        });
        return hit;
      }
    }

    const timeoutMs = spec.timeoutMs ?? this.defaultTimeoutMs;
    // 用自己持有的 ref timer 触发超时，而不是 AbortSignal.timeout（其内部 timer 是 unref 的）：
    // 短生命周期进程/测试里没有其它 handle 时，事件循环可能在触发前退出。
    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => {
      const error = new Error(`工具 ${spec.id} 执行超时（${timeoutMs}ms）`);
      error.name = 'TimeoutError';
      timeoutController.abort(error);
    }, timeoutMs);
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, timeoutController.signal])
      : timeoutController.signal;

    let onAbort: (() => void) | undefined;
    const aborted = new Promise<never>((_, reject) => {
      const rejectNow = (): void => {
        if (options.abortSignal?.aborted) reject(new ToolAbortedError());
        else if (isTimeoutReason(signal.reason)) reject(new ToolTimeoutError(spec.id, timeoutMs));
        else reject(new ToolAbortedError());
      };
      if (signal.aborted) {
        rejectNow();
        return;
      }
      onAbort = rejectNow;
      signal.addEventListener('abort', onAbort, { once: true });
    });

    try {
      const output = await Promise.race([
        spec.execute(input, {
          toolCallId: options.toolCallId,
          abortSignal: signal,
          ...(options.messages !== undefined ? { messages: options.messages } : {}),
        }),
        aborted,
      ]);
      if (spec.outputSchema) spec.outputSchema.parse(output);
      if (
        cacheKey &&
        spec.cacheTtlMs &&
        !isFailureOutput(output) &&
        (!spec.cacheIf || safeCacheIf(spec.cacheIf, output))
      ) {
        this.cache.set(cacheKey, output, spec.cacheTtlMs);
      }
      this.hooks.onToolEnd?.(spec, input, {
        ok: true,
        latencyMs: Date.now() - startedAt,
        toolCallId: options.toolCallId,
      });
      return output;
    } catch (err) {
      const message = errMessage(err);
      this.hooks.onToolEnd?.(spec, input, {
        ok: false,
        error: message,
        latencyMs: Date.now() - startedAt,
        toolCallId: options.toolCallId,
      });
      throw err instanceof Error ? err : new Error(message);
    } finally {
      clearTimeout(timeoutId);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  /** 清空 TTL 缓存（测试/配置切换/写操作后失效）。 */
  clearCache(): void {
    this.cache.clear();
  }

  private cacheKey(input: unknown): string {
    try {
      return canonicalJson(input);
    } catch {
      try {
        return JSON.stringify(input) ?? String(input);
      } catch {
        return String(input);
      }
    }
  }
}
