import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveMusicItems, enrichSlimItem } from './shared.js';
import { createCreatePlaylistTool } from './create-playlist.js';
import { createEnqueueTool } from './enqueue.js';
import { clearRecentItems, findRecentItem, rememberItems } from './recent-results.js';
import { buildWriteInputRefiners, refineWriteInput } from './write-input.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

const slim = { platform: 'bilibili', id: 'BV1', title: '曲', artist: '唱见' };

test('resolveMusicItems：只接受服务端索引里存在的条目，编造 id 返回错误', () => {
  const ok = resolveMusicItems(
    (p, id) => (id === 'BV1' ? { platform: p, id, title: '曲', artist: '唱见', extra: { bvid: 'BV1' } } : null),
    [slim],
  );
  assert.ok('items' in ok);
  assert.deepEqual(ok.items[0]!.extra, { bvid: 'BV1' });

  const bad = resolveMusicItems(() => null, [
    slim,
    { platform: 'netease-music', id: 'fake', title: 'x', artist: 'y' },
  ]);
  assert.ok('error' in bad);
  assert.deepEqual(bad.missing, ['bilibili:BV1', 'netease-music:fake']);
  assert.match(bad.error, /已拒绝写入/);
});

test('enrichSlimItem：用服务端元数据覆盖标题/艺人，未找到时明确标记', () => {
  const resolved = enrichSlimItem(
    (p, id) => (id === 'BV1' ? { platform: p, id, title: '真实标题', artist: '真实艺人', cover: 'c' } : null),
    slim,
  );
  assert.equal(resolved.title, '真实标题');
  assert.equal(resolved.artist, '真实艺人');
  assert.equal(resolved.cover, 'c');

  const missing = enrichSlimItem(() => null, slim);
  assert.match(missing.title, /服务端未找到/);
  assert.equal(missing.playable, false);
});

test('create_playlist：仅接受服务端索引条目，异常归一为 error', async () => {
  let received: MusicItem[] = [];
  const known = (p: string, id: string): MusicItem | null =>
    id === 'BV1' ? { platform: p, id, title: '曲', artist: '唱见', extra: { bvid: 'BV1' } } : null;
  const tool = createCreatePlaylistTool({
    resolveItem: known,
    createPlaylist: (name, items) => {
      received = items;
      return { playlistId: 7, name, count: items.length };
    },
  });
  const out = (await tool.execute({ name: '新歌单', items: [slim] }, { toolCallId: 'c1' })) as {
    playlistId: number;
    count: number;
  };
  assert.equal(out.playlistId, 7);
  assert.deepEqual(received[0]!.extra, { bvid: 'BV1' }, 'extra 被保留');

  const fabricated = createCreatePlaylistTool({
    resolveItem: () => null,
    createPlaylist: () => {
      throw new Error('不应执行');
    },
  });
  const err = (await fabricated.execute(
    { name: 'x', items: [{ platform: 'netease-music', id: 'fake', title: 'x', artist: 'y' }] },
    { toolCallId: 'c2' },
  )) as { error: string };
  assert.match(err.error, /已拒绝写入/);

  const failing = createCreatePlaylistTool({
    resolveItem: known,
    createPlaylist: () => {
      throw new Error('歌单名已存在');
    },
  });
  const failure = (await failing.execute({ name: 'x', items: [slim] }, { toolCallId: 'c3' })) as {
    error: string;
  };
  assert.equal(failure.error, '歌单名已存在');
});

test('enqueue：append 模式路由正确', async () => {
  const calls: Array<{ items: MusicItem[]; mode: string }> = [];
  const tool = createEnqueueTool({
    resolveItem: (p, id) => ({ platform: p, id, title: '曲', artist: '唱见' }),
    enqueueItems: (items, mode) => {
      calls.push({ items, mode });
      return { count: items.length, mode };
    },
  });
  await tool.execute({ items: [slim] }, { toolCallId: 'c1' });
  assert.equal(calls[0]!.mode, 'append');
});

test('recent-results 与写工具联动：检索记入缓存后能取回完整条目', () => {
  clearRecentItems();
  rememberItems([{ platform: 'bilibili', id: 'BV9', title: '曲', artist: '唱见', extra: { bvid: 'BV9' } }]);
  const items = resolveMusicItems(
    (p, id) => findRecentItem(p, id),
    [{ platform: 'bilibili', id: 'BV9', title: '曲', artist: '唱见' }],
  );
  assert.ok('items' in items);
  assert.deepEqual(items.items[0]!.extra, { bvid: 'BV9' });
  clearRecentItems();
});

test('refineWriteInput：审批前把条目补成服务端已知元数据', () => {
  const refined = refineWriteInput(
    { name: 'x', items: [slim, { platform: 'x', id: 'missing', title: '假标题', artist: '假' }] },
    (p, id) =>
      id === 'BV1' ? { platform: p, id, title: '真实标题', artist: '真实艺人' } : null,
  ) as { items: Array<{ title: string; playable?: boolean }> };
  assert.equal(refined.items[0]!.title, '真实标题');
  assert.match(refined.items[1]!.title, /服务端未找到/);
  assert.equal(refined.items[1]!.playable, false);
});

test('buildWriteInputRefiners：只覆盖 mutating 工具', () => {
  const write = createCreatePlaylistTool({
    resolveItem: () => null,
    createPlaylist: () => ({ playlistId: 1, name: 'x', count: 0 }),
  });
  const refs = buildWriteInputRefiners([write], () => null);
  assert.deepEqual(Object.keys(refs), ['create_playlist']);
});
