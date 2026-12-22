import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateModelMessages, type ModelMessage } from 'ai';
import { resolveContextBudget } from './budget.js';
import {
  COMPRESSED_TOOL_MARKER,
  LoopContextManager,
  compactModelMessages,
  type CompactionEvent,
} from './compactor.js';

const budget = resolveContextBudget({ configuredBudget: 40_000, providerWindow: 1_048_576 });

function user(text = '找这个会社的主题歌'): ModelMessage {
  return { role: 'user', content: [{ type: 'text', text }] };
}

function toolExchange(
  index: number,
  options: { outputLength?: number; reasoning?: boolean } = {},
): ModelMessage[] {
  const callId = `call-${index}`;
  const assistantParts: Array<Record<string, unknown>> = [];
  if (options.reasoning !== false) {
    assistantParts.push({ type: 'reasoning', text: `reasoning-${index} `.repeat(20) });
  }
  assistantParts.push({
    type: 'tool-call',
    toolCallId: callId,
    toolName: 'search_music',
    input: { query: `q-${index}` },
  });
  const output = `<tool_output tool="search_music">\n${'结果内容 '.repeat(options.outputLength ?? 500)}\n</tool_output>`;
  return [
    { role: 'assistant', content: assistantParts } as unknown as ModelMessage,
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: callId,
          toolName: 'search_music',
          output: { type: 'text', value: output },
        },
      ],
    } as unknown as ModelMessage,
  ];
}

function history(count = 4): ModelMessage[] {
  const messages: ModelMessage[] = [user()];
  for (let i = 1; i <= count; i += 1) messages.push(...toolExchange(i));
  return messages;
}

test('compactModelMessages：无 usage 或未过阈值时原样返回', () => {
  const messages = history(3);
  const noUsage = compactModelMessages(messages, {
    budget,
    lastInputTokens: null,
    trigger: 'step',
  });
  assert.equal(noUsage.changed, false);
  assert.equal(noUsage.messages, messages);

  const below = compactModelMessages(messages, {
    budget,
    lastInputTokens: 30_000,
    trigger: 'step',
  });
  assert.equal(below.changed, false);
  assert.equal(below.messages, messages);
});

test('compactModelMessages：阶段 1 压缩旧工具结果、保留最近 2 交换、清理旧 reasoning 并通过校验', () => {
  const messages = history(4);
  const summaries = new Map([
    ['call-1', '搜索「q-1」返回 2 条：[p/1] 曲1 — 歌手'],
    ['call-2', '搜索「q-2」返回 1 条：[p/2] 曲2 — 歌手'],
  ]);
  const out = compactModelMessages(messages, {
    budget,
    lastInputTokens: 31_000,
    toolSummaries: summaries,
    keepRecentExchanges: 2,
    trigger: 'step',
  });
  assert.equal(out.changed, true);
  assert.equal(out.event?.stage, 'trim-tools');
  assert.equal(out.event?.trigger, 'step');
  assert.equal(out.event?.compressedToolResults, 2);
  assert.equal(out.event?.lastInputTokens, 31_000);

  const serialized = JSON.stringify(out.messages);
  assert.ok(serialized.includes(COMPRESSED_TOOL_MARKER));
  assert.ok(serialized.includes('搜索「q-1」返回 2 条：[p/1] 曲1 — 歌手'));
  assert.ok(serialized.includes('搜索「q-2」返回 1 条'));
  assert.ok(!serialized.includes('reasoning-1'));
  // 最近两个交换保持完整（call-3/call-4 仍包含原始长结果文本）。
  assert.ok(serialized.includes('结果内容 '.repeat(500)));
  const validated = validateModelMessages({ messages: out.messages, previousMessages: messages });
  assert.equal(validated.valid, true);

  // 已压缩过的结果在相同输入下是幂等的：不再变化、不重复包裹。
  const again = compactModelMessages(out.messages, {
    budget,
    lastInputTokens: 31_000,
    toolSummaries: summaries,
    keepRecentExchanges: 2,
    trigger: 'step',
  });
  assert.equal(again.changed, false);

  // 新增一个交换后，原第 3 个交换成为“更早”的结果，被压缩成摘要而不是重复包裹。
  const withNewExchange = [...out.messages, ...toolExchange(5)];
  const next = compactModelMessages(withNewExchange, {
    budget,
    lastInputTokens: 31_000,
    toolSummaries: summaries,
    keepRecentExchanges: 2,
    trigger: 'step',
  });
  assert.equal(next.changed, true);
  assert.equal(next.event?.compressedToolResults, 1);
  assert.equal(
    JSON.stringify(next.messages).match(/【较早工具结果已压缩】/g)?.length,
    3,
  );
  const revalidated = validateModelMessages({
    messages: next.messages,
    previousMessages: withNewExchange,
  });
  assert.equal(revalidated.valid, true);
});

