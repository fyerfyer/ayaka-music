import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse } from '../../search/types.js';
import { createCollectTracksTool } from './collect-tracks.js';

function item(partial: Partial<MusicItem>): MusicItem {
  return {
    platform: 'netease-music',
    id: '1',
    title: 'Song',
    artist: 'Artist',
    duration: 200,
    ...partial,
  };
}

function response(items: MusicItem[], query = 'x'): SearchAllResponse {
  return {
    query,
    page: 1,
    type: 'music',
    head: items,
    merged: items,
    music: items,
    containers: [],
    sourceCounts: {},
    availableCount: items.length,
    totalCount: items.length,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 1,
    sources: [],
  };
}

test('collect_tracks：跨 query 合并同一 platform:id，保留 provenance', async () => {
  const tool = createCollectTracksTool({
    searchAll: async (query) => response([item({ id: '1', title: 'A' })], query),
  });
  const input = tool.inputSchema.parse({ queries: ['a', 'b'] });
  const output = await tool.execute(input, { toolCallId: 'c1' });
  assert.equal(output.items.length, 1);
  assert.deepEqual([...output.items[0]!.provenance].sort(), ['a', 'b']);
  assert.equal(output.diagnostics.candidateCount, 1);
});

test('collect_tracks：同作品/同录音收敛 + 单艺人配额', async () => {
  const tool = createCollectTracksTool({
    searchAll: async (query) =>
      response(
        query === 'a'
          ? [
              item({ id: '1', title: '長い同じ歌', artist: 'A' }),
              item({ id: '2', title: '長い同じ歌 歌ってみた', artist: 'B' }),
              item({ id: '3', title: '別の歌', artist: 'A' }),
            ]
          : [],
        query,
      ),
  });
  const input = tool.inputSchema.parse({
    queries: ['a'],
    maxPerArtist: 1,
    maxPerWork: 1,
  });
  const output = await tool.execute(input, { toolCallId: 'c2' });
  assert.equal(output.items.length, 1);
  assert.equal(output.items[0]!.id, '1');
  assert.ok(output.diagnostics.workFiltered > 0 || output.diagnostics.artistFiltered > 0);
});

test('collect_tracks：exclude.ids / 硬过滤 / 可播放标记', async () => {
  const tool = createCollectTracksTool({
    searchAll: async () =>
      response([
        item({ id: 'keep', title: 'Keep', playable: false }),
        item({ id: 'drop', title: 'Drop' }),
        item({ id: 'inst', title: 'Song 伴奏', artist: 'C' }),
      ]),
  });
  const input = tool.inputSchema.parse({
    queries: ['a'],
    exclude: { ids: ['netease-music:drop'] },
  });
  const output = await tool.execute(input, { toolCallId: 'c3' });
  assert.deepEqual(output.items.map((entry) => entry.id), ['keep']);
  assert.equal(output.items[0]!.playable, false);
});

test('collect_tracks：seed 默认丢弃完全相同的条目，并标注同作品/相关性', async () => {
  const tool = createCollectTracksTool({
    searchAll: async () =>
      response([
        item({ id: 'seed', title: 'アルビレオ', artist: 'ロクデナシ' }),
        item({ id: 'cover', title: 'アルビレオ 歌ってみた', artist: '獅子神レオナ' }),
        item({ id: 'other', title: '全然違う曲', artist: '別人' }),
      ]),
  });
  const input = tool.inputSchema.parse({
    queries: ['アルビレオ'],
    seed: { platform: 'netease-music', id: 'seed', title: 'アルビレオ', artist: 'ロクデナシ' },
  });
  const output = await tool.execute(input, { toolCallId: 'seed1' });
  assert.deepEqual(output.items.map((entry) => entry.id), ['cover']);
  const cover = output.items.find((entry) => entry.id === 'cover')!;
  assert.equal(cover.sameSeed, true);
  assert.equal(cover.seedTitleMatch, 100);
  assert.ok(output.diagnostics.seedFiltered >= 1);
});

test('collect_tracks：requireSeedMatch 只保留 seed 标题/艺人命中', async () => {
  const tool = createCollectTracksTool({
    searchAll: async () =>
      response([
        item({ id: 'cover', title: 'アルビレオ 歌ってみた', artist: '獅子神レオナ' }),
        item({ id: 'same-artist', title: '別の曲', artist: 'ロクデナシ' }),
        item({ id: 'other', title: '全然違う曲', artist: '別人' }),
      ]),
  });
  const input = tool.inputSchema.parse({
    queries: ['アルビレオ'],
    seed: { title: 'アルビレオ', artist: 'ロクデナシ' },
    requireSeedMatch: true,
  });
  const output = await tool.execute(input, { toolCallId: 'seed2' });
  assert.deepEqual(output.items.map((entry) => entry.id), ['cover', 'same-artist']);
  assert.ok(output.items.every((entry) => entry.seedTitleMatch > 0 || entry.seedArtistMatch > 0));
});

test('collect_tracks：AI Cover 默认保留，filters.aiCover=false 才排除', async () => {
  const items = [
    item({ id: 'ai', title: 'crossing field｜AI Cover', artist: 'uploader' }),
    item({ id: 'human', title: 'crossing field 歌ってみた', artist: 'singer' }),
  ];
  const tool = createCollectTracksTool({ searchAll: async () => response(items) });
  const keep = await tool.execute(tool.inputSchema.parse({ queries: ['crossing field'] }), {
    toolCallId: 'ai1',
  });
  assert.deepEqual(keep.items.map((entry) => entry.id), ['ai', 'human']);
  const drop = await tool.execute(
    tool.inputSchema.parse({ queries: ['crossing field'], filters: { aiCover: false } }),
    { toolCallId: 'ai2' },
  );
  assert.deepEqual(drop.items.map((entry) => entry.id), ['human']);
});

