/**
 * analyze_track：元数据优先 + 可选本地音频画像的曲风画像。
 *
 * 关键约束：
 * - 种子不可播（VIP/无版权）时，先从 recent-results 缓存找同曲可播版本，
 *   找不到再搜一次；代理只用于音频画像，不改变种子身份；
 * - 本地音频画像（Essentia + Discogs-EffNet）：BPM/danceability/风格 tags/embedding，
 *   冷门 Vocaloid 也能拿到“有节奏感”的证据；
 * - 只解释一首歌的画像，不负责候选召回/相似推荐（那是 similar-music Skill + collect_tracks）。
 */
import { z } from 'zod';
import type { MusicItem, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import type { AudioProfileService } from '../../audio/index.js';
import {
  summarizeAudioProfile,
  type AudioProfile,
  type AudioProfileRecord,
  type AudioProfileSummary,
} from '../../audio/index.js';
import { errMessage } from '../../errors.js';
import { detectVersions, type VersionFlag } from '../../search/song-versions/index.js';
import { canonicalWorkTitle, sameWork } from '../../search/text/work.js';
import {
  buildTrackProfile,
  canonicalizeTitle,
  type TrackProfile,
} from '../knowledge/similar.js';
import { createTool } from './spec.js';
import { slimMusicItem, slimMusicItemSchema, toolError, type SlimMusicItem } from './shared.js';

export interface SimilarToolsDeps {
  searchAll(
    query: string,
    page: number,
    type: SearchType,
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  audio?: AudioProfileService;
  resolveItem?: (platform: string, id: string) => MusicItem | null;
  /** 最近 search_music 结果；用于优先复用已搜到的同曲可播版本。 */
  recentItems?: () => MusicItem[];
  /** 本地/已下载文件是否存在；不可播种子若有本地文件仍可直接分析。 */
  hasLocalAudio?: (platform: string, id: string) => boolean;
}

export interface SeedInput {
  platform?: string;
  id?: string;
  title?: string;
  artist?: string;
}

const seedSchema = z.object({
  platform: z.string().optional().describe('种子条目的平台（与 id 一起用）'),
  id: z.string().optional().describe('种子条目的平台 id（与 platform 一起用）'),
  title: z.string().optional().describe('没有 platform/id 时用歌名'),
  artist: z.string().optional().describe('没有 platform/id 时用歌手名'),
});

function validSeed(input: SeedInput): boolean {
  return Boolean((input.platform && input.id) || input.title?.trim());
}

function normalize(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function seedArtistNames(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[/、,&＆×+＋]|\bfeat\.?\b|\bft\.?\b|\s+x\s+/i)
        .map((part) => part.trim())
        .filter(Boolean),
    ),
  ];
}

function extraTags(extra: Record<string, unknown> | undefined): string[] {
  const raw = extra?.tags;
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === 'string');
  if (typeof raw === 'string') return raw.split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean);
  return [];
}

export interface AudioSurrogate {
  item: MusicItem;
  relation: 'exact' | 'cover' | 'alternate';
  reasons: string[];
}

const BAD_SURROGATE_FLAGS = new Set<VersionFlag>([
  'instrumental',
  'karaoke',
  'tutorial',
  'clip',
  'arrangement',
]);

const SOFT_SURROGATE_PENALTY: Partial<Record<VersionFlag, number>> = {
  live: -18,
  remix: -14,
  short: -12,
  acoustic: -4,
  spedup: -8,
  slowed: -6,
};

/**
 * 从候选里挑同曲可播代理（纯函数）：
 * 同曲原版/搬运优先，其次人声翻唱；时长差 >20s、伴奏/卡拉OK/教学/切片直接排除。
 */
