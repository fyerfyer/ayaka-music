import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveWebFetchProvider } from './provider.js';
import { UnsafeUrlError, UrlLookupError } from './safety.js';
import type {
  WebPageContent,
  WebPageFetcher,
  WebPageFetcherOptions,
} from './types.js';

function settings(values: Record<string, string>) {
  return (key: string): string | null => values[key] ?? null;
}

const okPage: WebPageContent = {
  url: 'https://example.com/page',
  finalUrl: 'https://example.com/page',
  status: 200,
  contentType: 'text/html; charset=utf-8',
  title: '示例页面',
  content: '网页正文内容',
  totalChars: 6,
  truncated: false,
};

function tinyfishResponse(text: string, title = 'TinyFish 页面'): Response {
  return new Response(
    JSON.stringify({
      results: [
        {
          url: 'https://example.com/page',
          final_url: 'https://example.com/final',
          title,
          text,
        },
      ],
    }),
    { status: 200, headers: { 'content-type': 'application/json' } },
  );
}

test('resolveWebFetchProvider：local/tinyfish/auto 解析与缺 key/未知 provider', () => {
  const localDefault = resolveWebFetchProvider(settings({}));
  assert.equal(localDefault?.id, 'local');
  const localExplicit = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'local', 'agent.webfetch.api_key': 'ignored' }),
  );
  assert.equal(localExplicit?.id, 'local');

  assert.equal(resolveWebFetchProvider(settings({ 'agent.webfetch.provider': 'tinyfish' })), null);
  assert.equal(
    resolveWebFetchProvider(
      settings({ 'agent.webfetch.provider': 'tinyfish', 'agent.webfetch.api_key': 'k' }),
    )?.id,
    'tinyfish',
  );

  const autoNoKey = resolveWebFetchProvider(settings({ 'agent.webfetch.provider': 'auto' }));
  assert.equal(autoNoKey?.id, 'auto');
  const autoWithKey = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'k' }),
  );
  assert.equal(autoWithKey?.id, 'auto');

  assert.throws(
    () => resolveWebFetchProvider(settings({ 'agent.webfetch.provider': 'firecrawl' })),
    /未知 agent\.webfetch\.provider: firecrawl/,
  );
});

test('auto：本地成功直接返回，不调用 TinyFish 远端', async () => {
  let localCalls = 0;
  let remoteCalls = 0;
  const seenOptions: Array<WebPageFetcherOptions | undefined> = [];
  const localFetch: WebPageFetcher = async (_url, options) => {
    localCalls += 1;
    seenOptions.push(options);
    return okPage;
  };
  const tinyfishFetch = (async () => {
    remoteCalls += 1;
    return tinyfishResponse('remote text');
  }) as typeof fetch;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch,
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  );
  assert.equal(provider?.id, 'auto');
  const page = await provider!.fetch('https://example.com/page', { maxChars: 500 });
  assert.deepEqual(page, okPage);
  assert.equal(localCalls, 1);
  assert.equal(remoteCalls, 0);
  assert.equal(seenOptions[0]?.maxChars, 500);
});

test('auto：本地抛错后回退 TinyFish 并沿用同一请求选项', async () => {
  let remoteBody: Record<string, unknown> | null = null;
  const localFetch: WebPageFetcher = async () => {
    throw new Error('HTTP 403 Cloudflare');
  };
  const tinyfishFetch = (async (_input: string | URL | Request, init?: RequestInit) => {
    remoteBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return tinyfishResponse('回退后的正文内容');
  }) as typeof fetch;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch,
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  const page = await provider.fetch('https://example.com/page', { maxChars: 1200, timeoutMs: 9999 });
  assert.equal(page.content, '回退后的正文内容');
  assert.equal(page.finalUrl, 'https://example.com/final');
  assert.equal(page.contentType, 'text/markdown');
  assert.equal(page.status, 200);
  assert.deepEqual(remoteBody, {
    urls: ['https://example.com/page'],
    format: 'markdown',
    per_url_timeout_ms: 9999,
  });
});

test('auto：本地空白正文触发 TinyFish 回退', async () => {
  let remoteCalls = 0;
  const localFetch: WebPageFetcher = async () => ({ ...okPage, content: '  \n\t ', totalChars: 4 });
  const tinyfishFetch = (async () => {
    remoteCalls += 1;
    return tinyfishResponse('远端正文');
  }) as typeof fetch;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    { localFetch, tinyfishFetchImpl: tinyfishFetch, assertSafeUrl: async () => undefined },
  )!;
  const page = await provider.fetch('https://example.com/page');
  assert.equal(remoteCalls, 1);
  assert.equal(page.content, '远端正文');
});