test('compactModelMessages：阶段 2 丢弃更早交换，保留当前 user 与最近交换并生成确定性摘要', () => {
  const messages: ModelMessage[] = [
    user('只要女声翻唱版本'),
    ...toolExchange(1),
    ...toolExchange(2),
    user('找这个会社的主题歌'),
    ...toolExchange(3),
    ...toolExchange(4),
  ];
  const out = compactModelMessages(messages, {
    budget,
    lastInputTokens: 41_000,
    toolSummaries: new Map([['call-1', '[p/1] 曲1 — 歌手']]),
    trigger: 'step',
  });
  assert.equal(out.changed, true);
  assert.equal(out.event?.stage, 'drop-exchanges');
  assert.ok((out.event?.droppedMessages ?? 0) > 0);
  assert.ok((out.event?.summaryChars ?? 0) > 0);
  const summary = out.messages.find((message) => (message as { summary?: boolean }).summary === true);
  assert.ok(summary, '应生成 summary 标记消息');
  const summaryText = JSON.stringify(summary);
  assert.match(summaryText, /只要女声翻唱版本|找这个会社的主题歌/);
  // 当前用户请求必须保留原文。
  assert.ok(
    out.messages.some((message) => {
      if (message.role !== 'user') return false;
      const text = JSON.stringify(message.content);
      return text.includes('找这个会社的主题歌') && !(message as { summary?: boolean }).summary;
    }),
  );
  const validated = validateModelMessages({ messages: out.messages, previousMessages: messages });
  assert.equal(validated.valid, true);
});

test('compactModelMessages：连续阶段 2 压缩会折叠保留上一次摘要事实', () => {
  const firstMessages = history(4);
  // 在较早历史里加入约束与工具摘要。
  const withConstraint: ModelMessage[] = [
    user('只要女声翻唱版本'),
    ...toolExchange(1),
    user('找这个会社的主题歌'),
    ...toolExchange(2),
    ...toolExchange(3),
    ...toolExchange(4),
  ];
  const first = compactModelMessages(withConstraint, {
    budget,
    lastInputTokens: 41_000,
    toolSummaries: new Map([['call-1', '[p/1] 曲1 — 歌手']]),
    trigger: 'step',
  });
  assert.equal(first.changed, true);
  assert.equal(first.event?.stage, 'drop-exchanges');

  const extended: ModelMessage[] = [
    ...first.messages,
    user('第二轮继续查剩下的'),
    ...toolExchange(5),
    ...toolExchange(6),
  ];
  const second = compactModelMessages(extended, {
    budget,
    lastInputTokens: 42_000,
    toolSummaries: new Map([['call-1', '[p/1] 曲1 — 歌手']]),
    trigger: 'step',
  });
  assert.equal(second.changed, true);
  assert.equal(second.event?.stage, 'drop-exchanges');
  const serialized = JSON.stringify(second.messages);
  assert.match(serialized, /只要女声翻唱版本/, '上一次摘要里的用户约束不能丢');
  assert.match(serialized, /\[p\/1\] 曲1/, '上一次摘要里的工具事实不能丢');
  const validated = validateModelMessages({ messages: second.messages, previousMessages: extended });
  assert.equal(validated.valid, true);
  assert.ok(firstMessages.length > 0);
});

