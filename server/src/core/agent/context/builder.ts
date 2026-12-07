/**
 * 上下文预算/压缩实现由 agent-kit 提供（纯函数、无 AI SDK 依赖）。
 * 本文件只保留 AI SDK 特有的 micro compact（pruneMessages）。
 */
import { pruneMessages, type ModelMessage, type UIMessage } from 'ai';
import { buildContext as buildKitContext, type BuildContextResult } from '@ayaka-music-pipe/agent-kit';

export {
  resolveContextBudget,
  sanitizeIncompleteToolCalls,
  stripStaleImages,
} from '@ayaka-music-pipe/agent-kit';
export type { ContextBudgetInput, ContextBudgetResult, ContextBudgetSource } from '@ayaka-music-pipe/agent-kit';

export type BuildContextResultForUI = BuildContextResult<UIMessage>;

/** UIMessage 直接满足 agent-kit 的结构约束。 */
export function buildContext(
  messages: UIMessage[],
  options: Parameters<typeof buildKitContext<UIMessage>>[1] = {},
): BuildContextResultForUI {
  return buildKitContext(messages, options);
}

/**
 * micro compact：SDK 原生 pruneMessages。
 * - 旧 reasoning 全部移除（只保留最后一条消息里的）；
 * - 旧工具调用/结果只保留最近 2 条消息内的（当前轮工具结果完整保留）。
 */
export function pruneModelMessages(messages: ModelMessage[]): ModelMessage[] {
  return pruneMessages({
    messages,
    reasoning: 'before-last-message',
    toolCalls: 'before-last-2-messages',
    emptyMessages: 'remove',
  });
}
