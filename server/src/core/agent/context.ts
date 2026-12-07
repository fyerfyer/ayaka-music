/**
 * 上下文窗口管理：历史消息在发给模型前的瘦身。
 * 旧实现曾对齐 Mastra Memory processor 的语义；Phase 2 起由 context/builder.ts 的
 * 预算压缩（macro compact + SDK pruneMessages）接管。本文件保留为轻量兼容函数。
 */
import type { UIMessage } from 'ai';

/** 折叠旧工具部件的占位文本（模型知道调过工具即可，结果内容进下一轮纯属烧 token）。 */
function elideToolParts(parts: UIMessage['parts']): UIMessage['parts'] {
  const out: UIMessage['parts'] = [];
  const seenTools = new Set<string>();
  for (const part of parts as Array<{ type: string; toolName?: string }>) {
    if (part.type.startsWith('tool-')) {
      const name = part.toolName ?? 'tool';
      if (!seenTools.has(name)) {
        seenTools.add(name);
        out.push({ type: 'text', text: `（此前调用过工具 ${name}，结果已省略）` } as UIMessage['parts'][number]);
      }
      continue;
    }
    out.push(part as UIMessage['parts'][number]);
  }
  return out;
}

/**
 * 除最近一条 assistant 消息外，历史 assistant 轮次的工具部件全部折叠。
 * 仅在喂给模型的输入上应用——落库/回放仍用完整消息（runner 里 originalMessages 不变）。
 */
export function elideOldToolCalls(messages: UIMessage[]): UIMessage[] {
  let lastAssistant = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'assistant') {
      lastAssistant = i;
      break;
    }
  }
  return messages.map((m, i) => {
    if (m.role !== 'assistant' || i === lastAssistant) return m;
    return { ...m, parts: elideToolParts(m.parts) };
  });
}
