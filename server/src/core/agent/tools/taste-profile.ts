/**
 * taste_profile：读取 Markdown 品味档案 + 自动收听画像。
 * 只读；口味通过文件编辑，避免模型擅自改偏好。
 */
import { z } from 'zod';
import { createTool } from './spec.js';
import { sliceTextSafe } from '@ayaka-music-pipe/agent-kit';
import type { TasteService, TasteProfile } from '../taste/index.js';

const autoArtistSchema = z.object({ name: z.string(), count: z.number(), score: z.number() });
const autoTrackSchema = z.object({
  platform: z.string(),
  id: z.string(),
  title: z.string(),
  artist: z.string(),
  playedAt: z.string().optional(),
  styles: z.array(z.string()).optional(),
  bpm: z.number().optional(),
});
const autoSchema = z.object({
  topArtists: z.array(autoArtistSchema),
  recentTracks: z.array(autoTrackSchema),
  liked: z.array(autoTrackSchema),
  disliked: z.array(autoTrackSchema),
  audio: z.object({
    bpmMedian: z.number().optional(),
    styles: z.array(z.string()),
    moods: z.array(z.string()),
    analyzed: z.number(),
    likedStyles: z.array(z.string()),
  }),
});

const profileSchema = z.object({
  profile: z.string(),
  artists: z.string(),
  scenes: z.string(),
  files: z.array(z.string()),
});

export interface TasteProfileDeps {
  taste: TasteService;
}

function toOutput(profile: TasteProfile, detail: 'brief' | 'full') {
  const familiarArtists = [
    ...new Set([
      ...profile.favoriteArtists,
      ...profile.auto.topArtists.map((artist) => artist.name),
      ...Object.values(profile.artistAliases).flat(),
    ]),
  ];
  return {
    summary: profile.coreSummary,
    favoriteArtists: profile.favoriteArtists,
    familiarArtists,
    voiceHints: profile.voiceHints,
    maleExceptions: profile.maleExceptions,
    exclusions: profile.exclusions,
    explorationRatio: profile.explorationRatio,
    maxPerArtist: profile.maxPerArtist,
    manual: {
      profile: detail === 'full' ? profile.manual.profile : sliceTextSafe(profile.manual.profile, 1_200),
      artists: detail === 'full' ? profile.manual.artists : sliceTextSafe(profile.manual.artists, 1_200),
      scenes: detail === 'full' ? profile.manual.scenes : sliceTextSafe(profile.manual.scenes, 1_200),
      files: profile.manual.files,
    },
    auto: profile.auto,
  };
}

export function createTasteProfileTool(deps: TasteProfileDeps) {
  return createTool({
    id: 'taste_profile',
    description:
      '读取用户的手动品味档案（profile.md / artists.md / scenes.md）和自动收听画像（近期 Top 艺人、最近点赞/负反馈、点赞曲风格、BPM/风格）。' +
      '推荐前如果 system prompt 的摘要不够，或需要确认“用户到底喜欢什么/为什么喜欢”，用它；brief 返回摘要、familiarArtists（喜欢艺人+别名+近期 Top）与自动画像，full 返回全文。' +
      '档案是扩展锚点，不是推荐白名单；最终条目仍必须来自 collect_tracks/search_music 等真实结果。',
    inputSchema: z.object({
      detail: z.enum(['brief', 'full']).default('brief'),
    }),
    outputSchema: z.object({
      summary: z.string(),
      favoriteArtists: z.array(z.string()),
      familiarArtists: z.array(z.string()),
      voiceHints: z.object({
        female: z.array(z.string()),
        male: z.array(z.string()),
        group: z.array(z.string()),
        exceptions: z.array(z.string()),
      }),
      maleExceptions: z.array(z.string()),
      exclusions: z.object({
        synthetic: z.boolean(),
        instrumental: z.boolean(),
        clip: z.boolean(),
        live: z.boolean(),
        male: z.boolean(),
        slowBallad: z.boolean(),
      }),
      explorationRatio: z.number(),
      maxPerArtist: z.number(),
      manual: profileSchema,
      auto: autoSchema,
    }),
    timeoutMs: 5_000,
    cacheTtlMs: 60_000,
    execute: async (input) => toOutput(deps.taste.get(), input.detail),
    toModelOutput: ({ output }) => {
      const lines = [
        `口味：${output.summary || '（未写核心偏好）'}`,
        `喜欢/熟悉：${output.favoriteArtists.slice(0, 12).join('、') || '（无）'}`,
        `常听/别名（用于配额）：${output.familiarArtists.slice(0, 20).join('、') || '（无）'}`,
        output.voiceHints.male.length > 0
          ? `已知男声（女声意图下排除）：${output.voiceHints.male.slice(0, 12).join('、')}`
          : '',
        output.maleExceptions.length > 0 ? `男声例外：${output.maleExceptions.join('、')}` : '',
        `探索：${Math.round(output.explorationRatio * 100)}% 新艺人；同艺人最多 ${output.maxPerArtist} 首`,
        output.auto.topArtists.length > 0
          ? `近期 Top：${output.auto.topArtists
              .slice(0, 8)
              .map((artist) => `${artist.name}(${artist.count})`)
              .join('、')}`
          : '',
        output.auto.liked.length > 0
          ? `最近点赞：${output.auto.liked.slice(0, 5).map((item) => `${item.title} — ${item.artist}`).join('；')}`
          : '',
        output.auto.disliked.length > 0
          ? `最近负反馈：${output.auto.disliked
              .slice(0, 5)
              .map((item) => `${item.title} — ${item.artist}`)
              .join('；')}`
          : '',
        output.auto.audio.likedStyles.length > 0
          ? `点赞曲风格：${output.auto.audio.likedStyles.slice(0, 6).join(' / ')}`
          : '',
        output.manual.profile ? `档案全文（节选）：\n${sliceTextSafe(output.manual.profile, 1_600)}` : '',
      ];
      return { type: 'text', value: lines.filter(Boolean).join('\n') };
    },
    summarize: (output) => {
      const chars =
        output.manual.profile.length + output.manual.artists.length + output.manual.scenes.length;
      return `品味档案（${chars} 字）`;
    },
  });
}
