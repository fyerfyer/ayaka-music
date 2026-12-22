import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTinyFishProvider, TINYFISH_SEARCH_ENDPOINT } from './tinyfish.js';

function fakeFetch(handler: (url: string, init: RequestInit) => Promise<Response>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    return handler(String(url), init ?? {});
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status });
}

test('TinyFish：GET 请求形状、headers、purpose 原样透传与响应字段映射', async () => {
  const { fetchImpl, calls } = fakeFetch(async () =>
    jsonResponse({
      results: [
        {
          title: 'HULOTTE - 萌娘百科',
          url: ' https://zh.moegirl.org.cn/HULOTTE ',
          snippet: '作品列表 With Ribbon',
          date: '2026-12-20T00:00:00.000Z',
        },
        { title: 123, url: 'https://example.com/no-title', snippet: 'has url' },
        { title: 'no url', snippet: 'dropped' },
        { title: 'blank url', url: '   ' },
        { url: 'https://example.com/no-snippet', date: '   ' },
        { title: 'bad date', url: 'https://example.com/date-number', date: 20261220 },
        null,
      ],
    }),
  );
  const provider = createTinyFishProvider({ apiKey: 'tinyfish-secret-key', fetchImpl });
  const objective = '  找到 HULOTTE 全部作品表，优先萌娘百科/维基/VNDB/官网  ';
  const results = await provider.search('HULOTTE 时停社 作品列表', 4, { objective });

  assert.equal(provider.id, 'tinyfish');
  assert.equal(calls.length, 1);
  const parsed = new URL(calls[0]!.url);
  assert.equal(`${parsed.origin}${parsed.pathname}`, `${TINYFISH_SEARCH_ENDPOINT}/`);
  assert.equal(calls[0]!.init.method, 'GET');
  const headers = calls[0]!.init.headers as Record<string, string>;
  assert.equal(headers['X-API-Key'], 'tinyfish-secret-key');
  assert.equal(headers.accept, 'application/json');
  assert.equal(calls[0]!.init.signal, undefined);
  assert.deepEqual([...parsed.searchParams.keys()].sort(), ['page', 'purpose', 'query']);
  assert.equal(parsed.searchParams.get('query'), 'HULOTTE 时停社 作品列表');
  assert.equal(parsed.searchParams.get('purpose'), objective, 'purpose 原样透传，不改写不裁剪');
  assert.equal(parsed.searchParams.get('page'), '0');
  assert.equal(parsed.searchParams.get('recency_minutes'), null);
  assert.equal(parsed.searchParams.get('domain_type'), null);

  assert.deepEqual(results, [
    {
      title: 'HULOTTE - 萌娘百科',
      url: 'https://zh.moegirl.org.cn/HULOTTE',
      snippet: '作品列表 With Ribbon',
      publishedAt: '2026-12-20T00:00:00.000Z',
    },
    {
      title: '',
      url: 'https://example.com/no-title',
      snippet: 'has url',
    },
    {
      title: '',
      url: 'https://example.com/no-snippet',
      snippet: '',
    },
    {
      title: 'bad date',
      url: 'https://example.com/date-number',
      snippet: '',
    },
  ]);
});

test('TinyFish：timeRange 映射 recency_minutes，topic=news 映射 domain_type，其余不发送', async () => {
  const { fetchImpl, calls } = fakeFetch(async () =>
    jsonResponse({
      results: [
        { title: 'A', url: 'https://example.com/1', snippet: 's' },
        { title: 'B', url: 'https://example.com/2', snippet: 's' },
      ],
    }),
  );
  const provider = createTinyFishProvider({ apiKey: 'k', fetchImpl });

  for (const [range, expected] of [
    ['day', '1440'],
    ['week', '10080'],
    ['month', '43200'],
    ['year', '525600'],
  ] as const) {
    await provider.search('q', 5, { timeRange: range, topic: 'news' });
    const params = new URL(calls.at(-1)!.url).searchParams;
    assert.equal(params.get('recency_minutes'), expected, range);
    assert.equal(params.get('domain_type'), 'news', range);
    assert.equal(params.get('purpose'), null);
  }

  await provider.search('q', 5, { topic: 'general' });
  const general = new URL(calls.at(-1)!.url).searchParams;
  assert.equal(general.get('recency_minutes'), null);
  assert.equal(general.get('domain_type'), null);
  assert.equal(general.get('purpose'), null);
  assert.deepEqual([...general.keys()].sort(), ['page', 'query']);

  await provider.search('q', 5, { objective: '' });
  const emptyObjective = new URL(calls.at(-1)!.url).searchParams;
  assert.equal(emptyObjective.get('purpose'), null);
});

