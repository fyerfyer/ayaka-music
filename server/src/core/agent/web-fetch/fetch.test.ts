import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWebPageFetcher, type WebPageFetcher } from './fetch.js';
import type { ResolvedAddress } from './safety.js';

const publicLookup = async (): Promise<ResolvedAddress[]> => [
  { address: '93.184.216.34', family: 4 },
];

function htmlResponse(
  html: string,
  init: { status?: number; contentType?: string; headers?: Record<string, string> } = {},
): Response {
  return new Response(html, {
    status: init.status ?? 200,
    headers: {
      'content-type': init.contentType ?? 'text/html; charset=utf-8',
      ...init.headers,
    },
  });
}

function fakeFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const requestInit = init ?? {};
    calls.push({ url, init: requestInit });
    return handler(url, requestInit);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

function createFetcher(
  fetchImpl: typeof fetch,
  lookup: (hostname: string) => Promise<ResolvedAddress[]> = publicLookup,
): WebPageFetcher {
  return createWebPageFetcher({ fetchImpl, lookup });
}

test('fetchWebPage：正常 HTML 返回标题/正文/finalUrl，并发送约定请求头', async () => {
  const html = `<!doctype html><html><head><title>示例页面</title></head><body><main>
    <p>这是一段用于测试的正文内容，Readability 可以正常提取它。</p>
    <p>第二段正文，确保内容非空并且标题正确。</p>
  </main></body></html>`;
  const { fetchImpl, calls } = fakeFetch(async () => htmlResponse(html));
  const lookups: string[] = [];
  const fetcher = createWebPageFetcher({
    fetchImpl,
    lookup: async (hostname) => {
      lookups.push(hostname);
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });

  const page = await fetcher('https://example.com/article?id=1');
  assert.equal(page.url, 'https://example.com/article?id=1');
  assert.equal(page.finalUrl, 'https://example.com/article?id=1');
  assert.equal(page.status, 200);
  assert.equal(page.contentType, 'text/html; charset=utf-8');
  assert.equal(page.title, '示例页面');
  assert.match(page.content, /这是一段用于测试的正文内容/);
  assert.equal(page.truncated, false);
  assert.equal(page.totalChars, page.content.length);
  assert.deepEqual(lookups, ['example.com']);

  assert.equal(calls.length, 1);
  const { init } = calls[0]!;
  assert.equal(init.method, 'GET');
  assert.equal(init.redirect, 'manual');
  assert.deepEqual(init.headers, {
    'user-agent': 'ayaka-music-pipe/1.0 (local agent web_fetch)',
    accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5',
    'accept-encoding': 'identity',
  });
  assert.ok(init.signal instanceof AbortSignal);
});

test('fetchWebPage：请求前安全校验，拒绝私有 IP/DNS 且不调用 fetch', async () => {
  let fetchCalls = 0;
  const fetcher = createFetcher(
    (async () => {
      fetchCalls += 1;
      return htmlResponse('<p>不应到达</p>');
    }) as unknown as typeof fetch,
    async () => [{ address: '10.0.0.5', family: 4 }],
  );

  await assert.rejects(fetcher('https://intranet.example/'), /非公网地址/);
  assert.equal(fetchCalls, 0);

  await assert.rejects(fetcher('http://127.0.0.1/admin'), /拒绝访问本机、内网或保留地址/);
  assert.equal(fetchCalls, 0);

  await assert.rejects(fetcher('http://localhost:8741/'), /本机或本地域名/);
  assert.equal(fetchCalls, 0);
});

test('fetchWebPage：手动跟随相对/绝对重定向并逐跳 lookup，最多 5 跳', async () => {
  const responses = new Map<string, () => Response>([
    [
      'https://example.com/start',
      () => new Response(null, { status: 302, headers: { location: '/step2' } }),
    ],
    [
      'https://example.com/step2',
      () =>
        new Response(null, {
          status: 301,
          headers: { location: 'https://other.example/final' },
        }),
    ],
    [
      'https://other.example/final',
      () => htmlResponse('<html><head><title>终点</title></head><body><p>重定向后的正文</p></body></html>'),
    ],
  ]);
  const { fetchImpl, calls } = fakeFetch(async (url) => {
    const factory = responses.get(url);
    if (!factory) throw new Error(`unexpected url: ${url}`);
    return factory();
  });
  const lookups: string[] = [];
  const fetcher = createWebPageFetcher({
    fetchImpl,
    lookup: async (hostname) => {
      lookups.push(hostname);
      return [{ address: '93.184.216.34', family: 4 }];
    },
  });

  const page = await fetcher('https://example.com/start');
  assert.equal(page.url, 'https://example.com/start');
  assert.equal(page.finalUrl, 'https://other.example/final');
  assert.equal(page.title, '终点');
  assert.match(page.content, /重定向后的正文/);
  assert.deepEqual(
    calls.map((call) => call.url),
    ['https://example.com/start', 'https://example.com/step2', 'https://other.example/final'],
  );
  assert.deepEqual(lookups, ['example.com', 'example.com', 'other.example']);
});

test('fetchWebPage：5 次重定向后成功，第 6 次重定向报错；缺少 Location 也报错', async () => {
  const statuses = [301, 302, 303, 307, 308];
  const { fetchImpl, calls } = fakeFetch(async (url) => {
    const match = /\/r(\d+)$/.exec(url);
    const index = Number(match?.[1] ?? 0);
    if (index < statuses.length) {
      return new Response(null, {
        status: statuses[index]!,
        headers: { location: `/r${index + 1}` },
      });
    }
    return htmlResponse('<html><body><p>第五跳后的终点正文</p></body></html>');
  });
  const fetcher = createFetcher(fetchImpl);

  const page = await fetcher('https://example.com/r0');
  assert.equal(page.finalUrl, 'https://example.com/r5');
  assert.match(page.content, /第五跳后的终点正文/);
  assert.equal(calls.length, 6);

  const tooMany = fakeFetch(async (url) => {
    const match = /\/r(\d+)$/.exec(url);
    const index = Number(match?.[1] ?? 0);
    return new Response(null, { status: 302, headers: { location: `/r${index + 1}` } });
  });
  const tooManyFetcher = createFetcher(tooMany.fetchImpl);
  await assert.rejects(tooManyFetcher('https://example.com/r0'), /重定向次数过多/);
  assert.equal(tooMany.calls.length, 6);

  const missingLocation = fakeFetch(async () => new Response(null, { status: 302 }));
  await assert.rejects(
    createFetcher(missingLocation.fetchImpl)('https://example.com/start'),
    /缺少 Location/,
  );
  assert.equal(missingLocation.calls.length, 1);
});

test('fetchWebPage：重定向到私有 IP/私有域名/非法协议一律拒绝', async () => {
  const toPrivateIp = fakeFetch(
    async () =>
      new Response(null, { status: 302, headers: { location: 'http://127.0.0.1/secret' } }),
  );
  const ipFetcher = createFetcher(toPrivateIp.fetchImpl);
  await assert.rejects(ipFetcher('https://example.com/start'), /拒绝访问本机、内网或保留地址/);
  assert.equal(toPrivateIp.calls.length, 1);

  const toPrivateDomain = fakeFetch(
    async () =>
      new Response(null, { status: 302, headers: { location: 'https://internal.example/secret' } }),
  );
  const domainFetcher = createWebPageFetcher({
    fetchImpl: toPrivateDomain.fetchImpl,
    lookup: async (hostname) =>
      hostname === 'internal.example'
        ? [{ address: '192.168.1.10', family: 4 }]
        : [{ address: '93.184.216.34', family: 4 }],
  });
  await assert.rejects(domainFetcher('https://example.com/start'), /非公网地址/);
  assert.equal(toPrivateDomain.calls.length, 1);

  const toFileScheme = fakeFetch(
    async () =>
      new Response(null, { status: 302, headers: { location: 'file:///etc/passwd' } }),
  );
  await assert.rejects(
    createFetcher(toFileScheme.fetchImpl)('https://example.com/start'),
    /不支持的 URL 协议/,
  );
  assert.equal(toFileScheme.calls.length, 1);

  const loop = fakeFetch(async (url) =>
    url.endsWith('/a')
      ? new Response(null, { status: 302, headers: { location: '/b' } })
      : new Response(null, { status: 302, headers: { location: '/a' } }),
  );
  await assert.rejects(createFetcher(loop.fetchImpl)('https://example.com/a'), /重定向次数过多/);
  assert.equal(loop.calls.length, 6);
});

test('fetchWebPage：非 2xx 抛错，错误包含状态码与最多 200 字 body 摘要', async () => {
  const notFound = fakeFetch(
    async () =>
      new Response('页面不存在 Not Found', {
        status: 404,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
  );
  await assert.rejects(createFetcher(notFound.fetchImpl)('https://example.com/missing'), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /HTTP 404/);
    assert.match(err.message, /页面不存在 Not Found/);
    return true;
  });

  const longBody = 'E'.repeat(500) + 'TAIL_SHOULD_BE_CUT';
  const serverError = fakeFetch(
    async () =>
      new Response(longBody, {
        status: 500,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
  );
  await assert.rejects(
    createFetcher(serverError.fetchImpl)('https://example.com/error'),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /HTTP 500/);
      assert.ok(err.message.includes('E'.repeat(200)));
      assert.ok(!err.message.includes('TAIL_SHOULD_BE_CUT'));
      return true;
    },
  );
});

test('fetchWebPage：Content-Type 校验（大小写/charset/xhtml/文本子类型）并拒绝非文本', async () => {
  const { fetchImpl } = fakeFetch(async (url) => {
    if (url.endsWith('/pdf')) {
      return new Response('%PDF-1.7', {
        status: 200,
        headers: { 'content-type': 'application/pdf' },
      });
    }
    if (url.endsWith('/upper')) {
      return htmlResponse(
        '<html><head><title>大写类型</title></head><body><p>大写 HTML 正文</p></body></html>',
        { contentType: 'TEXT/HTML; Charset=UTF-8' },
      );
    }
    if (url.endsWith('/xhtml')) {
      return htmlResponse(
        '<html><head><title>XHTML 页面</title></head><body><p>XHTML 正文内容</p></body></html>',
        { contentType: 'application/xhtml+xml; charset=utf-8' },
      );
    }
    if (url.endsWith('/json')) {
      return new Response('{"name":"ayaka","ok":true}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/md')) {
      return new Response('# 标题\n\n正文内容', {
        status: 200,
        headers: { 'content-type': 'text/markdown' },
      });
    }
    return new Response('a,b\n1,2', {
      status: 200,
      headers: { 'content-type': 'text/csv; charset=utf-8' },
    });
  });
  const fetcher = createFetcher(fetchImpl);

  await assert.rejects(
    fetcher('https://example.com/pdf'),
    /不支持的内容类型: application\/pdf/,
  );

  const upper = await fetcher('https://example.com/upper');
  assert.equal(upper.title, '大写类型');
  assert.match(upper.content, /大写 HTML 正文/);
  assert.equal(upper.contentType, 'TEXT/HTML; Charset=UTF-8');

  const xhtml = await fetcher('https://example.com/xhtml');
  assert.equal(xhtml.title, 'XHTML 页面');
  assert.match(xhtml.content, /XHTML 正文内容/);

  const json = await fetcher('https://example.com/json');
  assert.equal(json.content, '{"name":"ayaka","ok":true}');
  assert.equal(json.title, undefined);

  const markdown = await fetcher('https://example.com/md');
  assert.equal(markdown.content, '# 标题\n\n正文内容');

  const csv = await fetcher('https://example.com/data.csv');
  assert.equal(csv.content, 'a,b\n1,2');
});

test('fetchWebPage：纯文本路径归一化，未知 charset 回退 UTF-8', async () => {
  const { fetchImpl } = fakeFetch(async (url) => {
    if (url.endsWith('/unknown-charset')) {
      return new Response('你好，世界', {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=x-unknown-charset' },
      });
    }
    return new Response('  第一段   文本 \r\n\r\n\r\n第二段  ', {
      status: 200,
      headers: { 'content-type': 'text/plain; charset=utf-8' },
    });
  });
  const fetcher = createFetcher(fetchImpl);

  const plain = await fetcher('https://example.com/plain');
  assert.equal(plain.title, undefined);
  assert.equal(plain.content, '第一段 文本\n\n第二段');
  assert.equal(plain.totalChars, plain.content.length);
  assert.equal(plain.truncated, false);

  const fallback = await fetcher('https://example.com/unknown-charset');
  assert.equal(fallback.content, '你好，世界');
});

test('fetchWebPage：响应体超过 maxBytes 时截断、取消读取流并标记 truncated', async () => {
  let pulls = 0;
  let canceled = false;
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      pulls += 1;
      controller.enqueue(encoder.encode(`chunk-${pulls}-` + 'x'.repeat(20)));
    },
    cancel() {
      canceled = true;
    },
  });
  const { fetchImpl } = fakeFetch(
    async () =>
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
  );
  const fetcher = createFetcher(fetchImpl);

  const page = await fetcher('https://example.com/large', { maxBytes: 50 });
  assert.equal(page.content.length, 50);
  assert.equal(page.totalChars, 50);
  assert.equal(page.truncated, true, 'maxBytes 截断应体现在最终 truncated');
  assert.equal(canceled, true, '超限后应取消流读取');
  assert.ok(pulls < 10, `不应无限读取流，实际 pull 次数=${pulls}`);
});

