/**
 * UIMessage 级输入清洗：在转换给模型前处理悬挂工具调用与过期图片。
 * ModelMessage 级别的预算压缩由应用层使用 AI SDK compaction 原语实现。
 */
export interface ContextPartLike {
  type: string;
  [key: string]: unknown;
}

export interface ContextMessageLike {
  id: string;
  role: string;
  parts: ContextPartLike[];
}

function asPart<M extends ContextMessageLike>(
  value: ContextPartLike,
): M['parts'][number] {
  return value as M['parts'][number];
}

/**
 * 图片 file part 只保留最近两条 user 消息：更早的图片仍留在 SQLite/UI 历史里，
 * 但不再进入模型上下文（视觉 token 与请求体都不需要重复付费）。
 */
export function stripStaleImages<M extends ContextMessageLike>(messages: M[]): M[] {
  const totalUsers = messages.reduce((count, message) => count + (message.role === 'user' ? 1 : 0), 0);
  let userSeen = 0;
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== 'user') return message;
    userSeen += 1;
    const remaining = totalUsers - userSeen;
    if (remaining < 2 || !message.parts.some((part) => part.type === 'file')) return message;
    changed = true;
    return {
      ...message,
      parts: message.parts.map((part) =>
        part.type === 'file' ? asPart<M>({ type: 'text', text: '[图片已省略]' }) : part,
      ),
    };
  });
  return changed ? out : messages;
}

/**
 * 清理历史里悬挂的工具调用（如用户中止时停在 input-available 的 tool part）。
 * 审批中的 `approval-requested` 与已完成的 output-* 都是有效状态，只有
 * `input-streaming` / `input-available` 会被替换成占位文本。
 */
export function sanitizeIncompleteToolCalls<M extends ContextMessageLike>(messages: M[]): M[] {
  let changed = false;
  const out = messages.map((message) => {
    if (message.role !== 'assistant') return message;
    const kept: ContextPartLike[] = [];
    let removed = 0;
    for (const part of message.parts) {
      if (part.type.startsWith('tool-') || part.type === 'dynamic-tool') {
        const state = typeof part.state === 'string' ? part.state : undefined;
        if (state === 'input-streaming' || state === 'input-available') {
          removed += 1;
          continue;
        }
      }
      kept.push(part);
    }
    if (removed === 0) return message;
    changed = true;
    if (kept.length === 0) {
      kept.push({ type: 'text', text: '【此前工具调用未完成，结果已丢弃】' });
    }
    return { ...message, parts: kept.map((part) => asPart<M>(part)) };
  });
  return changed ? out : messages;
}
