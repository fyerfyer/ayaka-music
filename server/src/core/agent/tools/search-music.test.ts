import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  createSearchMusicTool,
  createSearchMusicTools,
  SEARCH_MUSIC_BATCH_CONCURRENCY,
  SEARCH_MUSIC_BATCH_MAX_QUERIES,
  type SearchMusicDeps,
  type SearchMusicToolOutput,
} from './search-music.js';
import { ToolExecutor } from './executor.js';
import { SEARCH_MUSIC_MAX_ITEMS, SEARCH_MUSIC_PAGE_SIZE, slimMusicItem } from './shared.js';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { ToolSpec } from './spec.js';

interface SearchMusicOut {
  items: Array<{
    platform: string;
    id: string;
    title: string;
    artist: string;
    cover?: string;
    extra?: Record<string, unknown>;
    [key: string]: unknown;
  }>;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  nextPage?: number;
  sourceCounts: Record<string, number>;
  filteredCount: number;
  versionFilteredCount?: number;
  appliedSort?: string;
  appliedTimeRange?: string;
  sourceErrors: Record<string, string>;
  deadlineExceeded?: boolean;
  error?: string;
}

function musicItem(i: number): MusicItem {
  return { platform: 'netease-music', id: String(i), title: `曲${i}`, artist: '歌手' };
}

function okSource(isEnd: boolean | undefined): SearchAllResponse['sources'][number] {
  return {
    platform: 'netease-music',
    status: 'ok',
    items: [],
    ms: 1,
    ...(isEnd !== undefined ? { isEnd } : {}),
  };
}

function searchResponse(
  items: MusicItem[],
  overrides: Partial<SearchAllResponse> = {},
): SearchAllResponse {
  return {
    query: 'q',
    page: 1,
    type: 'music',
    head: items,
    merged: items,
    music: items,
    containers: [],
    sourceCounts: {},
    availableCount: items.length,
    totalCount: items.length,
    deadlineExceeded: false,
    judgeTimedOut: false,
    songVersionJudgeTimedOut: false,
    filteredCount: 0,
    versionFilteredCount: 0,
    searchMs: 0,
    sources: [],
    ...overrides,
  };
}

function asTool(tool: unknown): ToolSpec {
  return tool as unknown as ToolSpec;
}

async function exec(tool: ToolSpec, input: unknown): Promise<SearchMusicOut> {
  return (await tool.execute(input, { toolCallId: 't' })) as SearchMusicOut;
}

function modelText(tool: ToolSpec, input: unknown, output: SearchMusicOut): string {
  return (tool.toModelOutput?.({ input, output }) as { value: string }).value;
}

test('search_music：每页 10 条并对齐分页；UI 保留封面，模型文本只看当前页且无大字段', async () => {
  const items = Array.from({ length: SEARCH_MUSIC_MAX_ITEMS + 5 }, (_, i) => ({
    ...musicItem(i),
    cover: 'https://example.com/cover.jpg',
    extra: { bvid: 'BV1xx' },
  }));
  const input = { query: 'x', type: 'music' as const, page: 1 };
  const tool = asTool(createSearchMusicTool({ searchAll: async () => searchResponse(items) }));
  const out = await exec(tool, input);
  assert.equal(out.items.length, SEARCH_MUSIC_PAGE_SIZE);
  assert.equal(out.page, 1);
  assert.equal(out.pageSize, 10);
  assert.equal(out.total, 30);
  assert.equal(out.hasMore, true);
  assert.equal(out.nextPage, 2);
  assert.equal('truncated' in out, false);
  // UI 工具卡直接消费 output，需要 cover/extra 才能显示封面、播放 RSS
  const seen = JSON.parse(JSON.stringify(out.items[0])) as Record<string, unknown>;
  assert.deepEqual(Object.keys(seen).sort(), ['artist', 'cover', 'extra', 'id', 'platform', 'title']);
  // 模型只拿 toModelOutput 的紧凑文本
  const model = modelText(tool, input, out);
  assert.match(model, /^第 1 页，展示 10 条（已获取 30 条；还有更多，传 page=2；来源：/);
  assert.ok(model.includes('netease-music/0'));
  assert.ok(!model.includes('cover.jpg'));
  assert.ok(!model.includes('netease-music/10'));
  assert.equal(tool.maxOutputBytes, 8 * 1024);
  const summary = tool.summarize?.(out) ?? '';
  assert.match(summary, /第 1 页/);
  assert.match(summary, /展示 10 条/);
  assert.match(summary, /曲0/);
  assert.match(summary, /netease-music\/0/);
});

