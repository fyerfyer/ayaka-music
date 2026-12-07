import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSearchMusicTool } from './search-music.js';
import { SEARCH_MUSIC_MAX_ITEMS, slimMusicItem } from './shared.js';
import type { SearchAllResponse } from '../../search/types.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

function musicItem(i: number): MusicItem {
  return { platform: 'netease-music', id: String(i), title: `曲${i}`, artist: '歌手' };
}

function searchResponse(items: MusicItem[], errors: Record<string, string> = {}): SearchAllResponse {
  const sources = Object.entries(errors).map(([platform, error]) => ({
    platform,
    status: 'error' as const,
    items: [],
    error,
    ms: 0,
  }));
  return {
    query: 'q', page: 1, type: 'music', head: items, merged: items, music: items,
    containers: [], sourceCounts: {}, availableCount: items.length, totalCount: items.length,
    deadlineExceeded: false, judgeTimedOut: false, songVersionJudgeTimedOut: false,
    filteredCount: 0, versionFilteredCount: 0, searchMs: 0, sources,
  };
}

async function run(deps: Parameters<typeof createSearchMusicTool>[0], input: unknown) {
  const tool = createSearchMusicTool(deps) as unknown as {
    execute: (inputData: unknown) => Promise<unknown>;
  };
  return tool.execute(input);
}

test('search_music：截断到上限并标 truncated；UI 保留封面，模型文本不带大字段', async () => {
  const items = Array.from({ length: SEARCH_MUSIC_MAX_ITEMS + 5 }, (_, i) => ({
    ...musicItem(i),
    cover: 'https://example.com/cover.jpg',
    extra: { bvid: 'BV1xx' },
  }));
  const input = { query: 'x', type: 'music' as const, page: 1 };
  const tool = createSearchMusicTool({ searchAll: async () => searchResponse(items) });
  const out = (await tool.execute(input, { toolCallId: 't1' })) as {
    items: Array<Record<string, unknown>>;
    truncated: boolean;
  };
  assert.equal(out.items.length, SEARCH_MUSIC_MAX_ITEMS);
  assert.equal(out.truncated, true);
  // UI 工具卡直接消费 output，需要 cover/extra 才能显示封面、播放 RSS
  const seen = JSON.parse(JSON.stringify(out.items[0])) as Record<string, unknown>;
  assert.deepEqual(Object.keys(seen).sort(), ['artist', 'cover', 'extra', 'id', 'platform', 'title']);
  // 模型只拿 toModelOutput 的紧凑文本
  const model = tool.toModelOutput?.({ input, output: out as never });
  assert.ok(model?.value.includes('netease-music/0'));
  assert.ok(!model?.value.includes('cover.jpg'));
});

test('search_music：未超上限 truncated=false，分源错误透传', async () => {
  const out = (await run(
    { searchAll: async () => searchResponse([musicItem(1), musicItem(2)], { bilibili: '超时' }) },
    { query: 'x', type: 'music', page: 1 },
  )) as { items: unknown[]; truncated: boolean; sourceErrors: Record<string, string> };
  assert.equal(out.items.length, 2);
  assert.equal(out.truncated, false);
  assert.deepEqual(out.sourceErrors, { bilibili: '超时' });
});

test('search_music：多数不可播放时提示改用 find_playable_alternative', async () => {
  const tool = createSearchMusicTool({
    searchAll: async () =>
      searchResponse([
        { ...musicItem(1), playable: false },
        { ...musicItem(2), playable: false },
        { ...musicItem(3), playable: true },
      ]),
  });
  const input = { query: 'x', type: 'music' as const, page: 1 };
  const output = await tool.execute(input, { toolCallId: 't1' });
  const model = tool.toModelOutput?.({ input, output });
  assert.ok(model?.value.includes('find_playable_alternative'));
});

test('search_music：searchAll 抛错归一为 error 字段（不抛异常）', async () => {
  const out = (await run(
    { searchAll: async () => { throw new Error('ncm-api 不可用'); } },
    { query: 'x', type: 'music', page: 1 },
  )) as { error?: string };
  assert.equal(out.error, 'ncm-api 不可用');
});

test('slimMusicItem：保留推荐所需字段，album/duration/playable 可缺省', () => {
  const slim = slimMusicItem({ platform: 'p', id: '1', title: 't', artist: 'a' });
  assert.deepEqual(JSON.parse(JSON.stringify(slim)), { platform: 'p', id: '1', title: 't', artist: 'a' });
  const full = slimMusicItem({ platform: 'p', id: '1', title: 't', artist: 'a', album: 'alb', duration: 200, playable: false });
  assert.equal(full.album, 'alb');
  assert.equal(full.duration, 200);
  assert.equal(full.playable, false);
});
