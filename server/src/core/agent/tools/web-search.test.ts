import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createWebSearchTools,
  WEB_SEARCH_BATCH_CONCURRENCY,
  WEB_SEARCH_BATCH_MAX_QUERIES,
} from './web-search.js';

function createWebSearchTool(deps: Parameters<typeof createWebSearchTools>[0]) {
  return createWebSearchTools(deps).single;
}
import { ToolExecutor } from './executor.js';
import type { WebSearchProvider, WebSearchResult } from '../web-search/provider.js';
import { toolModelOutput, type ToolSpec } from './spec.js';

interface WebSearchOut {
  results: WebSearchResult[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  nextPage?: number;
  cached?: boolean;
  error?: string;
}

function asTool(tool: unknown): ToolSpec {
  return tool as unknown as ToolSpec;
}

const DEFAULT_OBJECTIVE = '测试搜索目标：优先权威文档并提取关键事实';

function withObjective(input: unknown, objective: string): unknown {
  if (input && typeof input === 'object' && !Array.isArray(input) && !('objective' in input)) {
    return { ...input, objective };
  }
  return input;
}

async function exec(tool: ToolSpec, input: unknown): Promise<WebSearchOut> {
  return (await tool.execute(withObjective(input, DEFAULT_OBJECTIVE), { toolCallId: 't' })) as WebSearchOut;
}

async function execWithOptions(
  tool: ToolSpec,
  input: unknown,
  options: { toolCallId: string; abortSignal?: AbortSignal },
): Promise<WebSearchOut> {
  return (await tool.execute(withObjective(input, DEFAULT_OBJECTIVE), options)) as WebSearchOut;
}

function modelText(tool: ToolSpec, input: unknown, output: WebSearchOut): string {
  return (tool.toModelOutput?.({ input, output }) as { value: string }).value;
}

test('web_search：未配置 provider 返回降级文案与空页，模型输出也是错误文案', async () => {
  const tool = asTool(createWebSearchTool({ webSearch: null }));
  const out = await exec(tool, { query: '最近的新歌' });
  assert.deepEqual(out.results, []);
  assert.equal(out.page, 1);
  assert.equal(out.pageSize, 5);
  assert.equal(out.total, 0);
  assert.equal(out.hasMore, false);
  assert.match(out.error ?? '', /未配置 api key/);
  const text = modelText(tool, { query: '最近的新歌', page: 1 }, out);
  assert.match(text, /未配置 api key/);
  assert.equal(tool.maxOutputBytes, 8 * 1024);
});

test('web_search：timeRange=all 不向 provider 传时间窗；zod 拒绝 page=0 并默认 page=1', async () => {
  const calls: Array<{ query: string; limit: number; options: unknown }> = [];
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query, limit, options) => {
      calls.push({ query, limit, options: options ?? null });
      return [];
    },
  };
  const tool = createWebSearchTool({ webSearch: provider });
  const objective = '找到时停社作品列表，优先萌娘百科/维基/官网';
  assert.equal(tool.inputSchema.safeParse({ query: 'x' }).success, false, 'objective 必填');
  assert.equal(tool.inputSchema.safeParse({ query: 'x', objective: '' }).success, false);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', objective: '   \n\t ' }).success, false);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', objective: '目'.repeat(2001) }).success, false);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', objective: '目'.repeat(2000) }).success, true);
  const parsed = tool.inputSchema.safeParse({ query: '时停社', timeRange: 'all', objective });
  assert.equal(parsed.success, true);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', timeRange: 'invalid', objective }).success, false);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', page: 0, objective }).success, false);
  assert.equal(tool.inputSchema.safeParse({ query: 'x', page: 1.5, objective }).success, false);
  const parsedDefault = tool.inputSchema.safeParse({ query: 'x', objective: '找某作品' });
  assert.equal(parsedDefault.success, true);
  if (parsedDefault.success) assert.equal(parsedDefault.data.page, 1);
  if (parsed.success) {
    await tool.execute(parsed.data, { toolCallId: 'web1' });
  }
  assert.deepEqual(calls, [{ query: '时停社', limit: 20, options: { objective } }]);
  // 新查询的 abortSignal 透传给 provider（Tavily fetch 会带 signal）。
  const abortSignal = new AbortController().signal;
  const parsedSignal = tool.inputSchema.safeParse({ query: 'signal test', objective: '测试信号透传' });
  assert.equal(parsedSignal.success, true);
  if (parsedSignal.success) {
    await tool.execute(parsedSignal.data, { toolCallId: 'web2', abortSignal });
  }
  const signalCall = calls.at(-1);
  assert.equal(signalCall?.query, 'signal test');
  const signalOptions = signalCall?.options as { signal?: AbortSignal; objective?: string } | undefined;
  assert.equal(signalOptions?.signal, abortSignal);
  assert.equal(signalOptions?.objective, '测试信号透传');
});

