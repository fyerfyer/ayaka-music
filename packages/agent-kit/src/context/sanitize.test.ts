import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeIncompleteToolCalls, stripStaleImages } from './sanitize.js';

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
  assert.ok(out[1]!.parts.some((part) => part.toolCallId === 'c3'));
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
  // 没有旧图时返回原数组，避免不必要的引用变化。
  const single = [image('u1')];
  assert.equal(stripStaleImages(single), single);
});
