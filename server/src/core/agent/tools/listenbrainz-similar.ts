/**
 * listenbrainz_similar：ListenBrainz 协同过滤的相似艺人线索。
 *
 * 只返回艺人级邻居，不返回曲目；候选必须再用 search_music / collect_tracks
 * 回音源验证。冷门艺人没有邻居时返回空列表与说明，不当作工具失败。
 */
import { z } from 'zod';
import type { ListenbrainzSimilarResult } from '../knowledge/providers/listenbrainz.js';
import { createTool } from './spec.js';
import { toolError } from './shared.js';

export interface ListenbrainzSimilarToolDeps {
  knowledge: {
    similarArtists(artist: string, limit?: number): Promise<ListenbrainzSimilarResult>;
  } | null;
}

const seedArtistSchema = z.object({
  name: z.string(),
  mbid: z.string().optional(),
  error: z.string().optional(),
});

const similarArtistSchema = z.object({
  name: z.string(),
  mbid: z.string().optional(),
  match: z.number(),
  score: z.number().optional(),
  type: z.string().optional(),
  comment: z.string().optional(),
  from: z.string().optional(),
});

export function createListenbrainzSimilarTool(deps: ListenbrainzSimilarToolDeps) {
  return createTool({
    id: 'listenbrainz_similar',
    description:
      '用 ListenBrainz 协同过滤找相似艺人（免费、无需 key；艺人级，不是曲目级）。' +
      '输入种子艺人名，内部经 MusicBrainz 解析 MBID，返回相似艺人、相似度、类型与来源种子；' +
      '适合需要扩展同 Producer/同场景新面孔时。' +
      '结果只是线索，必须再用 search_music / collect_tracks 在音源里验证；冷门艺人可能没有邻居，改用 analyze_track 的风格标签与平台标签。',
    inputSchema: z.object({
      artist: z.string().min(1).describe('种子艺人名；支持「すりぃ/ねね」「A feat. B」这类多艺人'),
      limit: z.number().int().min(1).max(20).default(10),
    }),
    outputSchema: z.object({
      seedArtists: z.array(seedArtistSchema),
      artists: z.array(similarArtistSchema),
      errors: z.record(z.string(), z.string()),
      notes: z.string().optional(),
    }),
    timeoutMs: 30_000,
    cacheTtlMs: 30 * 60_000,
    execute: async (input) => {
      if (!deps.knowledge) {
        return {
          seedArtists: [],
          artists: [],
          errors: {
            listenbrainz:
              'ListenBrainz 不可用（外部查询未启用或 provider 未配置）；改用 analyze_track 与音源搜索',
          },
          notes: '本次没有外部相似艺人线索。',
        };
      }
      try {
        const result = await deps.knowledge.similarArtists(input.artist, input.limit);
        const notes: string[] = [];
        if (result.artists.length === 0) {
          notes.push(
            'ListenBrainz 没有该艺人的协同过滤邻居；改用 analyze_track 的 styleTags、平台标签或 web_search 找场景线索。',
          );
        }
        const failedSeeds = result.seedArtists.filter((seed) => seed.error);
        if (failedSeeds.length > 0) {
          notes.push(
            `部分种子未解析：${failedSeeds
              .map((seed) => `${seed.name}（${seed.error ?? '未知原因'}）`)
              .join('；')}`,
          );
        }
        return {
          ...result,
          ...(notes.length > 0 ? { notes: notes.join(' ') } : {}),
        };
      } catch (err) {
        return {
          seedArtists: [],
          artists: [],
          errors: { listenbrainz: toolError(err).error },
          notes: 'ListenBrainz 查询失败；改用 analyze_track 与音源搜索。',
        };
      }
    },
    toModelOutput: ({ output }) => {
      const lines = output.artists.map((artist, index) => {
        const meta = [
          `相似度 ${Math.round(artist.match * 100)}%`,
          artist.type ?? '',
          artist.from ? `来自 ${artist.from}` : '',
          artist.comment ?? '',
        ]
          .filter(Boolean)
          .join('；');
        return `${index + 1}. ${artist.name}${meta ? `（${meta}）` : ''}`;
      });
      return {
        type: 'text',
        value: [
          output.artists.length > 0
            ? `ListenBrainz 相似艺人 ${output.artists.length} 个（艺人级线索，不是曲目）：`
            : 'ListenBrainz 没有返回相似艺人。',
          ...lines,
          output.notes ?? '',
          Object.keys(output.errors).length > 0
            ? `失败：${JSON.stringify(output.errors)}`
            : '',
          '下一步：挑 2–3 个名字作为 query 交给 collect_tracks，回音源验证。',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) => `相似艺人 ${output.artists.length} 个`,
  });
}
