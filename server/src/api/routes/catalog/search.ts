import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { SearchService } from '../../../core/search/sources/service.js';
import { detectSearchIntent, resolveTimeRange } from '../../../core/search/text/recency.js';

const querySchema = z.object({
  q: z.string().min(1),
  type: z.enum(['music', 'album', 'artist', 'podcast']).default('music'),
  page: z.coerce.number().int().min(1).default(1),
  platforms: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
  sort: z.enum(['relevance', 'latest', 'popular']).optional(),
  timeRange: z.enum(['week', 'month', 'year', 'all']).optional(),
});

function searchOptions(query: z.output<typeof querySchema>) {
  const intent = detectSearchIntent(query.q);
  const explicitSort = query.sort !== undefined;
  const sort = query.sort ?? intent.sort;
  // 显式点“最新发布”只是排序，不偷偷加“近一年”过滤；查询意图（“最近/今年”）才自动加时间窗。
  const timeRange =
    query.timeRange ?? (!explicitSort && sort === 'latest' ? intent.timeRange ?? 'year' : undefined);
  const range = resolveTimeRange(timeRange);
  const publishedAfter =
    sort === 'latest'
      ? (query.timeRange
          ? range.publishedAfter
          : explicitSort
            ? undefined
            : intent.publishedAfter ?? range.publishedAfter)
      : range.publishedAfter;
  const publishedBefore = sort === 'latest' && !query.timeRange && !explicitSort
    ? intent.publishedBefore
    : undefined;
  return {
    sort,
    timeRange,
    ...(publishedAfter !== undefined ? { publishedAfter } : {}),
    ...(publishedBefore !== undefined ? { publishedBefore } : {}),
  };
}

export function registerSearchRoutes(app: FastifyInstance, search: SearchService): void {
  app.get('/api/search', async (req) => {
    const query = querySchema.parse(req.query);
    const options = searchOptions(query);
    return search.search({
      query: query.q,
      page: query.page,
      type: query.type,
      ...(query.platforms
        ? {
            platforms: query.platforms
              .split(',')
              .map((s) => s.trim())
              .filter(Boolean),
          }
        : {}),
      profile: 'web',
      ...(options.sort ? { sort: options.sort } : {}),
      ...(options.publishedAfter !== undefined ? { publishedAfter: options.publishedAfter } : {}),
      ...(options.publishedBefore !== undefined ? { publishedBefore: options.publishedBefore } : {}),
      ...(query.limit !== undefined ? { limit: query.limit } : {}),
      includeTail: false,
    });
  });
}


const streamQuerySchema = querySchema;

/** NDJSON 增量搜索：start → source（每源完成即推送）→ done（最终排序结果）。 */
export function registerSearchStreamRoute(app: FastifyInstance, search: SearchService): void {
  app.get('/api/search/stream', async (req, reply) => {
    const query = streamQuerySchema.parse(req.query);
    reply.hijack();
    reply.raw.writeHead(200, {
      'content-type': 'application/x-ndjson; charset=utf-8',
      'cache-control': 'no-cache',
      connection: 'keep-alive',
    });
    const abort = new AbortController();
    reply.raw.on('close', () => abort.abort(new Error('客户端已断开')));
    const write = (value: unknown): void => {
      if (!reply.raw.destroyed) reply.raw.write(`${JSON.stringify(value)}\n`);
    };
    const options = searchOptions(query);
    write({
      type: 'start',
      query: query.q,
      page: query.page,
      searchType: query.type,
      sort: options.sort,
    });
    try {
      const result = await search.search({
        query: query.q,
        page: query.page,
        type: query.type,
        ...(query.platforms
          ? {
              platforms: query.platforms
                .split(',')
                .map((s) => s.trim())
                .filter(Boolean),
            }
          : {}),
        profile: 'web',
        ...(options.sort ? { sort: options.sort } : {}),
        ...(options.publishedAfter !== undefined ? { publishedAfter: options.publishedAfter } : {}),
        ...(options.publishedBefore !== undefined ? { publishedBefore: options.publishedBefore } : {}),
        ...(query.limit !== undefined ? { limit: query.limit } : {}),
        includeTail: false,
        signal: abort.signal,
        onSource: (source) => write({ type: 'source', source }),
      });
      write({ type: 'done', result });
    } catch (err) {
      write({ type: 'error', error: err instanceof Error ? err.message : String(err) });
    } finally {
      if (!reply.raw.destroyed) reply.raw.end();
    }
  });
}
