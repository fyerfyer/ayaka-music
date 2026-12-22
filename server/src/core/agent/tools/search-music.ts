/**
 * search_music / search_music_batch：在音源插件里检索可播放条目。
 * 实现保持薄——参数适配 + 调用编排 + 错误归一，检索经 PluginManager.searchAll
 * （跨源去重、来源交错、不可播放沉底、deadline、60s 缓存、单插件故障隔离都已在管理器内）。
 * 工具层按 query/type/platforms/sort/时间窗 缓存上游页（30 条/页，TTL 5 分钟），
 * 跨上游页去重累积后按每页 10 条切片返回，模型只看当前页紧凑文本。
 * 单条与批量工具共享同一个上游结果池：批量查过的 query 翻页/重查不会重复拉上游页。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { MusicItem, SearchSort, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import {
  detectSearchIntent,
  resolveTimeRange,
  type RecencyTimeRange,
} from '../../search/text/recency.js';
import {
  SEARCH_MUSIC_MAX_ITEMS,
  SEARCH_MUSIC_PAGE_SIZE,
  SEARCH_MUSIC_POOL_MAX_ENTRIES,
  SEARCH_MUSIC_POOL_TTL_MS,
  formatSlimItemsForModel,
  slimMusicItem,
  slimMusicItemSchema,
  toolError,
  type SlimMusicItem,
} from './shared.js';
import { slicePage, TtlLruCache } from './paging.js';
import { createKeyedSerializer, mapWithConcurrency } from './batch.js';

export const SEARCH_MUSIC_BATCH_MAX_QUERIES = 10;
export const SEARCH_MUSIC_BATCH_CONCURRENCY = 2;

export interface SearchMusicDeps {
  searchAll(
    query: string,
    page: number,
    type: SearchType,
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  /** 测试注入时钟；默认 Date.now */
  now?: () => number;
}

interface SearchMusicPool {
  items: MusicItem[];
  seen: Set<string>;
  nextUpstreamPage: number;
  end: boolean;
  sourceErrors: Record<string, string>;
  filteredCount: number;
  versionFilteredCount: number;
  deadlineExceeded: boolean;
  fetchedAt: number;
}

/** 单次工具调用内最多拉取的上游页数（避免同页去重后不足时无限扇出）。 */
const MAX_UPSTREAM_FETCHES_PER_CALL = 3;

function createPool(fetchedAt: number): SearchMusicPool {
  return {
    items: [],
    seen: new Set<string>(),
    nextUpstreamPage: 1,
    end: false,
    sourceErrors: {},
    filteredCount: 0,
    versionFilteredCount: 0,
    deadlineExceeded: false,
    fetchedAt,
  };
}

export interface SearchMusicToolOutput {
  items: SlimMusicItem[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  nextPage?: number;
  sourceCounts: Record<string, number>;
  filteredCount: number;
  versionFilteredCount?: number;
  appliedSort?: SearchSort;
  appliedTimeRange?: RecencyTimeRange | 'all';
  sourceErrors: Record<string, string>;
  deadlineExceeded?: boolean;
  error?: string;
}

interface SearchMusicBatchItem extends SearchMusicToolOutput {
  query: string;
}

interface SearchMusicBatchOutput {
  results: SearchMusicBatchItem[];
}

function emptyErrorOutput(
  page: number,
  error: string,
  pageSize: number = SEARCH_MUSIC_PAGE_SIZE,
): SearchMusicToolOutput {
  return {
    items: [],
    page,
    pageSize,
    total: 0,
    hasMore: false,
    sourceCounts: {},
    filteredCount: 0,
    versionFilteredCount: 0,
    sourceErrors: {},
    deadlineExceeded: false,
    error,
  };
}

const searchMusicInputFields = {
  query: z.string().min(1).describe('检索词（中日英均可，尽量用作品名/艺术家名）'),
  type: z.enum(['music', 'podcast']).default('music').describe('music=单曲，podcast=播客单集'),
  platforms: z
    .array(z.string().min(1))
    .min(1)
    .optional()
    .describe('限定搜索的插件平台标识列表，缺省全部（空数组非法）'),
  sort: z
    .enum(['relevance', 'latest', 'popular'])
    .optional()
    .describe('排序：relevance=综合（默认），latest=最新发布，popular=最热；缺省会按 query 关键词自动判断'),
  timeRange: z
    .enum(['week', 'month', 'year', 'all'])
    .optional()
    .describe('发布时间窗；latest 且未传时默认 year；all=不限'),
  page: z.number().int().min(1).default(1),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10)
    .default(10)
    .describe('每页返回条数（1–10，默认 10；精确曲名/歌手验证可传 3 减少无关结果）'),
};

