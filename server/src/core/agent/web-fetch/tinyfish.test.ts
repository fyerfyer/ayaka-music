import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createTinyFishWebFetchProvider,
  TINYFISH_FETCH_ENDPOINT,
} from './tinyfish.js';

function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init: init ?? {} });
    return handler(url, init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

test('TinyFish fetch：POST 请求形状/headers/signal/body 与 results[0] 映射', async () => {
  const text = '# 标题\n\n正文 | 表格';
  const { fetchImpl, calls } = fakeFetch(async () =>
    jsonResponse({
      results: [
        {
          url: 'https://requested.example/page',
          final_url: ' https://final.example/page ',
          title: ' 作品列表 ',
          text,
          language: 'ja',
        },
      ],
    }),
  );
  const provider = createTinyFishWebFetchProvider({ apiKey: 'tinyfish-secret', fetchImpl });
  assert.equal(provider.id, 'tinyfish');

  const controller = new AbortController();
  const page = await provider.fetch('https://requested.example/page', {
    maxChars: 500,
    timeoutMs: 4321,
    signal: controller.signal,
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.url, TINYFISH_FETCH_ENDPOINT);
  assert.equal(calls[0]!.init.method, 'POST');
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers['X-API-Key'], 'tinyfish-secret');
  assert.equal(headers['content-type'], 'application/json');
  assert.equal(headers.accept, 'application/json');
  assert.ok(calls[0]!.init.signal instanceof AbortSignal);
  assert.equal(calls[0]!.init.signal.aborted, false);
  controller.abort();
  assert.equal(calls[0]!.init.signal.aborted, true, '外部 signal 取消会透传到组合 signal');
  assert.deepEqual(JSON.parse(String(calls[0]!.init.body)), {
    urls: ['https://requested.example/page'],
    format: 'markdown',
    per_url_timeout_ms: 4321,
  });

  assert.deepEqual(page, {
    url: 'https://requested.example/page',
    finalUrl: 'https://final.example/page',
    status: 200,
    contentType: 'text/markdown',
    title: '作品列表',
    content: text,
    totalChars: text.length,
    truncated: false,
  });
});

test('TinyFish fetch：默认 per_url_timeout_ms=15000，final_url 缺省回退 url，空文本返回空内容', async () => {
  const { fetchImpl, calls } = fakeFetch(async () =>
    jsonResponse({ results: [{ title: '空页', text: '' }] }),
  );
  const provider = createTinyFishWebFetchProvider({ apiKey: 'k', fetchImpl });
  const page = await provider.fetch('https://example.com/empty');
  const body = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>;
  assert.equal(body.per_url_timeout_ms, 15_000);
  assert.ok(calls[0]!.init.signal instanceof AbortSignal);
  assert.equal(page.finalUrl, 'https://example.com/empty');
  assert.equal(page.title, '空页');
  assert.equal(page.content, '');
  assert.equal(page.totalChars, 0);
  assert.equal(page.truncated, false);
});

test('TinyFish fetch：maxChars 截断并按 surrogate-safe 切片，totalChars 保留全文长度', async () => {
  const text = `${'a'.repeat(9)}😀tail`;
  const { fetchImpl } = fakeFetch(async () =>
    jsonResponse({ results: [{ url: 'https://example.com/x', title: 'T', text }] }),
  );
  const provider = createTinyFishWebFetchProvider({ apiKey: 'k', fetchImpl });
  const page = await provider.fetch('https://example.com/x', { maxChars: 10 });
  assert.equal(page.content, 'a'.repeat(9));
  assert.equal(page.totalChars, text.length);
  assert.equal(page.truncated, true);

  const short = await provider.fetch('https://example.com/x', { maxChars: 100 });
  assert.equal(short.content, 'a'.repeat(9) + '😀tail');
  assert.equal(short.totalChars, text.length);
  assert.equal(short.truncated, false);
});

test('TinyFish fetch：非 2xx 错误含状态码和 ≤200 字脱敏 body，不泄露 API key', async () => {
  const apiKey = 'tinyfish-secret-key';
  const body = `${apiKey} denied ${'x'.repeat(400)}`;
  const { fetchImpl } = fakeFetch(async () => new Response(body, { status: 429 }));
  const provider = createTinyFishWebFetchProvider({ apiKey, fetchImpl });
  await assert.rejects(
    provider.fetch('https://example.com/limited'),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /^TinyFish 抓取失败: HTTP 429 /);
      assert.ok(!err.message.includes(apiKey));
      assert.match(err.message, /\[redacted\]/);
      assert.ok(err.message.length <= 250, `消息不应携带超长 body: ${err.message.length}`);
      return true;
    },
  );
});

