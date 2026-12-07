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
  type ToolSpec,
  type ToolTraceHooks,
} from '@ayaka-music-pipe/agent-kit';
import { buildToolApproval, type AgentToolApproval } from '../approval/policy.js';

export { ToolTimeoutError } from '@ayaka-music-pipe/agent-kit';
export type { ToolTraceHooks } from '@ayaka-music-pipe/agent-kit';

export interface ToolExecutorOptions {
  defaultTimeoutMs?: number;
  cacheMaxEntries?: number;
}

export class ToolExecutor {
  private readonly runner: ToolRunner;

  constructor(hooks: ToolTraceHooks = {}, options: ToolExecutorOptions = {}) {
    this.runner = new ToolRunner(hooks, options);
  }

  /** 审批策略统一从这里生成：只读工具永不审批，写工具按 approval 元数据。 */
  approvalConfig(specs: ToolSpec[], enabled: boolean): AgentToolApproval | undefined {
    return buildToolApproval(specs, enabled);
  }

  build(spec: ToolSpec): Tool {
    return tool({
      description: spec.description,
      inputSchema: spec.inputSchema,
      execute: async (input, options) => this.runner.run(spec, input, options),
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