test('web_search：provider 返回时 signal 已 abort 不写池，后续正常查询重新请求', async () => {
  let calls = 0;
  const controller = new AbortController();
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query) => {
      calls += 1;
      if (calls === 1) controller.abort();
      return [{ title: `ok-${query}`, url: 'https://example.com/ok', snippet: 's' }];
    },
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));
  const aborted = await execWithOptions(
    tool,
    { query: 'abort pool', page: 1 },
    { toolCallId: 'a1', abortSignal: controller.signal },
  );
  assert.equal(aborted.error, '工具执行已取消');
  assert.deepEqual(aborted.results, []);

  const normal = await exec(tool, { query: 'abort pool', page: 1 });
  assert.equal(normal.error, undefined);
  assert.equal(normal.results[0]?.title, 'ok-abort pool');
  assert.equal(normal.cached, undefined);
  assert.equal(calls, 2, '取消结果未污染池，后续查询重新请求 provider');
});

test('web_search：结果池 20 条去重后按每页 5 条分页，后续页命中缓存且不重复请求 provider', async () => {
  let providerCalls = 0;
  const limits: number[] = [];
  const raw: WebSearchResult[] = [{ title: 'T0', url: 'https://example.com/0', snippet: 's0', publishedAt: '2026-12-19T10:00:00Z' }];
  // 重复 URL（后出现，标题不同）应被丢弃，保留首次出现。
  raw.push({ title: 'Duplicate', url: 'https://example.com/0', snippet: 'dup' });
  for (let i = 1; i < 12; i += 1) {
    raw.push({ title: `T${i}`, url: `https://example.com/${i}`, snippet: `s${i}` });
  }
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (_query, limit) => {
      providerCalls += 1;
      limits.push(limit);
      return raw;
    },
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));

  const p1 = await exec(tool, { query: 'q', page: 1 });
  assert.equal(p1.results.length, 5);
  assert.equal(p1.page, 1);
  assert.equal(p1.pageSize, 5);
  assert.equal(p1.total, 12);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextPage, 2);
  assert.equal(p1.cached, undefined);
  assert.equal(p1.results[0]?.title, 'T0');
  assert.equal(p1.results[0]?.url, 'https://example.com/0');
  assert.equal(providerCalls, 1);
  assert.deepEqual(limits, [20]);

  const p2 = await exec(tool, { query: 'q', page: 2 });
  assert.deepEqual(p2.results.map((r) => r.title), ['T5', 'T6', 'T7', 'T8', 'T9']);
  assert.equal(p2.page, 2);
  assert.equal(p2.pageSize, 5);
  assert.equal(p2.total, 12);
  assert.equal(p2.hasMore, true);
  assert.equal(p2.nextPage, 3);
  assert.equal(p2.cached, true);
  assert.equal(providerCalls, 1);

  const p3 = await exec(tool, { query: 'q', page: 3 });
  assert.deepEqual(p3.results.map((r) => r.title), ['T10', 'T11']);
  assert.equal(p3.hasMore, false);
  assert.equal(p3.nextPage, undefined);
  assert.equal('nextPage' in p3, false);
  assert.equal(p3.total, 12);
  assert.equal(p3.cached, true);
  assert.equal(providerCalls, 1);

  const p4 = await exec(tool, { query: 'q', page: 4 });
  assert.deepEqual(p4.results, []);
  assert.equal(p4.hasMore, false);
  assert.equal(p4.nextPage, undefined);
  assert.equal(p4.total, 12);
  assert.equal(p4.cached, true);
  assert.equal(providerCalls, 1);
});

