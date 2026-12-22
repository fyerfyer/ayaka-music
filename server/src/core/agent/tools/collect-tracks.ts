/**
 * collect_tracks：Skill 驱动的候选收集器。
 *
 * 只做确定性工作：执行 Agent 给的互补检索词、合并去重、硬过滤、配额。
 * 不读品味档案、不生成检索词、不做口味打分/MMR/Jev 声线；这些由 discovery / similar-music Skills 决定。
 */
import { z } from 'zod';
import type { MusicItem, SearchSort } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import { isAudiobookNoise } from '../../search/filters/audiobook.js';
import { detectVersions, type VersionFlag } from '../../search/song-versions/index.js';
import { resolveTimeRange } from '../../search/text/recency.js';
import { AI_COVER_RE, SYNTHETIC_VOICE_RE } from '../../search/text/signals.js';
import {
  artistKey,
  canonicalWorkTitle,
  sameRecording,
  sameWork,
  workKey,
} from '../../search/text/work.js';
import { textSimilarity } from '../../search/text/similarity.js';
import { createTool } from './spec.js';
import { READ_TOOL_CACHE_TTL_MS, slimMusicItemSchema } from './shared.js';

const queryListSchema = z.array(z.string().min(1)).min(1).max(10);

const inputSchema = z.object({
  queries: queryListSchema.describe('2–10 个互补检索词：种子标题/艺人、Producer、场景、曲风、ListenBrainz 邻居等'),
  platforms: z.array(z.string()).optional().describe('限定音源；缺省用所有已启用搜索源'),
  perQueryLimit: z.number().int().min(1).max(30).default(12),
  limit: z.number().int().min(1).max(50).default(30),
  sort: z.enum(['relevance', 'latest', 'popular']).optional(),
  timeRange: z.enum(['week', 'month', 'year', 'all']).optional(),
  preferCover: z.boolean().optional().describe('用户明确要翻唱时传 true；会额外压掉 Remix'),
  filters: z
    .object({
      audiobook: z.boolean().default(true),
      instrumental: z.boolean().default(true),
      synthetic: z.boolean().default(false).describe('过滤 VOCALOID/UTAU 合成音原曲；AI 翻唱不受影响'),
      aiCover: z.boolean().default(true).describe('是否保留 AI 翻唱；false 时排除 AI Cover'),
      clip: z.boolean().default(true),
      live: z.boolean().default(false),
      minDurationSec: z.number().min(0).max(3600).default(60),
      maxDurationSec: z.number().min(0).max(36_000).default(0),
    })
    .optional(),
  styleTags: z
    .array(z.string().min(1))
    .max(12)
    .optional()
    .describe('analyze_track 的 styleTags/moods；用于给候选标注 styleMatch，不做硬过滤'),
  seed: z
    .object({
      platform: z.string().optional(),
      id: z.string().optional(),
      title: z.string().optional(),
      artist: z.string().optional(),
    })
    .optional()
    .describe('种子曲目；有 platform/id 时优先从本地索引还原标题/艺人'),
  requireSeedMatch: z.boolean().default(false).describe('严格模式：只保留标题或艺人命中 seed 的候选'),
  requirePlayable: z
    .boolean()
    .default(false)
    .describe('只保留 playable!=false 的条目；用户明确要“能直接听/可播放”时传 true'),
  allowSameSeed: z.boolean().default(false).describe('允许返回 seed 的 platform:id 本身'),
  exclude: z
    .object({
      artists: z.array(z.string()).optional(),
      platforms: z.array(z.string()).optional(),
      ids: z.array(z.string()).optional().describe('上一批的 platform:id，用于“换一批”'),
    })
    .optional(),
  maxPerArtist: z.number().int().min(1).max(10).default(2),
  maxPerWork: z.number().int().min(1).max(20).default(1),
  maxPerRecording: z.number().int().min(1).max(5).default(1),
  familiarArtists: z
    .array(z.string().min(1))
    .max(50)
    .optional()
    .describe('用户常听/喜欢艺人（taste_profile.familiarArtists）；只用于诊断和可选配额'),
  maxFamiliarShare: z
    .number()
    .min(0)
    .max(1)
    .default(1)
    .describe('常听艺人占比上限；默认 1=关闭，用户要“换一批/更多新面孔”时传 0.6'),
  maxPerFamiliarArtist: z
    .number()
    .int()
    .min(1)
    .max(20)
    .default(10)
    .describe('单个常听艺人出现上限；默认 10=关闭，用户要换一批时传 2'),
  maxSeedAdjacent: z
    .number()
    .min(0)
    .max(1)
    .default(1)
    .describe('种子同源（同曲/同艺人/种子 query）占比上限；默认 1=关闭，用户要换一批时传 0.4'),
});