test('fetchWebPage：响应体恰好等于 maxBytes 不算截断', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode('a'.repeat(50)));
      controller.close();
    },
  });
  const { fetchImpl } = fakeFetch(
    async () =>
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
  );
  const fetcher = createFetcher(fetchImpl);
  const page = await fetcher('https://example.com/exact', { maxBytes: 50 });
  assert.equal(page.content.length, 50);
  assert.equal(page.truncated, false);
});

test('fetchWebPage：识别 HTML <meta charset> / http-equiv 与 BOM（Shift_JIS/GBK/UTF-16LE）', async () => {
  const sjis = Buffer.from(
    'PGh0bWw+PGhlYWQ+PG1ldGEgY2hhcnNldD0iU2hpZnRfSklTIj48dGl0bGU+k/qWe4zqg16DQ4Nng4s8L3RpdGxlPjwvaGVhZD48Ym9keT48cD6DVoN0g2eDV4NYgsyWe5W2g2WDWINngsWCt4FCPC9wPjwvYm9keT48L2h0bWw+',
    'base64',
  );
  const gbk = Buffer.from(
    'PGh0bWw+PGhlYWQ+PG1ldGEgaHR0cC1lcXVpdj0iQ29udGVudC1UeXBlIiBjb250ZW50PSJ0ZXh0L2h0bWw7IGNoYXJzZXQ9Z2JrIj48dGl0bGU+1tDOxLHqzOI8L3RpdGxlPjwvaGVhZD48Ym9keT48cD7V4srHIEdCSyCx4MLrtcTV/c7EsuLK1MTayN2jrMi3saPE3Lm71f3It73iwuuhozwvcD48L2JvZHk+PC9odG1sPg==',
    'base64',
  );
  const bomText = 'BOM 解码文本';
  const utf16le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(bomText, 'utf16le')]);

  const { fetchImpl } = fakeFetch(async (url) => {
    if (url.endsWith('/sjis')) {
      return new Response(sjis, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    if (url.endsWith('/gbk')) {
      return new Response(gbk, { status: 200, headers: { 'content-type': 'text/html' } });
    }
    return new Response(utf16le, { status: 200, headers: { 'content-type': 'text/plain' } });
  });
  const fetcher = createFetcher(fetchImpl);

  const sjisPage = await fetcher('https://example.com/sjis');
  assert.equal(sjisPage.title, '日本語タイトル');
  assert.match(sjisPage.content, /シフトジスの本文テストです/);

  const gbkPage = await fetcher('https://example.com/gbk');
  assert.equal(gbkPage.title, '中文标题');
  assert.match(gbkPage.content, /这是 GBK 编码的正文测试内容/);

  const bomPage = await fetcher('https://example.com/bom');
  assert.match(bomPage.content, /BOM 解码文本/);
});

