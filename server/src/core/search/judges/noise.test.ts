import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  JudgeTitleCache,
  chunkIndices,
  judgeNoise,
  judgeNoiseIndices,
  parseAnswers,
} from './noise.js';

test('chunkIndices：按 8 分块，尾块不补空', () => {
  assert.deepEqual(chunkIndices([0, 1, 2, 3, 4, 5, 6, 7, 8]), [[0, 1, 2, 3, 4, 5, 6, 7], [8]]);
  assert.deepEqual(chunkIndices([0, 1], 8), [[0, 1]]);
  assert.deepEqual(chunkIndices([], 8), []);
});

test('parseAnswers：局部下标 + offset 还原全局下标', () => {
  const out = parseAnswers({
    item_1: { type: 'boolean', probability: 0.9 },
    item_3: { type: 'boolean', probability: 0.2 },
    item_x: { type: 'boolean', probability: 0.5 },
    item_2: { type: 'choice', choice: 'song', confidence: 1, probabilities: { song: 1 } },
  }, 8);
  assert.deepEqual(out, [
    { index: 8, p: 0.9 },
    { index: 10, p: 0.2 },
  ]);
});

test('judgeNoiseIndices：按 8 条分块调用，跨块还原全局下标', async () => {
  const calls: number[] = [];
  const jev = {
    async evaluate(_state: string, questions: Record<string, unknown>) {
      calls.push(Object.keys(questions).length);
      const answers: Record<string, { type: 'boolean'; probability: number }> = {};
      for (const key of Object.keys(questions)) {
        answers[key] = { type: 'boolean', probability: key === 'item_1' ? 0.9 : 0.1 };
      }
      return { answers };
    },
  };
  const dropped = await judgeNoiseIndices(
    Array.from({ length: 10 }, (_, i) => `t${i}`),
    'query',
    jev,
  );
  assert.deepEqual(calls.sort(), [2, 8]);
  assert.deepEqual(dropped, [0, 8]);
});

test('judgeNoise：maxItems 只判前 N 条，未判条目不会进 dropped', async () => {
  const asked: number[] = [];
  const jev = {
    async evaluate(_state: string, questions: Record<string, unknown>) {
      asked.push(...Object.keys(questions).map((k) => Number(k.split('_')[1])));
      const answers: Record<string, { type: 'boolean'; probability: number }> = {};
      for (const key of Object.keys(questions)) {
        answers[key] = { type: 'boolean', probability: 0.9 };
      }
      return { answers };
    },
  };
  const out = await judgeNoise(
    Array.from({ length: 20 }, (_, i) => `t${i}`),
    'query',
    jev,
    0.5,
    { maxItems: 16 },
  );
  assert.equal(asked.length, 16);
  assert.deepEqual(out.dropped, Array.from({ length: 16 }, (_, i) => i));
  assert.equal(out.judged, 16);
});

test('judgeNoise：多个块并行发送，而不是串行', async () => {
  let active = 0;
  let peak = 0;
  const jev = {
    async evaluate() {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return {
        answers: Object.fromEntries(
          Array.from({ length: 8 }, (_, i) => [`item_${i + 1}`, { type: 'boolean' as const, probability: 0.1 }]),
        ),
      };
    },
  };
  await judgeNoise(
    Array.from({ length: 16 }, (_, i) => `t${i}`),
    'query',
    jev,
    0.5,
    { maxItems: 16, budgetMs: 500 },
  );
  assert.equal(peak, 2, '16 条应拆成 2 个并行块');
});

test('judgeNoise：预算到点返回已完成块，慢块不阻塞', async () => {
  const jev = {
    async evaluate(_state: string, questions: Record<string, { instructions: string }>) {
      const first = questions['item_1']?.instructions ?? '';
      if (first.includes('条目 1 ')) {
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      const answers: Record<string, { type: 'boolean'; probability: number }> = {};
      for (const key of Object.keys(questions)) {
        answers[key] = { type: 'boolean', probability: 0.9 };
      }
      return { answers };
    },
  };
  const started = Date.now();
  const out = await judgeNoise(
    Array.from({ length: 16 }, (_, i) => `t${i}`),
    'query',
    jev,
    0.5,
    { maxItems: 16, budgetMs: 30 },
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 150, `预算未生效: ${elapsed}ms`);
  assert.equal(out.timedOut, true);
  // 第二个块（item_1..8）立即完成并返回判定；第一个块超时被跳过
  assert.deepEqual(out.dropped, Array.from({ length: 8 }, (_, i) => i + 8));
});

test('JudgeTitleCache：同标题命中缓存，TTL 过期后失效', async () => {
  let now = 1_000;
  const cache = new JudgeTitleCache(100, () => now);
  let calls = 0;
  const jev = {
    async evaluate() {
      calls += 1;
      return { answers: { item_1: { type: 'boolean' as const, probability: 0.9 } } };
    },
  };
  await judgeNoise(['ABC'], 'q', jev, 0.5, { maxItems: 16, cache });
  await judgeNoise(['abc'], 'q', jev, 0.5, { maxItems: 16, cache });
  assert.equal(calls, 1, '归一化后同标题应命中缓存');
  now += 101;
  await judgeNoise(['abc'], 'q', jev, 0.5, { maxItems: 16, cache });
  assert.equal(calls, 2, 'TTL 过期后重新判定');
});
