import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTavilyProvider } from './tavily.js';

function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test('Tavily：响应映射为归一化结果（title/url/snippet 截断/publishedAt）', async () => {
  const { fetchImpl, calls } = fakeFetch(async () =>
    new Response(
      JSON.stringify({
        results: [
          { title: 'A', url: 'https://a.example', content: 'x'.repeat(500), published_date: '2026-11-01' },
          { title: 'B', url: 'https://b.example', content: 'short' },
          { title: 'no-url', content: 'dropped' },
        ],
      }),
      { status: 200 },
    ),
  );
  const provider = createTavilyProvider({ apiKey: 'k', fetchImpl });
  const results = await provider.search('术力口', 8);
  assert.equal(results.length, 2, '无 url 的条目被丢弃');
  assert.deepEqual(results[0], {
    title: 'A',
    url: 'https://a.example',
    snippet: 'x'.repeat(300),
    publishedAt: '2026-11-01',
  });
  assert.equal(results[1]!.publishedAt, undefined);
  const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
  assert.equal(body.api_key, 'k');
  assert.equal(body.query, '术力口');
  assert.equal(body.max_results, 8);

  const controller = new AbortController();
  await provider.search('术力口', 8, { signal: controller.signal });
  assert.equal(calls[1]!.init.signal, controller.signal);
});

test('Tavily：HTTP 错误带状态码与 body 摘要', async () => {
  const { fetchImpl } = fakeFetch(
    async () => new Response(JSON.stringify({ detail: { error: 'Invalid API key' } }), { status: 401 }),
  );
  const provider = createTavilyProvider({ apiKey: 'bad', fetchImpl });
  await assert.rejects(provider.search('q', 5), /Tavily 搜索失败: HTTP 401/);
});
