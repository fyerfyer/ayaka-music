import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settleWithin } from './task.js';

test('settleWithin：全部按时完成时返回全部结果', async () => {
  const out = await settleWithin(
    [
      { key: 'a', promise: Promise.resolve(1) },
      { key: 'b', promise: Promise.resolve(2) },
    ],
    100,
  );
  assert.deepEqual([...out.settled.entries()], [
    ['a', 1],
    ['b', 2],
  ]);
  assert.deepEqual(out.pending, []);
  assert.deepEqual([...out.failed.entries()], []);
});

test('settleWithin：慢源超时进入 pending，快源结果保留', async () => {
  let release!: () => void;
  const slow = new Promise<void>((resolve) => {
    release = resolve;
  });
  const out = await settleWithin(
    [
      { key: 'fast', promise: Promise.resolve('ok') },
      {
        key: 'slow',
        promise: slow.then(() => 'late'),
      },
    ],
    20,
  );
  assert.deepEqual([...out.settled.entries()], [['fast', 'ok']]);
  assert.deepEqual(out.pending, ['slow']);
  release();
});

test('settleWithin：超时后晚到的任务不能改写已返回的 settled 快照', async () => {
  let release!: (value: string) => void;
  const slow = new Promise<string>((resolve) => {
    release = resolve;
  });
  const out = await settleWithin(
    [
      { key: 'fast', promise: Promise.resolve('ok') },
      { key: 'late', promise: slow },
    ],
    10,
  );
  assert.deepEqual([...out.settled.entries()], [['fast', 'ok']]);
  assert.deepEqual(out.pending, ['late']);

  release('late-value');
  await new Promise((resolve) => setTimeout(resolve, 5));
  assert.deepEqual([...out.settled.entries()], [['fast', 'ok']], '晚到结果不得写入快照');
  assert.deepEqual(out.pending, ['late'], 'pending 列表保持返回时状态');
});

test('settleWithin：任务失败记录到 failed，与未完成/成功区分', async () => {
  const out = await settleWithin(
    [
      { key: 'boom', promise: Promise.reject(new Error('x')) },
      { key: 'ok', promise: Promise.resolve(1) },
    ],
    50,
  );
  assert.deepEqual(out.pending, []);
  assert.equal(out.settled.get('boom'), undefined);
  assert.equal(out.settled.get('ok'), 1);
  assert.equal(out.failed.get('boom') instanceof Error, true);
  assert.deepEqual([...out.failed.keys()], ['boom']);
});
