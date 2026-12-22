/**
 * find_playable_alternative：为 VIP/不可播/术曲原曲找播客、视频源、翻唱等替代。
 *
 * 只做搜索元数据 + 排序，不调用 getMediaSource（避免上游风控与额外延迟）。
 * 术曲在全局偏好开启时自动使用 cover 模式：优先「歌ってみた/翻唱」，压低原曲。
 */
import { z } from 'zod';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { createTool } from './spec.js';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import { rankAlternatives } from '../../search/ranking/alternative.js';
import { isVocaloidText } from '../../search/text/signals.js';
import { sourcePolicyEntry, type SourcePolicy } from '../../plugin-host/source-policy.js';
import { READ_TOOL_CACHE_TTL_MS, slimMusicItem, slimMusicItemSchema } from './shared.js';

export interface FindPlayableAlternativeDeps {
  searchAll(
    query: string,
    page: number,
    type: 'music' | 'podcast',
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  /** 全局术曲偏好：开时对 Vocaloid 歌自动 cover 模式（显式 preference=original 除外） */
  vocaloidCoverOnly?: boolean;
  /** 插件 manifest 声明的替代源角色/优先级；缺省时按普通音乐源处理。 */
  sourcePolicy?: SourcePolicy;
}

const candidateSchema = slimMusicItemSchema.extend({
  score: z.number(),
  verdict: z.enum(['exact', 'cover', 'alternate', 'unrelated']),
  reasons: z.array(z.string()),
});

export function createFindPlayableAlternativeTool(deps: FindPlayableAlternativeDeps) {
  return createTool({
    id: 'find_playable_alternative',
    description:
      '为不可播放/VIP/术曲原曲找替代源：搜索网易云播客、B 站搬运、人声翻唱等，按标题/艺人/时长/来源角色/版本排序，' +
      '返回 originals（原曲/不可播参考）与 candidates（exact/cover/alternate + score/reasons）。' +
      'preference=cover 优先歌ってみた/翻唱并压低 Vocaloid 原曲；original 优先原曲；any 不限定。' +
      '只做搜索期判断，不实际解析播放地址，不保证取流成功；推荐前如实标注翻唱/伴奏/Live/切片等版本差异。' +
      '没有候选时不要反复搜原曲，换日文/中文标题或去掉艺人名再试，或用 web_search 找搬运。',
    inputSchema: z.object({
      title: z.string().min(1).describe('原曲标题'),
      artist: z.string().optional().describe('原曲艺人'),
      duration: z.number().positive().optional().describe('原曲时长（秒），用于排序'),
      preference: z
        .enum(['original', 'cover', 'any'])
        .optional()
        .describe('original=原曲，cover=优先人声翻唱，any=不限定；术曲建议 cover'),
      limit: z.number().int().min(1).max(20).default(10),
    }),
    outputSchema: z.object({
      query: z.string(),
      preference: z.enum(['original', 'cover', 'any']),
      originals: z.array(slimMusicItemSchema),
      candidates: z.array(candidateSchema),
      errors: z.record(z.string(), z.string()),
      notes: z.string().optional(),
    }),
    timeoutMs: 25_000,
    cacheTtlMs: READ_TOOL_CACHE_TTL_MS,
    maxOutputBytes: 8 * 1024,
    execute: async (input, options: { abortSignal?: AbortSignal } = {}) => {
      const base = [input.title, input.artist].filter(Boolean).join(' ').trim();
      const isVocaloid = deps.vocaloidCoverOnly && isVocaloidText(`${input.title} ${input.artist ?? ''}`);
      // 全局术曲偏好优先：除非用户明确要原曲，否则 Vocaloid 查询强制 cover。
      const preference =
        isVocaloid && input.preference !== 'original'
          ? 'cover'
          : (input.preference ?? 'any');
      const errors: Record<string, string> = {};
      const items: MusicItem[] = [];

      const collect = (response: SearchAllResponse): MusicItem[] => {
        for (const source of response.sources) {
          if (source.status !== 'ok' && source.error) errors[source.platform] = source.error;
        }
        return response.music;
      };

      try {
        // 播客单集标题通常含歌名、不含艺人名；用 base 搜会把「Snow halation μ's」
        // 匹配到 Snow Man 一类频道。标题足够长时只搜标题。
        // raw=true 跳过 searchAll 的 web/agent 过滤，交给 rankAlternatives 的 alternative profile。
        const podcastQuery = input.title.length >= 4 ? input.title : base;
        const signal = options.abortSignal;
        const [music, podcast] = await Promise.all([
          deps.searchAll(base, 1, 'music', undefined, {
            limit: 30,
            judge: false,
            raw: true,
            ...(signal ? { signal } : {}),
          }),
          deps.searchAll(podcastQuery, 1, 'podcast', undefined, {
            limit: 15,
            judge: false,
            raw: true,
            ...(signal ? { signal } : {}),
          }),
        ]);
        items.push(...collect(music), ...collect(podcast));
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        errors.search = message;
        return {
          query: base,
          preference,
          originals: [],
          candidates: [],
          errors,
          notes: `检索失败：${message}`,
        };
      }

      const ranked = await rankAlternatives(items, {
        title: input.title,
        ...(input.artist ? { artist: input.artist } : {}),
        ...(input.duration ? { duration: input.duration } : {}),
        preference,
        limit: input.limit,
        ...(deps.sourcePolicy ? { sourcePolicy: deps.sourcePolicy } : {}),
      });

      // 术曲翻唱：首轮没有翻唱候选时再补一次「歌ってみた」检索（最多一次，防扇出）。
      let finalRanked = ranked;
      if (preference === 'cover' && !ranked.candidates.some((candidate) => candidate.verdict === 'cover')) {
        try {
          const cover = await deps.searchAll(`${base} 歌ってみた`, 1, 'music', undefined, {
            limit: 20,
            judge: false,
            raw: true,
            ...(options.abortSignal ? { signal: options.abortSignal } : {}),
          });
          finalRanked = await rankAlternatives([...items, ...collect(cover)], {
            title: input.title,
            ...(input.artist ? { artist: input.artist } : {}),
            ...(input.duration ? { duration: input.duration } : {}),
            preference,
            limit: input.limit,
            ...(deps.sourcePolicy ? { sourcePolicy: deps.sourcePolicy } : {}),
          });
        } catch (err) {
          errors.coverSearch = err instanceof Error ? err.message : String(err);
        }
      }

      const candidatePlatforms = new Set(finalRanked.candidates.map((candidate) => candidate.platform));
      const alternativeNames = [...candidatePlatforms]
        .map((platform) => sourcePolicyEntry(deps.sourcePolicy, platform))
        .filter((source) => source.role === 'podcast' || source.role === 'video')
        .map((source) => source.displayName ?? (source.role === 'podcast' ? '播客' : '视频源'));
      const notes =
        finalRanked.candidates.length === 0
          ? '没有找到足够相关的替代条目；可换用日文/中文标题、去掉艺人名再搜，或直接用 web_search 找搬运。'
          : finalRanked.originals.some((item) => item.playable === false)
            ? alternativeNames.length > 0
              ? `原曲被标记为不可播放；候选包含 ${[...new Set(alternativeNames)].join(' / ')} 等替代源，播放前请确认版本。`
              : '原曲被标记为不可播放；当前只有翻唱/其他版本，未找到播客或视频搬运。'
            : undefined;

      return {
        query: base,
        preference,
        originals: finalRanked.originals.map(slimMusicItem),
        candidates: finalRanked.candidates.map((candidate) => ({
          ...slimMusicItem(candidate),
          score: candidate.score,
          verdict: candidate.verdict,
          reasons: candidate.reasons,
        })),
        errors,
        ...(notes ? { notes } : {}),
      };
    },
    toModelOutput: ({ output }) => {
      const lines = output.candidates.slice(0, 10).map((candidate, index) => {
        const flags = [
          candidate.playable === false ? '不可播放' : '',
          candidate.verdict === 'cover' ? '翻唱' : '',
          candidate.reasons.slice(0, 2).join('/'),
        ]
          .filter(Boolean)
          .join('；');
        return `${index + 1}. [${candidate.platform}/${candidate.id}] ${candidate.title} — ${candidate.artist}${
          flags ? `（${flags}）` : ''
        }`;
      });
      return {
        type: 'text',
        value: [
          `查询：${output.query}（preference=${output.preference}）`,
          output.originals.length > 0
            ? `原曲/不可播：${output.originals.map((item) => item.title).join('、')}`
            : '',
          ...lines,
          output.notes ?? '',
          Object.keys(output.errors).length > 0 ? `错误：${JSON.stringify(output.errors)}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) => {
      const top = output.candidates
        .slice(0, 3)
        .map((candidate) => `${candidate.title} — ${candidate.artist} [${candidate.platform}/${candidate.id}]`)
        .join('；');
      return `替代候选 ${output.candidates.length} 条${top ? `：${top}` : ''}`;
    },
  });
}