test('search_music：工具页 1..3 只调用一次上游 page=1，page 4 才拉上游 page=2，越界页为空', async () => {
  const calls: Array<{
    query: string;
    page: number;
    type: string;
    platforms?: string[];
    options?: SearchOptions;
  }> = [];
  const page1Items = Array.from({ length: 30 }, (_, i) => musicItem(i));
  const page2Items = Array.from({ length: 10 }, (_, i) => musicItem(30 + i));
  const searchAll: SearchMusicDeps['searchAll'] = async (
    query,
    page,
    type,
    platforms,
    options,
  ) => {
    calls.push({ query, page, type, platforms, options });
    if (page === 1) {
      return searchResponse(page1Items, { page: 1, sources: [okSource(false)] });
    }
    if (page === 2) {
      return searchResponse(page2Items, { page: 2, sources: [okSource(true)] });
    }
    throw new Error(`unexpected upstream page ${page}`);
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));

  for (const [page, start] of [
    [1, 0],
    [2, 10],
    [3, 20],
  ] as const) {
    const out = await exec(tool, { query: 'x', type: 'music', page });
    assert.equal(out.items.length, 10);
    assert.equal(out.items[0]?.id, String(start));
    assert.equal(out.page, page);
    assert.equal(out.pageSize, 10);
    assert.equal(out.total, 30);
    assert.equal(out.hasMore, true);
    assert.equal(out.nextPage, page + 1);
    assert.equal(calls.length, 1);
    assert.deepEqual(out.sourceCounts, { 'netease-music': 10 });
  }
  assert.equal(calls[0]!.page, 1);
  assert.equal(calls[0]!.options?.limit, 30);
  assert.equal(calls[0]!.options?.includeTail, false);
  assert.equal(calls[0]!.options?.profile, 'agent');
  assert.equal(calls[0]!.type, 'music');

  const p4 = await exec(tool, { query: 'x', type: 'music', page: 4 });
  assert.equal(p4.items.length, 10);
  assert.equal(p4.items[0]?.id, '30');
  assert.equal(p4.page, 4);
  assert.equal(p4.total, 40);
  assert.equal(p4.hasMore, false);
  assert.equal(p4.nextPage, undefined);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.page, 2);
  assert.equal(calls[1]!.options?.limit, 30);

  const p5 = await exec(tool, { query: 'x', type: 'music', page: 5 });
  assert.equal(p5.items.length, 0);
  assert.equal(p5.page, 5);
  assert.equal(p5.total, 40);
  assert.equal(p5.hasMore, false);
  assert.equal(p5.nextPage, undefined);
  assert.equal(calls.length, 2);
});

test('search_music：跨上游页按 platform:id 去重并保持 nextPage 链', async () => {
  const calls: number[] = [];
  const page1Items = Array.from({ length: 30 }, (_, i) => musicItem(i));
  const page2Items = [
    ...Array.from({ length: 8 }, (_, i) => musicItem(30 + i)),
    musicItem(28),
    musicItem(29),
  ];
  const searchAll: SearchMusicDeps['searchAll'] = async (_query, page) => {
    calls.push(page);
    if (page === 1) {
      return searchResponse(page1Items, { page: 1, sources: [okSource(false)] });
    }
    if (page === 2) {
      return searchResponse(page2Items, { page: 2, sources: [okSource(true)] });
    }
    throw new Error(`unexpected upstream page ${page}`);
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));

  const p1 = await exec(tool, { query: 'dedupe', type: 'music', page: 1 });
  assert.equal(p1.total, 30);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextPage, 2);
  const p4 = await exec(tool, { query: 'dedupe', type: 'music', page: 4 });
  assert.deepEqual(
    p4.items.map((item) => item.id),
    ['30', '31', '32', '33', '34', '35', '36', '37'],
  );
  assert.equal(p4.total, 38);
  assert.equal(p4.hasMore, false);
  assert.equal(p4.nextPage, undefined);
  assert.deepEqual(calls, [1, 2]);
});

test('search_music：单次调用按需补拉多个上游页填满当前页，最多 3 次', async () => {
  let calls = 0;
  const searchAll: SearchMusicDeps['searchAll'] = async (_query, page) => {
    calls += 1;
    if (page === 1) {
      return searchResponse(Array.from({ length: 5 }, (_, i) => musicItem(i)), {
        sources: [okSource(false)],
      });
    }
    if (page === 2) {
      return searchResponse(Array.from({ length: 5 }, (_, i) => musicItem(5 + i)), {
        sources: [okSource(true)],
      });
    }
    throw new Error(`unexpected upstream page ${page}`);
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));
  const out = await exec(tool, { query: 'fill', type: 'music', page: 1 });
  assert.equal(out.items.length, 10);
  assert.equal(out.total, 10);
  assert.equal(out.hasMore, false);
  assert.equal(calls, 2);

  let capCalls = 0;
  const capTool = asTool(
    createSearchMusicTool({
      searchAll: async () => {
        capCalls += 1;
        return searchResponse([], { sources: [okSource(false)] });
      },
    }),
  );
  const capped = await exec(capTool, { query: 'cap', type: 'music', page: 1 });
  assert.equal(capped.items.length, 0);
  assert.equal(capped.total, 0);
  assert.equal(capped.hasMore, true);
  assert.equal(capped.nextPage, 1, '上游触顶仍未填满当前页时下一页仍指回当前页');
  assert.equal(capCalls, 3);
});

