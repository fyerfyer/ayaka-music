import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createTool } from './tool.js';
import { ToolRunner } from './executor.js';

test('ToolRunner：正常执行并做输出 zod 校验', async () => {
  const spec = createTool({
    id: 'echo',
    description: 'echo',
    inputSchema: z.object({ q: z.string() }),
    outputSchema: z.object({ q: z.string() }),
    execute: async (input) => ({ q: input.q }),
  });
  const output = await new ToolRunner().run(spec, { q: 'hi' }, { toolCallId: 'c1' });
  assert.deepEqual(output, { q: 'hi' });
});

test('ToolRunner：超时会 abort 传给 execute 的 signal', async () => {
  let observed: AbortSignal | undefined;
  const spec = createTool({
    id: 'slow',
    description: 'slow',
    inputSchema: z.object({}),
    timeoutMs: 20,
    execute: (_input, options) =>
      new Promise((_resolve, reject) => {
        observed = options.abortSignal;
        options.abortSignal?.addEventListener(
          'abort',
          () => reject(options.abortSignal?.reason),
          { once: true },
        );
      }),
  });
  await assert.rejects(
    new ToolRunner().run(spec, {}, { toolCallId: 'c1' }),
    /执行超时/,
  );
  assert.equal(observed?.aborted, true);
});

test('ToolRunner：外部 AbortSignal 立即取消，并传进 execute', async () => {
  const controller = new AbortController();
  const spec = createTool({
    id: 'wait',
    description: 'wait',
    inputSchema: z.object({}),
    execute: (_input, options) =>
      new Promise((_resolve, reject) => {
        options.abortSignal?.addEventListener('abort', () => reject(new Error('cancelled')), {
          once: true,
        });
      }),
  });
  setTimeout(() => controller.abort(), 10);
  await assert.rejects(
    new ToolRunner().run(spec, {}, { toolCallId: 'c1', abortSignal: controller.signal }),
    /取消/,
  );
});

test('ToolRunner：TTL 缓存命中，不重复执行', async () => {
  let calls = 0;
  const spec = createTool({
    id: 'cached',
    description: 'cached',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 1_000,
    execute: async () => {
      calls += 1;
      return { value: calls };
    },
  });
  const runner = new ToolRunner();
  assert.deepEqual(await runner.run(spec, { q: 'x' }, { toolCallId: 'c1' }), { value: 1 });
  assert.deepEqual(await runner.run(spec, { q: 'x' }, { toolCallId: 'c2' }), { value: 1 });
  assert.equal(calls, 1);
});

test('ToolRunner：TTL 缓存有界（LRU 淘汰，不会无限增长）', async () => {
  let calls = 0;
  const spec = createTool({
    id: 'cached',
    description: 'cached',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 60_000,
    execute: async () => ({ value: ++calls }),
  });
  const runner = new ToolRunner({}, { cacheMaxEntries: 2 });
  await runner.run(spec, { q: 'a' }, { toolCallId: '1' });
  await runner.run(spec, { q: 'b' }, { toolCallId: '2' });
  await runner.run(spec, { q: 'c' }, { toolCallId: '3' });
  await runner.run(spec, { q: 'a' }, { toolCallId: '4' });
  assert.equal(calls, 4);
});

test('ToolRunner：trace 钩子记录成功/失败与耗时', async () => {
  const events: Array<{ ok: boolean; latencyMs: number; toolCallId: string }> = [];
  const runner = new ToolRunner({
    onToolEnd: (_spec, _input, result) => events.push(result),
  });
  const ok = createTool({
    id: 'ok',
    description: 'ok',
    inputSchema: z.object({}),
    execute: async () => ({ ok: true }),
  });
  await runner.run(ok, {}, { toolCallId: 'c1' });
  const bad = createTool({
    id: 'bad',
    description: 'bad',
    inputSchema: z.object({}),
    execute: async () => {
      throw new Error('boom');
    },
  });
  await assert.rejects(runner.run(bad, {}, { toolCallId: 'c2' }), /boom/);
  assert.equal(events.length, 2);
  assert.equal(events[0]!.ok, true);
  assert.equal(events[1]!.ok, false);
  assert.equal(events[1]!.toolCallId, 'c2');
  assert.ok(events[1]!.latencyMs >= 0);
});