test('auto：本地与 TinyFish 都失败时错误聚合可读且不泄露 key', async () => {
  const apiKey = 'super-secret-key';
  const localFetch: WebPageFetcher = async () => {
    throw new Error('HTTP 403 Cloudflare');
  };
  const tinyfishFetch = (async () =>
    new Response(`upstream failed ${apiKey}`, { status: 502 })) as typeof fetch;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': apiKey }),
    { localFetch, tinyfishFetchImpl: tinyfishFetch, assertSafeUrl: async () => undefined },
  )!;
  await assert.rejects(provider.fetch('https://example.com/page'), (err: unknown) => {
    assert.ok(err instanceof Error);
    assert.match(err.message, /网页抓取失败：本地 HTTP 403 Cloudflare/);
    assert.match(err.message, /TinyFish 抓取失败: HTTP 502/);
    assert.ok(!err.message.includes(apiKey));
    return true;
  });
});

test('auto：没有 API key 时等同 local（失败透传本地错误，空正文直接返回）', async () => {
  let remoteCalls = 0;
  const tinyfishFetch = (async () => {
    remoteCalls += 1;
    return tinyfishResponse('不应调用');
  }) as typeof fetch;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto' }),
    {
      localFetch: async () => {
        throw new Error('本地网络失败');
      },
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  await assert.rejects(provider.fetch('https://example.com/page'), /本地网络失败/);
  assert.equal(remoteCalls, 0);

  const emptyProvider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto' }),
    {
      localFetch: async () => ({ ...okPage, content: '   ', totalChars: 3 }),
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  const empty = await emptyProvider.fetch('https://example.com/page');
  assert.equal(empty.content, '   ');
  assert.equal(remoteCalls, 0);
});

test('auto：本地安全校验拒绝本机/私网/凭证/非法 URL，绝不调用本地或 TinyFish', async () => {
  let localCalls = 0;
  let remoteCalls = 0;
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch: async () => {
        localCalls += 1;
        return okPage;
      },
      tinyfishFetchImpl: (async () => {
        remoteCalls += 1;
        return tinyfishResponse('不应调用');
      }) as typeof fetch,
    },
  )!;

  for (const [url, pattern] of [
    ['http://127.0.0.1/admin', /拒绝访问本机、内网或保留地址/],
    ['http://10.0.0.8/private', /拒绝访问本机、内网或保留地址/],
    ['http://localhost:8741/', /本机或本地域名/],
    ['http://user:pass@example.com/path', /用户名或密码/],
    ['file:///etc/passwd', /不支持的 URL 协议/],
    ['not a url', /无效的 URL/],
  ] as const) {
    await assert.rejects(provider.fetch(url), pattern, url);
  }
  assert.equal(localCalls, 0);
  assert.equal(remoteCalls, 0);
});

test('tinyfish provider：缺 key 返回 null；有 key 走 TinyFish 请求', async () => {
  assert.equal(
    resolveWebFetchProvider(settings({ 'agent.webfetch.provider': 'tinyfish' })),
    null,
  );
  let seenUrl = '';
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'tinyfish', 'agent.webfetch.api_key': 'k' }),
    {
      tinyfishFetchImpl: (async (input: string | URL | Request) => {
        seenUrl = String(input);
        return tinyfishResponse('tinyfish body');
      }) as typeof fetch,
    },
  )!;
  assert.equal(provider.id, 'tinyfish');
  const page = await provider.fetch('https://example.com/page');
  assert.equal(seenUrl, 'https://api.fetch.tinyfish.ai');
  assert.equal(page.content, 'tinyfish body');
});

test('auto：本地 DNS 解析失败回退 TinyFish；本地解析到非公网安全拒绝不 fallback', async () => {
  let remoteCalls = 0;
  const tinyfishFetch = (async () => {
    remoteCalls += 1;
    return tinyfishResponse('DNS 失败后远端成功');
  }) as typeof fetch;
  const dnsFailure = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch: async () => {
        throw new UrlLookupError('域名解析失败: example.com (ENOTFOUND)');
      },
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  const page = await dnsFailure.fetch('https://example.com/page');
  assert.equal(page.content, 'DNS 失败后远端成功');
  assert.equal(remoteCalls, 1);

  const privateDns = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch: async () => {
        throw new UnsafeUrlError('拒绝访问解析到非公网地址的域名: example.com -> 2001::1');
      },
      tinyfishFetchImpl: tinyfishFetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  await assert.rejects(privateDns.fetch('https://example.com/page'), /解析到非公网地址/);
  assert.equal(remoteCalls, 1, '解析到非公网地址不得发给 TinyFish');
});

test('auto：远端取消错误不被聚合包装吞掉，保留 AbortError/reason', async () => {
  const controller = new AbortController();
  const abortErr = new DOMException('cancelled by caller', 'AbortError');
  const provider = resolveWebFetchProvider(
    settings({ 'agent.webfetch.provider': 'auto', 'agent.webfetch.api_key': 'secret-key' }),
    {
      localFetch: async () => {
        throw new Error('本地失败');
      },
      tinyfishFetchImpl: (async () => {
        controller.abort(abortErr);
        throw abortErr;
      }) as typeof fetch,
      assertSafeUrl: async () => undefined,
    },
  )!;
  await assert.rejects(
    provider.fetch('https://example.com/page', { signal: controller.signal }),
    (err: unknown) => err === abortErr,
  );
});
