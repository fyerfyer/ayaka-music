import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSingleFlight } from './single-flight.js';

test('single-flight：同 key 并发只执行一次，结束后可重新加载', async () => {
  const flight = createSingleFlight<string, number>();
  let calls = 0;
  let release!: (value: number) => void;
  const gate = new Promise<number>((resolve) => {
    release = resolve;
  });
  const load = (): Promise<number> => {
    calls += 1;
    return gate;
  };
  const a = flight.run('k', load);
  const b = flight.run('k', load);
  assert.equal(flight.size, 1);
  release(42);
  assert.deepEqual(await Promise.all([a, b]), [42, 42]);
  assert.equal(calls, 1);
  assert.equal(flight.size, 0);

  const c = await flight.run('k', async () => 7);
  assert.equal(c, 7);
  assert.equal(calls, 1);
});

test('single-flight：失败不会被永久缓存', async () => {
  const flight = createSingleFlight<string, number>();
  await assert.rejects(() => flight.run('k', async () => { throw new Error('boom'); }), /boom/);
  assert.equal(await flight.run('k', async () => 1), 1);
});
