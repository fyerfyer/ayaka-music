/**
 * TasteService：Markdown 品味档案 + 自动收听画像的统一入口。
 *
 * - 文档每 5 秒最多重读一次，用户改 profile.md 不需要重启；
 * - 自动画像有独立缓存，避免每轮都扫 playlist/downloads；
 * - 只提供“摘要/全文/亲和度查询”，候选收集/取舍在 Agent Skill。
 */
import { getConfig } from '../../../config/index.js';
import type { AutoProfileLibrary } from './auto.js';
import { buildTasteProfile, loadTasteDocs, parseTasteProfile } from './load.js';
import type { TasteProfile } from './types.js';

const CACHE_MS = 5_000;

export interface TasteServiceOptions {
  dirs: string[];
  explorationRatio?: number;
  maxPerArtist?: number;
  library?: AutoProfileLibrary | null;
  now?: () => number;
}

function normalizeName(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[（(].*?[）)]/g, '')
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

export class TasteService {
  private cached: { at: number; profile: TasteProfile } | null = null;

  constructor(private readonly options: TasteServiceOptions) {}

  get(force = false): TasteProfile {
    const now = this.options.now?.() ?? Date.now();
    if (!force && this.cached && now - this.cached.at < CACHE_MS) return this.cached.profile;
    const profile = buildTasteProfile({
      dirs: this.options.dirs,
      ...(this.options.explorationRatio !== undefined
        ? { explorationRatio: this.options.explorationRatio }
        : {}),
      ...(this.options.maxPerArtist !== undefined ? { maxPerArtist: this.options.maxPerArtist } : {}),
      library: this.options.library ?? null,
      now: () => now,
    });
    this.cached = { at: now, profile };
    return profile;
  }

  invalidate(): void {
    this.cached = null;
  }

  /** 不聚合自动画像的轻量读取（设置页/测试用）。 */
  manualOnly(): TasteProfile {
    const { docs } = loadTasteDocs(this.options.dirs);
    return parseTasteProfile(docs, this.options, {
      topArtists: [],
      recentTracks: [],
      liked: [],
      disliked: [],
      audio: { styles: [], moods: [], analyzed: 0, likedStyles: [] },
    });
  }

  favoriteArtists(): string[] {
    return this.get().favoriteArtists;
  }

  isFavorite(artist: string): boolean {
    const key = normalizeName(artist);
    if (!key) return false;
    return this.get().favoriteArtists.some((name) => {
      const candidate = normalizeName(name);
      return candidate === key || key.includes(candidate) || candidate.includes(key);
    });
  }

  isMaleException(artist: string): boolean {
    const key = normalizeName(artist);
    if (!key) return false;
    return this.get().maleExceptions.some((name) => {
      const candidate = normalizeName(name);
      return candidate === key || key.includes(candidate) || candidate.includes(key);
    });
  }

  /** system prompt 的紧凑摘要（≤1600 字）。 */
  renderPrompt(): string[] {
    const profile = this.get();
    const exclusions = profile.exclusions;
    const excluded = [
      exclusions.synthetic ? '合成音原曲' : '',
      exclusions.instrumental ? '伴奏/纯音乐/卡拉OK' : '',
      exclusions.clip ? '切片/杂谈' : '',
      exclusions.live ? 'Live/现场' : '',
      exclusions.male ? '男声' : '',
      exclusions.slowBallad ? '慢抒情占主导' : '',
    ].filter(Boolean);
    const lines: string[] = [];
    if (profile.coreSummary) lines.push(`- 核心口味：${profile.coreSummary}`);
    if (profile.favoriteArtists.length > 0) {
      lines.push(`- 喜欢/熟悉：${profile.favoriteArtists.slice(0, 12).join('、')}`);
    }
    if (profile.maleExceptions.length > 0) {
      lines.push(`- 男声例外：${profile.maleExceptions.join('、')}（不要因此把整批变成男声）`);
    }
    if (profile.voiceHints.male.length > 0) {
      lines.push(
        `- 已知男声（女声意图下排除）：${profile.voiceHints.male.slice(0, 12).join('、')}${
          profile.voiceHints.male.length > 12 ? '…' : ''
        }`,
      );
    }
    if (excluded.length > 0) lines.push(`- 默认排除：${excluded.join('、')}`);
    lines.push(
      `- 发现倾向：约 ${Math.round(profile.explorationRatio * 100)}% 新艺人；同一艺人最多 ${profile.maxPerArtist} 首；不要只从固定常客里选。`,
    );
    const auto = profile.auto;
    if (auto.topArtists.length > 0) {
      lines.push(
        `- 近期 Top 艺人：${auto.topArtists
          .slice(0, 8)
          .map((artist) => `${artist.name}(${artist.count})`)
          .join('、')}`,
      );
    }
    if (auto.audio.analyzed > 0) {
      const audio = auto.audio;
      lines.push(
        `- 近期音频画像：${
          audio.bpmMedian ? `BPM≈${audio.bpmMedian}；` : ''
        }${audio.styles.slice(0, 5).join(' / ') || '风格未知'}${
          audio.moods.length > 0 ? `；${audio.moods.slice(0, 4).join(' / ')}` : ''
        }`,
      );
    }
    if (auto.audio.likedStyles.length > 0) {
      lines.push(`- 点赞曲风格：${auto.audio.likedStyles.slice(0, 5).join(' / ')}`);
    }
    if (auto.liked.length > 0) {
      lines.push(`- 最近点赞：${auto.liked.slice(0, 5).map((item) => `${item.title} — ${item.artist}`).join('；')}`);
    }
    if (auto.disliked.length > 0) {
      lines.push(
        `- 最近负反馈（避开同艺人/同曲）：${auto.disliked
          .slice(0, 5)
          .map((item) => `${item.title} — ${item.artist}`)
          .join('；')}`,
      );
    }
    const text = lines.join('\n');
    return text.length > 1_600 ? [text.slice(0, 1_600)] : [text];
  }
}

export function createTasteService(
  config = getConfig(),
  library: AutoProfileLibrary | null = null,
): TasteService {
  return new TasteService({
    dirs: config.agent.taste.dirs,
    explorationRatio: config.agent.taste.explorationRatio,
    maxPerArtist: config.agent.taste.maxPerArtist,
    library,
  });
}

export { buildAutoProfile, type AutoProfileLibrary } from './auto.js';
export { buildTasteProfile, loadTasteDocs, parseTasteProfile } from './load.js';
export type {
  TasteAutoProfile,
  TasteExclusions,
  TasteManualDocs,
  TasteProfile,
} from './types.js';
