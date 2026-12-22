import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createKeyedSerializer, mapWithConcurrency } from './batch.js';

test('mapWithConcurrency：空数组直接返回，limit 至少为 1 且不超过任务数', async () => {
  assert.deepEqual(await mapWithConcurrency([], 2, async () => 1), []);
  const order: number[] = [];
  const results = await mapWithConcurrency([1, 2, 3], 0, async (item) => {
    order.push(item);
    return item * 2;
  });
  assert.deepEqual(results, [2, 4, 6]);
  assert.deepEqual(order, [1, 2, 3]);
});

test('mapWithConcurrency：并发不超过 limit，结果保持输入顺序', async () => {
  let active = 0;
  let peak = 0;
  const completed: number[] = [];
  const results = await mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item, index) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((resolve) => setTimeout(resolve, (5 - item) * 3));
    active -= 1;
    completed.push(index);
    return `r${item}`;
  });
  assert.equal(peak, 2);
  assert.deepEqual(results, ['r0', 'r1', 'r2', 'r3', 'r4', 'r5']);
  assert.notDeepEqual(completed, [0, 1, 2, 3, 4, 5], '完成顺序可与输入顺序不同');
});

test('mapWithConcurrency：任务抛错后停止调度未开始任务并向上 reject', async () => {
  const started: number[] = [];
  await assert.rejects(
    mapWithConcurrency([0, 1, 2, 3, 4, 5], 2, async (item) => {
      started.push(item);
      await new Promise((resolve) => setTimeout(resolve, item === 0 ? 20 : 0));
      if (item === 1) throw new Error('boom');
      return item;
    }),
    /boom/,
  );
  // 两个 worker 同时启动 0/1；1 失败时 0 仍在途，此后不再调度 2+。
  assert.deepEqual(started.sort((a, b) => a - b), [0, 1]);
});

test('createKeyedSerializer：同 key 串行、不同 key 并行、失败后释放 key', async () => {
  const serialize = createKeyedSerializer();
  const events: string[] = [];
  let releaseFirst!: () => void;
  const first = serialize('a', async () => {
    events.push('a1-start');
    await new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    events.push('a1-end');
    return 1;
  });
  const second = serialize('a', async () => {
    events.push('a2');
    return 2;
  });
  const other = serialize('b', async () => {
    events.push('b');
    return 'b';
  });
  assert.equal(await other, 'b');
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(events, ['a1-start', 'b']);
  releaseFirst();
  assert.equal(await first, 1);
  assert.equal(await second, 2);
  assert.deepEqual(events, ['a1-start', 'b', 'a1-end', 'a2']);

  await assert.rejects(
    serialize('a', async () => {
      throw new Error('boom');
    }),
    /boom/,
  );
  assert.equal(await serialize('a', async () => 'recovered'), 'recovered');
});