test('collect_tracks：styleTags 标注 styleMatch，不做硬过滤', async () => {
  const tool = createCollectTracksTool({
    searchAll: async () =>
      response([
        item({ id: 'tagged', title: 'アルビレオ covered by X', artist: 'X', extra: { tags: ['synth-pop', 'trance'] } }),
        item({ id: 'plain', title: '別の曲', artist: 'Y' }),
      ]),
  });
  const output = await tool.execute(
    tool.inputSchema.parse({ queries: ['アルビレオ'], styleTags: ['synth-pop', 'trance'] }),
    { toolCallId: 'style1' },
  );
  assert.equal(output.items.find((entry) => entry.id === 'tagged')?.styleMatch, 50);
  assert.equal(output.items.find((entry) => entry.id === 'plain')?.styleMatch, 0);
});

test('collect_tracks：默认不砍常听艺人，只给多样性诊断', async () => {
  const items = [
    item({ id: 'k1', title: '曲A covered by Alpha', artist: 'up1' }),
    item({ id: 'k2', title: '曲B covered by Alpha', artist: 'up2' }),
    item({ id: 'c1', title: '曲C covered by 佳鏡院', artist: 'up3' }),
    item({ id: 'c2', title: '曲D covered by 佳鏡院', artist: 'up4' }),
    item({ id: 'n1', title: '曲E', artist: '新面孔' }),
  ];
  const tool = createCollectTracksTool({ searchAll: async () => response(items) });
  const output = await tool.execute(
    tool.inputSchema.parse({
      queries: ['similar'],
      familiarArtists: ['Alpha', '佳鏡院'],
    }),
    { toolCallId: 'familiar1' },
  );
  assert.equal(output.items.length, 5);
  assert.equal(output.diagnostics.diversity.familiarCount, 4);
  assert.equal(output.diagnostics.diversity.newArtistCount, 1);
  assert.equal(output.diagnostics.diversity.familiarShare, 0.8);
});

test('collect_tracks：用户要换一批时可用可选的常听/种子同源配额', async () => {
  const items = [
    item({ id: 'k1', title: '曲A covered by Alpha', artist: 'up1' }),
    item({ id: 'k2', title: '曲B covered by Alpha', artist: 'up2' }),
    item({ id: 'c1', title: '曲C covered by 佳鏡院', artist: 'up3' }),
    item({ id: 'n1', title: '曲D', artist: '新面孔' }),
    item({ id: 'n2', title: '曲E', artist: '另一个新面孔' }),
  ];
  const tool = createCollectTracksTool({ searchAll: async () => response(items) });
  const output = await tool.execute(
    tool.inputSchema.parse({
      queries: ['similar'],
      familiarArtists: ['Alpha', '佳鏡院'],
      maxFamiliarShare: 0.4,
      maxPerFamiliarArtist: 1,
    }),
    { toolCallId: 'familiar2' },
  );
  assert.ok(output.items.length <= 4);
  assert.equal(output.items.filter((entry) => entry.familiar).length, 2);
  assert.ok(output.diagnostics.familiarFiltered > 0);
});

test('collect_tracks：同作品 VIP 先到、可播版本后到时替换', async () => {
  const vip = item({ id: 'vip', title: 'Snow halation', artist: "μ's", playable: false });
  const playable = item({
    platform: 'bilibili',
    id: 'bv',
    title: 'Snow halation',
    artist: "μ's",
    playable: true,
  });
  const tool = createCollectTracksTool({
    searchAll: async (query) =>
      response(query === 'a' ? [vip, playable] : [vip], query),
  });
  const output = await tool.execute(
    tool.inputSchema.parse({ queries: ['a', 'b'], limit: 5, maxPerWork: 1 }),
    { toolCallId: 'playable1' },
  );
  assert.deepEqual(output.items.map((entry) => entry.id), ['bv']);
  assert.equal(output.diagnostics.playableReplaced, 1);
  assert.equal(output.diagnostics.unplayableCount, 0);
});

test('collect_tracks：requirePlayable 过滤不可播条目', async () => {
  const vip = item({ id: 'vip', title: 'Snow halation', artist: "μ's", playable: false });
  const playable = item({
    platform: 'bilibili',
    id: 'bv',
    title: 'Snow halation',
    artist: "μ's",
    playable: true,
  });
  const tool = createCollectTracksTool({
    searchAll: async (query) => response(query === 'a' ? [vip] : [playable], query),
  });
  const output = await tool.execute(
    tool.inputSchema.parse({ queries: ['a', 'b'], limit: 5, requirePlayable: true }),
    { toolCallId: 'playable2' },
  );
  assert.deepEqual(output.items.map((entry) => entry.id), ['bv']);
  assert.equal(output.diagnostics.playableFiltered, 1);
});

test('collect_tracks：多艺人 seed 的 query 来源也能标记 seedAdjacent', async () => {
  const tool = createCollectTracksTool({
    searchAll: async (query) =>
      query === 'すりぃ 歌ってみた'
        ? response([item({ id: 'same-producer', title: 'ラヴィ / すりぃ covered by 佳鏡院', artist: '佳鏡院' })], query)
        : response([], query),
  });
  const output = await tool.execute(
    tool.inputSchema.parse({
      queries: ['すりぃ 歌ってみた', 'シティポップ 歌ってみた'],
      seed: { title: 'あんずの花', artist: 'すりぃ/ねね' },
    }),
    { toolCallId: 'seedadj1' },
  );
  assert.equal(output.items[0]?.seedAdjacent, true);
});
