import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createTool } from './tool.js';
import { resolveToolSpecs } from './injection.js';

function spec(id: string) {
  return createTool({
    id,
    description: id,
    inputSchema: z.object({}),
    execute: async () => ({}),
  });
}

test('resolveToolSpecs：provider 工具加命名空间，重复 id 抛错', () => {
  const merged = resolveToolSpecs(
    [spec('builtin')],
    [{ id: 'demo', tools: [spec('hello')] }, spec('extra')],
  );
  assert.deepEqual(merged.map((item) => item.id).sort(), ['builtin', 'demo__hello', 'extra']);

  assert.throws(
    () => resolveToolSpecs([spec('same')], [spec('same')]),
    /工具 id 冲突: same/,
  );
  assert.throws(
    () => resolveToolSpecs([spec('demo__x')], [{ id: 'demo', tools: [spec('x')] }]),
    /工具 id 冲突/,
  );
});

test('resolveToolSpecs：非法 provider id 抛错', () => {
  assert.throws(
    () => resolveToolSpecs([], [{ id: 'bad.id', tools: [] }]),
    /provider id 非法/,
  );
});