export function pickAudioSurrogate(
  seed: MusicItem,
  candidates: MusicItem[],
): AudioSurrogate | null {
  const seedCanonical = canonicalizeTitle(seed.title) || seed.title;
  const seedNorm = normalize(seedCanonical);
  const seedArtists = seedArtistNames(seed.artist).map(normalize).filter(Boolean);
  let best: { score: number; surrogate: AudioSurrogate } | null = null;

  for (const item of candidates) {
    if (!item) continue;
    if (item.platform === seed.platform && item.id === seed.id) continue;
    if (item.playable === false) continue;
    if (!sameWork({ title: item.title, artist: item.artist }, seed)) continue;
    if (seed.duration && item.duration && Math.abs(seed.duration - item.duration) > 20) continue;
    const flags = detectVersions(item.title, item.artist, { artistSignals: true }).flags;
    if (flags.some((flag) => BAD_SURROGATE_FLAGS.has(flag))) continue;

    const itemCanonical = canonicalWorkTitle(item.title) || item.title;
    const itemNorm = normalize(itemCanonical);
    const titleExact = itemNorm === seedNorm;
    const titleContains = !titleExact && (itemNorm.includes(seedNorm) || seedNorm.includes(itemNorm));
    let score = titleExact ? 50 : titleContains ? 30 : 12;
    const reasons: string[] = [titleExact ? '同曲标题' : titleContains ? '标题包含' : '同作品'];
    const itemArtistNorm = normalize(item.artist);
    const itemTitleNorm = normalize(item.title);
    if (seedArtists.some((artist) => itemArtistNorm.includes(artist))) {
      score += 20;
      reasons.push('同艺人');
    } else if (seedArtists.some((artist) => itemTitleNorm.includes(artist))) {
      score += 8;
      reasons.push('标题含种子艺人');
    }
    if (seed.duration && item.duration) {
      const diff = Math.abs(seed.duration - item.duration);
      if (diff <= 5) {
        score += 20;
        reasons.push('时长接近');
      } else if (diff <= 15) {
        score += 10;
        reasons.push('时长大致接近');
      }
    }
    const isCover = flags.includes('cover');
    if (isCover) {
      score += 8;
      reasons.push('人声翻唱');
    } else {
      score += 25;
      reasons.push('同曲原版/搬运');
    }
    if (item.playable === true) score += 5;
    for (const flag of flags) score += SOFT_SURROGATE_PENALTY[flag] ?? 0;
    const relation: AudioSurrogate['relation'] = isCover
      ? 'cover'
      : titleExact
        ? 'exact'
        : 'alternate';
    const surrogate: AudioSurrogate = {
      item,
      relation,
      reasons: [...new Set(reasons)],
    };
    if (!best || score > best.score) best = { score, surrogate };
  }
  return best?.surrogate ?? null;
}

