/**
 * 审批策略的 AI SDK 适配层：从 ToolSpec 的 `approval` 元数据生成 `toolApproval` 配置。
 * 条件审批以 per-tool handler 形式交给 SDK，由它决定是否挂起为 user-approval。
 */
import type { ToolApprovalConfiguration, ToolSet } from 'ai';
import {
  approvalPlan,
  type ToolApprovalContext,
  type ToolSpec,
} from '@ayaka-music-pipe/agent-kit';

export type AgentToolApproval = ToolApprovalConfiguration<ToolSet, Record<string, unknown>>;

export function buildToolApproval(
  specs: ToolSpec[],
  enabled: boolean,
): AgentToolApproval | undefined {
  const plan = approvalPlan(specs, enabled);
  if (plan.length === 0) return undefined;
  const map: Record<
    string,
    (
      input: unknown,
      context?: ToolApprovalContext,
    ) => 'user-approval' | undefined | Promise<'user-approval' | undefined>
  > = {};
  for (const entry of plan) {
    const spec = entry.spec;
    if (entry.mode === 'always') {
      map[spec.id] = () => 'user-approval';
      continue;
    }
    map[spec.id] = async (input: unknown, context?: ToolApprovalContext) => {
      if (typeof spec.approval !== 'function') return undefined;
      return (await spec.approval(input, context ?? {})) ? 'user-approval' : undefined;
    };
  }
  return map as AgentToolApproval;
}
