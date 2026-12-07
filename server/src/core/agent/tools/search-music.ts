/**
 * search_music 工具：在音源插件里检索可播放条目。
 * 实现保持薄——参数适配 + 调用编排 + 错误归一，检索经 PluginManager.searchAll
 * （跨源去重、来源交错、不可播放沉底、deadline、60s 缓存、单插件故障隔离都已在管理器内）。
 */
import { createTool } from './spec.js';
import { z } from 'zod';
import type { SearchSort, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import {
  detectSearchIntent,
  resolveTimeRange,
  type RecencyTimeRange,
} from '../../search/text/recency.js';
import { SEARCH_MUSIC_MAX_ITEMS, formatSlimItemsForModel, slimMusicItem, slimMusicItemSchema, toolError } from './shared.js';

export interface SearchMusicDeps {
  searchAll(
    query: string,
    page: number,
    type: SearchType,
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
}

export function createSearchMusicTool(deps: SearchMusicDeps) {
  return createTool({
    id: 'search_music',
    description:
      '在音源插件（网易云音乐/网易云播客/B站等）里按关键词检索音乐/播客条目；跨源去重、来源交错、不可播放条目沉底，并默认过滤伴奏/纯音乐/器乐改编/卡拉OK/切片与听书类噪音。' +
      '已知歌名/歌手/番名时直接用；发现型查询先拿到线索再用它验证可播放性。' +
      'type=podcast 只返回单集，不返回播客频道容器；找唱见/VTuber/歌枠合集频道用 search_artists。' +
      '用户说“最新/最近/今年/热门”时传 sort=latest/popular，并可传 timeRange 限定时间窗；B 站会按发布时间过滤，网易云可能没有发布日期。' +
      '返回 items（platform/id/title/artist/publishedAt/playable 等）、truncated/nextPage、sourceCounts、filteredCount/versionFilteredCount（已剔除的听书/版本类条数）与 sourceErrors（某源超时/报错）。' +
      '一批结果多数 playable=false 时不要逐首换歌名重搜原曲，改用 find_playable_alternative。',
    inputSchema: z.object({
      query: z.string().min(1).describe('检索词（中日英均可，尽量用作品名/艺术家名）'),
      type: z.enum(['music', 'podcast']).default('music').describe('music=单曲，podcast=播客单集'),
      platforms: z.array(z.string()).optional().describe('限定搜索的插件平台标识列表，缺省全部'),
      sort: z
        .enum(['relevance', 'latest', 'popular'])
        .optional()
        .describe('排序：relevance=综合（默认），latest=最新发布，popular=最热；缺省会按 query 关键词自动判断'),
      timeRange: z
        .enum(['week', 'month', 'year', 'all'])
        .optional()
        .describe('发布时间窗；latest 且未传时默认 year；all=不限'),
      page: z.number().int().min(1).default(1),
    }),
    outputSchema: z.object({
      items: z.array(slimMusicItemSchema),
      truncated: z.boolean(),
      /** 还有下一页时给出下一页页码，模型可继续检索 */
      nextPage: z.number().int().min(2).optional(),
      /** head 段各来源条数（来源多样性由聚合层保证） */
      sourceCounts: z.record(z.string(), z.number()),
      /** 被剔除的听书类/版本噪音条数（有声书、伴奏、纯音乐、器乐改编等） */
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
    }),
    execute: async (input, options: { abortSignal?: AbortSignal } = {}) => {
      try {
        const intent = detectSearchIntent(input.query);
        const sort: SearchSort = input.sort ?? intent.sort ?? 'relevance';
        const timeRange: RecencyTimeRange | 'all' | undefined =
          input.timeRange ?? (sort === 'latest' ? intent.timeRange ?? 'year' : undefined);
        const rangeWindow = resolveTimeRange(timeRange);
        const publishedAfter =
          sort === 'latest'
            ? (input.timeRange ? rangeWindow.publishedAfter : intent.publishedAfter ?? rangeWindow.publishedAfter)
            : rangeWindow.publishedAfter;
        const publishedBefore = sort === 'latest' && !input.timeRange ? intent.publishedBefore : undefined;
        const res = await deps.searchAll(input.query, input.page, input.type, input.platforms, {
          limit: SEARCH_MUSIC_MAX_ITEMS,
          includeTail: false,
          profile: 'agent',
          ...(options.abortSignal ? { signal: options.abortSignal } : {}),
          ...(sort !== 'relevance' ? { sort } : {}),
          ...(publishedAfter !== undefined ? { publishedAfter } : {}),
          ...(publishedBefore !== undefined ? { publishedBefore } : {}),
        });
        const items = res.music.slice(0, SEARCH_MUSIC_MAX_ITEMS);
        const sourceErrors: Record<string, string> = {};
        let hasMorePages = false;
        for (const source of res.sources) {
          if (source.status !== 'ok' && source.error) sourceErrors[source.platform] = source.error;
          if (source.status === 'ok' && source.isEnd === false) hasMorePages = true;
        }
        const truncated = res.availableCount > items.length || hasMorePages;
        return {
          items: items.map(slimMusicItem),
          truncated,
          ...(truncated ? { nextPage: input.page + 1 } : {}),
          sourceCounts: res.sourceCounts ?? {},
          filteredCount: res.filteredCount ?? 0,
          versionFilteredCount: res.versionFilteredCount ?? 0,
          ...(sort !== 'relevance' ? { appliedSort: sort } : {}),
          ...(timeRange ? { appliedTimeRange: timeRange } : {}),
          sourceErrors,
          deadlineExceeded: res.deadlineExceeded,
        };
      } catch (err) {
        return {
          items: [],
          truncated: false,
          sourceCounts: {},
          filteredCount: 0,
          versionFilteredCount: 0,
          appliedSort: undefined,
          appliedTimeRange: undefined,
          sourceErrors: {},
          deadlineExceeded: false,
          ...toolError(err),
        };
      }
    },
    toModelOutput: ({ output }) => {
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
      return {
        type: 'text',
        value:
          `共 ${output.items.length} 条（来源：${JSON.stringify(output.sourceCounts)}${
            output.truncated ? `，还有更多，nextPage=${(output as { nextPage?: number }).nextPage}` : ''
          }${
            output.filteredCount > 0
              ? `，已过滤听书/伴奏/器乐等 ${output.filteredCount} 条${
                  output.versionFilteredCount ? `（其中版本类 ${output.versionFilteredCount} 条）` : ''
                }`
              : ''
          }）${applied}\n` +
          formatSlimItemsForModel(output.items, SEARCH_MUSIC_MAX_ITEMS) +
          (output.deadlineExceeded
            ? '\n注意：搜索总 deadline 已到，结果可能缺少慢源；不要为了“更全”反复重搜，必要时只针对缺失来源补一次。'
            : '') +
          vipHint,
      };
    },
  });
}