test('web_search：模型输出每条含结果 URL，紧凑文本含页码/还有更多/缓存提示且无 JSON 字段', async () => {
  const raw: WebSearchResult[] = [];
  for (let i = 0; i < 12; i += 1) {
    raw.push({
      title: `标题${i}`,
      url: `https://example.com/page/${i}`,
      snippet: `片段${i}`,
      publishedAt: '2026-12-19T10:00:00Z',
    });
  }
  const tool = asTool(createWebSearchTool({ webSearch: { id: 'fake', search: async () => raw } }));
  const p1 = await exec(tool, { query: '时停社', page: 1 });
  // UI 输出保留可点击 url/title/snippet/publishedAt。
  assert.equal(p1.results[0]?.url, 'https://example.com/page/0');
  const text1 = modelText(tool, { query: '时停社', page: 1 }, p1);
  assert.match(text1, /^联网搜索「时停社」：第 1\/3 页，每页 5 条，共 12 条/);
  assert.match(text1, /还有更多，同 query 传 page=2/);
  assert.match(text1, /1\. https:\/\/example\.com\/page\/0 标题0 \[2026-12-19\]：片段0/);
  assert.ok(text1.includes('https://example.com/page/4'));
  assert.ok(!text1.includes('"url"'));
  assert.ok(!text1.includes('"snippet"'));
  assert.ok(!text1.includes('标题5'));

  const p2 = await exec(tool, { query: '时停社', page: 2 });
  const text2 = modelText(tool, { query: '时停社', page: 2 }, p2);
  assert.match(text2, /第 2\/3 页/);
  assert.match(text2, /命中缓存，未重复请求/);
  assert.match(text2, /page=3/);
  assert.ok(text2.includes('https://example.com/page/5'));
  assert.ok(!text2.includes('https://example.com/page/0'));

  const summary = tool.summarize?.(p1) ?? '';
  assert.match(summary, /联网搜索第 1\/3 页：5 条线索/);
  assert.match(summary, /标题0/);
  assert.ok(!summary.includes('https://'));
});

test('web_search：snippet 截断不切坏 emoji 代理对（避免上游 JSON 请求出现孤立 surrogate）', async () => {
  const emojiSnippet = `${'あ'.repeat(119)}😀${'い'.repeat(30)}`;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async () => [
      { title: 'emoji', url: 'https://example.com/e', snippet: emojiSnippet },
      { title: 'emoji2', url: 'https://example.com/e2', snippet: emojiSnippet },
    ],
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));
  const out = await exec(tool, { query: 'emoji test' });
  const text = modelText(tool, { query: 'emoji test' }, out);
  assert.equal(JSON.parse(JSON.stringify(text)), text);
  const hasLoneSurrogate = (value: string): boolean => {
    for (let i = 0; i < value.length; i += 1) {
      const code = value.charCodeAt(i);
      if (code >= 0xd800 && code <= 0xdbff) {
        const next = value.charCodeAt(i + 1);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return true;
        i += 1;
      } else if (code >= 0xdc00 && code <= 0xdfff) {
        return true;
      }
    }
    return false;
  };
  assert.equal(hasLoneSurrogate(text), false, '不应含孤立 surrogate');
  assert.ok(text.includes('あ'.repeat(119)));
});

test('web_search：长 snippet 折叠空白；首条保留 300 字、其余截 120 字，标题内 URL 也被剥离', async () => {
  const first: WebSearchResult = {
    title: '标题 https://title.example/secret',
    url: 'https://visible.example/1',
    snippet: `  ${'甲'.repeat(400)}   https://snippet.example/secret  `,
    publishedAt: '2026-12-19T10:00:00Z',
  };
  const second: WebSearchResult = {
    title: '第二条',
    url: 'https://visible.example/2',
    snippet: `  ${'乙'.repeat(400)}  `,
  };
  const tool = asTool(
    createWebSearchTool({ webSearch: { id: 'fake', search: async () => [first, second] } }),
  );
  const out = await exec(tool, { query: '长文', page: 1 });
  const use = modelText(tool, { query: '长文', page: 1 }, out);
  assert.ok(!use.includes('title.example'));
  assert.ok(!use.includes('snippet.example'));
  assert.ok(use.includes('https://visible.example/1'));
  assert.ok(use.includes('https://visible.example/2'));
  assert.match(use, /^\d+\. https:\/\/visible\.example\/1 标题 /m);
  assert.match(use, /\[2026-12-19\]/);
  assert.ok(use.includes('甲'.repeat(300)));
  assert.ok(!use.includes('甲'.repeat(301)));
  assert.ok(use.includes('乙'.repeat(120)));
  assert.ok(!use.includes('乙'.repeat(121)));
  assert.equal(out.results[0]?.snippet, first.snippet);
  assert.equal(out.results[0]?.url, 'https://visible.example/1');
});

