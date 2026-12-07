/**
 * ContextBuilder：发给模型前的上下文压缩（框架无关的纯函数）。
 *
 * 预算依据只使用 provider 返回的真实 usage：
 * - 上一轮 `input_tokens` 是唯一 token 依据；不再做字符/token 估算；
 * - 上一轮 input 超过预算 75% → 折叠旧工具结果/截断旧文本；
 * - 超过预算 100% → 丢弃最旧轮次并生成抽取式用户约束摘要；
 * - 新线程/没有 usage 时只做消息数兜底（默认 >60 条才压缩），不做伪 token 计算。
 *
 * 具体 SDK 的 `pruneMessages` 之类 micro compact 留在应用适配层。
 */
export const DEFAULT_INPUT_TOKEN_BUDGET = 24_000;
const OLD_TEXT_CHARS = 220;
const SUMMARY_USER_CHARS = 100;
const DEFAULT_MAX_MESSAGES_WITHOUT_USAGE = 60;

/** 只要求消息具备最小结构，便于直接接收 SDK 的 UIMessage。 */
export interface ContextPartLike {
  type: string;
  [key: string]: unknown;
}

export interface ContextMessageLike {
  id: string;
  role: string;
  parts: ContextPartLike[];
}

export type ToolSummarizerMap = Record<string, (output: unknown) => string>;

export interface BuildContextOptions {
  /** 单次请求允许的输入 token 预算（基于上一轮实际 input_tokens 反馈）。 */
  inputBudgetTokens?: number;
  /** 该线程上一轮 provider 返回的实际 input_tokens；null/undefined 表示还没有 usage。 */
  lastInputTokens?: number | null;
  /** 没有 usage 时的消息数兜底阈值。 */
  maxMessagesWithoutUsage?: number;
  /** 旧工具结果的摘要函数（key = tool id）；缺省时只写“结果已省略”。 */
  toolSummarizers?: ToolSummarizerMap;
}

