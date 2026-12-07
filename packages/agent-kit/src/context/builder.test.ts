import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildContext, sanitizeIncompleteToolCalls, stripStaleImages } from './builder.js';
import { resolveContextBudget } from './budget.js';

interface Msg {
  id: string;
  role: string;
  parts: Array<Record<string, unknown> & { type: string }>;
}

function user(id: string, text: string): Msg {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}

function assistant(id: string, parts: Msg['parts']): Msg {
  return { id, role: 'assistant', parts };
}

test('resolveContextBudget：优先级 budget > window > provider > fallback', () => {
  assert.equal(resolveContextBudget({ configuredBudget: 9_000, configuredWindow: 100_000 }).source, 'setting-budget');
  assert.equal(resolveContextBudget({ configuredWindow: 10_000 }).budget, 7_500);
  assert.equal(resolveContextBudget({ providerWindow: 100_000 }).budget, 75_000);
  assert.equal(resolveContextBudget({}).budget, 24_000);
});

test('buildContext：没有 usage 且消息不多时原样返回', () => {
  const messages = [user('u1', 'hi'), assistant('a1', [{ type: 'text', text: 'hello' }])];
  const out = buildContext(messages, { lastInputTokens: null });
  assert.equal(out.compacted, false);
  assert.equal(out.basis, 'none');
  assert.equal(out.messages, messages);
});

test('buildContext：上一轮真实 input 未超过 75% 预算时不压缩', () => {
  const messages = [user('u1', 'hi'), assistant('a1', [{ type: 'text', text: 'hello' }])];
  const out = buildContext(messages, { inputBudgetTokens: 10_000, lastInputTokens: 7_500 });
  assert.equal(out.compacted, false);
  assert.equal(out.basis, 'none');
});

test('buildContext：真实 input 在 75%-100% 时折叠旧工具结果（使用 summarize）', () => {
  const messages = [
    user('u1', '找歌'),
    assistant('a1', [
      { type: 'text', text: 'x'.repeat(1_000) },
      {
        type: 'tool-search_music',
        toolName: 'search_music',
        toolCallId: 'c1',
        state: 'output-available',
        input: { query: 'x' },
        output: { items: [{ title: 'huge' }] },
      },
    ]),
    user('u2', '再来一次'),
    assistant('a2', [{ type: 'text', text: '新回答' }]),
  ];
  const out = buildContext(messages, {
    inputBudgetTokens: 10_000,
    lastInputTokens: 8_500,
    toolSummarizers: { search_music: (output) => `找到 ${(output as {items:unknown[]}).items.length} 条` },
  });
  assert.equal(out.compacted, true);
  assert.equal(out.basis, 'actual-usage');
  const firstAssistant = out.messages.find((m) => m.id === 'a1')!;
  assert.ok(
    firstAssistant.parts.some(
      (part) => part.type === 'text' && String(part.text).includes('找到 1 条'),
    ),
  );
});

test('buildContext：真实 input 超过 100% 时丢弃最旧轮次，用户约束进入摘要', () => {
  const messages: Msg[] = [];
  for (let i = 0; i < 20; i += 1) {
    messages.push(user(`u${i}`, `只要女声版 ${i}`));
    messages.push(assistant(`a${i}`, [{ type: 'text', text: `回答 ${i}` }]));
  }
  const out = buildContext(messages, { inputBudgetTokens: 10_000, lastInputTokens: 12_000 });
  assert.equal(out.compacted, true);
  assert.ok(out.droppedMessages > 0);
  const summary = out.messages.find((m) => m.id === 'context-summary');
  assert.ok(summary, '应生成抽取式摘要');
  assert.match(String(summary!.parts[0]!.text), /只要女声版/);
});

test('buildContext：没有 usage 但消息数超兜底阈值时压缩', () => {
  const messages: Msg[] = [];
  for (let i = 0; i < 80; i += 1) messages.push(user(`u${i}`, `请求 ${i}`));
  const out = buildContext(messages, { lastInputTokens: null, maxMessagesWithoutUsage: 60 });
  assert.equal(out.compacted, true);
  assert.equal(out.basis, 'message-count');
  assert.equal(out.messages.at(-1)!.id, 'u79');
});

test('sanitizeIncompleteToolCalls：丢弃 input-available/streaming，保留 approval-requested', () => {
  const messages = [
    user('u1', 'hi'),
    assistant('a1', [
      { type: 'tool-x', toolCallId: 'c1', state: 'input-available', input: {} },
      { type: 'tool-y', toolCallId: 'c2', state: 'approval-requested', input: {}, approval: { id: 'a' } },
      { type: 'tool-z', toolCallId: 'c3', state: 'output-available', input: {}, output: {} },
    ]),
  ];
  const out = sanitizeIncompleteToolCalls(messages);
  assert.equal(out[1]!.parts.length, 2);
  assert.ok(!out[1]!.parts.some((part) => part.toolCallId === 'c1'));
  assert.ok(out[1]!.parts.some((part) => part.toolCallId === 'c2'));
});

test('stripStaleImages：只保留最近两条 user 图片，旧图替换为占位文本', () => {
  const image = (id: string): Msg => ({
    id,
    role: 'user',
    parts: [
      { type: 'text', text: '看图' },
      { type: 'file', mediaType: 'image/jpeg', url: 'data:image/jpeg;base64,AAAA' },
    ],
  });
  const messages = [image('u1'), assistant('a1', [{ type: 'text', text: 'ok' }]), image('u2'), image('u3')];
  const out = stripStaleImages(messages);
  assert.equal(out[0]!.parts.filter((part) => part.type === 'file').length, 0);
  assert.ok(out[0]!.parts.some((part) => part.type === 'text' && part.text === '[图片已省略]'));
  assert.equal(out[2]!.parts.filter((part) => part.type === 'file').length, 1);
  assert.equal(out[3]!.parts.filter((part) => part.type === 'file').length, 1);
  const single = [image('u1')];
  assert.equal(stripStaleImages(single), single);
});
