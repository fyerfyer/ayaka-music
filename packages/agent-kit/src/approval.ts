/**
 * 审批策略的框架无关部分：哪些工具需要审批、按输入条件判断。
 * 具体 runtime 的映射（如 AI SDK `toolApproval`）留在应用侧适配器。
 */
import type { ToolApprovalContext, ToolSpec } from './tool.js';

export interface ApprovalPlanEntry {
  spec: ToolSpec;
  mode: 'always' | 'conditional';
}

/** 生成审批计划；`enabled=false` 时全局关闭（只读工具永远不进计划）。 */
export function approvalPlan(specs: ToolSpec[], enabled: boolean): ApprovalPlanEntry[] {
  if (!enabled) return [];
  const plan: ApprovalPlanEntry[] = [];
  for (const spec of specs) {
    if (spec.approval === 'always') plan.push({ spec, mode: 'always' });
    else if (typeof spec.approval === 'function') plan.push({ spec, mode: 'conditional' });
  }
  return plan;
}

/** 单次调用是否需要用户审批；runtime 适配层可用它生成 per-tool handler。 */
export async function shouldRequestApproval(
  spec: ToolSpec,
  input: unknown,
  context: ToolApprovalContext,
  enabled = true,
): Promise<boolean> {
  if (!enabled || spec.approval === 'never') return false;
  if (spec.approval === 'always') return true;
  return Boolean(await spec.approval(input, context));
}
