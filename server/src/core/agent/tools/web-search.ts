/**
 * web_search / web_search_batch：联网搜索取线索。provider 为可插拔接口（web-search/ 目录，
 * 支持 Tavily / TinyFish）；key 未配置时返回降级文案，由模型改走插件搜索。
 * 结果按 query/timeRange/topic 池化缓存（20 条去重），工具按每页 5 条切片，模型只看紧凑文本。
 * 单条与批量工具共享同一个结果池缓存：批量查过的 query 翻页/重查不会再次请求 provider。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { WebSearchProvider, WebSearchResult } from '../web-search/provider.js';
import { detectSearchIntent } from '../../search/text/recency.js';
import { sliceTextSafe, toolError } from './shared.js';
import { slicePage, TtlLruCache } from './paging.js';
import { createKeyedSerializer, mapWithConcurrency } from './batch.js';

export const WEB_SEARCH_POOL_SIZE = 20;
export const WEB_SEARCH_PAGE_SIZE = 5;
export const WEB_SEARCH_CACHE_TTL_MS = 10 * 60_000;
export const WEB_SEARCH_CACHE_MAX_ENTRIES = 30;
export const WEB_SEARCH_BATCH_MAX_QUERIES = 10;
export const WEB_SEARCH_BATCH_CONCURRENCY = 2;
/** 首条结果保留最多 300 字（provider 原始 snippet 上限），便于从列表页/表格提取作品表；其余结果 120 字。 */
const WEB_SEARCH_TOP_SNIPPET_CHARS = 300;
const WEB_SEARCH_SNIPPET_CHARS = 120;

export interface WebSearchToolDeps {
  /** null = 未配置 key（工具返回降级文案，不抛） */
  webSearch: WebSearchProvider | null;
  /** 测试注入时钟；默认 Date.now */
  now?: () => number;
}

const webSearchTimeRangeSchema = z
  .enum(['day', 'week', 'month', 'year', 'all'])
  .optional()
  .describe('发布时间窗；最新/最近类查询建议传 year 或 month；all=不限');
const webSearchTopicSchema = z
  .enum(['general', 'news'])
  .optional()
  .describe('general=通用，news=新闻时效');
const webSearchPageSchema = z
  .number()
  .int()
  .min(1)
  .default(1)
  .describe('结果页（每页 5 条）；默认第 1 页');

const webSearchResultQuerySchema = z.object({
  query: z.string().min(1),
  timeRange: webSearchTimeRangeSchema,
  topic: webSearchTopicSchema,
  page: webSearchPageSchema,
});

const webSearchObjectiveSchema = z
  .string()
  .min(1)
  .max(2000)
  .refine((value) => value.trim().length > 0, { message: 'objective 不能为空白' })
  .describe(
    'Goal for this search turn; say which documents should rank first, which should be excluded, and what specific facts or figures to pull from them.',
  );

const webSearchQuerySchema = webSearchResultQuerySchema.extend({
  objective: webSearchObjectiveSchema,
});

const webSearchBatchInputSchema = z.object({
  objective: webSearchObjectiveSchema,
  queries: z
    .array(webSearchResultQuerySchema)
    .min(1)
    .max(WEB_SEARCH_BATCH_MAX_QUERIES)
    .describe('1–10 个独立查询；每个查询独立返回当前页（每页 5 条）；共用顶层 objective'),
});

type WebSearchQueryInput = {
  query: string;
  timeRange?: 'day' | 'week' | 'month' | 'year' | 'all';
  topic?: 'general' | 'news';
  page?: number;
  objective?: string;
};

interface WebSearchPageOutput {
  results: WebSearchResult[];
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
  nextPage?: number;
  cached?: boolean;
  error?: string;
}

interface WebSearchBatchItem extends WebSearchPageOutput {
  query: string;
}

interface WebSearchBatchOutput {
  results: WebSearchBatchItem[];
}

const webSearchResultSchema = z.object({
  title: z.string(),
  url: z.string(),
  snippet: z.string(),
  publishedAt: z.string().optional(),
});