test('search_music：跨页累计 filtered/version/deadline/sourceErrors，回传 appliedSort/appliedTimeRange 与当前页 sourceCounts', async () => {
  const calls: Array<{ page: number; options?: SearchOptions }> = [];
  const page1Items = Array.from({ length: 30 }, (_, i) => musicItem(i));
  const page2Items = Array.from({ length: 10 }, (_, i) => ({
    ...musicItem(30 + i),
    platform: i < 5 ? 'bilibili' : 'netease-music',
  }));
  const searchAll: SearchMusicDeps['searchAll'] = async (_query, page, _type, _platforms, options) => {
    calls.push({ page, options });
    if (page === 1) {
      return searchResponse(page1Items, {
        page: 1,
        sources: [
          { platform: 'netease-music', status: 'ok', items: [], ms: 1, isEnd: false },
          { platform: 'bilibili', status: 'error', items: [], ms: 1, error: '风控' },
        ],
        filteredCount: 2,
        versionFilteredCount: 1,
        deadlineExceeded: false,
      });
    }
    if (page === 2) {
      return searchResponse(page2Items, {
        page: 2,
        sources: [
          { platform: 'netease-music', status: 'ok', items: [], ms: 1, isEnd: true },
          { platform: 'rss', status: 'error', items: [], ms: 1, error: '超时' },
        ],
        filteredCount: 1,
        versionFilteredCount: 2,
        deadlineExceeded: true,
      });
    }
    throw new Error(`unexpected upstream page ${page}`);
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));
  const input = { query: 'meta', type: 'music', page: 1, sort: 'latest', timeRange: 'month' };
  const p1 = await exec(tool, input);
  assert.deepEqual(p1.sourceErrors, { bilibili: '风控' });
  assert.equal(p1.filteredCount, 2);
  assert.equal(p1.versionFilteredCount, 1);
  assert.equal(p1.appliedSort, 'latest');
  assert.equal(p1.appliedTimeRange, 'month');
  assert.equal(p1.deadlineExceeded, false);
  assert.deepEqual(p1.sourceCounts, { 'netease-music': 10 });
  assert.equal(calls[0]!.options?.sort, 'latest');
  assert.equal(calls[0]!.options?.limit, 30);
  assert.equal(calls[0]!.options?.includeTail, false);
  assert.equal(calls[0]!.options?.profile, 'agent');
  assert.equal(typeof calls[0]!.options?.publishedAfter, 'number');
  assert.equal(calls[0]!.options?.publishedBefore, undefined);
  const model = modelText(tool, input, p1);
  assert.match(model, /排序：最新发布，时间窗：month/);
  assert.match(model, /已过滤听书\/伴奏\/器乐等 2 条（其中版本类 1 条）/);

  const p4 = await exec(tool, { ...input, page: 4 });
  assert.equal(p4.page, 4);
  assert.equal(p4.items.length, 10);
  assert.equal(p4.total, 40);
  assert.deepEqual(p4.sourceCounts, { bilibili: 5, 'netease-music': 5 });
  assert.deepEqual(p4.sourceErrors, { bilibili: '风控', rss: '超时' });
  assert.equal(p4.filteredCount, 3);
  assert.equal(p4.versionFilteredCount, 3);
  assert.equal(p4.deadlineExceeded, true);
  assert.equal(p4.appliedSort, 'latest');
  assert.equal(p4.appliedTimeRange, 'month');
  const model4 = modelText(tool, { ...input, page: 4 }, p4);
  assert.match(model4, /deadline 已到/);
});

test('search_music：池缓存 key 规范化 query/platforms，TTL 5 分钟后过期重取', async () => {
  let now = 2_000_000;
  const calls: Array<{
    query: string;
    page: number;
    type: string;
    platforms?: string[];
    options?: SearchOptions;
  }> = [];
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page, type, platforms, options) => {
    calls.push({ query, page, type, platforms, options });
    return searchResponse([musicItem(1), musicItem(2)], { sources: [okSource(true)] });
  };
  const tool = asTool(createSearchMusicTool({ searchAll, now: () => now }));

  const first = await exec(tool, { query: 'ttl', type: 'music', page: 1 });
  assert.equal(first.items.length, 2);
  assert.equal(first.hasMore, false);
  assert.equal(calls.length, 1);

  now += 60_000;
  await exec(tool, { query: ' ttl ', type: 'music', page: 1 });
  assert.equal(calls.length, 1);

  await exec(tool, { query: 'ttl', type: 'music', page: 1, platforms: ['b', 'a'] });
  assert.equal(calls.length, 2);
  await exec(tool, { query: 'ttl', type: 'music', page: 1, platforms: ['a', 'b'] });
  assert.equal(calls.length, 2);

  await exec(tool, { query: 'ttl', type: 'music', page: 1, sort: 'latest' });
  assert.equal(calls.length, 3);

  now += 5 * 60_000;
  await exec(tool, { query: 'ttl', type: 'music', page: 1 });
  assert.equal(calls.length, 4);
});

