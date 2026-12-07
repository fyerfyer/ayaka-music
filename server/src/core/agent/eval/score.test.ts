import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { scoreAlternative, scoreSearch, summarize } from './score.js';

const item = (overrides: Partial<MusicItem> = {}): MusicItem => ({
  platform: 'netease-music',
  id: '1',
  title: 'Song',
  artist: 'Artist',
  ...overrides,
});

test('scoreSearch：标题/艺人命中与可播率', () => {
  const score = scoreSearch([item({ title: 'Snow halation', artist: "μ's" })], {
    titles: ['Snow halation'],
    artists: ["μ's"],
  });
  assert.equal(score.hit, true);
  assert.equal(score.recall, 1);
  assert.equal(score.playableRate, 1);
});

test('scoreAlternative：平台命中', () => {
  assert.equal(
    scoreAlternative([item({ platform: 'bilibili' })], { platforms: ['bilibili'], minCandidates: 1 }),
    true,
  );
  assert.equal(scoreAlternative([], { minCandidates: 1 }), false);
});

test('summarize：跳过/报错的 case 不进比率分母', () => {
  const metrics = summarize([
    { id: 'a', category: 'x', searchHit: true, latencyMs: 1 },
    { id: 'b', category: 'x', searchHit: false, latencyMs: 1 },
    { id: 'c', category: 'x', skipped: true, latencyMs: 0 },
    { id: 'd', category: 'x', error: 'boom', latencyMs: 0 },
  ]);
  assert.equal(metrics.searchHitRate, 0.5);
  assert.equal(metrics.total, 4);
  assert.equal(metrics.skipped, 1);
});