const outputSchema = z.object({
  items: z.array(
    slimMusicItemSchema.extend({
      provenance: z.array(z.string()),
      workKey: z.string(),
      flags: z.array(z.string()),
      seedTitleMatch: z.number(),
      seedArtistMatch: z.number(),
      sameSeed: z.boolean(),
      styleMatch: z.number(),
      familiar: z.boolean(),
      seedAdjacent: z.boolean(),
    }),
  ),
  diagnostics: z.object({
    queries: z.array(z.string()),
    candidateCount: z.number(),
    filteredCount: z.number(),
    workFiltered: z.number(),
    recordingFiltered: z.number(),
    artistFiltered: z.number(),
    seedFiltered: z.number(),
    familiarFiltered: z.number(),
    seedAdjacentFiltered: z.number(),
    playableFiltered: z.number(),
    playableReplaced: z.number(),
    playableCount: z.number(),
    unplayableCount: z.number(),
    playableShare: z.number(),
    sourceCounts: z.record(z.string(), z.number()),
    searchMs: z.number(),
    diversity: z.object({
      uniqueArtists: z.number(),
      newArtistCount: z.number(),
      familiarCount: z.number(),
      seedAdjacentCount: z.number(),
      familiarShare: z.number(),
      seedAdjacentShare: z.number(),
      topFamiliarArtist: z.string().optional(),
    }),
  }),
  errors: z.record(z.string(), z.string()),
  notes: z.string().optional(),
});

export interface CollectTracksDeps {
  searchAll(
    query: string,
    page: number,
    type: 'music',
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  resolveItem?: (platform: string, id: string) => MusicItem | null;
  now?: () => number;
}

interface Accumulated {
  item: MusicItem;
  rrf: number;
  provenance: Set<string>;
}

function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = [];
  let index = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const current = index;
      index += 1;
      if (current >= items.length) return;
      out[current] = await fn(items[current]!);
    }
  }
  return Promise.all(
    Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => worker()),
  ).then(() => out);
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function splitArtistKeys(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[/、,&＆×+＋]|\bfeat\.?\b|\bft\.?\b|\s+x\s+/i)
        .map((part) => artistKey(part))
        .filter(Boolean),
    ),
  ];
}

function artistKeys(item: MusicItem): string[] {
  return splitArtistKeys(item.artist);
}

/** 常听艺人匹配：CJK 用子串，拉丁短名用词边界，避免 en. 命中 energy。 */
function familiarMatches(item: MusicItem, familiarArtists: string[] | undefined): string[] {
  if (!familiarArtists || familiarArtists.length === 0) return [];
  const text = `${item.title} ${item.artist}`.normalize('NFKC').toLowerCase();
  const words = new Set(text.split(/[^\p{L}\p{N}]+/u).filter(Boolean));
  const normalizedText = normalized(text);
  return familiarArtists.filter((name) => {
    const norm = normalized(name);
    if (!norm) return false;
    if (/^[a-z0-9.&' -]+$/i.test(name.normalize('NFKC'))) {
      const tokens = name
        .normalize('NFKC')
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean);
      if (tokens.length === 0) return false;
      if (tokens.every((token) => words.has(token))) return true;
      return norm.length >= 6 && normalizedText.includes(norm);
    }
    return normalizedText.includes(norm);
  });
}