test('fetchWebPage：响应流 cancel 永不 resolve 时 maxBytes 截断仍立即返回', async () => {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(encoder.encode('x'.repeat(30)));
    },
    cancel() {
      return new Promise<void>(() => {});
    },
  });
  const { fetchImpl } = fakeFetch(
    async () =>
      new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/plain; charset=utf-8' },
      }),
  );
  const fetcher = createFetcher(fetchImpl);
  const startedAt = Date.now();
  const page = await fetcher('https://example.com/never-cancel', {
    maxBytes: 40,
    timeoutMs: 1_000,
  });
  assert.equal(page.content.length, 40);
  assert.equal(page.truncated, true);
  assert.ok(Date.now() - startedAt < 500, '不能等待永不 resolve 的 cancel');
});

test('fetchWebPage：maxChars 与默认值/clamp 生效，HTML 截断标记正确', async () => {
  const longHtml = `<html><head><title>长网页</title></head><body><p>${'字'.repeat(9000)}</p></body></html>`;
  const { fetchImpl } = fakeFetch(async () => htmlResponse(longHtml));
  const fetcher = createFetcher(fetchImpl);

  const truncated = await fetcher('https://example.com/long', { maxChars: 500 });
  assert.equal(truncated.content.length, 500);
  assert.ok(truncated.totalChars >= 9000);
  assert.equal(truncated.truncated, true);
  assert.equal(truncated.title, '长网页');

  const defaultMax = await fetcher('https://example.com/long');
  assert.equal(defaultMax.content.length, 4000);
  assert.equal(defaultMax.truncated, true);
  assert.ok(defaultMax.totalChars >= 9000);
});

