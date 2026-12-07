import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunRegistry } from './registry.js';

function run(threadId: string, runId: string) {
  const controller = new AbortController();
  return { threadId, runId, streamId: `s-${runId}`, controller, startedAt: Date.now() };
}

test('RunRegistry：迟到 abort 带旧 runId 不会误杀新 run', () => {
  const registry = new RunRegistry();
  const first = run('thread-1', 'run-1');
  registry.start(first);
  assert.equal(registry.abort('thread-1', 'run-1'), true);
  assert.equal(first.controller.signal.aborted, true);

  const second = run('thread-1', 'run-2');
  registry.start(second);
  assert.equal(registry.abort('thread-1', 'run-1'), false);
  assert.equal(second.controller.signal.aborted, false);
  assert.equal(registry.abort('thread-1', 'run-2'), true);
  assert.equal(second.controller.signal.aborted, true);
});

test('RunRegistry：finish 只注销匹配的 runId', () => {
  const registry = new RunRegistry();
  registry.start(run('thread-1', 'run-1'));
  registry.start(run('thread-1', 'run-2'));
  assert.equal(registry.finish('thread-1', 'run-1'), false);
  assert.equal(registry.isRunning('thread-1'), true);
  assert.equal(registry.finish('thread-1', 'run-2'), true);
  assert.equal(registry.isRunning('thread-1'), false);
});

test('RunRegistry：abortAndWait 等 onEnd/finish 后才返回', async () => {
  const registry = new RunRegistry();
  const active = registry.start(run('thread-1', 'run-1'));
  let order = '';
  const wait = registry.abortAndWait('thread-1').then((finished) => {
    order += 'finished';
    return finished;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(order, '');
  assert.equal(active.controller.signal.aborted, true);
  registry.finish('thread-1', 'run-1');
  assert.equal(await wait, true);
  assert.equal(order, 'finished');
});

test('RunRegistry：abortAndWait 超时返回 false，不永久卡住新消息', async () => {
  const registry = new RunRegistry();
  registry.start(run('thread-1', 'run-1'));
  assert.equal(await registry.abortAndWait('thread-1', 10), false);
  registry.finish('thread-1', 'run-1');
  assert.equal(await registry.abortAndWait('thread-1', 10), true);
});

test('RunRegistry：abortAllAndWait 中止全部 run 并等待收尾', async () => {
  const registry = new RunRegistry();
  const first = registry.start(run('thread-1', 'run-1'));
  const second = registry.start(run('thread-2', 'run-2'));
  let done = false;
  const waiting = registry.abortAllAndWait(1_000).then((count) => {
    done = true;
    return count;
  });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(first.controller.signal.aborted, true);
  assert.equal(second.controller.signal.aborted, true);
  assert.equal(done, false);
  registry.finish('thread-1', 'run-1');
  registry.finish('thread-2', 'run-2');
  assert.equal(await waiting, 2);
  assert.equal(done, true);
});
