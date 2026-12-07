import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import {
  runMusicPipeline,
  type MusicCandidate,
  type MusicPipelineContext,
  type MusicPipelineHooks,
} from './index.js';
import { HARD_VERSION_FLAGS } from '../song-versions/index.js';

function item(overrides: Partial<MusicItem> & Pick<MusicItem, 'id'>): MusicItem {
  return {
    platform: 'p',
    title: 'Snow halation',
    artist: "μ's",
    ...overrides,
  };
}

function context(overrides: Partial<MusicPipelineContext> = {}): MusicPipelineContext {
  return {
    profile: 'web',
    query: 'Snow halation',
    wanted: new Set(),
    sourcePriority: ['p', 'q'],
    limit: 10,
    includeTail: false,
    maxShare: 0.6,
    hardVersionFlags: HARD_VERSION_FLAGS,
    detectVersions: true,
    ...overrides,
  };
}

function rankByScore(candidates: MusicCandidate[]): MusicCandidate[] {
  return [...candidates].sort((a, b) => b.score - a.score || a.order - b.order);
}

const hooks: MusicPipelineHooks = {
  rank: (candidates) =>
    rankByScore(
      candidates.map((candidate) => ({
        ...candidate,
        score: candidate.item.title === 'Snow halation' ? 100 : 10,
      })),
    ),
};

test('pipeline：听书 + 版本硬过滤，诊断记录丢弃原因', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'ok' }),
      item({ id: 'book', title: '《三体》有声书 全集' }),
      item({ id: 'inst', title: 'Snow halation (Instrumental)' }),
      item({ id: 'clip', title: 'Snow halation 切片' }),
    ],
    context(),
    hooks,
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id), ['ok']);
  assert.equal(result.filteredCount, 3);
  assert.equal(result.versionFilteredCount, 2);
  assert.equal(result.diagnostics.droppedReasons.audiobook, 1);
  assert.equal(result.diagnostics.droppedReasons['version:instrumental'], 1);
  assert.equal(result.diagnostics.droppedReasons['version:clip'], 1);
});

test('pipeline：podcast 上下文保留「第 N 集」，频道名不做器乐信号', async () => {
  const result = await runMusicPipeline(
    [
      item({
        id: 'pod',
        platform: 'pod',
        title: 'Snow halation｜第 12 集：深夜电台',
        artist: 'Piano Radio',
        type: 'podcast',
      }),
    ],
    context({ podcast: true }),
    hooks,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0]?.flags.includes('arrangement'), false);
  assert.equal(result.filteredCount, 0);
});

test('pipeline：alternative profile 只硬过滤 clip/karaoke/tutorial，伴奏留给 rank 降权', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'inst', title: 'Snow halation (Instrumental)' }),
      item({ id: 'clip', title: 'Snow halation 切片' }),
    ],
    context({ profile: 'alternative', hardVersionFlags: ['clip', 'karaoke', 'tutorial'] }),
    hooks,
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id), ['inst']);
  assert.equal(result.versionFilteredCount, 1);
});

test('pipeline：lyrics profile 由 rank hook 做标题命中过滤与 top-3', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'exact' }),
      item({ id: 'other', title: '夜に駆ける' }),
      item({ id: 'contains', title: 'Snow halation 现场' }),
      item({ id: 'fourth', title: 'Snow halation (Live)' }),
    ],
    context({ profile: 'lyrics', hardVersionFlags: [], limit: 3 }),
    {
      rank: (candidates) =>
        candidates
          .map((candidate) => ({
            ...candidate,
            score:
              candidate.item.id === 'exact'
                ? 8
                : candidate.item.id === 'contains'
                  ? 5
                  : candidate.item.id === 'fourth'
                    ? 4
                    : 0,
          }))
          .filter((candidate) => candidate.score > 0)
          .sort((a, b) => b.score - a.score || a.order - b.order),
    },
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id), ['exact', 'contains', 'fourth']);
  assert.equal(result.availableCount, 3);
});

test('pipeline：songVersionJudge/noiseJudge 剔除并记录 timedOut', async () => {
  const result = await runMusicPipeline(
    [item({ id: 'a' }), item({ id: 'b' }), item({ id: 'c' })],
    context(),
    {
      ...hooks,
      songVersionJudge: async (candidates) => ({
        kept: candidates.filter((candidate) => candidate.item.id !== 'a'),
        dropped: [{ candidate: candidates[0]!, reason: 'song-version-judge' }],
        timedOut: false,
      }),
      noiseJudge: async (candidates) => ({
        kept: candidates.filter((candidate) => candidate.item.id !== 'c'),
        dropped: [{ candidate: candidates[candidates.length - 1]!, reason: 'noise-judge' }],
        timedOut: true,
      }),
    },
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id), ['b']);
  assert.equal(result.filteredCount, 2);
  assert.equal(result.noiseJudgeTimedOut, true);
  assert.equal(result.diagnostics.droppedReasons['song-version-judge'], 1);
  assert.equal(result.diagnostics.droppedReasons['noise-judge'], 1);
});