test('TinyFish：limit 20 分两页合并去重截断；空页/全重复页停止；最多 10 页与 limit clamp', async () => {
  const pageOf = (start: number, count: number) =>
    jsonResponse({
      results: Array.from({ length: count }, (_, i) => ({
        title: `T${start + i}`,
        url: `https://example.com/${start + i}`,
        snippet: `s${start + i}`,
      })),
    });

  const twoPages = fakeFetch(async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return page === 0 ? pageOf(0, 10) : pageOf(10, 10);
  });
  const limit20 = await createTinyFishProvider({ apiKey: 'k', fetchImpl: twoPages.fetchImpl }).search('q', 20);
  assert.equal(limit20.length, 20);
  assert.equal(limit20[0]!.url, 'https://example.com/0');
  assert.equal(limit20[19]!.url, 'https://example.com/19');
  assert.deepEqual(
    twoPages.calls.map((call) => new URL(call.url).searchParams.get('page')),
    ['0', '1'],
  );

  const dedupe = fakeFetch(async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    if (page === 0) {
      return jsonResponse({
        results: [
          { title: 'u0', url: 'https://example.com/0', snippet: '' },
          { title: 'u1', url: 'https://example.com/1', snippet: '' },
          { title: 'u0 dup', url: 'https://example.com/0', snippet: '' },
          { title: 'u2', url: 'https://example.com/2', snippet: '' },
        ],
      });
    }
    return jsonResponse({
      results: [
        { title: 'u2 dup', url: 'https://example.com/2', snippet: '' },
        { title: 'u3', url: 'https://example.com/3', snippet: '' },
        { title: 'u4', url: 'https://example.com/4', snippet: '' },
        { title: 'u5', url: 'https://example.com/5', snippet: '' },
      ],
    });
  });
  const deduped = await createTinyFishProvider({ apiKey: 'k', fetchImpl: dedupe.fetchImpl }).search('q', 5);
  assert.deepEqual(
    deduped.map((item) => item.title),
    ['u0', 'u1', 'u2', 'u3', 'u4'],
  );
  assert.equal(dedupe.calls.length, 2, '够 limit 后不再请求下一页');

  const allDup = fakeFetch(async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return jsonResponse({
      results:
        page === 0
          ? [
              { title: 'u0', url: 'https://example.com/0', snippet: '' },
              { title: 'u1', url: 'https://example.com/1', snippet: '' },
            ]
          : [
              { title: 'u0 again', url: 'https://example.com/0', snippet: '' },
              { title: 'u1 again', url: 'https://example.com/1', snippet: '' },
            ],
    });
  });
  const stopped = await createTinyFishProvider({ apiKey: 'k', fetchImpl: allDup.fetchImpl }).search('q', 10);
  assert.equal(stopped.length, 2);
  assert.equal(allDup.calls.length, 2, '全重复页停止翻页');

  const emptyPage = fakeFetch(async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return jsonResponse({
      results:
        page === 0
          ? [{ title: 'u0', url: 'https://example.com/0', snippet: '' }]
          : [],
    });
  });
  const emptyStopped = await createTinyFishProvider({ apiKey: 'k', fetchImpl: emptyPage.fetchImpl }).search('q', 10);
  assert.equal(emptyStopped.length, 1);
  assert.equal(emptyPage.calls.length, 2, '空页停止翻页');

  const many = fakeFetch(async (url) => {
    const page = Number(new URL(url).searchParams.get('page'));
    return pageOf(page * 10, 10);
  });
  const clampedHigh = await createTinyFishProvider({ apiKey: 'k', fetchImpl: many.fetchImpl }).search('q', 500);
  assert.equal(clampedHigh.length, 100);
  assert.equal(many.calls.length, 10, '最多请求 10 页');
  assert.deepEqual(
    many.calls.map((call) => new URL(call.url).searchParams.get('page')),
    ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
  );

  const clampLow = fakeFetch(async () => pageOf(0, 3));
  const zero = await createTinyFishProvider({ apiKey: 'k', fetchImpl: clampLow.fetchImpl }).search('q', 0);
  assert.equal(zero.length, 1);
  assert.equal(clampLow.calls.length, 1);
  const negative = await createTinyFishProvider({ apiKey: 'k', fetchImpl: clampLow.fetchImpl }).search('q', -5);
  assert.equal(negative.length, 1);
  const fractional = await createTinyFishProvider({ apiKey: 'k', fetchImpl: clampLow.fetchImpl }).search('q', 2.9);
  assert.equal(fractional.length, 2);
  const nanFetch = fakeFetch(async () => pageOf(0, 3));
  const nanLimit = await createTinyFishProvider({ apiKey: 'k', fetchImpl: nanFetch.fetchImpl }).search('q', Number.NaN);
  assert.equal(nanLimit.length, 1, 'NaN limit 按 1 处理，不静默返回空');
  assert.equal(nanFetch.calls.length, 1);
});