test('search_music：多数不可播放时提示改用 find_playable_alternative', async () => {
  const tool = asTool(
    createSearchMusicTool({
      searchAll: async () =>
        searchResponse([
          { ...musicItem(1), playable: false },
          { ...musicItem(2), playable: false },
          { ...musicItem(3), playable: true },
        ]),
    }),
  );
  const input = { query: 'x', type: 'music' as const, page: 1 };
  const output = await exec(tool, input);
  const model = modelText(tool, input, output);
  assert.ok(model.includes('find_playable_alternative'));
});

test('search_music：未超上限 hasMore=false，分源错误透传', async () => {
  const out = await exec(
    asTool(
      createSearchMusicTool({
        searchAll: async () =>
          searchResponse([musicItem(1), musicItem(2)], {
            sources: [
              { platform: 'bilibili', status: 'error', items: [], ms: 0, error: '超时' },
            ],
          }),
      }),
    ),
    { query: 'x', type: 'music', page: 1 },
  );
  assert.equal(out.items.length, 2);
  assert.equal(out.hasMore, false);
  assert.equal(out.nextPage, undefined);
  assert.equal(out.total, 2);
  assert.deepEqual(out.sourceErrors, { bilibili: '超时' });
});

test('search_music：searchAll 抛错归一为 error 字段且不写成功缓存，后续可重试', async () => {
  let calls = 0;
  let fail = true;
  const searchAll: SearchMusicDeps['searchAll'] = async () => {
    calls += 1;
    if (fail) throw new Error('ncm-api 不可用');
    return searchResponse([musicItem(1)], { sources: [okSource(true)] });
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));
  const out = await exec(tool, { query: 'x', type: 'music', page: 2 });
  assert.equal(out.error, 'ncm-api 不可用');
  assert.deepEqual(out.items, []);
  assert.equal(out.page, 2);
  assert.equal(out.pageSize, 10);
  assert.equal(out.total, 0);
  assert.equal(out.hasMore, false);
  assert.deepEqual(out.sourceCounts, {});
  assert.equal(out.filteredCount, 0);
  assert.deepEqual(out.sourceErrors, {});
  assert.equal(out.nextPage, undefined);
  assert.match(modelText(tool, { query: 'x', type: 'music', page: 2 }, out), /第 2 页/);
  assert.match(modelText(tool, { query: 'x', type: 'music', page: 2 }, out), /ncm-api 不可用/);

  fail = false;
  const good = await exec(tool, { query: 'x', type: 'music', page: 1 });
  assert.equal(good.error, undefined);
  assert.equal(good.items.length, 1);
  assert.equal(calls, 2);
});

test('search_music：上游稀疏返回触顶时不跳过未填满页（nextPage 指回当前页）', async () => {
  const calls: number[] = [];
  const searchAll: SearchMusicDeps['searchAll'] = async (_query, page) => {
    calls.push(page);
    return searchResponse([musicItem(page - 1)], { page, sources: [okSource(false)] });
  };
  const tool = asTool(createSearchMusicTool({ searchAll }));
  const first = await exec(tool, { query: 'sparse', type: 'music', page: 1 });
  assert.equal(first.items.length, 3, '单次调用最多拉 3 个上游页');
  assert.equal(first.items[0]?.id, '0');
  assert.equal(first.hasMore, true);
  assert.equal(first.nextPage, 1, '未填满第 1 页时应继续 page=1，不能跳到 page=2 丢条目');
  const second = await exec(tool, { query: 'sparse', type: 'music', page: 1 });
  assert.equal(second.items.length, 6);
  assert.equal(second.nextPage, 1);
  const third = await exec(tool, { query: 'sparse', type: 'music', page: 1 });
  assert.equal(third.items.length, 9);
  assert.equal(third.nextPage, 1);
  const fourth = await exec(tool, { query: 'sparse', type: 'music', page: 1 });
  assert.equal(fourth.items.length, 10);
  assert.deepEqual(
    fourth.items.map((item) => item.id),
    ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'],
  );
  assert.equal(fourth.nextPage, 2);
  assert.equal(calls.length, 10);
});

