import { test } from 'node:test';
import assert from 'node:assert/strict';
import { InlineTaskQueue } from './inline.js';
import { TaskQueueRegistry } from './registry.js';
import { BullTaskQueue } from './bull.js';
import { createDeadline, raceDeadline } from './deadline.js';
import { TaskCanceledError, TaskQueueTimeoutError } from './types.js';

test('InlineTaskQueue：run 返回结果，并发不超过上限', async () => {
  let active = 0;
  let peak = 0;
  const queue = new InlineTaskQueue<number, number>({
    name: 'test',
    concurrency: 2,
    handler: async (value) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, 10));
      active -= 1;
      return value * 2;
    },
  });
  await queue.start();
  const results = await Promise.all([queue.run(1), queue.run(2), queue.run(3)]);
  assert.deepEqual(results, [2, 4, 6]);
  assert.ok(peak <= 2, `peak=${peak}`);
});

test('InlineTaskQueue：cancel 等待中的任务', async () => {
  const queue = new InlineTaskQueue<number, number>({
    name: 'test',
    concurrency: 1,
    handler: async (value) => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return value;
    },
  });
  await queue.start();
  const first = queue.run(1);
  const second = queue.run(2, { jobId: 'second' });
  await Promise.resolve();
  assert.equal(await queue.cancel('second'), true);
  await assert.rejects(second, TaskCanceledError);
  assert.equal(await first, 1);
});

test('InlineTaskQueue：忽略 signal 的 handler 也会被 timeout 收敛', async () => {
  const queue = new InlineTaskQueue<void, void>({
    name: 'test',
    handler: () => new Promise<void>(() => undefined),
  });
  await queue.start();
  await assert.rejects(
    queue.run(undefined, { timeoutMs: 20 }),
    TaskQueueTimeoutError,
  );
  await queue.close(true);
});

test('TaskQueueRegistry：disabled 时返回内联队列', async () => {
  const registry = new TaskQueueRegistry({
    enabled: false,
    redisUrl: 'redis://127.0.0.1:6379',
    prefix: 'test',
    startTimeoutMs: 100,
  });
  const queue = await registry.open<number, number>({
    name: 'test',
    handler: async (value) => value,
  });
  assert.equal(queue.mode, 'inline');
  assert.equal(await queue.run(1), 1);
  await registry.closeAll();
});

test('InlineTaskQueue：timeout 覆盖排队等待时间，不只是执行开始后', async () => {
  const queue = new InlineTaskQueue<number, number>({
    name: 'test',
    concurrency: 1,
    handler: async (value) => {
      await new Promise((resolve) => setTimeout(resolve, 60));
      return value;
    },
  });
  await queue.start();
  const first = queue.run(1);
  await new Promise((resolve) => setTimeout(resolve, 5));
  const queued = queue.run(2, { timeoutMs: 20 });
  await assert.rejects(queued, TaskQueueTimeoutError);
  assert.equal(await first, 1);
});

test('InlineTaskQueue：timeout/cancel 会 abort 正在执行的 handler signal', async () => {
  let seen: AbortSignal | undefined;
  const queue = new InlineTaskQueue<void, void>({
    name: 'test',
    handler: async (_value, ctx) => {
      seen = ctx.signal;
      await new Promise<void>((resolve) => {
        ctx.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    },
  });
  await queue.start();
  await assert.rejects(queue.run(undefined, { timeoutMs: 20 }), TaskQueueTimeoutError);
  assert.equal(seen?.aborted, true);
});

test('createDeadline：从调用时计时，race 超时后不会留下计时器', async () => {
  const deadline = createDeadline(20, () => new TaskQueueTimeoutError('job', 20));
  const never = new Promise<number>(() => undefined);
  await assert.rejects(Promise.race([never, deadline.promise]), TaskQueueTimeoutError);
  assert.equal(deadline.expired, true);
  deadline.clear();

  const quick = createDeadline(500, () => new TaskQueueTimeoutError('job', 500));
  assert.equal(await raceDeadline(Promise.resolve(7), quick), 7);
});

test('BullTaskQueue.run：queue.add 卡住时也受调用方 deadline 限制', async () => {
  const queue = new BullTaskQueue<number, number>({
    name: 'test',
    redisUrl: 'redis://127.0.0.1:6379',
    prefix: 'test',
    handler: async (value) => value,
  });
  const internals = queue as unknown as {
    started: boolean;
    queue: unknown;
    events: unknown;
  };
  internals.started = true;
  internals.queue = {
    add: () => new Promise(() => undefined),
    getJob: async () => null,
  };
  internals.events = {};
  await assert.rejects(queue.run(1, { timeoutMs: 20 }), TaskQueueTimeoutError);
});

test('BullTaskQueue.run：正常 add 返回结果；超时会 abort 同进程 handler', async () => {
  const queue = new BullTaskQueue<number, number>({
    name: 'test',
    redisUrl: 'redis://127.0.0.1:6379',
    prefix: 'test',
    handler: async (value) => value,
  });
  const internals = queue as unknown as {
    started: boolean;
    queue: unknown;
    events: unknown;
    controllers: Map<string, AbortController>;
  };
  internals.started = true;
  internals.events = {};
  internals.queue = {
    add: async () => ({
      id: 'ok',
      waitUntilFinished: async () => 42,
      remove: async () => undefined,
    }),
    getJob: async () => null,
  };
  assert.equal(await queue.run(1), 42);

  const controller = new AbortController();
  internals.controllers.set('hung', controller);
  internals.queue = {
    add: async () => ({
      id: 'hung',
      waitUntilFinished: () => new Promise(() => undefined),
      remove: async () => undefined,
    }),
    getJob: async () => ({ remove: async () => undefined }),
  };
  await assert.rejects(queue.run(1, { jobId: 'hung', timeoutMs: 20 }), TaskQueueTimeoutError);
  assert.equal(controller.signal.aborted, true);
});