test('TinyFish：HTTP 错误与解析失败归一可读错误，不泄露 API key', async () => {
  const key = 'tinyfish-top-secret-key';
  const unauthorized = fakeFetch(async () =>
    jsonResponse({ error: 'Invalid API key' }, 401),
  );
  await assert.rejects(
    createTinyFishProvider({ apiKey: key, fetchImpl: unauthorized.fetchImpl }).search('q', 5),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /TinyFish 搜索失败: HTTP 401/);
      assert.match(err.message, /Invalid API key/);
      assert.ok(!err.message.includes(key));
      return true;
    },
  );

  const longBody = `${'E'.repeat(300)}TAIL_SHOULD_BE_CUT`;
  const failed = fakeFetch(async () => new Response(longBody, { status: 500 }));
  await assert.rejects(
    createTinyFishProvider({ apiKey: key, fetchImpl: failed.fetchImpl }).search('q', 5),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /TinyFish 搜索失败: HTTP 500/);
      assert.ok(err.message.includes('E'.repeat(200)));
      assert.ok(!err.message.includes('TAIL_SHOULD_BE_CUT'));
      assert.ok(!err.message.includes(key));
      return true;
    },
  );

  const echoedKey = fakeFetch(async () => new Response(`bad credential ${key}`, { status: 403 }));
  await assert.rejects(
    createTinyFishProvider({ apiKey: key, fetchImpl: echoedKey.fetchImpl }).search('q', 5),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /HTTP 403/);
      assert.ok(!err.message.includes(key));
      return true;
    },
  );

  const invalidJson = fakeFetch(async () => new Response('<html>bad gateway</html>', { status: 200 }));
  await assert.rejects(
    createTinyFishProvider({ apiKey: key, fetchImpl: invalidJson.fetchImpl }).search('q', 5),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.match(err.message, /TinyFish 搜索响应解析失败/);
      assert.ok(err.message.includes('<html>bad gateway</html>'));
      assert.ok(!err.message.includes(key));
      return true;
    },
  );

  for (const payload of [{}, { results: null }, { results: 'nope' }, { results: [] }]) {
    const empty = fakeFetch(async () => jsonResponse(payload));
    assert.deepEqual(
      await createTinyFishProvider({ apiKey: 'k', fetchImpl: empty.fetchImpl }).search('q', 5),
      [],
    );
    assert.equal(empty.calls.length, 1);
  }
});

test('TinyFish：signal 透传到每一页，fetch 取消/网络错误原样上抛', async () => {
  const controller = new AbortController();
  const aborted = fakeFetch(async (url, init) => {
    assert.equal(init.signal, controller.signal);
    const page = Number(new URL(url).searchParams.get('page'));
    if (page === 0) {
      return jsonResponse({
        results: [{ title: 'first', url: 'https://example.com/0', snippet: '' }],
      });
    }
    throw new DOMException('This operation was aborted', 'AbortError');
  });
  await assert.rejects(
    createTinyFishProvider({ apiKey: 'k', fetchImpl: aborted.fetchImpl }).search('q', 5, {
      signal: controller.signal,
    }),
    (err: unknown) => err instanceof Error && err.name === 'AbortError',
  );
  assert.equal(aborted.calls.length, 2);
  assert.equal(aborted.calls[0]!.init.signal, controller.signal);
  assert.equal(aborted.calls[1]!.init.signal, controller.signal);
});