async function resolveSeed(deps: SimilarToolsDeps, input: SeedInput): Promise<MusicItem | null> {
  if (input.platform && input.id && deps.resolveItem) {
    const item = deps.resolveItem(input.platform, input.id);
    if (item) return item;
  }
  if (!input.title) return null;
  const query = [input.title, input.artist].filter(Boolean).join(' ');
  const res = await deps.searchAll(query, 1, 'music', undefined, {
    limit: 8,
    includeTail: false,
    profile: 'agent',
  });
  const wanted = normalize(input.title);
  return (
    res.music.find((item) => normalize(item.title) === wanted) ??
    res.music.find((item) => normalize(item.title).includes(wanted) || wanted.includes(normalize(item.title))) ??
    res.music[0] ??
    null
  );
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function resolveAudioSurrogate(
  deps: SimilarToolsDeps,
  seed: MusicItem,
): Promise<AudioSurrogate | null> {
  const recent = deps.recentItems?.() ?? [];
  const cached = pickAudioSurrogate(seed, recent);
  if (cached) return cached;

  const title = canonicalizeTitle(seed.title) || seed.title;
  const primaryArtist = seedArtistNames(seed.artist)[0];
  const queries = [title];
  if (primaryArtist && normalize(primaryArtist) !== normalize(title)) {
    queries.push(`${title} ${primaryArtist}`);
  }
  for (const query of queries) {
    try {
      const result = await deps.searchAll(query, 1, 'music', undefined, {
        limit: 30,
        includeTail: false,
        profile: 'agent',
        judge: false,
        songVersionJudge: false,
        filterVersions: false,
        raw: true,
      });
      const picked = pickAudioSurrogate(seed, result.music);
      if (picked) return picked;
    } catch {
      // 一个 query 失败时继续下一个；最终失败由 notes 说明。
    }
  }
  return null;
}

function relationLabel(relation: AudioSurrogate['relation']): string {
  return relation === 'cover'
    ? '同曲翻唱'
    : relation === 'exact'
      ? '同曲原版/搬运'
      : '同曲替代版本';
}

interface ProfileResult {
  profile: TrackProfile;
  audio: AudioProfileRecord | null;
  audioFrom: AudioSurrogate | null;
  notes: string[];
}

async function buildProfileWithSources(
  deps: SimilarToolsDeps,
  seed: MusicItem,
): Promise<ProfileResult> {
  let audio: AudioProfileRecord | null = null;
  let audioFrom: AudioSurrogate | null = null;
  let audioError: string | null = null;

  if (deps.audio?.enabled()) {
    const cached = deps.audio.get(seed.platform, seed.id);
    if (cached) {
      audio = cached;
    } else {
      const hasLocal = deps.hasLocalAudio?.(seed.platform, seed.id) ?? false;
      if (seed.playable === false && !hasLocal) {
        audioError = '种子标记不可播放，已跳过直链';
      } else {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 25_000);
        try {
          audio = await withTimeout(
            deps.audio.ensure(seed, { signal: controller.signal }),
            25_000,
            '种子音频画像超时',
          );
        } catch (err) {
          audioError = errMessage(err);
        } finally {
          clearTimeout(timer);
        }
      }
      if (!audio) {
        const surrogate = await resolveAudioSurrogate(deps, seed);
        if (surrogate) {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 25_000);
          try {
            audio = await withTimeout(
              deps.audio.ensure(surrogate.item, { signal: controller.signal }),
              25_000,
              '代理音频画像超时',
            );
            audioFrom = surrogate;
          } catch (err) {
            audioError = `${audioError ? `${audioError}；` : ''}代理音频画像失败: ${errMessage(err)}`;
          } finally {
            clearTimeout(timer);
          }
        }
      }
    }
  } else {
    audioError = '音频曲风分析未启用';
  }

  const surrogateTags = audioFrom ? extraTags(audioFrom.item.extra) : [];
  const profile = buildTrackProfile({
    seed,
    ...(surrogateTags.length > 0 ? { extraTags: surrogateTags } : {}),
    ...(audio ? { audio: audio.profile } : {}),
  });
  if (audioFrom) {
    profile.notes.push(
      `原曲不可播/直链不可用，音频画像来自 ${audioFrom.item.platform}/${audioFrom.item.id}「${audioFrom.item.title}」— ${audioFrom.item.artist}（${relationLabel(audioFrom.relation)}）`,
    );
  }
  if (audioError && !audio) profile.notes.push(`本地音频画像不可用：${audioError}`);
  return { profile, audio, audioFrom, notes: profile.notes };
}

function profileSummary(profile: TrackProfile): string {
  const parts = [
    profile.genres.length > 0 ? `曲风：${profile.genres.join(' / ')}` : '曲风：未识别',
    profile.moods.length > 0 ? `情绪：${profile.moods.join(' / ')}` : '',
    profile.scenes.length > 0 ? `场景：${profile.scenes.join(' / ')}` : '',
    profile.aiCover ? '人声：AI 翻唱（按翻唱处理）' : `人声：${profile.vocal}`,
    `置信度：${profile.confidence}`,
  ].filter(Boolean);
  if (profile.audio) {
    parts.push(
      `音频：BPM ${profile.audio.bpm} · 节奏感 ${Math.round(profile.audio.rhythmScore * 100)}/100 · ` +
        `${profile.audio.styleTags.slice(0, 5).join(' / ')}`,
    );
  }
  if (profile.notes.length > 0) parts.push(`备注：${profile.notes.join('；')}`);
  return parts.join('\n');
}

const audioSummarySchema = z.object({
  bpm: z.number(),
  bpmConfidence: z.number(),
  danceability: z.number(),
  rhythmScore: z.number(),
  energy: z.number(),
  key: z.string(),
  scale: z.string(),
  styleTags: z.array(z.string()),
  moods: z.array(z.string()),
  genres: z.array(z.object({ label: z.string(), probability: z.number() })),
  modelVersion: z.string(),
});

