import { test } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { createTool, toolsetHash, toolSummary } from './tool.js';
import {
  DEFAULT_MAX_OUTPUT_BYTES,
  sliceTextSafe,
  toolModelOutput,
  truncateUtf8,
  wrapUntrustedToolOutput,
} from './output.js';

test('createTool：mutates/approval 由显式元数据推导', () => {
  const read = createTool({
    id: 'read',
    description: 'read',
    inputSchema: z.object({}),
    execute: async () => ({}),
  });
  assert.equal(read.mutates, false);
  assert.equal(read.approval, 'never');

  const write = createTool({
    id: 'write',
    description: 'write',
    inputSchema: z.object({}),
    mutates: true,
    execute: async () => ({}),
  });
  assert.equal(write.mutates, true);
  assert.equal(write.approval, 'always');

  const conditional = createTool({
    id: 'conditional',
    description: 'conditional',
    inputSchema: z.object({ amount: z.number() }),
    approval: (input) => (input as { amount: number }).amount > 100,
    execute: async () => ({}),
  });
  assert.equal(conditional.mutates, true);
  assert.equal(typeof conditional.approval, 'function');
});

test('createTool：非法工具 id 直接报错', () => {
  assert.throws(
    () =>
      createTool({
        id: 'bad id!',
        description: 'x',
        inputSchema: z.object({}),
        execute: async () => ({}),
      }),
    /工具 id 非法/,
  );
});

test('toolSummary：取 description 第一句并截断', () => {
  assert.equal(toolSummary({ description: '跨源检索可播放条目。补充说明。' } as never), '跨源检索可播放条目');
  assert.equal(toolSummary({ description: '没有句号但很长'.repeat(20) } as never).length, 80);
});

test('toolsetHash：包含 toModelOutput / summarize 源码', () => {
  const base = {
    id: 'x',
    description: 'x',
    inputSchema: z.object({}),
    mutates: false,
    approval: 'never' as const,
    execute: async () => ({}),
  };
  const a = toolsetHash([base]);
  const b = toolsetHash([
    {
      ...base,
      toModelOutput: () => ({ type: 'text' as const, value: 'a' }),
    },
  ]);
  const c = toolsetHash([
    {
      ...base,
      summarize: () => 'summary',
    },
  ]);
  const d = toolsetHash([
    {
      ...base,
      cacheIf: (output: unknown) => Boolean(output),
    },
  ]);
  assert.notEqual(a, b);
  assert.notEqual(a, c);
  assert.notEqual(a, d);
});

test('truncateUtf8：按字节截断并保留合法 UTF-8', () => {
  const text = 'ab😀cd';
  const cut = truncateUtf8(text, 6, '…');
  assert.ok(Buffer.byteLength(cut, 'utf8') <= 6);
  assert.ok(!cut.includes('\uFFFD'));
  assert.equal(truncateUtf8('short', 100), 'short');
});

test('sliceTextSafe：按 UTF-16 长度截断且不拆开代理对', () => {
  assert.equal(sliceTextSafe('abcdef', 3), 'abc');
  assert.equal(sliceTextSafe('abcdef', 100), 'abcdef');
  assert.equal(sliceTextSafe('abcdef', 0), '');
  assert.equal(sliceTextSafe('abcdef', -1), '');
  assert.equal(sliceTextSafe('abcdef', Number.NaN), '');
  // 'a😀b'：maxChars=2 落在 high surrogate 上，应回退为 'a'。
  assert.equal(sliceTextSafe('a😀b', 2), 'a');
  assert.equal(sliceTextSafe('a😀b', 3), 'a😀');
  assert.equal(sliceTextSafe('中文测试', 2), '中文');
  const cut = sliceTextSafe('a😀b', 2);
  assert.equal(cut.length, 1);
  assert.ok(!/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut));
});

test('toolModelOutput：默认上限收紧为 64KB，模型侧输出按 maxOutputBytes 截断并带标记', () => {
  assert.equal(DEFAULT_MAX_OUTPUT_BYTES, 64 * 1024);
  const spec = {
    id: 'x',
    maxOutputBytes: 80,
  };
  const out = toolModelOutput(spec, {}, { text: 'x'.repeat(100) });
  assert.match(out.value, /输出已截断/);
  assert.ok(Buffer.byteLength(out.value, 'utf8') <= 80);
});

test('wrapUntrustedToolOutput：显式边界并清洗非法字符', () => {
  assert.equal(
    wrapUntrustedToolOutput('web.search', 'hello'),
    '<tool_output tool="web_search">\nhello\n</tool_output>',
  );
});
