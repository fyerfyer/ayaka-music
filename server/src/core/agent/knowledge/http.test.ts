import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createHttpClient,
  fetchJson,
  fetchText,
  ProviderHttpError,
  type FetchLike,
} from './http.js';

function jsonResponse(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

test('HttpClient：合并默认头/请求头，json 解析，baseUrl 拼接', async () => {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push({ url, init });
    return jsonResponse({ ok: true });
  };
  const client = createHttpClient({
    baseUrl: 'https://example.test/api',
    defaultHeaders: { 'x-default': '1' },
    fetchImpl,
  });
  const data = await client.json<{ ok: boolean }>('/search?q=x', {
    headers: { 'x-request': '2' },
  });
  assert.deepEqual(data, { ok: true });
  assert.equal(calls[0]?.url, 'https://example.test/api/search?q=x');
  const headers = calls[0]?.init?.headers as Record<string, string>;
  assert.equal(headers['x-default'], '1');
  assert.equal(headers['x-request'], '2');
  assert.equal(headers['user-agent'], 'ayaka-music-pipe/0.1 (private local music app)');
  assert.equal(headers.accept, 'application/json');
});

test('HttpClient：POST 对象 body 自动 JSON + content-type', async () => {
  let captured: RequestInit | undefined;
  const client = createHttpClient({
    baseUrl: 'https://example.test',
    fetchImpl: async (_url, init) => {
      captured = init;
      return jsonResponse({ ok: true });
    },
  });
  await client.json('/x', { method: 'POST', body: { a: 1 } });
  assert.equal(captured?.method, 'POST');
  assert.equal(captured?.body, JSON.stringify({ a: 1 }));
  assert.equal((captured?.headers as Record<string, string>)['content-type'], 'application/json');
});

test('HttpClient：429 按 Retry-After 重试，400 不重试', async () => {
  let calls = 0;
  const retryClient = createHttpClient({
    fetchImpl: async () => {
      calls += 1;
      return calls === 1
        ? jsonResponse({ error: 'rate limited' }, 429, { 'retry-after': '0' })
        : jsonResponse({ ok: true });
    },
  });
  assert.deepEqual(await retryClient.json('https://example.test/x'), { ok: true });
  assert.equal(calls, 2);

  calls = 0;
  const badClient = createHttpClient({
    fetchImpl: async () => {
      calls += 1;
      return jsonResponse({ error: 'bad request' }, 400);
    },
  });
  await assert.rejects(
    () => badClient.json('https://example.test/x'),
    (err: unknown) => err instanceof ProviderHttpError && err.status === 400,
  );
  assert.equal(calls, 1);
});

test('HttpClient：超时可中断，错误为 TimeoutError', async () => {
  const client = createHttpClient({
    fetchImpl: (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
      }),
  });
  await assert.rejects(
    () => client.json('https://example.test/slow', { timeoutMs: 10 }),
    (err: unknown) => err instanceof Error && err.name === 'TimeoutError',
  );
});

test('HttpClient：minIntervalMs 串行限流', async () => {
  const stamps: number[] = [];
  const client = createHttpClient({
    minIntervalMs: 30,
    fetchImpl: async () => {
      stamps.push(Date.now());
      return jsonResponse({ ok: true });
    },
  });
  await client.json('https://example.test/a');
  await client.json('https://example.test/b');
  assert.equal(stamps.length, 2);
  assert.ok((stamps[1] ?? 0) - (stamps[0] ?? 0) >= 20, `间隔过短: ${stamps.join(',')}`);
});

test('fetchJson/fetchText 兼容包装仍可用', async () => {
  const fetchImpl: FetchLike = async (url) =>
    url.endsWith('/text')
      ? new Response('<html>ok</html>', { status: 200 })
      : jsonResponse({ ok: true });
  assert.deepEqual(await fetchJson('https://example.test/json', { fetchImpl }), { ok: true });
  assert.equal(await fetchText('https://example.test/text', { fetchImpl }), '<html>ok</html>');
});