test('web_search：缓存 key 规范化 query，timeRange/topic 不同视为不同池', async () => {
  let calls = 0;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async () => {
      calls += 1;
      return [{ title: `t${calls}`, url: `https://example.com/${calls}`, snippet: 's' }];
    },
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));
  await exec(tool, { query: '  a   b ', page: 1 });
  const same = await exec(tool, { query: 'a b', page: 1 });
  assert.equal(calls, 1);
  assert.equal(same.cached, true);

  await exec(tool, { query: 'a b', timeRange: 'week', page: 1 });
  assert.equal(calls, 2);
  await exec(tool, { query: 'a b', timeRange: 'week', topic: 'news', page: 1 });
  assert.equal(calls, 3);
  await exec(tool, { query: 'a b', timeRange: 'week', topic: 'news', page: 1 });
  assert.equal(calls, 3);
});

test('web_search：缓存 TTL 10 分钟后过期重新请求 provider', async () => {
  let now = 10_000;
  let calls = 0;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async () => {
      calls += 1;
      return [{ title: `call${calls}`, url: `https://example.com/${calls}`, snippet: 's' }];
    },
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider, now: () => now }));
  const first = await exec(tool, { query: 'ttl', page: 1 });
  assert.equal(calls, 1);
  assert.equal(first.cached, undefined);
  assert.equal(first.results[0]?.title, 'call1');

  now += 10 * 60_000 - 1;
  const hit = await exec(tool, { query: 'ttl', page: 1 });
  assert.equal(calls, 1);
  assert.equal(hit.cached, true);
  assert.equal(hit.results[0]?.title, 'call1');

  now += 1;
  const expired = await exec(tool, { query: 'ttl', page: 1 });
  assert.equal(calls, 2);
  assert.equal(expired.cached, undefined);
  assert.equal(expired.results[0]?.title, 'call2');
});

test('web_search：去重后仍最多保留 20 条结果池；越界页模型页头不出现 5/4', async () => {
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async () =>
      Array.from({ length: 25 }, (_, i) => ({
        title: `T${i}`,
        url: `https://example.com/${i}`,
        snippet: `s${i}`,
      })),
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));
  const p1 = await exec(tool, { query: 'cap', page: 1 });
  assert.equal(p1.total, 20);
  assert.equal(p1.nextPage, 2);
  const p4 = await exec(tool, { query: 'cap', page: 4 });
  assert.equal(p4.results.length, 5);
  assert.equal(p4.hasMore, false);
  const p5 = await exec(tool, { query: 'cap', page: 5 });
  assert.equal(p5.results.length, 0);
  assert.equal(p5.hasMore, false);
  const text = modelText(tool, { query: 'cap', page: 5 }, p5);
  assert.ok(!text.includes('5/4'), '越界页不能显示 5/4 页');
  assert.match(text, /已超出/);
});

test('web_search：provider 报错归一为 error 字段且不写缓存，后续重试可成功', async () => {
  let calls = 0;
  let fail = true;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async () => {
      calls += 1;
      if (fail) throw new Error('HTTP 429 rate limit');
      return [{ title: 'ok', url: 'https://ok.example/1', snippet: 's' }];
    },
  };
  const tool = asTool(createWebSearchTool({ webSearch: provider }));
  const bad = await exec(tool, { query: 'err', page: 2 });
  assert.equal(bad.error, 'HTTP 429 rate limit');
  assert.deepEqual(bad.results, []);
  assert.equal(bad.page, 2);
  assert.equal(bad.pageSize, 5);
  assert.equal(bad.total, 0);
  assert.equal(bad.hasMore, false);
  assert.match(modelText(tool, { query: 'err', page: 2 }, bad), /HTTP 429/);

  fail = false;
  const good = await exec(tool, { query: 'err', page: 1 });
  assert.equal(good.error, undefined);
  assert.equal(good.results.length, 1);
  assert.equal(good.total, 1);
  assert.equal(calls, 2);
});