export interface BuildContextResult<M extends ContextMessageLike = ContextMessageLike> {
  messages: M[];
  compacted: boolean;
  droppedMessages: number;
  /** 压缩依据：真实 usage / 消息数兜底 / 未压缩。 */
  basis: 'actual-usage' | 'message-count' | 'none';
  /** 透传上一轮真实 input_tokens（便于日志/调试）。 */
  lastInputTokens: number | null;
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

function compactPart<M extends ContextMessageLike>(
  part: ContextPartLike,
  summarizers: ToolSummarizerMap | undefined,
): ContextPartLike | null {
  const p = part;
  if (typeof p.type === 'string' && (p.type.startsWith('tool-') || p.type === 'dynamic-tool')) {
    const name =
      typeof p.toolName === 'string' ? p.toolName : p.type.replace(/^tool-/, '');
    const output = p.output;
    let summary = '结果已省略';
    if (name && output !== undefined && summarizers?.[name]) {
      try {
        const text = summarizers[name](output).replace(/\s+/g, ' ').trim();
        if (text) summary = text.slice(0, 160);
      } catch {
        // 摘要函数失败时退回通用占位，不影响压缩。
      }
    }
    return { type: 'text', text: `【此前调用工具 ${name}：${summary}】` };
  }
  if (p.type === 'reasoning' || p.type === 'step-start') return null;
  if (p.type === 'data' || p.type.startsWith('data-')) return null;
  if (typeof p.text === 'string') {
    const text = p.text.length > OLD_TEXT_CHARS ? `${p.text.slice(0, OLD_TEXT_CHARS)}…` : p.text;
    return { ...part, text };
  }
  return part;
}

function compactMessage<M extends ContextMessageLike>(
  message: M,
  summarizers: ToolSummarizerMap | undefined,
): M {
  const parts = message.parts
    .map((part) => compactPart<M>(part, summarizers))
    .filter((part): part is ContextPartLike => part !== null);
  return {
    ...message,
    parts: (parts.length > 0
      ? parts
      : [{ type: 'text', text: '【此前消息已省略】' }]
    ).map((part) => asPart<M>(part)),
  };
}

function userIntent(message: ContextMessageLike): string {
  for (const part of message.parts) {
    if (typeof part.text === 'string' && part.text.trim()) {
      return part.text.replace(/\s+/g, ' ').trim().slice(0, SUMMARY_USER_CHARS);
    }
  }
  return '';
}

function summaryMessage<M extends ContextMessageLike>(intents: string[], omitted: number): M | null {
  if (intents.length === 0 && omitted === 0) return null;
  const lines = intents.map((intent, i) => `${i + 1}. ${intent}`).join('\n');
  const text =
    `【较早对话摘要】${omitted > 0 ? `更早的 ${omitted} 条消息已省略。` : ''}` +
    (lines ? `\n用户先后请求：\n${lines}` : '');
  return {
    id: 'context-summary',
    role: 'user',
    parts: [{ type: 'text', text }],
  } as unknown as M;
}

function compactByMessageCount<M extends ContextMessageLike>(
  messages: M[],
  maxMessages: number,
): BuildContextResult<M> {
  if (messages.length <= maxMessages) {
    return { messages, compacted: false, droppedMessages: 0, basis: 'none', lastInputTokens: null };
  }
  // 无 usage 时只保留最近 20 条；更早的 user 请求进摘要。
  const keep = Math.max(2, Math.min(20, Math.floor(maxMessages / 3)));
  const head = messages.slice(0, -keep);
  const tail = messages.slice(-keep);
  const intents = head
    .filter((message) => message.role === 'user')
    .map(userIntent)
    .filter(Boolean)
    .slice(-8);
  const summary = summaryMessage<M>(intents, head.length);
  return {
    messages: summary ? [summary, ...tail] : tail,
    compacted: true,
    droppedMessages: head.length,
    basis: 'message-count',
    lastInputTokens: null,
  };
}

/** 基于 provider 真实 input_tokens 的反馈式压缩。 */
export function buildContext<M extends ContextMessageLike>(
  messages: M[],
  options: BuildContextOptions = {},
): BuildContextResult<M> {
  const budget = options.inputBudgetTokens ?? DEFAULT_INPUT_TOKEN_BUDGET;
  const maxMessages = options.maxMessagesWithoutUsage ?? DEFAULT_MAX_MESSAGES_WITHOUT_USAGE;
  const last = options.lastInputTokens ?? null;
  const sanitized = sanitizeIncompleteToolCalls(messages);
  const usable = stripStaleImages(sanitized);

  if (last === null) {
    return compactByMessageCount(usable, maxMessages);
  }

  const ratio = budget > 0 ? last / budget : 0;
  if (ratio <= 0.75) {
    return { messages: usable, compacted: false, droppedMessages: 0, basis: 'none', lastInputTokens: last };
  }

  // 超过预算：丢弃最旧轮次，只保留最近 25% 消息 + 用户约束摘要。
  if (ratio >= 1) {
    const keep = Math.max(2, Math.ceil(usable.length * 0.25));
    const head = usable.slice(0, -keep);
    const tail = usable.slice(-keep);
    const intents = head
      .filter((message) => message.role === 'user')
      .map(userIntent)
      .filter(Boolean)
      .slice(-8);
    const summary = summaryMessage<M>(intents, head.length);
    return {
      messages: summary ? [summary, ...tail] : tail,
      compacted: true,
      droppedMessages: head.length,
      basis: 'actual-usage',
      lastInputTokens: last,
    };
  }

  // 75%–100%：折叠旧工具结果/旧文本；保留最近约 35% 消息不动，尽量不再丢用户话。
  const keep = Math.max(2, Math.ceil(usable.length * 0.35));
  const head = usable.slice(0, -keep);
  const tail = usable.slice(-keep);
  const compactHead = head.map((message) => compactMessage(message, options.toolSummarizers));
  return {
    messages: [...compactHead, ...tail],
    compacted: true,
    droppedMessages: 0,
    basis: 'actual-usage',
    lastInputTokens: last,
  };
}