const profileSchema = z.object({
  source: z.enum(['metadata', 'hybrid', 'audio']),
  canonicalTitle: z.string(),
  genres: z.array(z.string()),
  moods: z.array(z.string()),
  scenes: z.array(z.string()),
  tags: z.array(z.string()),
  vocal: z.enum(['human', 'synthetic', 'instrumental', 'unknown']),
  aiCover: z.boolean().optional(),
  confidence: z.enum(['high', 'medium', 'low']),
  sources: z.array(z.string()),
  notes: z.array(z.string()),
  audio: audioSummarySchema.optional(),
});

const audioFromSchema = z.object({
  platform: z.string(),
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  relation: z.enum(['exact', 'cover', 'alternate']),
  reasons: z.array(z.string()).optional(),
});

function audioSummary(audio: AudioProfile | null): AudioProfileSummary | undefined {
  return audio ? summarizeAudioProfile(audio) : undefined;
}

export function createAnalyzeTrackTool(deps: SimilarToolsDeps) {
  return createTool({
    id: 'analyze_track',
    description:
      '分析一首歌的曲风/情绪/场景/人声类型/置信度。优先用本地音频画像（Essentia + Discogs-EffNet：BPM、danceability、400 风格标签、embedding），' +
      '再融合平台 tags 与标题信号。种子是 VIP/不可播时，会自动从最近搜索结果或一次补搜里挑同曲可播版本做音频代理，并在 audioFrom 标注来源；' +
      '入参用 platform/id（来自 search_music 等工具结果）或 title/artist。返回 seed/profile/audioProfile/audioFrom；音频依赖/模型缺失时降级为元数据画像并在 notes 说明。',
    inputSchema: seedSchema.refine(validSeed, { message: '需要 platform+id 或 title' }),
    outputSchema: z.object({
      seed: slimMusicItemSchema.optional(),
      profile: profileSchema.optional(),
      audioProfile: audioSummarySchema.optional(),
      audioFrom: audioFromSchema.optional(),
      notes: z.string().optional(),
      error: z.string().optional(),
    }),
    timeoutMs: 60_000,
    cacheTtlMs: 30 * 60_000,
    maxOutputBytes: 8 * 1024,
    execute: async (input) => {
      try {
        const seed = await resolveSeed(deps, input);
        if (!seed) return { error: '找不到种子歌曲；请先 search_music 找到真实 platform/id' };
        const result = await buildProfileWithSources(deps, seed);
        const summary = audioSummary(result.audio?.profile ?? null);
        return {
          seed: slimMusicItem(seed),
          profile: result.profile,
          ...(summary ? { audioProfile: summary } : {}),
          ...(result.audioFrom
            ? {
                audioFrom: {
                  platform: result.audioFrom.item.platform,
                  id: result.audioFrom.item.id,
                  title: result.audioFrom.item.title,
                  artist: result.audioFrom.item.artist,
                  relation: result.audioFrom.relation,
                  reasons: result.audioFrom.reasons,
                },
              }
            : {}),
        };
      } catch (err) {
        return { ...toolError(err) };
      }
    },
    toModelOutput: ({ output }) => {
      const result = output as {
        error?: string;
        seed?: SlimMusicItem;
        profile?: TrackProfile;
        audioProfile?: AudioProfileSummary;
        audioFrom?: { platform: string; id: string; title: string; artist: string; relation: string };
        notes?: string;
      };
      return {
        type: 'text',
        value: result.error
          ? result.error
          : [
              result.seed ? `${result.seed.title} — ${result.seed.artist}` : '',
              result.profile ? profileSummary(result.profile) : '',
              result.audioFrom
                ? `音频画像来源：${result.audioFrom.platform}/${result.audioFrom.id} ${result.audioFrom.title} — ${result.audioFrom.artist}（${result.audioFrom.relation === 'cover' ? '同曲翻唱' : result.audioFrom.relation === 'exact' ? '同曲原版/搬运' : '同曲替代版本'}）`
                : '',
            ]
              .filter(Boolean)
              .join('\n'),
      };
    },
    summarize: (output) => {
      const result = output as { profile?: TrackProfile; error?: string };
      return result.error ?? (result.profile ? `画像 ${result.profile.confidence}` : '无画像');
    },
  });
}