interface WebSearchBatchOut {
  results: Array<WebSearchOut & { query: string }>;
}

async function execBatch(tool: ToolSpec, input: unknown): Promise<WebSearchBatchOut> {
  return (await tool.execute(withObjective(input, DEFAULT_OBJECTIVE), { toolCallId: 'tb' })) as WebSearchBatchOut;
}

test('web_search_batch：提交 1–10 个查询，非法输入被 zod 拒绝', () => {
  const { batch } = createWebSearchTools({ webSearch: null });
  const objective = '批量找 HULOTTE 各部作品的主题歌 OP/ED 曲名';
  assert.equal(WEB_SEARCH_BATCH_MAX_QUERIES, 10);
  assert.equal(batch.inputSchema.safeParse({ queries: [] }).success, false, 'objective 必填');
  assert.equal(batch.inputSchema.safeParse({ objective, queries: [] }).success, false);
  assert.equal(
    batch.inputSchema.safeParse({ objective, queries: Array.from({ length: 11 }, (_, i) => ({ query: `q${i}` })) }).success,
    false,
  );
  assert.equal(batch.inputSchema.safeParse({ objective: ' \t ', queries: [{ query: 'x' }] }).success, false);
  assert.equal(batch.inputSchema.safeParse({ objective: '目'.repeat(2001), queries: [{ query: 'x' }] }).success, false);
  assert.equal(batch.inputSchema.safeParse({ objective: '目'.repeat(2000), queries: [{ query: 'x' }] }).success, true);
  assert.equal(batch.inputSchema.safeParse({ objective, queries: [{ query: '' }] }).success, false);
  assert.equal(batch.inputSchema.safeParse({ objective, queries: [{ query: 'x', page: 0 }] }).success, false);
  const parsed = batch.inputSchema.safeParse({
    objective,
    queries: Array.from({ length: 10 }, (_, i) => ({ query: `q${i}` })),
  });
  assert.equal(parsed.success, true);
  assert.equal(batch.mutates, false);
  assert.equal(batch.cacheTtlMs, 10 * 60_000);
  assert.equal(batch.maxOutputBytes, 48 * 1024);
  assert.equal(typeof batch.cacheIf, 'function');
  assert.match(batch.description, /1–10/);
  assert.match(batch.description, /完整目录|多作品/);
  assert.match(batch.description, /objective/);
});

test('web_search：objective 透传 provider、不同 objective 分池、同 objective 命中缓存', async () => {
  const calls: Array<{ query: string; options: unknown }> = [];
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query, _limit, options) => {
      calls.push({ query, options: options ?? {} });
      return [{ title: `r-${calls.length}`, url: `https://example.com/${calls.length}`, snippet: 's' }];
    },
  };
  const { single, batch } = createWebSearchTools({ webSearch: provider });
  await exec(single, { query: 'q', objective: '目标 A', page: 1 });
  await exec(single, { query: 'q', objective: ' 目标  A ', page: 1 });
  assert.equal(calls.length, 1, '空白差异归一后命中同一池');
  await exec(single, { query: 'q', objective: '目标 B', page: 1 });
  assert.equal(calls.length, 2, '不同 objective 不能复用排名/highlights 池');
  assert.equal((calls[1]?.options as { objective?: string }).objective, '目标 B');

  await execBatch(batch, {
    objective: '批量目标 C',
    queries: [
      { query: 'batch-q1', page: 1 },
      { query: 'batch-q2', page: 1 },
    ],
  });
  assert.equal(calls.length, 4);
  assert.equal((calls[2]?.options as { objective?: string }).objective, '批量目标 C');
  assert.equal((calls[3]?.options as { objective?: string }).objective, '批量目标 C');
});