test('search_music / batch：稀疏未填满页不被 ToolResultCache 卡死（ToolExecutor 回归）', async () => {
  const singleCalls: number[] = [];
  const singleSearchAll: SearchMusicDeps['searchAll'] = async (_query, page) => {
    singleCalls.push(page);
    return searchResponse([musicItem(page - 1)], { page, sources: [okSource(false)] });
  };
  const single = new ToolExecutor().build(asTool(createSearchMusicTool({ searchAll: singleSearchAll }))) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<SearchMusicToolOutput>;
  };
  const singleInput = { query: 'sparse-exec', type: 'music', page: 1 };
  const s1 = await single.execute(singleInput, { toolCallId: 's1' });
  assert.equal(s1.items.length, 3);
  assert.equal(s1.hasMore, true);
  assert.equal(s1.nextPage, 1);
  const s2 = await single.execute(singleInput, { toolCallId: 's2' });
  assert.equal(s2.items.length, 6, '同一 page 重试必须重新执行而非命中旧结果缓存');
  assert.equal(singleCalls.length, 6);

  const batchCalls: number[] = [];
  const batchSearchAll: SearchMusicDeps['searchAll'] = async (_query, page) => {
    batchCalls.push(page);
    return searchResponse([musicItem(page - 1)], { page, sources: [okSource(false)] });
  };
  const { batch } = createSearchMusicTools({ searchAll: batchSearchAll });
  const builtBatch = new ToolExecutor().build(batch) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<SearchMusicBatchOut>;
  };
  const batchInput = { queries: [{ query: 'sparse-batch-exec', type: 'music', page: 1 }] };
  const b1 = await builtBatch.execute(batchInput, { toolCallId: 'b1' });
  assert.equal(b1.results[0]?.items.length, 3);
  assert.equal(b1.results[0]?.nextPage, 1);
  const b2 = await builtBatch.execute(batchInput, { toolCallId: 'b2' });
  assert.equal(b2.results[0]?.items.length, 6, '批量稀疏页重试不被外层缓存卡死');
  assert.equal(batchCalls.length, 6);
});

test('slimMusicItem：保留推荐所需字段，album/duration/playable 可缺省', () => {
  const slim = slimMusicItem({ platform: 'p', id: '1', title: 't', artist: 'a' });
  assert.deepEqual(JSON.parse(JSON.stringify(slim)), { platform: 'p', id: '1', title: 't', artist: 'a' });
  const full = slimMusicItem({ platform: 'p', id: '1', title: 't', artist: 'a', album: 'alb', duration: 200, playable: false });
  assert.equal(full.album, 'alb');
  assert.equal(full.duration, 200);
  assert.equal(full.playable, false);
});

interface SearchMusicBatchOut {
  results: Array<SearchMusicToolOutput & { query: string }>;
}

async function execBatch(tool: ToolSpec, input: unknown): Promise<SearchMusicBatchOut> {
  return (await tool.execute(input, { toolCallId: 'tb' })) as SearchMusicBatchOut;
}

test('search_music_batch：提交 1–10 个查询，非法输入被 zod 拒绝', () => {
  const { batch } = createSearchMusicTools({ searchAll: async () => searchResponse([]) });
  assert.equal(SEARCH_MUSIC_BATCH_MAX_QUERIES, 10);
  assert.equal(SEARCH_MUSIC_BATCH_CONCURRENCY, 2);
  assert.equal(batch.inputSchema.safeParse({ queries: [] }).success, false);
  assert.equal(
    batch.inputSchema.safeParse({ queries: Array.from({ length: 11 }, (_, i) => ({ query: `q${i}` })) }).success,
    false,
  );
  assert.equal(batch.inputSchema.safeParse({ queries: [{ query: '' }] }).success, false);
  assert.equal(batch.inputSchema.safeParse({ queries: [{ query: 'x', page: 0 }] }).success, false);
  assert.equal(
    batch.inputSchema.safeParse({ queries: [{ query: 'x', platforms: [] }] }).success,
    false,
    'platforms=[] 非法（未传=全部平台，[]=零平台）',
  );
  assert.equal(
    batch.inputSchema.safeParse({ queries: Array.from({ length: 10 }, (_, i) => ({ query: `q${i}` })) }).success,
    true,
  );
  assert.equal(batch.mutates, false);
  assert.equal(batch.timeoutMs, 90_000);
  assert.equal(batch.cacheTtlMs, 5 * 60_000);
  assert.equal(batch.maxOutputBytes, 24 * 1024);
  assert.equal(typeof batch.cacheIf, 'function');
  assert.match(batch.description, /1–10/);
  assert.match(batch.description, /完整目录|多作品/);
});

