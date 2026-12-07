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
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_CACHE_MAX_ENTRIES = 200;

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
  private readonly cache = new Map<string, { at: number; value: unknown }>();
  private readonly defaultTimeoutMs: number;
  private readonly cacheMaxEntries: number;

  constructor(
    private readonly hooks: ToolTraceHooks = {},
    options: ToolRunnerOptions = {},
  ) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.cacheMaxEntries = Math.max(1, options.cacheMaxEntries ?? DEFAULT_CACHE_MAX_ENTRIES);
  }

  async run(spec: ToolSpec, input: unknown, options: ToolExecutionOptions): Promise<unknown> {
    const startedAt = Date.now();
    this.hooks.onToolStart?.(spec, input, options.toolCallId);

    const cacheKey = spec.cacheTtlMs ? `${spec.id}:${this.cacheKey(input)}` : null;
    if (cacheKey) {
      const hit = this.cache.get(cacheKey);
      if (hit && Date.now() - hit.at < (spec.cacheTtlMs ?? 0)) {
        // LRU：命中后移到队尾。
        this.cache.delete(cacheKey);
        this.cache.set(cacheKey, hit);
        this.hooks.onToolEnd?.(spec, input, {
          ok: true,
          latencyMs: Date.now() - startedAt,
          toolCallId: options.toolCallId,
        });
        return hit.value;
      }
      this.cache.delete(cacheKey);
    }

    const timeoutMs = spec.timeoutMs ?? this.defaultTimeoutMs;
    // AbortSignal.timeout 的定时器是 unref 的：短生命周期进程/测试里没有其它 handle 时
    // 事件循环会先清空，超时永远不触发。用一个显式 ref 的 timer 保持循环存活到超时点。
    const keepAlive = setTimeout(() => undefined, timeoutMs);
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    const signal = options.abortSignal
      ? AbortSignal.any([options.abortSignal, timeoutSignal])
      : timeoutSignal;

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
      if (cacheKey && spec.cacheTtlMs) this.remember(cacheKey, output);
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
      clearTimeout(keepAlive);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
  }

  /** 清空 TTL 缓存（测试/配置切换）。 */
  clearCache(): void {
    this.cache.clear();
  }

  private remember(key: string, value: unknown): void {
    this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), value });
    while (this.cache.size > this.cacheMaxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
  }

  private cacheKey(input: unknown): string {
    try {
      return JSON.stringify(input);
    } catch {
      return String(input);
    }
  }
}