test('fetchWebPage：超时错误可读并包含毫秒数（请求挂起与读取挂起）', async () => {
  const neverFetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
  const fetcher = createFetcher(neverFetch);
  const startedAt = Date.now();
  await assert.rejects(
    fetcher('https://example.com/slow', { timeoutMs: 40 }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /超时/);
      assert.match(err.message, /40ms/);
      return true;
    },
  );
  assert.ok(Date.now() - startedAt < 1000, '超时后应快速失败');

  const stalledBodyFetch = (async () =>
    new Response(
      new ReadableStream<Uint8Array>({
        start() {
          // 永不 enqueue，模拟读取响应体阶段挂起。
        },
      }),
      { status: 200, headers: { 'content-type': 'text/plain; charset=utf-8' } },
    )) as unknown as typeof fetch;
  await assert.rejects(
    createFetcher(stalledBodyFetch)('https://example.com/stalled-body', { timeoutMs: 30 }),
    /超时.*30ms/,
  );

  const hangingLookupFetcher = createWebPageFetcher({
    fetchImpl: neverFetch,
    lookup: async () => new Promise<ResolvedAddress[]>(() => {}),
  });
  await assert.rejects(
    hangingLookupFetcher('https://slow-dns.example/', { timeoutMs: 30 }),
    /超时.*30ms/,
  );
});

test('fetchWebPage：外部 AbortSignal 取消透传（进行中与预先取消）', async () => {
  const neverFetch = (async () => new Promise<Response>(() => {})) as unknown as typeof fetch;
  const fetcher = createFetcher(neverFetch);

  const controller = new AbortController();
  const pending = fetcher('https://example.com/slow', {
    timeoutMs: 5000,
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(pending, (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.equal(err.name, 'AbortError');
    assert.ok(!/超时/.test(err.message));
    return true;
  });

  const preAborted = new AbortController();
  preAborted.abort();
  await assert.rejects(
    fetcher('https://example.com/slow', { timeoutMs: 5000, signal: preAborted.signal }),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal(err.name, 'AbortError');
      return true;
    },
  );
});