test('pipeline：latest 严格按发布时间倒序，无日期沉底且不按来源配额截断', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'p-old', platform: 'p', title: '旧歌 P', publishedAt: 1_600_000_000 }),
      item({ id: 'q-new', platform: 'q', title: '新歌 Q', publishedAt: 1_790_000_000 }),
      item({ id: 'p-new', platform: 'p', title: '新歌 P', publishedAt: 1_780_000_000 }),
      item({ id: 'p-unknown', platform: 'p', title: '无日期 P' }),
    ],
    context({ sort: 'latest', limit: 4, maxShare: 0.5 }),
    hooks,
  );
  assert.deepEqual(
    result.items.map((candidate) => candidate.item.id),
    ['q-new', 'p-new', 'p-old', 'p-unknown'],
  );
});

test('pipeline：latest 丢弃没有标题/艺术家匹配信号的“最近发布”条目', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'relevant', title: 'Snow halation', publishedAt: 1_600_000_000 }),
      item({ id: 'unrelated', title: '完全无关的新歌', publishedAt: 1_790_000_000 }),
    ],
    context({ sort: 'latest', limit: 10 }),
    {
      rank: (candidates) =>
        candidates.map((candidate) => ({
          ...candidate,
          score: 10,
          relevant: candidate.item.id === 'relevant',
        })),
    },
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id), ['relevant']);
});

test('pipeline：dedupe 与来源配额在固定阶段生效', async () => {
  const pItems = Array.from({ length: 8 }, (_, index) =>
    item({ id: `p${index}`, platform: 'p', title: `P Song ${index}` }),
  );
  const qItems = Array.from({ length: 8 }, (_, index) =>
    item({ id: `q${index}`, platform: 'q', title: `Q Song ${index}` }),
  );
  const result = await runMusicPipeline([...pItems, ...qItems], context({ limit: 10 }), {
    rank: (candidates) =>
      rankByScore(candidates.map((candidate) => ({ ...candidate, score: 100 - candidate.order }))),
  });
  assert.equal(result.items.length, 10);
  assert.equal(result.head.length, 10);
  const pCount = result.head.filter((candidate) => candidate.item.platform === 'p').length;
  const qCount = result.head.filter((candidate) => candidate.item.platform === 'q').length;
  assert.ok(pCount <= 6, `p 超过 60%: ${pCount}`);
  assert.ok(qCount <= 6, `q 超过 60%: ${qCount}`);
});

test('pipeline：同录音精确去重，重复项不进结果但计入 diagnostics', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'a', title: 'Snow halation' }),
      item({ id: 'b', title: 'Snow halation（Snow Halation）' }),
    ],
    context(),
    hooks,
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.diagnostics.droppedReasons.duplicate, 1);
  assert.equal(result.filteredCount, 0);
});

test('pipeline：裁判/hook 抛错时 fail-open 返回全部候选，不阻断搜索', async () => {
  const result = await runMusicPipeline(
    [
      item({ id: 'a', title: 'Song A' }),
      item({ id: 'b', title: 'Song B' }),
    ],
    context(),
    {
      rank: () => {
        throw new Error('rank boom');
      },
      songVersionJudge: async () => {
        throw new Error('version boom');
      },
      noiseJudge: async () => {
        throw new Error('noise boom');
      },
    },
  );
  assert.deepEqual(result.items.map((candidate) => candidate.item.id).sort(), ['a', 'b']);
  assert.equal(result.filteredCount, 0);
  assert.deepEqual(result.diagnostics.errors, [
    'rank: rank boom',
    'songVersionJudge: version boom',
    'noiseJudge: noise boom',
  ]);
});

test('pipeline：noiseJudge 在 select 前执行，剔除后从后续候选回填 head', async () => {
  const result = await runMusicPipeline(
    Array.from({ length: 10 }, (_, i) => item({ id: `s${i}`, title: `Song ${i}` })),
    context({ limit: 5 }),
    {
      rank: (candidates) => candidates,
      noiseJudge: async (candidates) => ({
        kept: candidates.slice(3),
        dropped: candidates.slice(0, 3).map((candidate) => ({ candidate, reason: 'noise-judge' })),
        timedOut: false,
      }),
    },
  );
  assert.equal(result.head.length, 5);
  assert.deepEqual(result.head.map((candidate) => candidate.item.id), ['s3', 's4', 's5', 's6', 's7']);
});