test('web_search_batch：未配置 provider 时逐项返回错误且不抛', async () => {
  const { batch } = createWebSearchTools({ webSearch: null });
  const objective = '批量查测试目标';
  const input = {
    objective,
    queries: [
      { query: 'a', page: 1 },
      { query: 'b', page: 2 },
    ],
  };
  const out = await execBatch(batch, input);
  assert.equal(out.results.length, 2);
  assert.deepEqual(out.results.map((item) => item.query), ['a', 'b']);
  assert.deepEqual(out.results.map((item) => item.page), [1, 2]);
  for (const item of out.results) {
    assert.match(item.error ?? '', /未配置 api key/);
    assert.deepEqual(item.results, []);
    assert.equal(item.hasMore, false);
  }
  assert.equal(batch.cacheIf?.(out), false);
  const text = (batch.toModelOutput?.({ input, output: out }) as { value: string }).value;
  assert.match(text, /【查询 1\/2】a/);
  assert.match(text, /未配置 api key/);
});

test('web_search_batch：受控并发、保持输入顺序、单项失败不影响其余', async () => {
  let active = 0;
  let peak = 0;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query) => {
      active += 1;
      peak = Math.max(peak, active);
      await new Promise((resolve) => setTimeout(resolve, query === 'slow' ? 20 : 5));
      active -= 1;
      if (query === 'bad') throw new Error('query failed');
      return [
        {
          title: `结果-${query}`,
          url: `https://example.com/${query}`,
          snippet: `snippet-${query}`,
        },
      ];
    },
  };
  const { batch } = createWebSearchTools({ webSearch: provider });
  const input = {
    objective: '并发批量查测试目标',
    queries: [
      { query: 'slow', page: 1 },
      { query: 'bad', page: 1 },
      { query: 'quick', page: 1 },
    ],
  };
  const out = await execBatch(batch, input);
  assert.equal(peak, WEB_SEARCH_BATCH_CONCURRENCY);
  assert.deepEqual(out.results.map((item) => item.query), ['slow', 'bad', 'quick']);
  assert.equal(out.results[0]?.results[0]?.title, '结果-slow');
  assert.match(out.results[1]?.error ?? '', /query failed/);
  assert.deepEqual(out.results[1]?.results, []);
  assert.equal(out.results[2]?.results[0]?.title, '结果-quick');
  assert.equal(batch.cacheIf?.(out), false, '含错误项的批量输出不可写外层缓存');
  const text = (batch.toModelOutput?.({ input, output: out }) as { value: string }).value;
  assert.match(text, /【查询 1\/3】slow/);
  assert.match(text, /https:\/\/example\.com\/slow/);
  assert.match(text, /【查询 2\/3】bad\nquery failed/);
  assert.match(text, /【查询 3\/3】quick/);
  assert.match(text, /https:\/\/example\.com\/quick/);
  assert.ok(!text.includes('https://example.com/bad'));
  const summary = batch.summarize?.(out) ?? '';
  assert.match(summary, /批量联网搜索 3 个查询：成功 2、失败 1/);
});

test('web_search_batch：与 web_search 共享结果池缓存，重复/翻页不重复请求 provider', async () => {
  const calls: string[] = [];
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query) => {
      calls.push(query);
      return Array.from({ length: 12 }, (_, i) => ({
        title: `${query}-${i}`,
        url: `https://example.com/${query}/${i}`,
        snippet: `s${i}`,
      }));
    },
  };
  const { single, batch } = createWebSearchTools({ webSearch: provider });

  const b1 = await execBatch(batch, {
    queries: [
      { query: 'q1', page: 1 },
      { query: 'q2', page: 1 },
    ],
  });
  assert.deepEqual(calls, ['q1', 'q2']);
  assert.equal(b1.results[0]?.total, 12);
  assert.equal(b1.results[0]?.nextPage, 2);
  assert.equal(batch.cacheIf?.(b1), true);

  const p2 = await exec(single, { query: 'q1', page: 2 });
  assert.equal(p2.cached, true);
  assert.equal(p2.results[0]?.title, 'q1-5');
  assert.deepEqual(calls, ['q1', 'q2'], '单条翻页命中批量已填充的池');

  const b2 = await execBatch(batch, {
    queries: [
      { query: 'q2', page: 2 },
      { query: 'q1', page: 1 },
    ],
  });
  assert.equal(b2.results[0]?.cached, true);
  assert.equal(b2.results[0]?.results[0]?.title, 'q2-5');
  assert.equal(b2.results[1]?.cached, true);
  assert.deepEqual(calls, ['q1', 'q2']);
});