test('search_music_batch：各自参数生效、保持输入顺序且单项失败不影响其余', async () => {
  const calls: Array<{
    query: string;
    page: number;
    type: string;
    platforms?: string[];
    options?: SearchOptions;
  }> = [];
  let active = 0;
  let peak = 0;
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page, type, platforms, options) => {
    active += 1;
    peak = Math.max(peak, active);
    calls.push({ query, page, type, platforms, options });
    await new Promise((resolve) => setTimeout(resolve, query === 'bad' ? 10 : 1));
    active -= 1;
    if (query === 'bad') throw new Error('ncm down');
    return searchResponse(
      query === 'alpha'
        ? Array.from({ length: 30 }, (_, i) => musicItem(i))
        : [musicItem(99)],
      { sources: [okSource(query !== 'alpha')] },
    );
  };
  const { batch } = createSearchMusicTools({ searchAll });
  const input = {
    queries: [
      { query: 'alpha', type: 'music' as const, platforms: ['netease-music', 'bilibili'], sort: 'popular' as const, page: 1, limit: 10 },
      { query: 'bad', type: 'music' as const, page: 1, limit: 10 },
      { query: 'beta', type: 'podcast' as const, sort: 'latest' as const, timeRange: 'month' as const, page: 1, limit: 10 },
    ],
  };
  const out = await execBatch(batch, input);
  assert.equal(peak, SEARCH_MUSIC_BATCH_CONCURRENCY);
  assert.deepEqual(out.results.map((item) => item.query), ['alpha', 'bad', 'beta']);
  assert.equal(out.results[0]?.items.length, 10);
  assert.equal(out.results[0]?.hasMore, true);
  assert.match(out.results[1]?.error ?? '', /ncm down/);
  assert.deepEqual(out.results[1]?.items, []);
  assert.equal(out.results[2]?.items[0]?.id, '99');
  assert.equal(out.results[2]?.error, undefined);
  assert.equal(batch.cacheIf?.(out), false);

  const alphaCall = calls.find((call) => call.query === 'alpha');
  assert.deepEqual(alphaCall?.platforms, ['netease-music', 'bilibili']);
  assert.equal(alphaCall?.options?.sort, 'popular');
  const badCall = calls.find((call) => call.query === 'bad');
  assert.equal(badCall?.type, 'music');
  const betaCall = calls.find((call) => call.query === 'beta');
  assert.equal(betaCall?.type, 'podcast');
  assert.equal(betaCall?.options?.sort, 'latest');
  assert.equal(betaCall?.options?.publishedAfter !== undefined, true);

  const text = (batch.toModelOutput?.({ input, output: out }) as { value: string }).value;
  assert.match(text, /【查询 1\/3】alpha/);
  assert.match(text, /【查询 2\/3】bad\n第 1 页/);
  assert.match(text, /ncm down/);
  assert.match(text, /【查询 3\/3】beta/);
  const summary = batch.summarize?.(out) ?? '';
  assert.match(summary, /批量音乐搜索 3 个查询：成功 2、失败 1/);
});

test('search_music_batch：与 search_music 共享上游池，重复/翻页查询不重复拉上游页', async () => {
  const calls: Array<{ query: string; page: number }> = [];
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page) => {
    calls.push({ query, page });
    return searchResponse(
      Array.from({ length: 30 }, (_, i) => musicItem(i)),
      { page, sources: [okSource(true)] },
    );
  };
  const { single, batch } = createSearchMusicTools({ searchAll });
  // 同一批里 page 1 与 page 2 查同一 query：串行化的池共享只应拉一次上游 page=1。
  const both = await execBatch(batch, {
    queries: [
      { query: 'shared', type: 'music' as const, page: 1 },
      { query: 'shared', type: 'music' as const, page: 2 },
    ],
  });
  assert.deepEqual(calls, [{ query: 'shared', page: 1 }]);
  assert.equal(both.results[0]?.items[0]?.id, '0');
  assert.equal(both.results[1]?.items[0]?.id, '10');
  assert.equal(both.results[1]?.page, 2);
  assert.equal(batch.cacheIf?.(both), true);

  const p3 = await exec(single, { query: 'shared', type: 'music', page: 3 });
  assert.equal(p3.items[0]?.id, '20');
  assert.deepEqual(calls, [{ query: 'shared', page: 1 }]);

  const p4 = await exec(single, { query: 'shared', type: 'music', page: 4 });
  assert.equal(p4.items.length, 0);
  assert.equal(p4.hasMore, false);
  assert.deepEqual(calls, [{ query: 'shared', page: 1 }]);
});

test('search_music_batch：部分失败不整体缓存，重试只重新执行失败项，全部成功后命中缓存', async () => {
  const calls: string[] = [];
  let failBad = true;
  const searchAll: SearchMusicDeps['searchAll'] = async (query) => {
    calls.push(query);
    if (query === 'bad' && failBad) throw new Error('temporary failure');
    return searchResponse([musicItem(query === 'bad' ? 2 : 1)], { sources: [okSource(true)] });
  };
  const { batch } = createSearchMusicTools({ searchAll });
  const executor = new ToolExecutor();
  let executeCalls = 0;
  const spySpec = {
    ...batch,
    execute: async (input: unknown, options: { toolCallId: string; abortSignal?: AbortSignal }) => {
      executeCalls += 1;
      return batch.execute(input as never, options);
    },
  } as ToolSpec;
  const built = executor.build(spySpec) as unknown as {
    execute: (input: unknown, options: { toolCallId: string }) => Promise<SearchMusicBatchOut>;
  };
  const input = {
    queries: [
      { query: 'good', type: 'music' as const, page: 1 },
      { query: 'bad', type: 'music' as const, page: 1 },
    ],
  };
  const first = await built.execute(input, { toolCallId: 'm1' });
  assert.match(first.results[1]?.error ?? '', /temporary failure/);
  assert.deepEqual(calls, ['good', 'bad']);

  failBad = false;
  const second = await built.execute(input, { toolCallId: 'm2' });
  assert.equal(second.results[0]?.error, undefined);
  assert.equal(second.results[1]?.error, undefined);
  assert.deepEqual(calls, ['good', 'bad', 'bad'], 'good 的上游结果从共享池复用');

  const third = await built.execute(input, { toolCallId: 'm3' });
  assert.deepEqual(third, second);
  assert.equal(executeCalls, 2, '全部成功后外层缓存命中，不再进入 execute');
  assert.deepEqual(calls, ['good', 'bad', 'bad']);
});

