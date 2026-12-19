import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebSearchTool } from './web-search.js';
import type { WebSearchProvider } from '../web-search/provider.js';

async function run(deps: Parameters<typeof createWebSearchTool>[0], input: unknown) {
  const tool = createWebSearchTool(deps) as unknown as {
    execute: (inputData: unknown) => Promise<unknown>;
  };
  return tool.execute(input);
}

test('web_search：未配置 provider 返回降级文案，不抛异常', async () => {
  const out = (await run({ webSearch: null }, { query: '最近的新歌' })) as {
    results: unknown[];
    error?: string;
  };
  assert.deepEqual(out.results, []);
  assert.match(out.error ?? '', /未配置 api key/);
});

test('web_search：timeRange=all 合法且不向 provider 传时间窗', async () => {
  const calls: unknown[] = [];
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (_query, _limit, options) => {
      calls.push(options ?? null);
      return [];
    },
  };
  const tool = createWebSearchTool({ webSearch: provider });
  const parsed = tool.inputSchema.safeParse({ query: '时停社', timeRange: 'all' });
  assert.equal(parsed.success, true);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', timeRange: 'invalid' }).success, false);
  if (parsed.success) {
    await tool.execute(parsed.data, { toolCallId: 'web1' });
  }
  assert.deepEqual(calls, [{}]);
});

test('web_search：provider 结果原样回流，抛错归一为 error 字段', async () => {
  const provider: WebSearchProvider = {
    id: 'tavily',
    search: async () => [{ title: 'T', url: 'https://t.example', snippet: 's' }],
  };
  const ok = (await run({ webSearch: provider }, { query: 'q' })) as { results: unknown[]; error?: string };
  assert.equal(ok.results.length, 1);
  assert.equal(ok.error, undefined);

  const bad: WebSearchProvider = {
    id: 'tavily',
    search: async () => { throw new Error('HTTP 401 invalid key'); },
  };
  const err = (await run({ webSearch: bad }, { query: 'q' })) as { error?: string };
  assert.equal(err.error, 'HTTP 401 invalid key');
});
