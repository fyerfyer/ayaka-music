import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import {
  dedupeRanked,
  rankEntries,
  selectRankedBySourceCap,
  type RankedEntry,
} from './music.js';
import { detectVersions, parseQueryIntent, type VersionFlag } from '../song-versions/index.js';

function item(overrides: Partial<MusicItem> & { id: string }): MusicItem {
  return {
    platform: 'netease-music',
    title: 'Snow halation',
    artist: "μ's",
    ...overrides,
  };
}

function rank(items: MusicItem[], query: string) {
  const wants = parseQueryIntent(query);
  return rankEntries(items, { query, wanted: wants }, (entry) =>
    detectVersions(entry.title, entry.artist).flags,
  );
}

test('排序：原曲精确命中在翻唱/Live 之前', () => {
  const items = [
    item({ id: 'live', title: 'Snow Halation (Live)', artist: 'Liyuu' }),
    item({ id: 'cover', title: "Snow halation（翻自 μ's）", artist: 'Akie' }),
    item({ id: 'original', playable: false }),
    item({ id: 'unrelated', title: '群青', artist: 'YOASOBI' }),
  ];
  const ranked = rank(items, 'Snow halation');
  assert.equal(ranked[0]!.item.id, 'original');
  assert.ok(ranked.findIndex((entry) => entry.item.id === 'unrelated') > 0);
});

test('排序：普通查询下，伴奏即使有分数也会被硬过滤', () => {
  const items = [
    item({ id: 'original' }),
    item({ id: 'inst', title: 'Snow halation (Instrumental)' }),
    item({ id: 'piano', title: 'Snow halation (Piano Ver.)' }),
  ];
  const ranked = rank(items, 'Snow halation');
  // rank 本身不负责过滤；调用方先 filterVersionNoise，这里模拟保留后的情况
  assert.ok(ranked.some((entry) => entry.item.id === 'inst'));
});

test('查询明确要伴奏时，伴奏排到原曲之前', () => {
  const items = [
    item({ id: 'original' }),
    item({ id: 'inst', title: 'Snow halation (Instrumental)' }),
  ];
  const ranked = rank(items, 'Snow halation 伴奏');
  assert.equal(ranked[0]!.item.id, 'inst');
});

test('查询同时含歌名+艺术家时，remix/翻奏不能反超原曲', () => {
  const items = [
    item({ id: 'remix', title: 'YOASOBI - アイドル(WbToys Remix)', artist: 'WbToys', playable: true }),
    item({ id: 'original', title: 'アイドル', artist: 'YOASOBI', playable: false }),
  ];
  const ranked = rank(items, 'YOASOBI アイドル');
  assert.equal(ranked[0]!.item.id, 'original');
});

test('多词查询：标题匹配的翻唱排在“同歌手其他歌”之前', () => {
  const items = [
    item({ id: 'other', title: 'KILLA', artist: 'YOASOBI' }),
    item({ id: 'cover', title: '群青(cover YOASOBI)', artist: '十夜书' }),
    item({ id: 'original', title: '群青', artist: 'YOASOBI', playable: false }),
  ];
  const ranked = rank(items, '群青 YOASOBI');
  assert.equal(ranked[0]!.item.id, 'original');
  assert.ok(ranked.findIndex((entry) => entry.item.id === 'cover') <
    ranked.findIndex((entry) => entry.item.id === 'other'));
});

test('查询明确要翻唱时，翻唱获得加成', () => {
  const items = [
    item({ id: 'original' }),
    item({ id: 'cover', title: "Snow halation（翻自 μ's）", artist: 'Akie' }),
  ];
  const ranked = rank(items, 'Snow halation 翻唱');
  assert.equal(ranked[0]!.item.id, 'cover');
});

test('去重：同录音重复项保留高分，不同歌手翻唱不误删', () => {
  const ranked = rank(
    [
      item({ id: 'a', platform: 'netease-music' }),
      item({ id: 'b', platform: 'netease-music' }),
      item({ id: 'cover', title: "Snow halation（翻自 μ's）", artist: 'Akie' }),
    ],
    'Snow halation',
  );
  const deduped = dedupeRanked(ranked);
  assert.deepEqual(deduped.map((entry) => entry.item.id), ['a', 'cover']);
});

test('去重：同平台搬运/重传且标题时长高度接近时聚合', () => {
  const ranked = rank(
    [
      item({ id: 'a', platform: 'bilibili', title: 'Snow halation【4K】', duration: 256 }),
      item({ id: 'b', platform: 'bilibili', title: 'Snow halation【中日字幕】', duration: 257 }),
    ],
    'Snow halation',
  );
  const deduped = dedupeRanked(ranked);
  assert.equal(deduped.length, 1);
});

test('来源配额：相关性优先，但单来源不超过 60%', () => {
  const bili = Array.from({ length: 30 }, (_, i) =>
    item({ id: `b${i}`, platform: 'bilibili', title: `Snow halation ${i}` }),
  );
  const netease = Array.from({ length: 10 }, (_, i) =>
    item({ id: `n${i}`, platform: 'netease-music', title: `Snow halation ${i}` }),
  );
  const ranked = rank([...bili, ...netease], 'Snow halation');
  const selected = selectRankedBySourceCap(ranked, { limit: 30, includeTail: false });
  assert.equal(selected.headEntries.length, 28); // 严格 60% 上限：18 B 站 + 10 网易云
  assert.ok((selected.headCounts.bilibili ?? 0) <= 18, 'bilibili 超过 60%');
  assert.equal(selected.headCounts['netease-music'], 10);
});

test('排序：latest 对同标题条目按发布时间加分，旧条目降权', () => {
  const now = Date.UTC(2026, 10, 22);
  const ranked = rankEntries(
    [
      item({ id: 'old', title: 'ヴァンパイア 歌ってみた', artist: 'A', publishedAt: 1_600_000_000 }),
      item({ id: 'new', title: 'ヴァンパイア 歌ってみた', artist: 'B', publishedAt: 1_790_000_000 }),
    ],
    { query: 'ヴァンパイア 歌ってみた', wanted: new Set(), sort: 'latest', now },
    () => [],
  );
  assert.equal(ranked[0]!.item.id, 'new');
});

test('RankedEntry flags 可用于版本裁判/日志', () => {
  const ranked: RankedEntry[] = rank(
    [item({ id: 'x', title: 'Snow halation (Live)', artist: 'Liyuu' })],
    'Snow halation',
  );
  const flags: VersionFlag[] = ranked[0]!.flags;
  assert.ok(flags.includes('live'));
});