test('web_search_batch：单次查询失败后只重试失败项，成功项复用池且部分失败不整体缓存', async () => {
  const calls: string[] = [];
  let failBad = true;
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query) => {
      calls.push(query);
      if (query === 'bad' && failBad) throw new Error('temporary failure');
      return [{ title: `ok-${query}`, url: `https://example.com/${query}`, snippet: 's' }];
    },
  };
  const { batch } = createWebSearchTools({ webSearch: provider });
  const executor = new ToolExecutor();
  const built = executor.build(batch) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<WebSearchBatchOut>;
  };
  const input = {
    objective: '失败重试测试目标',
    queries: [
      { query: 'good', page: 1 },
      { query: 'bad', page: 1 },
    ],
  };
  const first = await built.execute(input, { toolCallId: 'b1' });
  assert.match(first.results[1]?.error ?? '', /temporary failure/);
  assert.deepEqual(calls, ['good', 'bad']);

  failBad = false;
  const second = await built.execute(input, { toolCallId: 'b2' });
  assert.equal(second.results[0]?.cached, true, '成功项从共享池复用');
  assert.equal(second.results[1]?.error, undefined);
  assert.deepEqual(calls, ['good', 'bad', 'bad'], '只重试失败项');

  const third = await built.execute(input, { toolCallId: 'b3' });
  assert.deepEqual(third, second, '全部成功后外层缓存命中');
  assert.deepEqual(calls, ['good', 'bad', 'bad']);
});

test('web_search：等价 timeRange（省略 vs all、自动 year vs 显式 year）共享结果池', async () => {
  const calls: Array<{ query: string; options: unknown }> = [];
  const provider: WebSearchProvider = {
    id: 'fake',
    search: async (query, _limit, options) => {
      calls.push({ query, options: options ?? {} });
      return [{ title: `r-${query}`, url: `https://example.com/${query}`, snippet: 's' }];
    },
  };
  const { single } = createWebSearchTools({ webSearch: provider });
  await exec(single, { query: 'same', page: 1 });
  await exec(single, { query: 'same', timeRange: 'all', page: 1 });
  assert.equal(calls.length, 1, '省略与 all 都不向 provider 传时间窗，应共享池');
  const cachedAll = await exec(single, { query: 'same', timeRange: 'all', page: 1 });
  assert.equal(cachedAll.cached, true);

  await exec(single, { query: '最新 歌曲', page: 1 });
  await exec(single, { query: '最新 歌曲', timeRange: 'year', page: 1 });
  assert.equal(calls.length, 2, '自动 year 与显式 year 应共享池');
  const cachedYear = await exec(single, { query: '最新 歌曲', timeRange: 'year', page: 1 });
  assert.equal(cachedYear.cached, true);
});

test('web_search_batch：10 查询常规内容不截断；极端长标题时按 maxOutputBytes=48KB 截断并带标记', async () => {
  const makeProvider = (titleRepeat: number): WebSearchProvider => ({
    id: 'fake',
    search: async (query) => {
      const title = `标题-${query}-${'长'.repeat(titleRepeat)}`;
      return Array.from({ length: 5 }, (_, i) => ({
        title: `${title}-${i}`,
        url: `https://example.com/${query}/${i}`,
        snippet: `${'字'.repeat(300)}-${i}`,
      }));
    },
  });
  const queries = Array.from({ length: 10 }, (_, i) => ({ query: `q${i}`, page: 1 }));

  const normal = createWebSearchTools({ webSearch: makeProvider(20) }).batch;
  const normalOut = await execBatch(normal, { queries });
  const normalModel = toolModelOutput(normal, { queries }, normalOut);
  assert.ok(!normalModel.value.includes('输出已截断'));
  assert.ok(Buffer.byteLength(normalModel.value, 'utf8') <= 48 * 1024);

  const huge = createWebSearchTools({ webSearch: makeProvider(500) }).batch;
  const hugeOut = await execBatch(huge, { queries });
  const hugeModel = toolModelOutput(huge, { queries }, hugeOut);
  assert.match(hugeModel.value, /输出已截断/);
  assert.ok(Buffer.byteLength(hugeModel.value, 'utf8') <= 48 * 1024);
});
