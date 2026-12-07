import { test } from 'node:test';
import assert from 'node:assert/strict';
import { convertToModelMessages, type UIMessage } from 'ai';
import { buildContext, pruneModelMessages, stripStaleImages } from './builder.js';

function user(id: string, text: string): UIMessage {
  return { id, role: 'user', parts: [{ type: 'text', text }] };
}

function assistant(id: string, parts: UIMessage['parts']): UIMessage {
  return { id, role: 'assistant', parts };
}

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

test('buildContext：真实 input 在 75%-100% 时折叠旧工具结果与旧文本', () => {
  const messages = [
    user('u1', '找歌'),
    assistant('a1', [
      { type: 'text', text: 'x'.repeat(1_000) },
      {
        type: 'tool-search_music',
        toolCallId: 'c1',
        state: 'output-available',
        input: { query: 'x' },
        output: { items: [{ title: 'huge' }] },
      },
    ]),
    user('u2', '再来一次'),
    assistant('a2', [{ type: 'text', text: '新回答' }]),
  ];
  const out = buildContext(messages, { inputBudgetTokens: 10_000, lastInputTokens: 8_500 });
  assert.equal(out.compacted, true);
  assert.equal(out.basis, 'actual-usage');
  assert.equal(out.droppedMessages, 0);
  const firstAssistant = out.messages.find((m) => m.id === 'a1')!;
  assert.ok(firstAssistant.parts.some((part) => part.type === 'text' && part.text.includes('结果已省略')));
  assert.ok(!firstAssistant.parts.some((part) => part.type.startsWith('tool-')));
  assert.ok(out.messages.some((m) => m.id === 'a2'));
});

test('buildContext：真实 input 超过 100% 时丢弃最旧轮次，用户约束进入摘要', () => {
  const messages: UIMessage[] = [];
  for (let i = 0; i < 20; i += 1) {
    messages.push(user(`u${i}`, `只要女声版 ${i}`));
    messages.push(assistant(`a${i}`, [{ type: 'text', text: `回答 ${i}` }]));
  }
  const out = buildContext(messages, { inputBudgetTokens: 10_000, lastInputTokens: 12_000 });
  assert.equal(out.compacted, true);
  assert.equal(out.basis, 'actual-usage');
  assert.ok(out.droppedMessages > 0);
  const summary = out.messages.find((m) => m.id === 'context-summary');
  assert.ok(summary, '应生成抽取式摘要');
  assert.match((summary!.parts[0] as { text: string }).text, /只要女声版/);
  assert.equal(out.messages.at(-1)!.id, 'a19');
});

test('buildContext：没有 usage 但消息数超兜底阈值时压缩', () => {
  const messages: UIMessage[] = [];
  for (let i = 0; i < 80; i += 1) messages.push(user(`u${i}`, `请求 ${i}`));
  const out = buildContext(messages, { lastInputTokens: null, maxMessagesWithoutUsage: 60 });
  assert.equal(out.compacted, true);
  assert.equal(out.basis, 'message-count');
  assert.equal(out.messages.at(-1)!.id, 'u79');
});

test('buildContext：最后一条 assistant（审批续跑）不被压缩', () => {
  const approval: UIMessage = {
    id: 'a-approval',
    role: 'assistant',
    parts: [
      {
        type: 'tool-create_playlist',
        toolCallId: 'c1',
        state: 'approval-responded',
        input: { name: 'x', items: [] },
        approval: { id: 'approval-1', approved: true },
      },
    ],
  };
  const messages: UIMessage[] = [
    user('u1', 'x'.repeat(2_000)),
    assistant('a1', [{ type: 'text', text: 'x'.repeat(2_000) }]),
    approval,
  ];
  const out = buildContext(messages, { inputBudgetTokens: 1_000, lastInputTokens: 2_000 });
  const last = out.messages.at(-1)!;
  assert.equal(last.id, 'a-approval');
  assert.deepEqual(last.parts, approval.parts);
});

test('stripStaleImages：只保留最近两条 user 图片，旧图替换为占位文本', () => {
  const image = (id: string): UIMessage => ({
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
  // 没有旧图时返回原数组，避免不必要的引用变化。
  const single = [image('u1')];
  assert.equal(stripStaleImages(single), single);
});

test('convertToModelMessages：中止后悬挂的工具调用被忽略，后续消息仍可转换', async () => {
  const messages: UIMessage[] = [
    user('u1', '找歌'),
    assistant('a1', [
      {
        type: 'tool-search_music',
        toolCallId: 'c1',
        state: 'input-available',
        input: { query: 'x' },
      } as UIMessage['parts'][number],
    ]),
    user('u2', '算了，换一首'),
  ];
  const converted = await convertToModelMessages(messages, {
    ignoreIncompleteToolCalls: true,
  });
  const serialized = JSON.stringify(converted);
  assert.ok(!serialized.includes('search_music'));
  assert.ok(serialized.includes('算了，换一首'));
});

test('pruneModelMessages：移除旧 reasoning 与旧工具结果', () => {
  const pruned = pruneModelMessages([
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'old reasoning' },
        { type: 'tool-call', toolCallId: 'c1', toolName: 'search', input: {} },
      ],
    },
    {
      role: 'tool',
      content: [
        { type: 'tool-result', toolCallId: 'c1', toolName: 'search', output: { type: 'text', value: 'old' } },
      ],
    },
    { role: 'user', content: [{ type: 'text', text: 'new question' }] },
    {
      role: 'assistant',
      content: [
        { type: 'reasoning', text: 'new reasoning' },
        { type: 'text', text: 'answer' },
      ],
    },
  ]);
  const serialized = JSON.stringify(pruned);
  assert.ok(!serialized.includes('old reasoning'));
  assert.ok(!serialized.includes('old'));
  assert.ok(serialized.includes('new reasoning'));
});
