/**
 * 工具契约：工具文件只声明参数、描述、副作用与执行函数；
 * 超时、缓存、输出校验、审批与 trace 由执行器 / runtime 适配层统一处理。
 *
 * 泛型默认是 `any`，这样具体工具（`ToolSpec<{q:string}, Result>`）可以直接放进
 * `ToolSpec[]`，调用方不需要在每个注册点写 `as ToolSpec`。
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';

export type ToolModelOutput = { type: 'text'; value: string };

export interface ToolExecutionOptions {
  toolCallId: string;
  abortSignal?: AbortSignal;
  messages?: unknown;
}

export interface ToolApprovalContext {
  toolCallId?: string;
  messages?: unknown;
}

/**
 * 审批策略只描述“这个工具在什么条件下需要用户确认”，不绑定任何 runtime：
 * - `never`：只读或无副作用工具；
 * - `always`：每次调用都需要审批（写工具默认）；
 * - 函数：按输入/调用上下文决定，例如小额操作直接执行。
 */
export type ToolApproval =
  | 'never'
  | 'always'
  | ((input: unknown, context: ToolApprovalContext) => boolean | PromiseLike<boolean>);

/** AI SDK 与多数 provider 的工具名限制：字母/数字/下划线/连字符，最长 64。 */
export const TOOL_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export function assertToolId(id: string): string {
  if (!TOOL_ID_PATTERN.test(id)) {
    throw new Error(
      `工具 id 非法: ${JSON.stringify(id)}（只允许字母/数字/下划线/连字符，1-64 字符）`,
    );
  }
  return id;
}

export interface ToolSpec<Input = any, Output = any> {
  id: string;
  description: string;
  inputSchema: z.ZodType<Input>;
  outputSchema?: z.ZodTypeAny;
  /** 是否产生副作用（写歌单/队列/下载/订阅等）。 */
  mutates: boolean;
  approval: ToolApproval;
  timeoutMs?: number;
  cacheTtlMs?: number;
  /** 输出是否允许写入结果缓存；缺省 true（顶层 error 与写工具仍永不缓存）。 */
  cacheIf?(output: Output): boolean;
  /** 模型侧文本上限（字节）；缺省由执行器用 256KB。 */
  maxOutputBytes?: number;
  execute(input: Input, options: ToolExecutionOptions): Promise<Output>;
  /** UI 拿完整 output；模型只拿这里的精简结果。 */
  toModelOutput?(options: { input: Input; output: Output }): ToolModelOutput;
  /** 上下文压缩时给旧工具结果的一行摘要。 */
  summarize?(output: Output): string;
}

export interface CreateToolConfig<Input, Output> {
  id: string;
  description: string;
  inputSchema: z.ZodType<Input>;
  outputSchema?: z.ZodTypeAny;
  /** 显式声明副作用；缺省按 approval 推断（审批不是 never 视为写工具）。 */
  mutates?: boolean;
  /** 缺省：mutates=true → `always`，否则 `never`。 */
  approval?: ToolApproval;
  timeoutMs?: number;
  cacheTtlMs?: number;
  cacheIf?(output: Output): boolean;
  maxOutputBytes?: number;
  execute(input: Input, options: ToolExecutionOptions): Promise<Output>;
  toModelOutput?(options: { input: Input; output: Output }): ToolModelOutput;
  summarize?(output: Output): string;
}

export function createTool<Input, Output>(
  config: CreateToolConfig<Input, Output>,
): ToolSpec<Input, Output> {
  assertToolId(config.id);
  const mutates = config.mutates ?? (config.approval !== undefined && config.approval !== 'never');
  const approval = config.approval ?? (mutates ? 'always' : 'never');
  return {
    id: config.id,
    description: config.description,
    inputSchema: config.inputSchema,
    ...(config.outputSchema ? { outputSchema: config.outputSchema } : {}),
    mutates,
    approval,
    ...(config.timeoutMs ? { timeoutMs: config.timeoutMs } : {}),
    ...(config.cacheTtlMs ? { cacheTtlMs: config.cacheTtlMs } : {}),
    ...(config.cacheIf ? { cacheIf: config.cacheIf } : {}),
    ...(config.maxOutputBytes ? { maxOutputBytes: config.maxOutputBytes } : {}),
    execute: config.execute,
    ...(config.toModelOutput ? { toModelOutput: config.toModelOutput } : {}),
    ...(config.summarize ? { summarize: config.summarize } : {}),
  };
}

/** system prompt 里的工具索引只取 description 第一句，避免再手写一份说明。 */
export function toolSummary(spec: ToolSpec): string {
  const text = spec.description.replace(/\s+/g, ' ').trim();
  if (!text) return '';
  const first = text.match(/^(.{1,80}?)[。！？.!?]/);
  return (first?.[1] ?? text).slice(0, 80);
}

function approvalText(approval: ToolApproval): string {
  if (typeof approval === 'function') return `fn:${approval.toString()}`;
  return approval;
}

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

/**
 * 工具契约 hash：id/description/副作用/审批策略/JSON schema/模型输出与摘要函数任一变化都会变。
 * `toModelOutput` / `summarize` 会改变模型看到的内容，因此必须进 hash。
 */
export function toolsetHash(specs: ToolSpec[]): string {
  const parts = [...specs]
    .sort((a, b) => a.id.localeCompare(b.id) || a.description.localeCompare(b.description))
    .map((spec) => {
      let inputSchema = '';
      try {
        inputSchema = safeJson(z.toJSONSchema(spec.inputSchema));
      } catch {
        inputSchema = String(spec.inputSchema);
      }
      let outputSchema = '';
      if (spec.outputSchema) {
        try {
          outputSchema = safeJson(z.toJSONSchema(spec.outputSchema));
        } catch {
          outputSchema = String(spec.outputSchema);
        }
      }
      return [
        spec.id,
        spec.description,
        String(spec.mutates),
        approvalText(spec.approval),
        spec.timeoutMs ?? '',
        spec.cacheTtlMs ?? '',
        spec.cacheIf ? spec.cacheIf.toString() : '',
        spec.maxOutputBytes ?? '',
        inputSchema,
        outputSchema,
        spec.toModelOutput ? spec.toModelOutput.toString() : '',
        spec.summarize ? spec.summarize.toString() : '',
      ].join('\n');
    });
  return `t${createHash('sha256').update(parts.join('\n---\n')).digest('hex').slice(0, 12)}`;
}
