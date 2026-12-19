/**
 * 单轮 Agent 循环的纯状态判定：决定是否需要强制收尾总结、最终 run 状态与错误原因。
 * 不看整个 run 是否出现过过程文本，只看最后一步与收尾总结。
 */
import type { RunStatus } from '../run/store.js';

export interface TurnSignals {
  aborted: boolean;
  streamFailed: boolean;
  pendingApproval: boolean;
  finishReason: string | null | undefined;
  /** 最后一步模型输出文本（不是整个 run 累计文本） */
  lastStepText: string;
  summaryAttempted: boolean;
  summaryText: string;
  /** 收尾总结调用抛错/失败 */
  summaryFailed?: boolean;
}

export interface TurnOutcome {
  status: Exclude<RunStatus, 'running'>;
  /** 是否需要在流结束后补一轮 toolChoice:'none' 纯文本总结 */
  needsSummary: boolean;
  error?: string;
}

function text(value: string | undefined): string {
  return value?.trim() ?? '';
}

export function classifyTurnOutcome(signals: TurnSignals): TurnOutcome {
  if (signals.aborted) return { status: 'aborted', needsSummary: false };
  if (signals.streamFailed) {
    return { status: 'failed', needsSummary: false, error: 'Agent 流式输出失败' };
  }
  if (signals.pendingApproval) return { status: 'waiting_approval', needsSummary: false };
  if (signals.finishReason === 'tool-calls') {
    if (!signals.summaryAttempted) {
      return { status: 'incomplete', needsSummary: true, error: 'max_steps_exhausted' };
    }
    if (signals.summaryFailed) {
      return { status: 'incomplete', needsSummary: false, error: 'max_steps_summary_failed' };
    }
    return text(signals.summaryText)
      ? { status: 'completed', needsSummary: false }
      : { status: 'incomplete', needsSummary: false, error: 'max_steps_exhausted' };
  }
  return text(signals.lastStepText) || text(signals.summaryText)
    ? { status: 'completed', needsSummary: false }
    : { status: 'incomplete', needsSummary: false, error: 'empty_response' };
}