function extraTags(extra: Record<string, unknown> | undefined): string[] {
  const raw = extra?.tags;
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === 'string');
  if (typeof raw === 'string') return raw.split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean);
  return [];
}

function styleMatchScore(item: MusicItem, styleTags: string[] | undefined): number {
  if (!styleTags || styleTags.length === 0) return 0;
  const tags = extraTags(item.extra).join(' ');
  const text = normalized(`${item.title} ${item.artist} ${tags}`);
  let hits = 0;
  for (const tag of styleTags) {
    const value = normalized(tag);
    if (value.length >= 2 && text.includes(value)) hits += 1;
  }
  return Math.min(100, hits * 25);
}

function seedTitleScore(title: string, seedTitle: string | undefined): number {
  if (!seedTitle?.trim()) return 0;
  const item = canonicalWorkTitle(title) || title;
  const seed = canonicalWorkTitle(seedTitle) || seedTitle;
  const a = normalized(item);
  const b = normalized(seed);
  if (!a || !b) return 0;
  if (a === b) return 100;
  if (a.includes(b) || b.includes(a)) return 60;
  const similarity = textSimilarity(item, seed);
  if (similarity >= 0.82) return 40;
  if (similarity >= 0.65) return 25;
  return 0;
}

function playableBonus(item: MusicItem): number {
  return item.playable === true ? 0.006 : item.playable === false ? -0.006 : 0;
}

function seedArtistScore(item: MusicItem, seedArtist: string | undefined): number {
  const keys = seedArtist ? splitArtistKeys(seedArtist) : [];
  if (keys.length === 0) return 0;
  if (keys.some((key) => normalized(item.artist).includes(key))) return 100;
  if (keys.some((key) => normalized(item.title).includes(key))) return 70;
  return 0;
}