const searchMusicPageFields = {
  items: z.array(slimMusicItemSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  /** 目前已获取的唯一结果数（不确定全局总数） */
  total: z.number().int().min(0),
  hasMore: z.boolean(),
  /** 还有下一页时给出下一页页码，模型可继续检索；上游未填满当前页时可能等于当前页 */
  nextPage: z.number().int().min(1).optional(),
  /** 当前页各来源条数 */
  sourceCounts: z.record(z.string(), z.number()),
  /** 被剔除的听书类/版本噪音条数（池内已拉取上游页累计） */
  filteredCount: z.number(),
  /** 其中被版本硬过滤剔除的条数 */
  versionFilteredCount: z.number().optional(),
  /** 实际生效的排序/时间窗（自动推断或显式传入） */
  appliedSort: z.enum(['relevance', 'latest', 'popular']).optional(),
  appliedTimeRange: z.enum(['week', 'month', 'year', 'all']).optional(),
  /** 分源错误（某插件超时/报错），键为平台标识 */
  sourceErrors: z.record(z.string(), z.string()),
  /** 搜索总 deadline 已到，结果可能缺少慢源 */
  deadlineExceeded: z.boolean().optional(),
  error: z.string().optional(),
};

const searchMusicBatchInputSchema = z.object({
  queries: z
    .array(z.object(searchMusicInputFields))
    .min(1)
    .max(SEARCH_MUSIC_BATCH_MAX_QUERIES)
    .describe('1–10 个独立查询；每个查询独立返回当前页（默认每页 10 条，可传 limit 1–10）'),
});

const searchMusicOutputSchema = z.object(searchMusicPageFields);
const searchMusicBatchOutputSchema = z.object({
  results: z.array(z.object({ query: z.string().min(1), ...searchMusicPageFields })),
});

type SearchMusicQueryInput = {
  query: string;
  type?: SearchType;
  platforms?: string[];
  sort?: SearchSort;
  timeRange?: RecencyTimeRange | 'all';
  page?: number;
  limit?: number;
};

function formatSearchMusicModelText(output: SearchMusicToolOutput): string {
  const unplayable = output.items.filter((item) => item.playable === false).length;
  const vipHint =
    output.items.length > 0 && unplayable >= Math.ceil(output.items.length / 2)
      ? '\n注意：本批多数条目被标记不可播放（VIP/无版权）；优先用 find_playable_alternative 找播客/B站/翻唱替代，不要继续逐首搜原曲。'
      : '';
  const applied =
    output.appliedSort === 'latest'
      ? `\n排序：最新发布${output.appliedTimeRange ? `，时间窗：${output.appliedTimeRange}` : ''}；发布时间见条目后的 [YYYY-MM-DD]。`
      : output.appliedSort === 'popular'
        ? '\n排序：热门。'
        : '';
  const filteredHint =
    output.filteredCount > 0
      ? `\n已过滤听书/伴奏/器乐等 ${output.filteredCount} 条${
          output.versionFilteredCount ? `（其中版本类 ${output.versionFilteredCount} 条）` : ''
        }`
      : '';
  const moreHint = output.hasMore
    ? `；还有更多，传 page=${output.nextPage ?? output.page + 1}`
    : '';
  const header =
    `第 ${output.page} 页，展示 ${output.items.length} 条（已获取 ${output.total} 条${moreHint}；来源：${JSON.stringify(output.sourceCounts)}）`;
  const itemsText = formatSlimItemsForModel(output.items, output.pageSize);
  return (
    header +
    (itemsText ? `\n${itemsText}` : '') +
    applied +
    filteredHint +
    (output.deadlineExceeded
      ? '\n注意：搜索总 deadline 已到，结果可能缺少慢源；不要为了“更全”反复重搜，必要时只针对缺失来源补一次。'
      : '') +
    vipHint +
    (output.error ? `\n错误：${output.error}` : '')
  );
}

function summarizeSearchMusicPage(output: SearchMusicToolOutput): string {
  const key = output.items
    .slice(0, 5)
    .map((item, index) => `${index + 1}. ${item.title}—${item.artist} [${item.platform}/${item.id}]`)
    .join('；');
  return `搜索第 ${output.page} 页：展示 ${output.items.length} 条${key ? `（关键：${key}）` : ''}`;
}

function createSearchMusicEngine(deps: SearchMusicDeps) {
  const now = deps.now ?? Date.now;
  const poolCache = new TtlLruCache<string, SearchMusicPool>({
    ttlMs: SEARCH_MUSIC_POOL_TTL_MS,
    maxEntries: SEARCH_MUSIC_POOL_MAX_ENTRIES,
    now,
  });
  const serialize = createKeyedSerializer();

  const searchOne = async (
    input: SearchMusicQueryInput,
    options: { abortSignal?: AbortSignal } = {},
  ): Promise<SearchMusicToolOutput> => {
    const page = input.page ?? 1;
    const pageSize = input.limit ?? SEARCH_MUSIC_PAGE_SIZE;
    const type: SearchType = input.type ?? 'music';
    try {
      const requestedAt = now();
      const intent = detectSearchIntent(input.query, requestedAt);
      const sort: SearchSort = input.sort ?? intent.sort ?? 'relevance';
      const timeRange: RecencyTimeRange | 'all' | undefined =
        input.timeRange ?? (sort === 'latest' ? intent.timeRange ?? 'year' : undefined);
      const rangeWindow = resolveTimeRange(timeRange, requestedAt);
      const publishedAfter =
        sort === 'latest'
          ? input.timeRange
            ? rangeWindow.publishedAfter
            : intent.publishedAfter ?? rangeWindow.publishedAfter
          : rangeWindow.publishedAfter;
      const publishedBefore = sort === 'latest' && !input.timeRange ? intent.publishedBefore : undefined;

      const normalizedQuery = input.query.trim().replace(/\s+/g, ' ');
      // undefined=全部平台，[]=显式空集合（零平台），两者语义不同，不能在池 key 中碰撞。
      const platformKey =
        input.platforms === undefined
          ? 'all'
          : `list:${[...input.platforms].sort().join(',')}`;
      // 池 key 只放语义参数：不放会随每次请求时间变化的 publishedAfter；
      // 但精确年份查询的 publishedBefore 是稳定的年份边界，必须保留以区分
      // 「2023年 ...」自动精确年窗口与显式 timeRange:'year' 的滚动年窗口。
      const poolKey = JSON.stringify([
        normalizedQuery,
        type,
        platformKey,
        sort,
        timeRange ?? '',
        publishedBefore ?? '',
      ]);

      return await serialize(poolKey, async () => {
        let pool = poolCache.get(poolKey);
        if (!pool) pool = createPool(requestedAt);

        const targetEnd = page * pageSize;
        let fetches = 0;
        while (!pool.end && pool.items.length < targetEnd && fetches < MAX_UPSTREAM_FETCHES_PER_CALL) {
          fetches += 1;
          const upstreamPage = pool.nextUpstreamPage;
          const res = await deps.searchAll(input.query, upstreamPage, type, input.platforms, {
            limit: SEARCH_MUSIC_MAX_ITEMS,
            includeTail: false,
            profile: 'agent',
            sort,
            ...(options.abortSignal ? { signal: options.abortSignal } : {}),
            ...(publishedAfter !== undefined ? { publishedAfter } : {}),
            ...(publishedBefore !== undefined ? { publishedBefore } : {}),
          });
          for (const item of res.music.slice(0, SEARCH_MUSIC_MAX_ITEMS)) {
            const key = `${item.platform}:${item.id}`;
            if (pool.seen.has(key)) continue;
            pool.seen.add(key);
            pool.items.push(item);
          }
          for (const source of res.sources) {
            if (source.status !== 'ok' && source.error) {
              pool.sourceErrors[source.platform] = source.error;
            }
          }
          pool.filteredCount += res.filteredCount ?? 0;
          pool.versionFilteredCount += res.versionFilteredCount ?? 0;
          pool.deadlineExceeded = pool.deadlineExceeded || Boolean(res.deadlineExceeded);
          pool.end = !res.sources.some((source) => source.status === 'ok' && source.isEnd === false);
          pool.nextUpstreamPage = upstreamPage + 1;
          pool.fetchedAt = now();
          // 只缓存成功结果；抛错时 pool 未更新，下一次调用重试同一上游页。
          poolCache.set(poolKey, pool);
        }

        const slice = slicePage(pool.items, page, pageSize);
        const hasMore = slice.hasMore || !pool.end;
        // 上游填充达到单次拉取上限时当前页可能未填满：下一页码指回当前页，
        // 避免翻到下一页后永久跳过尚未拉取的条目。
        const pageIncomplete = slice.items.length < pageSize && !pool.end;
        const nextPage = hasMore ? (pageIncomplete ? slice.page : slice.page + 1) : undefined;
        const sourceCounts: Record<string, number> = {};
        for (const item of slice.items) {
          sourceCounts[item.platform] = (sourceCounts[item.platform] ?? 0) + 1;
        }
        return {
          items: slice.items.map(slimMusicItem),
          page: slice.page,
          pageSize: slice.pageSize,
          total: slice.total,
          hasMore,
          ...(nextPage !== undefined ? { nextPage } : {}),
          sourceCounts,
          filteredCount: pool.filteredCount,
          versionFilteredCount: pool.versionFilteredCount,
          ...(sort !== 'relevance' ? { appliedSort: sort } : {}),
          ...(timeRange ? { appliedTimeRange: timeRange } : {}),
          sourceErrors: { ...pool.sourceErrors },
          deadlineExceeded: pool.deadlineExceeded,
        };
      });
    } catch (err) {
      return emptyErrorOutput(page, toolError(err).error, pageSize);
    }
  };

  return { searchOne };
}

export interface SearchMusicTools {
  single: ReturnType<typeof createSearchMusicToolSpec>;
  batch: ReturnType<typeof createSearchMusicBatchToolSpec>;
}

function createSearchMusicToolSpec(engine: ReturnType<typeof createSearchMusicEngine>) {
  return createTool<z.infer<typeof searchMusicBatchInputSchema>['queries'][number], SearchMusicToolOutput>({
    id: 'search_music',
    description:
      '在音源插件（网易云音乐/网易云播客/B站等）里按关键词检索音乐/播客条目；跨源去重、来源交错、不可播放条目沉底，并默认过滤伴奏/纯音乐/器乐改编/卡拉OK/切片与听书类噪音。' +
      '已知歌名/歌手/番名时直接用；发现型查询先拿到线索再用它验证可播放性。' +
      'type=podcast 只返回单集，不返回播客频道容器；找唱见/VTuber/歌枠合集频道用 search_artists。' +
      '用户说“最新/最近/今年/热门”时传 sort=latest/popular，并可传 timeRange 限定时间窗；B 站会按发布时间过滤，网易云可能没有发布日期。' +
      '工具按每页 limit 条（默认 10，可传 1–10；精确曲名/歌手验证可传 limit=3 减少无关结果）分页返回当前页 items（platform/id/title/artist/publishedAt/playable 等）与 page/pageSize/total/hasMore/nextPage、sourceCounts、filteredCount/versionFilteredCount（已剔除的听书/版本类条数）与 sourceErrors（某源超时/报错）；默认看第 1 页，只有不够才传 page=nextPage。' +
      '一批结果多数 playable=false 时不要逐首换歌名重搜原曲，改用 find_playable_alternative。',
    inputSchema: z.object(searchMusicInputFields),
    outputSchema: searchMusicOutputSchema,
    maxOutputBytes: 8 * 1024,
    cacheTtlMs: SEARCH_MUSIC_POOL_TTL_MS,
    cacheIf: (output) => !(output.hasMore && output.nextPage === output.page),
    execute: async (input, options): Promise<SearchMusicToolOutput> =>
      engine.searchOne(input, options),
    toModelOutput: ({ output }) => ({
      type: 'text',
      value: formatSearchMusicModelText(output),
    }),
    summarize: (output) => summarizeSearchMusicPage(output),
  });
}

function createSearchMusicBatchToolSpec(engine: ReturnType<typeof createSearchMusicEngine>) {
  return createTool<z.infer<typeof searchMusicBatchInputSchema>, SearchMusicBatchOutput>({
    id: 'search_music_batch',
    description:
      '批量在音源插件里检索：一次提交 1–10 个独立查询（每个可带 query/type/platforms/sort/timeRange/page/limit 1–10，默认 limit=10），受控并发执行，逐项返回当前页与分页信息/来源错误；某个查询失败不影响其余。' +
      '与 search_music 共享上游结果池缓存与分页（同 query 翻页/重查不会重复拉上游页）。' +
      '用于完整目录/多作品任务中逐部验证：已找到可播放完整版的作品不要重复搜；仅对缺失、不可播放、短版或不匹配的结果继续翻页或换更精准 query，第一页已满足就停止。',
    inputSchema: searchMusicBatchInputSchema,
    outputSchema: searchMusicBatchOutputSchema,
    timeoutMs: 90_000,
    cacheTtlMs: SEARCH_MUSIC_POOL_TTL_MS,
    cacheIf: (output) =>
      output.results.every(
        (item) => !item.error && !(item.hasMore && item.nextPage === item.page),
      ),
    maxOutputBytes: 24 * 1024,
    execute: async (input, options): Promise<SearchMusicBatchOutput> => {
      const results = await mapWithConcurrency(
        input.queries,
        SEARCH_MUSIC_BATCH_CONCURRENCY,
        async (queryInput): Promise<SearchMusicBatchItem> => {
          const page = queryInput.page ?? 1;
          const pageSize = queryInput.limit ?? SEARCH_MUSIC_PAGE_SIZE;
          if (options.abortSignal?.aborted) {
            return { query: queryInput.query, ...emptyErrorOutput(page, '工具执行已取消', pageSize) };
          }
          const output = await engine
            .searchOne(queryInput, options)
            .catch((err): SearchMusicToolOutput =>
              emptyErrorOutput(page, toolError(err).error, pageSize),
            );
          return { query: queryInput.query, ...output };
        },
      );
      return { results };
    },
    toModelOutput: ({ output }) => {
      const blocks = output.results.map((item, index) => {
        const header = `【查询 ${index + 1}/${output.results.length}】${item.query}`;
        return `${header}\n${formatSearchMusicModelText(item)}`;
      });
      return {
        type: 'text',
        value: `批量音乐搜索 ${output.results.length} 个查询：\n${blocks.join('\n\n')}`,
      };
    },
    summarize: (output) => {
      const ok = output.results.filter((item) => !item.error);
      const failed = output.results.length - ok.length;
      const total = ok.reduce((sum, item) => sum + item.items.length, 0);
      const key = ok
        .flatMap((item) => item.items.slice(0, 1))
        .slice(0, 3)
        .map((item, index) => `${index + 1}. ${item.title}—${item.artist} [${item.platform}/${item.id}]`)
        .join('；');
      return `批量音乐搜索 ${output.results.length} 个查询：成功 ${ok.length}、失败 ${failed}；本页共 ${total} 条${key ? `（关键：${key}）` : ''}`;
    },
  });
}

/** 同时创建单条与批量工具：共享同一个上游结果池与查询引擎。 */
export function createSearchMusicTools(deps: SearchMusicDeps): SearchMusicTools {
  const engine = createSearchMusicEngine(deps);
  return {
    single: createSearchMusicToolSpec(engine),
    batch: createSearchMusicBatchToolSpec(engine),
  };
}

/** 兼容旧调用：只创建单条 search_music 工具。 */
export function createSearchMusicTool(deps: SearchMusicDeps) {
  return createSearchMusicTools(deps).single;
}
