import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchResult } from '../../search/types.js';
import type { LyricsIdentity } from '../match/index.js';
import { CrossSource } from './cross-source.js';

function emptySearch(): SearchResult {
  return {
    query: '',
    page: 1,
    type: 'music',
    head: [],
    merged: [],
    music: [],
    containers: [],
    sourceCounts: {},
    availableCount: 0,
    totalCount: 0,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 0,
    sources: [],
  };
}

const sourceItem: MusicItem = {
  platform: 'bilibili',
  id: 'BV1Aw4m1i7fU',
  title: '【original anime MV】III【hololive/示例艺人＆可波・卡娜埃露】',
  artist: '示例艺人Official',
  duration: 193,
  extra: { tags: ['サンプルアーティスト', 'Kobo Kanaeru'] },
};

const identity: LyricsIdentity = {
  titles: ['III', 'I I I'],
  artists: ['サンプルアーティスト', '示例艺人', 'Kobo Kanaeru'],
  confidence: 'high',
};

const hit: MusicItem = {
  platform: 'netease-music',
  id: '2156449786',
  title: 'I I I',
  artist: 'サンプルアーティスト / Kobo Kanaeru',
  album: 'I I I',
  duration: 184,
  cover: 'https://example.com/cover.jpg',
};

test('CrossSource：用 identity 搜歌并返回可 load 的候选', async () => {
  const queries: string[] = [];
  const source = new CrossSource(
    {
      getLyric: async (item: MusicItem) =>
        item.id === hit.id
          ? { lrc: '[ti:I I I]\n[ar:サンプルアーティスト]\n[00:01.00]はーい 注目' }
          : {},
    },
    {
      search: async (request) => {
        queries.push(request.query);
        return { ...emptySearch(), music: [hit], head: [hit], merged: [hit] };
      },
      lyricsPlatforms: () => ['netease-music'],
    },
    { enabled: () => true },
  );
  const candidates = await source.search(sourceItem, identity);
  assert.equal(candidates.length, 1);
  assert.ok(queries.some((query) => query.includes('サンプルアーティスト') && query.includes('III')));
  assert.equal(candidates[0]!.provider, 'cross-source');
  assert.equal(candidates[0]!.title, 'I I I');
  assert.deepEqual(candidates[0]!.artists, ['サンプルアーティスト', 'Kobo Kanaeru']);
  assert.equal(candidates[0]!.duration, 184);

  const loaded = await candidates[0]!.load!();
  assert.ok(loaded);
  assert.ok(loaded!.lrc!.includes('はーい 注目'));
  assert.deepEqual(loaded!.artists, ['サンプルアーティスト']);
});

test('CrossSource：非泛标题在无正确艺人时仍做 title-only 查询', async () => {
  const queries: string[] = [];
  const source = new CrossSource(
    { getLyric: async () => ({}) },
    {
      search: async (request) => {
        queries.push(request.query);
        return emptySearch();
      },
      lyricsPlatforms: () => ['netease-music'],
    },
    { enabled: () => true },
  );
  await source.search(
    { ...sourceItem, title: '02. Sweet & Sweet CHERRY', artist: '草薙拉格纳' },
    { titles: ['Sweet & Sweet CHERRY'], artists: ['やなぎなぎ'], confidence: 'medium' },
  );
  assert.ok(queries.includes('Sweet & Sweet CHERRY'));
});

test('CrossSource：从「翻自 初音ミク」提示补搜中文译名原曲', async () => {
  const queries: string[] = [];
  const cover: MusicItem = {
    platform: 'netease-music',
    id: '1831645956',
    title: '爱迷挽歌（翻自 初音ミク）',
    artist: 'Cenmo三御',
    duration: 179,
  };
  const original: MusicItem = {
    platform: 'netease-music',
    id: '28152558',
    title: '愛迷エレジー',
    artist: 'DECO*27 / 初音ミク',
    duration: 177,
  };
  const source = new CrossSource(
    { getLyric: async () => ({}) },
    {
      search: async (request) => {
        queries.push(request.query);
        const music = request.query.includes('初音ミク') && !request.query.includes('愛迷挽歌（')
          ? [original]
          : [cover];
        return { ...emptySearch(), music, head: music, merged: music };
      },
      lyricsPlatforms: () => ['netease-music'],
    },
    { enabled: () => true },
  );
  const candidates = await source.search(
    { ...sourceItem, title: '2.【柊南】愛迷挽歌', artist: '玩二次元的' },
    { titles: ['愛迷挽歌'], artists: [], confidence: 'medium' },
  );
  assert.ok(queries.some((query) => query.includes('初音ミク') && query.includes('愛迷挽歌')));
  assert.ok(candidates.some((candidate) => candidate.providerId === 'netease-music:28152558'));
});

test('CrossSource：未启用/无平台/无 identity 返回空数组', async () => {
  const search = {
    search: async () => emptySearch(),
    lyricsPlatforms: () => ['netease-music'],
  };
  const disabled = new CrossSource({ getLyric: async () => ({}) }, search, {
    enabled: () => false,
  });
  assert.deepEqual(await disabled.search(sourceItem, identity), []);

  const noPlatform = new CrossSource({ getLyric: async () => ({}) }, {
    search: async () => emptySearch(),
    lyricsPlatforms: () => [],
  }, { enabled: () => true });
  assert.deepEqual(await noPlatform.search(sourceItem, identity), []);

  const noIdentity = new CrossSource({ getLyric: async () => ({}) }, search, {
    enabled: () => true,
  });
  assert.deepEqual(await noIdentity.search(sourceItem, null), []);
});