test('compactModelMessages：超过硬上限时回退 keepRecentExchanges=1，压缩更多旧交换', () => {
  const messages = history(4);
  const out = compactModelMessages(messages, {
    budget,
    lastInputTokens: 900_000,
    trigger: 'step',
  });
  assert.equal(out.changed, true);
  assert.equal(out.event?.stage, 'drop-exchanges');
  assert.equal(out.event?.keptRecentExchanges, 1);
  assert.equal(out.event?.compressedToolResults, 3);
  const serialized = JSON.stringify(out.messages);
  assert.ok(serialized.includes('【较早对话摘要】'));
  assert.ok(serialized.includes('工具事实'));
  // 保留最近的 1 个交换完整（tool-call + tool-result 各一次），更旧交换进入摘要后只保留 call-4。
  assert.equal((serialized.match(/"toolCallId":"call-/g) ?? []).length, 2);
  assert.match(serialized, /"toolCallId":"call-4"/);
  const validated = validateModelMessages({ messages: out.messages, previousMessages: messages });
  assert.equal(validated.valid, true);
});

test('compactModelMessages：改写校验失败时保留原消息并返回 validationErrors', () => {
  const messages: ModelMessage[] = [
    user('查歌'),
    ...toolExchange(1),
    ...toolExchange(2),
    ...toolExchange(3),
    {
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: 'orphan-call',
          toolName: 'search_music',
          output: { type: 'text', value: '孤立结果' },
        },
      ],
    } as unknown as ModelMessage,
  ];
  const out = compactModelMessages(messages, {
    budget,
    lastInputTokens: 41_000,
    trigger: 'step',
  });
  assert.equal(out.changed, false);
  assert.equal(out.messages, messages);
  assert.ok((out.event?.validationErrors?.length ?? 0) > 0);
  assert.match(out.event?.validationErrors?.join(' ') ?? '', /orphaned-tool-result|missing-tool-result/);
});

test('compactModelMessages：缩写收益不足 20% 时跳过改写以保护前缀缓存', () => {
  const messages: ModelMessage[] = [
    user(),
    ...toolExchange(1, { outputLength: 1, reasoning: false }),
    ...toolExchange(2, { outputLength: 1, reasoning: false }),
    ...toolExchange(3, { outputLength: 1, reasoning: false }),
    ...toolExchange(4, { outputLength: 1, reasoning: false }),
  ];
  const out = compactModelMessages(messages, {
    budget,
    lastInputTokens: 31_000,
    trigger: 'step',
  });
  assert.equal(out.changed, false);
  assert.equal(out.event, undefined);
  assert.equal(out.messages, messages);
});

test('LoopContextManager：工具摘要 quote、阈值/滞回触发与事件回调', () => {
  const events: CompactionEvent[] = [];
  const manager = new LoopContextManager({
    budget,
    onCompaction: (event) => events.push(event),
  });
  const messages = history(4);
  manager.rememberToolSummary('call-1', '摘要里的 [p/1] 曲1');
  const callPrepare = (inputTokens: number, msgs: ModelMessage[]) =>
    manager.prepareStep({
      messages: msgs,
      steps: [{ usage: { inputTokens } }],
    } as never) as { messages?: ModelMessage[] } | undefined;

  const first = callPrepare(31_000, messages);
  assert.ok(first?.messages, '首次超过阈值应压缩并返回 messages');
  assert.equal(events.length, 1);
  const serialized = JSON.stringify(first?.messages);
  assert.ok(serialized.includes('摘要里的 [p/1] 曲1'));

  // 压缩后下一次观测到 32k：滞回内（< trigger*... post 32000*1.15=36800）不再触发。
  const second = callPrepare(32_000, first?.messages ?? messages);
  assert.equal(second, undefined);
  assert.equal(events.length, 1);

  // 新增一个交换并增长到 37k 后再次越过滞回阈值，触发新一次压缩。
  const grown = [...(first?.messages ?? messages), ...toolExchange(5)];
  const third = callPrepare(37_000, grown);
  assert.ok(third?.messages);
  assert.equal(events.length, 2);
  assert.equal(events.at(-1)?.compressedToolResults, 1);

  // 超过工作预算直接阶段 2。
  const fourth = callPrepare(41_000, messages);
  assert.equal(fourth?.messages !== undefined, true);
  assert.equal(events.at(-1)?.stage, 'drop-exchanges');
});

test('LoopContextManager：compactBeforeTurn / compactForSummary 使用上一轮或 summary 观测 usage', () => {
  const events: CompactionEvent[] = [];
  const manager = new LoopContextManager({
    budget,
    onCompaction: (event) => events.push(event),
  });
  const messages = history(4);
  const noUsage = manager.compactBeforeTurn(messages, null);
  assert.equal(noUsage.changed, false);
  const pre = manager.compactBeforeTurn(messages, 41_000);
  assert.equal(pre.changed, true);
  assert.equal(events.at(-1)?.trigger, 'pre-turn');
  const summary = manager.compactForSummary(messages, 31_000);
  assert.equal(summary.changed, true);
  assert.equal(events.at(-1)?.trigger, 'summary');
});
