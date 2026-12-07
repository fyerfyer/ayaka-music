import { test } from 'node:test';
import assert from 'node:assert/strict';
import { elideOldToolCalls } from './context.js';
import type { UIMessage } from 'ai';

function msg(id: string, role: string, parts: unknown[]): UIMessage {
  return { id, role: role as UIMessage['role'], parts: parts as UIMessage['parts'] };
}

test('elideOldToolCalls：旧 assistant 轮工具部件折叠为占位文本，文本保留', () => {
  const messages: UIMessage[] = [
    msg('u1', 'user', [{ type: 'text', text: '找歌' }]),
    msg('a1', 'assistant', [
      { type: 'text', text: '找到了' },
      { type: 'tool-search_music', toolName: 'search_music', input: {} },
      { type: 'tool-search_music', toolName: 'search_music', output: { items: [1, 2, 3] } },
      { type: 'tool-web_search', toolName: 'web_search', output: {} },
    ]),
    msg('u2', 'user', [{ type: 'text', text: '再来' }]),
    msg('a2', 'assistant', [{ type: 'text', text: '好的' }]),
  ];
  const out = elideOldToolCalls(messages);
  const a1 = out[1]!;
  assert.deepEqual(
    a1.parts.map((p: { type: string }) => p.type),
    ['text', 'text', 'text'],
  );
  assert.equal((a1.parts[1] as { text: string }).text, '（此前调用过工具 search_music，结果已省略）');
  assert.equal((a1.parts[2] as { text: string }).text, '（此前调用过工具 web_search，结果已省略）');
  // 文本保留、最近一轮不动
  assert.equal((a1.parts[0] as { text: string }).text, '找到了');
  assert.equal(out[3], messages[3]);
  // 原数组不被修改
  assert.equal(messages[1]!.parts.length, 4);
});

test('elideOldToolCalls：无 assistant 历史时原样返回', () => {
  const messages = [msg('u1', 'user', [{ type: 'text', text: 'hi' }])];
  assert.deepEqual(elideOldToolCalls(messages), messages);
});
