import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createTool } from './tool.js';
import { ToolResultCache, ToolRunner } from './executor.js';

test('ToolResultCache：泛型读写、TTL 过期、LRU 淘汰与 clear', () => {
  let now = 1_000;
  const cache = new ToolResultCache<number>({ maxEntries: 2, now: () => now });
  cache.set('a', 1, 100);
  cache.set('b', 2, 1_000);
  assert.equal(cache.get('a'), 1);
  cache.set('c', 3, 1_000);
  assert.equal(cache.get('b'), undefined);
  assert.equal(cache.get('a'), 1);
  assert.equal(cache.get('c'), 3);
  now = 1_100;
  assert.equal(cache.get('a'), undefined);
  cache.set('a', 4, 1_000);
  assert.equal(cache.get('a'), 4);
  // 覆盖已有 key 不应额外挤掉其他条目；非正/非有限 TTL 不写入。
  cache.set('a', 5, 1_000);
  assert.equal(cache.get('a'), 5);
  assert.equal(cache.get('c'), 3);
  cache.set('d', 6, 0);
  cache.set('e', 7, Number.NaN);
  assert.equal(cache.get('d'), undefined);
  assert.equal(cache.get('e'), undefined);
  cache.clear();
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c'), undefined);
});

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

test('ToolRunner：规范化入参 key 顺序命中缓存；失败不缓存可重试；共享缓存跨 runner 复用', async () => {
  let calls = 0;
  const spec = createTool({
    id: 'cached-order',
    description: 'cached-order',
    inputSchema: z.object({ a: z.number(), b: z.string() }),
    cacheTtlMs: 60_000,
    execute: async (input) => ({ value: `${input.a}:${input.b}`, calls: ++calls }),
  });
  const cache = new ToolResultCache({ maxEntries: 10 });
  const runner = new ToolRunner({}, { cache });
  assert.deepEqual(await runner.run(spec, { a: 1, b: 'x' }, { toolCallId: '1' }), {
    value: '1:x',
    calls: 1,
  });
  assert.deepEqual(await runner.run(spec, { b: 'x', a: 1 }, { toolCallId: '2' }), {
    value: '1:x',
    calls: 1,
  });
  assert.deepEqual(
    await new ToolRunner({}, { cache }).run(spec, { b: 'x', a: 1 }, { toolCallId: '3' }),
    { value: '1:x', calls: 1 },
  );

  let fail = true;
  let retries = 0;
  const flaky = createTool({
    id: 'flaky',
    description: 'flaky',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 60_000,
    execute: async () => {
      retries += 1;
      if (fail) throw new Error('temporary');
      return { ok: true, retries };
    },
  });
  await assert.rejects(runner.run(flaky, { q: 'same' }, { toolCallId: '4' }), /temporary/);
  fail = false;
  assert.deepEqual(await runner.run(flaky, { q: 'same' }, { toolCallId: '5' }), {
    ok: true,
    retries: 2,
  });
  assert.deepEqual(await runner.run(flaky, { q: 'same' }, { toolCallId: '6' }), {
    ok: true,
    retries: 2,
  });

  // 工具以顶层 error 字段报告失败（而非抛错）时同样不缓存，下一次调用可重试。
  let errorCalls = 0;
  const errored = createTool({
    id: 'errored',
    description: 'errored',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 60_000,
    execute: async () => {
      errorCalls += 1;
      return errorCalls === 1 ? { items: [], error: 'upstream timeout' } : { items: [1] };
    },
  });
  assert.deepEqual(await runner.run(errored, { q: 'x' }, { toolCallId: '7' }), {
    items: [],
    error: 'upstream timeout',
  });
  assert.deepEqual(await runner.run(errored, { q: 'x' }, { toolCallId: '8' }), { items: [1] });

  // 写工具即使配置了 cacheTtlMs 也不会被缓存。
  let writeCalls = 0;
  const writer = createTool({
    id: 'writer',
    description: 'writer',
    inputSchema: z.object({}),
    mutates: true,
    cacheTtlMs: 60_000,
    execute: async () => ({ writeCalls: ++writeCalls }),
  });
  assert.deepEqual(await runner.run(writer, {}, { toolCallId: '9' }), { writeCalls: 1 });
  assert.deepEqual(await runner.run(writer, {}, { toolCallId: '10' }), { writeCalls: 2 });

  // cacheIf=false 不缓存可重试（输出本身没有顶层 error）；true 正常缓存；predicate 抛错按不可缓存处理。
  let partialCalls = 0;
  const partial = createTool({
    id: 'partial',
    description: 'partial',
    inputSchema: z.object({}),
    cacheTtlMs: 60_000,
    cacheIf: (output) => (output as { complete?: boolean }).complete === true,
    execute: async () => {
      partialCalls += 1;
      return partialCalls === 1 ? { partial: true, complete: false } : { complete: true };
    },
  });
  assert.deepEqual(await runner.run(partial, {}, { toolCallId: '11' }), {
    partial: true,
    complete: false,
  });
  assert.deepEqual(await runner.run(partial, {}, { toolCallId: '12' }), { complete: true });
  assert.deepEqual(await runner.run(partial, {}, { toolCallId: '13' }), { complete: true });
  assert.equal(partialCalls, 2);

  let predicateCalls = 0;
  const throwingPredicate = createTool({
    id: 'throwing-predicate',
    description: 'throwing-predicate',
    inputSchema: z.object({}),
    cacheTtlMs: 60_000,
    cacheIf: () => {
      throw new Error('bad predicate');
    },
    execute: async () => ({ predicateCalls: ++predicateCalls }),
  });
  assert.deepEqual(await runner.run(throwingPredicate, {}, { toolCallId: '14' }), {
    predicateCalls: 1,
  });
  assert.deepEqual(await runner.run(throwingPredicate, {}, { toolCallId: '15' }), {
    predicateCalls: 2,
  });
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
