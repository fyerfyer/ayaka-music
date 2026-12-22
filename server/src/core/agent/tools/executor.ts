/**
 * ToolExecutor：ToolSpec → AI SDK tool() 的适配层。
 * 通用超时/缓存/取消/输出校验在 agent-kit 的 ToolRunner；
 * 这里只负责模型侧输出（大小上限 + 不可信内容边界）与审批配置映射。
 */
import { tool, type Tool, type ToolSet } from 'ai';
import {
  ToolRunner,
  toolModelOutput,
  wrapUntrustedToolOutput,
  type ToolResultCache,
  type ToolRunnerOptions,
  type ToolSpec,
  type ToolTraceHooks,
} from '@ayaka-music-pipe/agent-kit';
import { buildToolApproval, type AgentToolApproval } from '../approval/policy.js';

export { ToolTimeoutError } from '@ayaka-music-pipe/agent-kit';
export type { ToolTraceHooks } from '@ayaka-music-pipe/agent-kit';

export interface ToolOutputObservation {
  toolCallId: string;
  toolName: string;
  outputBytes: number;
  modelOutputBytes: number;
  summary?: string;
}

export interface ToolExecutorOptions extends ToolRunnerOptions {
  /** 工具成功执行后回调：用于上下文摘要表与 trace 字节统计（回调异常不影响工具返回）。 */
  onToolOutput?: (observation: ToolOutputObservation) => void;
}

function safeJsonBytes(value: unknown): number {
  try {
    return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
  } catch {
    return 0;
  }
}

export class ToolExecutor {
  private readonly runner: ToolRunner;
  private readonly onToolOutput?: (observation: ToolOutputObservation) => void;

  constructor(hooks: ToolTraceHooks = {}, options: ToolExecutorOptions = {}) {
    this.runner = new ToolRunner(hooks, options);
    this.onToolOutput = options.onToolOutput;
  }

  /** 审批策略统一从这里生成：只读工具永不审批，写工具按 approval 元数据。 */
  approvalConfig(specs: ToolSpec[], enabled: boolean): AgentToolApproval | undefined {
    return buildToolApproval(specs, enabled);
  }

  build(spec: ToolSpec): Tool {
    return tool({
      description: spec.description,
      inputSchema: spec.inputSchema,
      execute: async (input, options) => {
        const output = await this.runner.run(spec, input, options);
        // 写操作成功后失效只读结果缓存（library/subscriptions 等依赖可变状态）；
        // 失败的写不会走到这里，重试仍会重新执行。
        if (spec.mutates) this.runner.clearCache();
        if (this.onToolOutput) {
          let modelOutputBytes = 0;
          try {
            const modelText = toolModelOutput(spec, input, output).value;
            modelOutputBytes = Buffer.byteLength(
              wrapUntrustedToolOutput(spec.id, modelText),
              'utf8',
            );
          } catch {
            modelOutputBytes = 0;
          }
          let summary: string | undefined;
          try {
            summary = spec.summarize?.(output as never);
          } catch {
            summary = undefined;
          }
          try {
            this.onToolOutput({
              toolCallId: options.toolCallId,
              toolName: spec.id,
              outputBytes: safeJsonBytes(output),
              modelOutputBytes,
              ...(summary ? { summary } : {}),
            });
          } catch {
            // 观测失败不影响工具结果。
          }
        }
        return output;
      },
      toModelOutput: ({ input, output }: { input: unknown; output: unknown }) => {
        const modelOutput = toolModelOutput(spec, input, output);
        return {
          type: 'text' as const,
          value: wrapUntrustedToolOutput(spec.id, modelOutput.value),
        };
      },
    }) as Tool;
  }

  /** 构造 AI SDK ToolSet（键为工具 id）。 */
  buildAll(specs: ToolSpec[]): ToolSet {
    const out: ToolSet = {};
    for (const spec of specs) out[spec.id] = this.build(spec);
    return out;
  }
}