const webSearchPageFields = {
  results: z.array(webSearchResultSchema),
  page: z.number().int().min(1),
  pageSize: z.number().int().min(1),
  total: z.number().int().min(0),
  hasMore: z.boolean(),
  nextPage: z.number().int().min(2).optional(),
  cached: z.boolean().optional(),
  error: z.string().optional(),
};

const webSearchPageSchemaOut = z.object(webSearchPageFields);
const webSearchBatchOutputSchema = z.object({
  results: z.array(z.object({ query: z.string().min(1), ...webSearchPageFields })),
});

function dedupeByUrl(results: WebSearchResult[]): WebSearchResult[] {
  const seen = new Set<string>();
  const out: WebSearchResult[] = [];
  for (const result of results) {
    if (seen.has(result.url)) continue;
    seen.add(result.url);
    out.push(result);
  }
  return out;
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

/** 标题/snippet 里的内嵌 URL 去掉；结果自身的 URL 单独保留给 web_fetch 读取正文。 */
function stripUrls(value: string): string {
  return value.replace(/https?:\/\/\S+/gi, '');
}

function formatPublishedDate(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const match = value.match(/\d{4}-\d{2}-\d{2}/);
  return match?.[0] ?? value;
}

function emptyPage(page: number, error: string): WebSearchPageOutput {
  return {
    results: [],
    page,
    pageSize: WEB_SEARCH_PAGE_SIZE,
    total: 0,
    hasMore: false,
    error,
  };
}

function formatPageModelText(input: WebSearchQueryInput, output: WebSearchPageOutput): string {
  if (output.error) return output.error;
  const pageCount = Math.max(1, Math.ceil(output.total / output.pageSize));
  const moreHint =
    output.hasMore && output.nextPage !== undefined
      ? `；还有更多，同 query 传 page=${output.nextPage}`
      : '';
  const cachedHint = output.cached ? '（命中缓存，未重复请求）' : '';
  const pageLabel =
    output.page <= pageCount
      ? `第 ${output.page}/${pageCount} 页`
      : `第 ${output.page} 页（共 ${pageCount} 页，已超出）`;
  const header =
    `联网搜索「${input.query}」：${pageLabel}，每页 ${output.pageSize} 条，共 ${output.total} 条` +
    `${moreHint}${cachedHint}`;
  const lines = output.results.map((result, index) => {
    const title = collapseWhitespace(stripUrls(collapseWhitespace(result.title)));
    const date = formatPublishedDate(result.publishedAt);
    const collapsedSnippet = collapseWhitespace(stripUrls(collapseWhitespace(result.snippet)));
    const url = collapseWhitespace(result.url);
    const snippetLimit = index === 0 ? WEB_SEARCH_TOP_SNIPPET_CHARS : WEB_SEARCH_SNIPPET_CHARS;
    const snippet =
      collapsedSnippet.length > snippetLimit
        ? `${sliceTextSafe(collapsedSnippet, snippetLimit)}…`
        : collapsedSnippet;
    return `${index + 1}. ${url} ${title}${date ? ` [${date}]` : ''}${snippet ? `：${snippet}` : ''}`;
  });
  const body = lines.length > 0 ? `\n${lines.join('\n')}` : '\n（本页无结果）';
  return `${header}${body}`;
}

function summarizePage(output: WebSearchPageOutput): string {
  const pageCount = Math.max(1, Math.ceil(output.total / output.pageSize));
  const titles = output.results
    .slice(0, 3)
    .map((result, index) => `${index + 1}. ${collapseWhitespace(stripUrls(collapseWhitespace(result.title)))}`)
    .join('；');
  return `联网搜索第 ${output.page}/${pageCount} 页：${output.results.length} 条线索${titles ? `（${titles}）` : ''}`;
}

function createWebSearchEngine(deps: WebSearchToolDeps) {
  const poolCache = new TtlLruCache<string, WebSearchResult[]>({
    ttlMs: WEB_SEARCH_CACHE_TTL_MS,
    maxEntries: WEB_SEARCH_CACHE_MAX_ENTRIES,
    ...(deps.now ? { now: deps.now } : {}),
  });
  const serialize = createKeyedSerializer();

  return {
    async searchOne(
      input: WebSearchQueryInput,
      abortSignal?: AbortSignal,
    ): Promise<WebSearchPageOutput> {
      const page = input.page ?? 1;
      if (!deps.webSearch) {
        return emptyPage(page, 'web 搜索未配置 api key（config/ayaka.yaml 的 agent.websearch.api_key）');
      }
      try {
        const intent = detectSearchIntent(input.query);
        const requested = input.timeRange ?? intent.timeRange;
        const timeRange = requested === 'all' ? undefined : requested;
        const normalizedQuery = collapseWhitespace(input.query);
        const normalizedObjective = input.objective ? collapseWhitespace(input.objective) : '';
        // 池 key 只用最终解析后的 timeRange：省略与显式 all（都不带时间窗）、
        // 自动识别 year 与显式 year 都应命中同一结果池；objective 影响 provider 排序意图，必须分池。
        const cacheKey = JSON.stringify([
          deps.webSearch.id,
          normalizedQuery,
          timeRange ?? '',
          input.topic ?? '',
          normalizedObjective,
        ]);
        return await serialize(cacheKey, async () => {
          let pool = poolCache.get(cacheKey);
          let cached = false;
          if (pool) {
            cached = true;
          } else {
            const raw = await deps.webSearch!.search(input.query, WEB_SEARCH_POOL_SIZE, {
              ...(timeRange ? { timeRange } : {}),
              ...(input.topic ? { topic: input.topic } : {}),
              ...(input.objective ? { objective: input.objective } : {}),
              ...(abortSignal ? { signal: abortSignal } : {}),
            });
            if (abortSignal?.aborted) {
              return emptyPage(page, '工具执行已取消');
            }
            pool = dedupeByUrl(raw).slice(0, WEB_SEARCH_POOL_SIZE);
            poolCache.set(cacheKey, pool);
          }
          const slice = slicePage(pool, page, WEB_SEARCH_PAGE_SIZE);
          return {
            results: slice.items,
            page: slice.page,
            pageSize: slice.pageSize,
            total: slice.total,
            hasMore: slice.hasMore,
            ...(slice.nextPage !== undefined ? { nextPage: slice.nextPage } : {}),
            ...(cached ? { cached: true } : {}),
          };
        });
      } catch (err) {
        return emptyPage(page, toolError(err).error);
      }
    },
  };
}

export interface WebSearchTools {
  single: ReturnType<typeof createWebSearchToolSpec>;
  batch: ReturnType<typeof createWebSearchBatchToolSpec>;
}

function createWebSearchToolSpec(engine: ReturnType<typeof createWebSearchEngine>) {
  return createTool<z.infer<typeof webSearchQuerySchema>, WebSearchPageOutput>({
    id: 'web_search',
    description:
      "Search the live web and return the most relevant URLs and content. Use for fresh information beyond the model's training data." +
      '联网搜索（Tavily/TinyFish），为“最近/流行/新出”类发现型查询取线索：歌名、番名、唱见名、新闻等。' +
      '必须传 objective：说明本轮搜索目标、应优先哪些文档/排除什么、要提取什么事实（原样透传给搜索 provider）。' +
      '返回当前页 results（title/url/snippet/publishedAt）与 page/pageSize/total/hasMore/nextPage（每页 5 条，同 query 后续页命中缓存不重复请求；默认看第 1 页，只有不够才传 page=nextPage；模型侧首条结果保留最多 300 字、其余 120 字；每条结果的 URL 会展示给模型）。' +
      'page 只切换搜索结果条目，不会展开同一网页的正文：需要完整列表/表格/正文时把结果 URL 传给 web_fetch 读取，不要靠反复换词或用摘要拼表格。' +
      '用户说“最新/最近/今年”时传 timeRange（day/week/month/year，all=不限时间窗），或省略由 query 自动判断；结果里的 publishedAt 可用于核对时效。' +
      'Web 结果只是线索，不能当可播放证据：拿到线索后必须用 search_music 回音源验证。' +
      '未配置 key/额度用尽时返回错误，改用插件搜索与已有知识，并告知用户。',
    inputSchema: webSearchQuerySchema,
    outputSchema: webSearchPageSchemaOut,
    maxOutputBytes: 8 * 1024,
    cacheTtlMs: WEB_SEARCH_CACHE_TTL_MS,
    execute: async (input, options): Promise<WebSearchPageOutput> =>
      engine.searchOne(input, options.abortSignal),
    toModelOutput: ({ input, output }) => ({
      type: 'text',
      value: formatPageModelText(input, output),
    }),
    summarize: (output) => summarizePage(output),
  });
}

function createWebSearchBatchToolSpec(engine: ReturnType<typeof createWebSearchEngine>) {
  return createTool<z.infer<typeof webSearchBatchInputSchema>, WebSearchBatchOutput>({
    id: 'web_search_batch',
    description:
      '批量联网搜索（Tavily/TinyFish，live web search）：一次提交 1–10 个独立查询（每个可带 query/timeRange/topic/page），顶层必填 objective 描述本批搜索的目标/优先来源/要提取的事实并原样透传给每个子查询；受控并发执行，逐查询返回当前页 results 与分页信息/错误；某个查询失败不影响其余。' +
      '与 web_search 共享结果池缓存与分页（同一 query 已查过不会重复请求 provider；每条结果含 URL 可供 web_fetch 读取正文）。' +
      '用于完整目录/多作品任务中同时补齐多部作品的主题歌线索：已由 search_music 验证通过的作品不要重复查；某个 query 第一页已足够就不要再翻页或换词重搜。' +
      '需要完整列表/表格/正文时用 web_fetch 读结果 URL，不要用 snippet 拼表格。' +
      'Web 结果只是线索，不能当可播放证据，必须回 search_music / search_music_batch 验证。',
    inputSchema: webSearchBatchInputSchema,
    outputSchema: webSearchBatchOutputSchema,
    timeoutMs: 60_000,
    cacheTtlMs: WEB_SEARCH_CACHE_TTL_MS,
    cacheIf: (output) => output.results.every((item) => !item.error),
    maxOutputBytes: 48 * 1024,
    execute: async (input, options): Promise<WebSearchBatchOutput> => {
      const results = await mapWithConcurrency(
        input.queries,
        WEB_SEARCH_BATCH_CONCURRENCY,
        async (queryInput): Promise<WebSearchBatchItem> => {
          const page = queryInput.page ?? 1;
          if (options.abortSignal?.aborted) {
            return {
              query: queryInput.query,
              ...emptyPage(page, '工具执行已取消'),
            };
          }
          const output = await engine
            .searchOne({ ...queryInput, objective: input.objective }, options.abortSignal)
            .catch((err): WebSearchPageOutput => emptyPage(page, toolError(err).error));
          return { query: queryInput.query, ...output };
        },
      );
      return { results };
    },
    toModelOutput: ({ output }) => {
      const blocks = output.results.map((item, index) => {
        const header = `【查询 ${index + 1}/${output.results.length}】${item.query}`;
        const body = formatPageModelText({ query: item.query, page: item.page }, item);
        return `${header}\n${body}`;
      });
      return {
        type: 'text',
        value: `批量联网搜索 ${output.results.length} 个查询：\n${blocks.join('\n\n')}`,
      };
    },
    summarize: (output) => {
      const ok = output.results.filter((item) => !item.error);
      const failed = output.results.length - ok.length;
      const total = ok.reduce((sum, item) => sum + item.results.length, 0);
      const titles = ok
        .flatMap((item) => item.results.slice(0, 1))
        .slice(0, 3)
        .map((result, index) => `${index + 1}. ${collapseWhitespace(stripUrls(collapseWhitespace(result.title)))}`)
        .join('；');
      return `批量联网搜索 ${output.results.length} 个查询：成功 ${ok.length}、失败 ${failed}；本页共 ${total} 条线索${titles ? `（${titles}）` : ''}`;
    },
  });
}

/** 同时创建单条与批量工具：共享同一个结果池缓存与查询引擎。 */
export function createWebSearchTools(deps: WebSearchToolDeps): WebSearchTools {
  const engine = createWebSearchEngine(deps);
  return {
    single: createWebSearchToolSpec(engine),
    batch: createWebSearchBatchToolSpec(engine),
  };
}

/** 兼容旧调用：只创建单条 web_search 工具。 */
export function createWebSearchTool(deps: WebSearchToolDeps) {
  return createWebSearchTools(deps).single;
}
