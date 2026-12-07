import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openStore } from '../store.js';
import { ThreadStore, extractTitle, generateThreadTitle, toMessageRow } from './threads.js';
import type { LlmChat, LlmConfig } from '../llm/gateway.js';
import type { UIMessage } from 'ai';

const MIGRATIONS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../migrations');

function makeStore() {
  const db = openStore(':memory:', MIGRATIONS_DIR);
  return { db, store: new ThreadStore(db) };
}

const config: LlmConfig = { baseUrl: 'https://api.example.com/v1', apiKey: 'k', model: 'm' };

test('extractTitle：取首个 user text part，折叠空白并截断', () => {
  const messages: UIMessage[] = [
    { id: 'a', role: 'assistant', parts: [{ type: 'text', text: '先说话' }] },
    { id: 'u', role: 'user', parts: [{ type: 'text', text: '  帮我找\n LoveLive 的歌  ' }] },
  ];
  assert.equal(extractTitle(messages), '帮我找 LoveLive 的歌');
  assert.equal(extractTitle(messages, 4), '帮我找 ');
});

test('toMessageRow：content 去掉 id，保留 parent/format', () => {
  const message: UIMessage = {
    id: 'a1',
    role: 'assistant',
    parts: [{ type: 'text', text: 'hi' }],
    metadata: { runId: 'r1' },
  };
  const row = toMessageRow(message, 'u1');
  assert.equal(row.id, 'a1');
  assert.equal(row.parentId, 'u1');
  assert.equal(row.format, 'ai-sdk/v6');
  assert.deepEqual(row.content, {
    role: 'assistant',
    parts: [{ type: 'text', text: 'hi' }],
    metadata: { runId: 'r1' },
  });
});

test('ThreadStore：getMessage 可按 thread + id 取单行', () => {
  const { db, store } = makeStore();
  try {
    const t = store.createThread('T');
    store.upsertMessage(t.id, {
      id: 'u1',
      parentId: null,
      format: 'ai-sdk/v6',
      content: { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
    });
    const row = store.getMessage(t.id, 'u1')!;
    assert.equal(row.parent_id, null);
    assert.equal(store.getMessage(t.id, 'missing'), undefined);
    assert.throws(() => store.getMessage('missing-thread', 'u1'), /会话不存在/);
  } finally {
    db.close();
  }
});

test('ThreadStore：线程 CRUD + reuseEmpty 幂等', () => {
  const { db, store } = makeStore();
  try {
    const a = store.createThread('A');
    assert.equal(store.getThread(a.id).title, 'A');
    assert.equal(store.createThread('B', true).id, a.id, '已有空草稿时复用');

    store.renameThread(a.id, 'A2');
    assert.equal(store.getThread(a.id).title, 'A2');
    store.setArchived(a.id, true);
    assert.equal(store.listThreads(false).length, 0);
    assert.equal(store.listThreads(true).length, 1);
    store.deleteThread(a.id);
    assert.throws(() => store.getThread(a.id), /会话不存在/);
  } finally {
    db.close();
  }
});

test('ThreadStore：消息行 upsert/update/delete，按插入序读取', () => {
  const { db, store } = makeStore();
  try {
    const t = store.createThread('T');
    store.upsertMessage(t.id, {
      id: 'u1',
      parentId: null,
      format: 'ai-sdk/v6',
      content: { role: 'user', parts: [{ type: 'text', text: 'hi' }] },
    });
    store.upsertMessage(t.id, {
      id: 'a1',
      parentId: 'u1',
      format: 'ai-sdk/v6',
      content: { role: 'assistant', parts: [{ type: 'text', text: 'hello' }] },
    });
    const rows = store.listMessages(t.id);
    assert.deepEqual(rows.map((r) => r.id), ['u1', 'a1']);
    assert.equal(rows[1]!.parent_id, 'u1');
    assert.deepEqual(JSON.parse(rows[0]!.content), { role: 'user', parts: [{ type: 'text', text: 'hi' }] });

    // update：同一 id 整体覆盖 content，parent_id 同步
    store.upsertMessage(t.id, {
      id: 'a1',
      parentId: 'u1',
      format: 'ai-sdk/v6',
      content: {
        role: 'assistant',
        parts: [
          { type: 'text', text: 'hello' },
          { type: 'tool-search_music', toolCallId: 'c1', state: 'output-available', output: { items: [] } },
        ],
      },
    });
    const updated = store.listMessages(t.id);
    assert.equal(updated.length, 2);
    assert.equal((JSON.parse(updated[1]!.content) as { parts: unknown[] }).parts.length, 2);

    store.deleteMessages(t.id, ['a1']);
    assert.deepEqual(store.listMessages(t.id).map((r) => r.id), ['u1']);
  } finally {
    db.close();
  }
});

test('ThreadStore：ensureFallbackTitle 不覆盖用户已改标题', () => {
  const { db, store } = makeStore();
  try {
    const t = store.createThread('');
    store.ensureFallbackTitle(t.id, 'fallback');
    assert.equal(store.getThread(t.id).title, 'fallback');
    store.renameThread(t.id, '用户标题');
    store.ensureFallbackTitle(t.id, '另一个 fallback');
    assert.equal(store.getThread(t.id).title, '用户标题');
  } finally {
    db.close();
  }
});

test('generateThreadTitle：LLM 概括输出清洗（去空白/截 30 字），异常返回 null', async () => {
  const ok: LlmChat = {
    config: () => config,
    chat: async () => '  秋アニメのOP探し\n',
    complete: async () => {
      throw new Error('unused');
    },
  };
  assert.equal(await generateThreadTitle(ok, '帮我找一下最新季度动漫的OP歌曲好吗？'), '秋アニメのOP探し');

  const empty: LlmChat = { ...ok, chat: async () => '   \n  ' };
  assert.equal(await generateThreadTitle(empty, 'x'), null);

  const failing: LlmChat = { ...ok, chat: async () => { throw new Error('网络错误'); } };
  assert.equal(await generateThreadTitle(failing, 'x'), null);
});
