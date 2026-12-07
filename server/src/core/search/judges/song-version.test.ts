import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeSongVersions, SongVersionJudgeCache } from './song-version.js';
import type { JevEvaluator } from '../../llm/jev.js';

function jevWith(probabilities: number[]): JevEvaluator {
  return {
    async evaluate(_state, questions) {
      const answers: Record<string, { type: 'boolean'; probability: number }> = {};
      const keys = Object.keys(questions);
      for (const [local, key] of keys.entries()) {
        answers[key] = { type: 'boolean', probability: probabilities[local] ?? 0 };
      }
      return { answers };
    },
  };
}

const items = [
  { title: 'Snow halation', artist: "μ's" },
  { title: 'Snow halation (Instrumental)', artist: '' },
  { title: 'Snow halation (Live)', artist: 'Liyuu' },
];

test('judgeSongVersions：概率低（判为不是目标演唱版本）才剔除', async () => {
  const result = await judgeSongVersions(items, 'Snow halation', jevWith([0.96, 0.02, 0.85]));
  assert.deepEqual(result.dropped, [1]);
  assert.equal(result.timedOut, false);
});

test('judgeSongVersions：maxItems 只判前 N 条，缓存命中不重复请求', async () => {
  let calls = 0;
  const jev: JevEvaluator = {
    async evaluate(_state, questions) {
      calls += 1;
      const answers: Record<string, { type: 'boolean'; probability: number }> = {};
      for (const key of Object.keys(questions)) answers[key] = { type: 'boolean', probability: 0.9 };
      return { answers };
    },
  };
  const cache = new SongVersionJudgeCache();
  await judgeSongVersions(items, 'Snow halation', jev, { maxItems: 2, cache });
  assert.equal(calls, 1);
  const result = await judgeSongVersions(items, 'Snow halation', jev, { maxItems: 2, cache });
  assert.equal(calls, 1);
  assert.deepEqual(result.dropped, []);
});