test('search_music：latest/timeRange 跨秒翻页复用同一上游池；platforms=[] 与未传不串池', async () => {
  let now = 2_000_000;
  const calls: Array<{
    query: string;
    page: number;
    platforms?: string[];
    options?: SearchOptions;
  }> = [];
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page, _type, platforms, options) => {
    calls.push({
      query,
      page,
      ...(platforms !== undefined ? { platforms } : {}),
      ...(options ? { options } : {}),
    });
    if (query === 'platforms test' && platforms?.length === 0) {
      return searchResponse([], { sources: [okSource(true)] });
    }
    return searchResponse(
      Array.from({ length: 30 }, (_, i) => musicItem(i)),
      { page, sources: [okSource(true)] },
    );
  };
  const { single } = createSearchMusicTools({ searchAll, now: () => now });

  const p1 = await exec(single, {
    query: 'latest cross',
    type: 'music',
    sort: 'latest',
    timeRange: 'month',
    page: 1,
  });
  assert.equal(p1.items.length, 10);
  now += 1_000;
  const p2 = await exec(single, {
    query: 'latest cross',
    type: 'music',
    sort: 'latest',
    timeRange: 'month',
    page: 2,
  });
  assert.equal(p2.items[0]?.id, '10');
  assert.equal(
    calls.filter((call) => call.query === 'latest cross').length,
    1,
    '时间边界随时间变化不应拆成两个上游池',
  );

  const allPlatforms = await exec(single, { query: 'platforms test', type: 'music', page: 1 });
  assert.equal(allPlatforms.items.length, 10);
  const noPlatforms = await exec(single, {
    query: 'platforms test',
    type: 'music',
    platforms: [],
    page: 1,
  });
  assert.deepEqual(noPlatforms.items, []);
  const platformCalls = calls.filter((call) => call.query === 'platforms test');
  assert.equal(platformCalls.length, 2, 'platforms=[] 必须独立查询，不能命中未传 platforms 的池');
  assert.equal(platformCalls[0]?.platforms, undefined);
  assert.deepEqual(platformCalls[1]?.platforms, []);
  assert.equal(
    single.inputSchema.safeParse({ query: 'x', platforms: [] }).success,
    false,
    '单条 schema 也拒绝空 platforms',
  );
});

test('search_music：查询年份意图与显式 timeRange=year 不共用池（滚动窗口 vs 精确年份）', async () => {
  const calls: SearchOptions[] = [];
  const searchAll: SearchMusicDeps['searchAll'] = async (_query, page, _type, _platforms, options) => {
    calls.push(options ?? {});
    return searchResponse([musicItem(page)], { sources: [okSource(true)] });
  };
  const { single } = createSearchMusicTools({ searchAll });
  const first = await exec(single, { query: '2023年 主题歌', type: 'music', page: 1 });
  assert.equal(first.error, undefined);
  const second = await exec(single, {
    query: '2023年 主题歌',
    type: 'music',
    timeRange: 'year',
    page: 1,
  });
  assert.equal(second.error, undefined);
  assert.equal(calls.length, 2, '精确 2023 年窗口与显式滚动 year 窗口必须是两个池');
  assert.equal(calls[0]?.publishedAfter, Date.UTC(2023, 0, 1) / 1000);
  assert.equal(calls[0]?.publishedBefore, Date.UTC(2024, 0, 1) / 1000);
  assert.equal(calls[1]?.publishedBefore, undefined);
  assert.notEqual(calls[1]?.publishedAfter, calls[0]?.publishedAfter);
});

test('search_music / batch：limit 校验 1–10 整型并把默认解析为 10', () => {
  const { single, batch } = createSearchMusicTools({
    searchAll: async () => searchResponse([]),
  });
  for (const bad of [0, 11, -1, 1.5, Number.NaN]) {
    assert.equal(single.inputSchema.safeParse({ query: 'x', limit: bad }).success, false, String(bad));
    assert.equal(
      batch.inputSchema.safeParse({ queries: [{ query: 'x', limit: bad }] }).success,
      false,
      String(bad),
    );
  }
  for (const good of [1, 3, 10]) {
    assert.equal(single.inputSchema.safeParse({ query: 'x', limit: good }).success, true);
  }
  const parsedSingle = single.inputSchema.parse({ query: 'x' }) as { limit: number };
  assert.equal(parsedSingle.limit, 10);
  const parsedBatch = batch.inputSchema.parse({ queries: [{ query: 'x' }] }) as {
    queries: Array<{ limit: number }>;
  };
  assert.equal(parsedBatch.queries[0]?.limit, 10);
  assert.match(single.description, /limit=3/);
  assert.match(batch.description, /limit=3|limit 1–10/);
});