export function createCollectTracksTool(deps: CollectTracksDeps) {
  return createTool({
    id: 'collect_tracks',
    description:
      '执行 Agent 给出的互补检索词，合并候选并做确定性去重/硬过滤/配额；不做口味打分或检索词生成。' +
      '用于发现型推荐：先用 taste_profile / listenbrainz_similar / analyze_track 得到检索线索，再把 2–10 个 query 传进来。' +
      '返回 items（含 provenance/workKey/flags）与 diagnostics；最终取舍和理由由 Skill 决定，再用 present_recommendations 展示。' +
      '同一作品默认只保留一条，单艺人默认最多 2 条；需要“换一批”时把上一批 platform:id 传 exclude.ids。' +
      '相似发现尽量传 seed：返回 seedTitleMatch/seedArtistMatch/seedAdjacent，默认丢弃完全相同的 seed 条目；requireSeedMatch=true 时只留标题/艺人命中 seed 的候选。' +
      'familiarArtists 默认只做 familiar 标记与多样性诊断；用户明确要“更多新面孔”时再传 maxFamiliarShare/maxPerFamiliarArtist/maxSeedAdjacent 启用配额。' +
      'playable=false 会小幅降权；同作品/同录音去重时优先保留可播版本。用户要“能直接听”时传 requirePlayable=true。' +
      'filters.synthetic 只过滤 VOCALOID/UTAU 合成音原曲，AI 翻唱默认保留；要排除 AI 翻唱传 filters.aiCover=false。' +
      '注意：这是带多样性配额与 RRF 排序的推荐召回器，不用于穷举某会社/系列/艺人全部作品（同艺人配额会丢掉跨作品曲目）；找全目录先按 system prompt 加载 music-domains 规则，再逐部用 search_music 验证。',
    inputSchema,
    outputSchema,
    timeoutMs: 60_000,
    cacheTtlMs: READ_TOOL_CACHE_TTL_MS,
    maxOutputBytes: 10 * 1024,
    execute: async (input, options: { abortSignal?: AbortSignal } = {}) => {
      const startedAt = Date.now();
      const filters = {
        audiobook: input.filters?.audiobook ?? true,
        instrumental: input.filters?.instrumental ?? true,
        synthetic: input.filters?.synthetic ?? false,
        aiCover: input.filters?.aiCover ?? true,
        clip: input.filters?.clip ?? true,
        live: input.filters?.live ?? false,
        minDurationSec: input.filters?.minDurationSec ?? 60,
        maxDurationSec: input.filters?.maxDurationSec ?? 0,
      };
      const resolvedSeed = input.seed
        ? {
            ...(input.seed.platform ? { platform: input.seed.platform } : {}),
            ...(input.seed.id ? { id: input.seed.id } : {}),
            ...(input.seed.title ? { title: input.seed.title } : {}),
            ...(input.seed.artist ? { artist: input.seed.artist } : {}),
          }
        : undefined;
      if (resolvedSeed?.platform && resolvedSeed.id && deps.resolveItem) {
        const indexItem = deps.resolveItem(resolvedSeed.platform, resolvedSeed.id);
        if (indexItem) {
          resolvedSeed.title = indexItem.title;
          resolvedSeed.artist = indexItem.artist;
        }
      }
      const exactSeedKey =
        resolvedSeed?.platform && resolvedSeed.id
          ? `${resolvedSeed.platform}:${resolvedSeed.id}`
          : null;
      const excludeIds = new Set(
        (input.exclude?.ids ?? []).map((value) =>
          value.trim().replace(/^\[|\]$/g, '').replace(/\//g, ':'),
        ),
      );
      const excludePlatforms = new Set(input.exclude?.platforms ?? []);
      const excludeArtists = new Set(
        (input.exclude?.artists ?? []).map((artist) => normalized(artist)).filter(Boolean),
      );
      const range = resolveTimeRange(input.timeRange, deps.now?.() ?? Date.now());
      const searchOptions: SearchOptions = {
        limit: input.perQueryLimit,
        includeTail: false,
        profile: 'agent',
        judge: false,
        songVersionJudge: false,
        filterVersions: false,
        ...(options.abortSignal ? { signal: options.abortSignal } : {}),
        ...(input.sort ? { sort: input.sort as SearchSort } : {}),
        ...(range.publishedAfter !== undefined
          ? { publishedAfter: range.publishedAfter }
          : {}),
      };
      const errors: Record<string, string> = {};
      const queries = [...new Set(input.queries.map((query) => query.trim()).filter(Boolean))];
      const lists = await mapLimit(queries, 2, async (query) => {
        try {
          const result = await deps.searchAll(
            query,
            1,
            'music',
            input.platforms,
            searchOptions,
          );
          for (const source of result.sources) {
            if (source.status !== 'ok' && source.error && !errors[source.platform]) {
              errors[source.platform] = source.error;
            }
          }
          return { query, items: result.music };
        } catch (err) {
          errors[query] = err instanceof Error ? err.message : String(err);
          return { query, items: [] as MusicItem[] };
        }
      });

      const byKey = new Map<string, Accumulated>();
      for (const list of lists) {
        list.items.forEach((item, rank) => {
          const key = `${item.platform}:${item.id}`;
          const current = byKey.get(key) ?? {
            item,
            rrf: 0,
            provenance: new Set<string>(),
          };
          current.rrf += 1 / (60 + rank + 1);
          current.provenance.add(list.query);
          byKey.set(key, current);
        });
      }

      let filteredCount = 0;
      let workFiltered = 0;
      let recordingFiltered = 0;
      let artistFiltered = 0;
      let seedFiltered = 0;
      let familiarFiltered = 0;
      let seedAdjacentFiltered = 0;
      let playableFiltered = 0;
      let playableReplaced = 0;
      let familiarCount = 0;
      let seedAdjacentCount = 0;
      const familiarNames = input.familiarArtists ?? [];
      const seedTitleKey = resolvedSeed?.title ? normalized(resolvedSeed.title) : '';
      const seedArtistKeys = resolvedSeed?.artist ? splitArtistKeys(resolvedSeed.artist) : [];
      const sorted = [...byKey.values()].sort(
        (a, b) => b.rrf + playableBonus(b.item) - (a.rrf + playableBonus(a.item)),
      );
      const target = Math.min(input.limit, Math.max(1, byKey.size));
      const familiarCap = Math.max(0, Math.floor(target * input.maxFamiliarShare));
      const seedAdjacentCap = Math.max(0, Math.floor(target * input.maxSeedAdjacent));
      const kept: Array<{
        acc: Accumulated;
        flags: VersionFlag[];
        seedTitleMatch: number;
        seedArtistMatch: number;
        sameSeed: boolean;
        styleMatch: number;
        familiar: string[];
        seedAdjacent: boolean;
      }> = [];
      const workCounts = new Map<string, number>();
      const artistCounts = new Map<string, number>();
      const familiarArtistCounts = new Map<string, number>();

      for (const acc of sorted) {
        const item = acc.item;
        const key = `${item.platform}:${item.id}`;
        const flags = detectVersions(item.title, item.artist, {
          artistSignals: item.type !== 'podcast',
        }).flags;
        if (!input.allowSameSeed && exactSeedKey === key) {
          seedFiltered += 1;
          continue;
        }
        const seedTitleMatch = resolvedSeed?.title
          ? seedTitleScore(item.title, resolvedSeed.title)
          : 0;
        const seedArtistMatch = resolvedSeed?.artist
          ? seedArtistScore(item, resolvedSeed.artist)
          : 0;
        const styleMatch = styleMatchScore(item, input.styleTags);
        const sameSeed = resolvedSeed
          ? sameWork(
              { title: item.title, artist: item.artist },
              { title: resolvedSeed.title ?? '', artist: resolvedSeed.artist ?? '' },
            ) &&
            (seedArtistMatch > 0 || flags.includes('cover') || !resolvedSeed.artist)
          : false;
        // 从“种子标题/艺人 query”召回、但标题/艺人都不命中的条目是明确的跑偏；
        // 只来自风格 query 的零命中候选保留，交给 Skill 按风格判断。
        const seedQueryHit =
          resolvedSeed !== undefined &&
          [...acc.provenance].some((query) => {
            const q = normalized(query);
            return (
              (seedTitleKey.length > 0 && q.includes(seedTitleKey)) ||
              seedArtistKeys.some((artist) => q.includes(artist))
            );
          });
        const seedAdjacent = seedTitleMatch > 0 || seedArtistMatch > 0 || seedQueryHit;
        if (
          (input.requireSeedMatch || seedQueryHit) &&
          seedTitleMatch === 0 &&
          seedArtistMatch === 0
        ) {
          seedFiltered += 1;
          continue;
        }
        if (excludeIds.has(key)) {
          filteredCount += 1;
          continue;
        }
        if (excludePlatforms.has(item.platform)) {
          filteredCount += 1;
          continue;
        }
        if (excludeArtists.size > 0) {
          const text = normalized(`${item.title} ${item.artist}`);
          if ([...excludeArtists].some((artist) => text.includes(artist))) {
            filteredCount += 1;
            continue;
          }
        }
        if (filters.audiobook && isAudiobookNoise(item.title, { podcast: item.type === 'podcast' })) {
          filteredCount += 1;
          continue;
        }
        if (
          (filters.instrumental &&
            flags.some(
              (flag) => flag === 'instrumental' || flag === 'karaoke' || flag === 'arrangement',
            )) ||
          (filters.clip && flags.includes('clip')) ||
          (filters.live && flags.includes('live')) ||
          (input.preferCover && flags.includes('remix'))
        ) {
          filteredCount += 1;
          continue;
        }
        const itemText = `${item.title} ${item.artist}`;
        if (filters.synthetic && SYNTHETIC_VOICE_RE.test(itemText) && !AI_COVER_RE.test(itemText)) {
          filteredCount += 1;
          continue;
        }
        if (!filters.aiCover && AI_COVER_RE.test(itemText)) {
          filteredCount += 1;
          continue;
        }
        if (item.type !== 'podcast' && item.duration !== undefined && item.duration > 0) {
          if (item.duration < filters.minDurationSec) {
            filteredCount += 1;
            continue;
          }
          if (filters.maxDurationSec > 0 && item.duration > filters.maxDurationSec) {
            filteredCount += 1;
            continue;
          }
        }
        if (input.requirePlayable && item.playable === false) {
          playableFiltered += 1;
          continue;
        }
        const work = workKey(item);
        const familiar = familiarMatches(item, familiarNames);
        const artists = artistKeys(item);
        // 同一作品先到的是 VIP、后到的是 B 站可播版本时，用可播版本替换，
        // 避免 maxPerWork 把更好的可播版本当重复项丢掉。
        const replacementIndex =
          item.playable !== false
            ? kept.findIndex(
                (entry) => entry.acc.item.playable === false && sameWork(entry.acc.item, item),
              )
            : -1;
        if (replacementIndex >= 0) {
          const old = kept[replacementIndex]!;
          for (const artist of artistKeys(old.acc.item)) {
            artistCounts.set(artist, Math.max(0, (artistCounts.get(artist) ?? 0) - 1));
          }
          if (old.familiar.length > 0) {
            familiarCount -= 1;
            for (const name of old.familiar) {
              const key = normalized(name);
              const next = (familiarArtistCounts.get(key) ?? 0) - 1;
              if (next > 0) familiarArtistCounts.set(key, next);
              else familiarArtistCounts.delete(key);
            }
          }
          if (old.seedAdjacent) seedAdjacentCount -= 1;
          const oldWork = workKey(old.acc.item);
          if (oldWork !== work) {
            workCounts.set(oldWork, Math.max(0, (workCounts.get(oldWork) ?? 0) - 1));
            workCounts.set(work, (workCounts.get(work) ?? 0) + 1);
          }
          for (const artist of artists) {
            artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1);
          }
          if (familiar.length > 0) {
            familiarCount += 1;
            for (const name of familiar) {
              const key = normalized(name);
              familiarArtistCounts.set(key, (familiarArtistCounts.get(key) ?? 0) + 1);
            }
          }
          if (seedAdjacent) seedAdjacentCount += 1;
          kept[replacementIndex] = {
            acc,
            flags,
            seedTitleMatch,
            seedArtistMatch,
            sameSeed,
            styleMatch,
            familiar,
            seedAdjacent,
          };
          playableReplaced += 1;
          continue;
        }
        if (
          kept.some((entry) =>
            sameRecording(entry.acc.item, item, { durationToleranceSec: 10 }),
          )
        ) {
          recordingFiltered += 1;
          continue;
        }
        if ((workCounts.get(work) ?? 0) >= input.maxPerWork) {
          workFiltered += 1;
          continue;
        }
        if (artists.some((artist) => (artistCounts.get(artist) ?? 0) >= input.maxPerArtist)) {
          artistFiltered += 1;
          continue;
        }
        if (familiar.length > 0) {
          if (familiarCount >= familiarCap) {
            familiarFiltered += 1;
            continue;
          }
          if (
            familiar.some(
              (name) =>
                (familiarArtistCounts.get(normalized(name)) ?? 0) >= input.maxPerFamiliarArtist,
            )
          ) {
            familiarFiltered += 1;
            continue;
          }
        }
        if (seedAdjacent && seedAdjacentCount >= seedAdjacentCap) {
          seedAdjacentFiltered += 1;
          continue;
        }
        workCounts.set(work, (workCounts.get(work) ?? 0) + 1);
        for (const artist of artists) {
          artistCounts.set(artist, (artistCounts.get(artist) ?? 0) + 1);
        }
        if (familiar.length > 0) {
          familiarCount += 1;
          for (const name of familiar) {
            const key = normalized(name);
            familiarArtistCounts.set(key, (familiarArtistCounts.get(key) ?? 0) + 1);
          }
        }
        if (seedAdjacent) seedAdjacentCount += 1;
        kept.push({
          acc,
          flags,
          seedTitleMatch,
          seedArtistMatch,
          sameSeed,
          styleMatch,
          familiar,
          seedAdjacent,
        });
        if (kept.length >= input.limit) break;
      }

      const sourceCounts: Record<string, number> = {};
      const items = kept.map(
        ({
          acc,
          flags,
          seedTitleMatch,
          seedArtistMatch,
          sameSeed,
          styleMatch,
          familiar,
          seedAdjacent,
        }) => {
          const item = acc.item;
          sourceCounts[item.platform] = (sourceCounts[item.platform] ?? 0) + 1;
          return {
            platform: item.platform,
            id: item.id,
            title: item.title,
            artist: item.artist,
            ...(item.album !== undefined ? { album: item.album } : {}),
            ...(item.cover ? { cover: item.cover } : {}),
            ...(item.duration !== undefined ? { duration: item.duration } : {}),
            ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
            ...(item.type ? { type: item.type } : {}),
            ...(item.playable !== undefined ? { playable: item.playable } : {}),
            ...(item.extra ? { extra: item.extra } : {}),
            provenance: [...acc.provenance],
            workKey: workKey(item),
            flags,
            seedTitleMatch,
            seedArtistMatch,
            sameSeed,
            styleMatch,
            familiar: familiar.length > 0,
            seedAdjacent,
          };
        },
      );

      const uniqueArtists = new Set(items.map((item) => artistKey(item.artist)).filter(Boolean)).size;
      const familiarShare = items.length > 0 ? familiarCount / items.length : 0;
      const seedAdjacentShare = items.length > 0 ? seedAdjacentCount / items.length : 0;
      const topFamiliarKey = [...familiarArtistCounts.entries()].sort(
        (a, b) => b[1] - a[1],
      )[0]?.[0];
      const topFamiliarArtist = topFamiliarKey
        ? familiarNames.find((name) => normalized(name) === topFamiliarKey)
        : undefined;
      const styleHits = items.filter((item) => item.styleMatch > 0).length;
      const playableCount = items.filter((item) => item.playable !== false).length;
      const unplayableCount = items.length - playableCount;
      const playableShare = items.length > 0 ? playableCount / items.length : 0;

      const notes: string[] = [];
      if (items.length === 0) {
        notes.push('没有找到候选；换更具体的 query、放宽 filters 或减少 exclude。');
      } else if (items.length < input.limit) {
        notes.push(`严格过滤后只有 ${items.length} 条；可换 query 或放宽 filters。`);
      }
      if (workFiltered > 0) notes.push(`同一作品已收敛 ${workFiltered} 条。`);
      if (recordingFiltered > 0) notes.push(`同一录音已收敛 ${recordingFiltered} 条。`);
      if (artistFiltered > 0) notes.push(`单艺人配额已过滤 ${artistFiltered} 条。`);
      if (seedFiltered > 0) notes.push(`seed 相关性/种子条目已过滤 ${seedFiltered} 条。`);
      if (familiarFiltered > 0) notes.push(`常听艺人配额已过滤 ${familiarFiltered} 条。`);
      if (seedAdjacentFiltered > 0) notes.push(`种子同源配额已过滤 ${seedAdjacentFiltered} 条。`);
      if (playableFiltered > 0) notes.push(`requirePlayable 已过滤 ${playableFiltered} 条不可播。`);
      if (playableReplaced > 0) notes.push(`同作品已用可播版本替换 VIP/不可播条目 ${playableReplaced} 条。`);
      if (unplayableCount > 0) {
        notes.push(
          `本批不可播 ${unplayableCount}/${items.length}（VIP/无版权）；` +
            '不要把不可播条目描述成“可直接播放”，需要可播版本时用 find_playable_alternative。',
        );
      }
      if (
        items.length > 0 &&
        (input.styleTags?.length ?? 0) > 0 &&
        seedAdjacentShare >= 0.7 &&
        styleHits < items.length * 0.5
      ) {
        notes.push(
          `本批种子同源 ${Math.round(seedAdjacentShare * 100)}% 但风格命中不足；` +
            '建议补风格/相似艺人 query，或传 maxSeedAdjacent=0.4 换一批。',
        );
      }

      return {
        items,
        diagnostics: {
          queries,
          candidateCount: byKey.size,
          filteredCount,
          workFiltered,
          recordingFiltered,
          artistFiltered,
          seedFiltered,
          familiarFiltered,
          seedAdjacentFiltered,
          playableFiltered,
          playableReplaced,
          playableCount,
          unplayableCount,
          playableShare: Math.round(playableShare * 100) / 100,
          sourceCounts,
          searchMs: Date.now() - startedAt,
          diversity: {
            uniqueArtists,
            newArtistCount: items.length - familiarCount,
            familiarCount,
            seedAdjacentCount,
            familiarShare: Math.round(familiarShare * 100) / 100,
            seedAdjacentShare: Math.round(seedAdjacentShare * 100) / 100,
            ...(topFamiliarArtist ? { topFamiliarArtist } : {}),
          },
        },
        errors,
        ...(notes.length > 0 ? { notes: notes.join('；') } : {}),
      };
    },
    toModelOutput: ({ output }) => {
      const lines = output.items.slice(0, 30).map((item, index) => {
        const flags = [
          item.playable === false ? '不可播放' : '',
          item.sameSeed ? '同种子作品' : '',
          item.seedTitleMatch > 0 ? `种子标题 ${item.seedTitleMatch}%` : '',
          item.seedArtistMatch > 0 ? `种子艺人 ${item.seedArtistMatch}%` : '',
          item.styleMatch > 0 ? `风格命中 ${item.styleMatch}%` : '',
          item.familiar ? '常听艺人' : '',
          item.seedAdjacent ? '种子同源' : '',
          ...item.flags.slice(0, 2),
          ...item.provenance.slice(0, 2).map((query) => `来自「${query}」`),
        ]
          .filter(Boolean)
          .join('；');
        return `${index + 1}. [${item.platform}/${item.id}] ${item.title} — ${item.artist}${
          flags ? `（${flags}）` : ''
        }`;
      });
      return {
        type: 'text',
        value: [
          `候选 ${output.items.length} 条（原始 ${output.diagnostics.candidateCount}，来源 ${JSON.stringify(
            output.diagnostics.sourceCounts,
          )}）`,
          lines.join('\n'),
          `多样性：新面孔 ${output.diagnostics.diversity.newArtistCount}/${output.items.length}；常听艺人 ${output.diagnostics.diversity.familiarCount}/${output.items.length}（${Math.round(output.diagnostics.diversity.familiarShare * 100)}%）；种子同源 ${output.diagnostics.diversity.seedAdjacentCount}/${output.items.length}（${Math.round(output.diagnostics.diversity.seedAdjacentShare * 100)}%）；不同艺人 ${output.diagnostics.diversity.uniqueArtists} 个；可播放 ${output.diagnostics.playableCount}/${output.items.length}。`,
          output.notes ?? '',
          Object.keys(output.errors).length > 0
            ? `部分失败：${JSON.stringify(output.errors)}`
            : '',
          '最终取舍按 discovery / similar-music 或对应领域 Skill；同 Producer/同曲风若 styleMatch 有证据可保留；用户要“换一批”时下一轮传 maxSeedAdjacent=0.4；用户要“能直接听”时传 requirePlayable=true。用 present_recommendations 分组展示，不要重复整份列表。',
        ]
          .filter(Boolean)
          .join('\n'),
      };
    },
    summarize: (output) =>
      `候选 ${output.items.length} 条 / 原始 ${output.diagnostics.candidateCount}`,
  });
}