test('TinyFish fetch：errors[]/非法 JSON/缺 results 归一可读错误且脱敏', async () => {
  const apiKey = 'secret-key-value';
  const cases: Array<{ handler: () => Response; pattern: RegExp }> = [
    {
      handler: () =>
        jsonResponse({
          errors: [{ url: 'https://example.com/a', error: `blocked ${apiKey}` }],
        }),
      pattern: /^TinyFish 抓取失败: blocked \[redacted\]$/,
    },
    {
      handler: () => new Response(`not-json ${apiKey}`, { status: 200 }),
      pattern: /^TinyFish 抓取响应解析失败: not-json \[redacted\]$/,
    },
    { handler: () => jsonResponse({}), pattern: /响应缺少 results/ },
    { handler: () => jsonResponse({ results: [] }), pattern: /响应缺少 results/ },
    { handler: () => jsonResponse({ results: [null] }), pattern: /响应缺少 results/ },
    { handler: () => new Response('null', { status: 200 }), pattern: /响应缺少 results/ },
  ];
  for (const entry of cases) {
    const { fetchImpl } = fakeFetch(async () => entry.handler());
    const provider = createTinyFishWebFetchProvider({ apiKey, fetchImpl });
    await assert.rejects(provider.fetch('https://example.com/a'), (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, entry.pattern);
      assert.ok(!err.message.includes(apiKey));
      return true;
    });
  }
});

test('TinyFish fetch：abort signal 透传并传播取消错误', async () => {
  const controller = new AbortController();
  controller.abort(new Error('cancelled by caller'));
  const { fetchImpl } = fakeFetch(async (_url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.signal.aborted, true);
    throw controller.signal.reason;
  });
  const provider = createTinyFishWebFetchProvider({ apiKey: 'k', fetchImpl });
  await assert.rejects(
    provider.fetch('https://example.com/slow', { signal: controller.signal }),
    /cancelled by caller/,
  );
});

test('TinyFish fetch：远端请求前静态拒绝本机/内网/凭证/非法 URL，不发出请求', async () => {
  const { fetchImpl, calls } = fakeFetch(async () => {
    throw new Error('不应发出请求');
  });
  const provider = createTinyFishWebFetchProvider({ apiKey: 'k', fetchImpl });
  for (const [url, pattern] of [
    ['http://127.0.0.1/admin', /拒绝访问本机、内网或保留地址/],
    ['http://10.0.0.8/private', /拒绝访问本机、内网或保留地址/],
    ['http://localhost:8741/', /拒绝访问本机或本地域名/],
    ['https://user:pass@example.com/a', /用户名或密码/],
    ['file:///etc/passwd', /不支持的 URL 协议/],
    ['not a url', /无效的 URL/],
  ] as const) {
    await assert.rejects(provider.fetch(url), pattern, url);
  }
  assert.equal(calls.length, 0);
});

test('TinyFish fetch：timeoutMs 由客户端强制生效，挂起的 fetch 可读超时', async () => {
  const { fetchImpl } = fakeFetch(async () => new Promise<Response>(() => {}));
  const provider = createTinyFishWebFetchProvider({ apiKey: 'k', fetchImpl });
  const started = Date.now();
  await assert.rejects(
    provider.fetch('https://example.com/slow', { timeoutMs: 50 }),
    /TinyFish 抓取超时（50ms）/,
  );
  assert.ok(Date.now() - started < 1000, '不应等待默认 15s 超时');
});
