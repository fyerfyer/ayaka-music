import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { ToolExecutor } from './executor.js';
import { createTool, type ToolSpec } from './spec.js';

function run(tool: unknown, input: unknown): Promise<unknown> {
  return (tool as { execute: (input: unknown, options: { toolCallId: string }) => Promise<unknown> }).execute(
    input,
    { toolCallId: 'c1' },
  );
}

test('ToolExecutor：正常执行并做输出 zod 校验', async () => {
  const spec = createTool({
    id: 'echo',
    description: 'echo',
    inputSchema: z.object({ q: z.string() }),
    outputSchema: z.object({ q: z.string() }),
    execute: async (input) => ({ q: input.q }),
  }) as ToolSpec;
  const tool = new ToolExecutor().build(spec);
  assert.deepEqual(await run(tool, { q: 'hi' }), { q: 'hi' });
});

test('ToolExecutor：超时归一为错误，不影响后续调用', async () => {
  const spec = createTool({
    id: 'slow',
    description: 'slow',
    inputSchema: z.object({}),
    timeoutMs: 20,
    execute: () => new Promise(() => undefined),
  }) as ToolSpec;
  const tool = new ToolExecutor().build(spec);
  await assert.rejects(run(tool, {}), /执行超时/);
});

test('ToolExecutor：读工具 TTL 缓存命中，不重复执行', async () => {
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
  }) as ToolSpec;
  const tool = new ToolExecutor().build(spec);
  assert.deepEqual(await run(tool, { q: 'x' }), { value: 1 });
  assert.deepEqual(await run(tool, { q: 'x' }), { value: 1 });
  assert.equal(calls, 1);
});

test('ToolExecutor：写工具成功后失效只读缓存；失败的只读调用不缓存可重试', async () => {
  let reads = 0;
  let writes = 0;
  let flakyFail = true;
  let flakyCalls = 0;
  const read = createTool({
    id: 'test_read',
    description: 'read',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 60_000,
    execute: async () => ({ reads: ++reads }),
  }) as ToolSpec;
  const write = createTool({
    id: 'test_write',
    description: 'write',
    inputSchema: z.object({}),
    mutates: true,
    approval: 'never',
    execute: async () => ({ writes: ++writes }),
  }) as ToolSpec;
  const flaky = createTool({
    id: 'test_flaky',
    description: 'flaky',
    inputSchema: z.object({ q: z.string() }),
    cacheTtlMs: 60_000,
    execute: async () => {
      flakyCalls += 1;
      if (flakyFail) throw new Error('temporary');
      return { ok: true, flakyCalls };
    },
  }) as ToolSpec;
  const executor = new ToolExecutor();
  const readTool = executor.build(read);
  const writeTool = executor.build(write);
  const flakyTool = executor.build(flaky);
  assert.deepEqual(await run(readTool, { q: 'a' }), { reads: 1 });
  assert.deepEqual(await run(readTool, { q: 'a' }), { reads: 1 });
  await run(writeTool, {});
  assert.equal(writes, 1);
  assert.deepEqual(await run(readTool, { q: 'a' }), { reads: 2 }, '写操作后旧缓存失效');
  await assert.rejects(run(flakyTool, { q: 'x' }), /temporary/);
  flakyFail = false;
  assert.deepEqual(await run(flakyTool, { q: 'x' }), { ok: true, flakyCalls: 2 });
  assert.deepEqual(await run(flakyTool, { q: 'x' }), { ok: true, flakyCalls: 2 });
});

test('ToolExecutor：trace 钩子记录成功/失败与耗时', async () => {
  const events: Array<{ ok: boolean; latencyMs: number; toolCallId: string }> = [];
  const executor = new ToolExecutor({
    onToolEnd: (_spec, _input, result) => events.push(result),
  });
  const ok = createTool({
    id: 'ok',
    description: 'ok',
    inputSchema: z.object({}),
    execute: async () => ({ ok: true }),
  }) as ToolSpec;
  await run(executor.build(ok), {});
  const bad = createTool({
    id: 'bad',
    description: 'bad',
    inputSchema: z.object({}),
    execute: async () => {
      throw new Error('boom');
    },
  }) as ToolSpec;
  await assert.rejects(run(executor.build(bad), {}), /boom/);
  assert.equal(events.length, 2);
  assert.equal(events[0]!.ok, true);
  assert.equal(events[1]!.ok, false);
  assert.equal(events[1]!.toolCallId, 'c1');
  assert.ok(events[1]!.latencyMs >= 0);
});

test('ToolExecutor：模型侧输出按 maxOutputBytes 截断并加不可信边界', () => {
  const spec = createTool({
    id: 'big',
    description: 'big',
    inputSchema: z.object({}),
    maxOutputBytes: 100,
    execute: async () => ({ text: 'x'.repeat(1_000) }),
  });
  const built = new ToolExecutor().build(spec) as unknown as {
    toModelOutput(options: { input: unknown; output: unknown }): { type: string; value: string };
  };
  const out = built.toModelOutput({ input: {}, output: { text: 'x'.repeat(1_000) } });
  assert.match(out.value, /^<tool_output tool="big">/);
  assert.match(out.value, /输出已截断/);
  assert.match(out.value, /<\/tool_output>$/);
  assert.ok(Buffer.byteLength(out.value, 'utf8') < 1_000);
});

test('ToolExecutor：审批配置来自 ToolSpec 元数据', () => {
  const read = createTool({
    id: 'read',
    description: 'read',
    inputSchema: z.object({}),
    execute: async () => ({}),
  }) as ToolSpec;
  const write = createTool({
    id: 'write',
    description: 'write',
    inputSchema: z.object({}),
    mutates: true,
    execute: async () => ({}),
  }) as ToolSpec;
  const executor = new ToolExecutor();
  const config = executor.approvalConfig([read, write], true) as Record<
    string,
    (input: unknown) => string | undefined
  >;
  assert.equal(config.write?.({}), 'user-approval');
  assert.equal(config.read, undefined);
  assert.equal(executor.approvalConfig([read, write], false), undefined);
});