test('search_music：limit=3 改变页大小/分页/模型输出，page=2 与错误路径沿用 pageSize', async () => {
  const calls: number[] = [];
  const items = Array.from({ length: 30 }, (_, i) => musicItem(i));
  const tool = asTool(
    createSearchMusicTool({
      searchAll: async (_query, page) => {
        calls.push(page);
        return searchResponse(items, { sources: [okSource(true)] });
      },
    }),
  );
  const p1 = await exec(tool, { query: 'exact song', type: 'music', page: 1, limit: 3 });
  assert.deepEqual(p1.items.map((item) => item.id), ['0', '1', '2']);
  assert.equal(p1.pageSize, 3);
  assert.equal(p1.total, 30);
  assert.equal(p1.hasMore, true);
  assert.equal(p1.nextPage, 2);
  const text = modelText(tool, { query: 'exact song', type: 'music', page: 1, limit: 3 }, p1);
  assert.match(text, /^第 1 页，展示 3 条/);
  assert.match(text, /netease-music\/2/);
  assert.ok(!text.includes('netease-music/3'));

  const p2 = await exec(tool, { query: 'exact song', type: 'music', page: 2, limit: 3 });
  assert.deepEqual(p2.items.map((item) => item.id), ['3', '4', '5']);
  assert.equal(p2.pageSize, 3);
  assert.equal(p2.nextPage, 3);
  assert.deepEqual(calls, [1]);

  const p10 = await exec(tool, { query: 'exact song', type: 'music', page: 10, limit: 3 });
  assert.deepEqual(p10.items.map((item) => item.id), ['27', '28', '29']);
  assert.equal(p10.hasMore, false);
  assert.equal(p10.nextPage, undefined);
  const p11 = await exec(tool, { query: 'exact song', type: 'music', page: 11, limit: 3 });
  assert.deepEqual(p11.items, []);
  assert.equal(p11.total, 30);
  assert.equal(p11.hasMore, false);

  const errorTool = asTool(
    createSearchMusicTool({
      searchAll: async () => {
        throw new Error('boom');
      },
    }),
  );
  const failed = await exec(errorTool, { query: 'bad', type: 'music', page: 2, limit: 3 });
  assert.equal(failed.pageSize, 3);
  assert.equal(failed.page, 2);
  assert.match(failed.error ?? '', /boom/);
});

test('search_music：同一 query 不同 limit 共用上游结果池（不重复调用上游）', async () => {
  const calls: Array<{ query: string; page: number }> = [];
  const items = Array.from({ length: 30 }, (_, i) => musicItem(i));
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page) => {
    calls.push({ query, page });
    return searchResponse(items, { sources: [okSource(true)] });
  };
  const { single } = createSearchMusicTools({ searchAll });
  const small = await exec(single, { query: 'pool', type: 'music', page: 1, limit: 3 });
  assert.equal(small.items.length, 3);
  assert.equal(small.pageSize, 3);
  const large = await exec(single, { query: 'pool', type: 'music', page: 1, limit: 10 });
  assert.equal(large.items.length, 10);
  assert.equal(large.pageSize, 10);
  assert.equal(large.items[9]?.id, '9');
  const smallPage2 = await exec(single, { query: 'pool', type: 'music', page: 2, limit: 3 });
  assert.deepEqual(smallPage2.items.map((item) => item.id), ['3', '4', '5']);
  assert.equal(calls.length, 1, 'limit 不属于池 key：同 query 复用上游页');
  assert.deepEqual(calls, [{ query: 'pool', page: 1 }]);
});

test('search_music_batch：每个 query 独立 limit，缺省 10，page=2 按各自 limit 切片', async () => {
  const searchAll: SearchMusicDeps['searchAll'] = async (query, page) => {
    const offset = query === 'two' ? 100 : 0;
    return searchResponse(
      Array.from({ length: 30 }, (_, i) => musicItem(offset + i)),
      { page, sources: [okSource(true)] },
    );
  };
  const { batch } = createSearchMusicTools({ searchAll });
  const out = await execBatch(batch, {
    queries: [
      { query: 'two', type: 'music', page: 1, limit: 2 },
      { query: 'default', type: 'music', page: 1 },
      { query: 'again', type: 'music', page: 2, limit: 4 },
    ],
  });
  assert.equal(out.results[0]?.pageSize, 2);
  assert.deepEqual(out.results[0]?.items.map((item) => item.id), ['100', '101']);
  assert.equal(out.results[0]?.nextPage, 2);
  assert.equal(out.results[1]?.pageSize, 10);
  assert.equal(out.results[1]?.items.length, 10);
  assert.equal(out.results[1]?.items[0]?.id, '0');
  assert.equal(out.results[2]?.pageSize, 4);
  assert.deepEqual(out.results[2]?.items.map((item) => item.id), ['4', '5', '6', '7']);
  assert.equal(out.results[2]?.page, 2);
  assert.equal(batch.cacheIf?.(out), true);
});
