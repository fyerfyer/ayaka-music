/** 订阅更新的内容分类与跨源同内容判定（纯函数）。 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { isAudiobookNoise } from '../search/filters/audiobook.js';
import { detectVersions } from '../search/song-versions/index.js';
import { normalizeText } from '../search/text/normalize.js';
import { canonicalWorkTitle, sameRecording, workKey } from '../search/text/work.js';
import type { SubscriptionUpdateKind, SubscriptionUpdateRow } from './types.js';

export interface ContentClassification {
  kind: SubscriptionUpdateKind;
  score: number;
}

const TALK_RE =
  /杂谈|雜談|访谈|訪談|闲聊|閒聊|radio|ラジオ|トーク|おしゃべり|talk|直播回放|直播|朝活|作業用|作业用|助眠|睡前|广播剧|廣播劇/i;
const MUSIC_RE =
  /歌ってみた|翻唱|翻自|cover|covered\s+by|歌枠|歌回|弾き語り|弹唱|原创曲|オリジナル|mv|music\s*video|lyric|full\s*ver|完整版|off\s*vocal|instrumental|卡拉ok|カラオケ|live|现场|演唱/i;

/** 标题/时长/版本词粗分音乐内容与杂谈；宁可标 other，不把明显杂谈当音乐。 */
export function classifySubscriptionItem(item: MusicItem): ContentClassification {
  const text = `${item.title} ${item.artist}`;
  if (isAudiobookNoise(item.title, { podcast: item.type === 'podcast' })) {
    return { kind: 'talk', score: 0 };
  }
  if (TALK_RE.test(text) && !MUSIC_RE.test(text)) return { kind: 'talk', score: 0.15 };
  const flags = detectVersions(item.title, item.artist, {
    artistSignals: item.type !== 'podcast',
  }).flags;
  if (flags.includes('instrumental') || flags.includes('karaoke') || flags.includes('arrangement')) {
    return { kind: 'other', score: 0.2 };
  }
  if (MUSIC_RE.test(text)) return { kind: 'music', score: 0.9 };
  if (flags.includes('cover')) return { kind: 'music', score: 0.8 };
  if (item.duration !== undefined) {
    // 时长只能作为弱证据：B 站 3 分钟游戏/杂谈视频也会落在 60–600 秒。
    // 没有标题/版本词时标 other，不计入 musicRatio，避免未验证频道被误判成音乐频道。
    if (item.duration >= 60 && item.duration <= 600) return { kind: 'other', score: 0.45 };
    if (item.duration > 1800) return { kind: 'talk', score: 0.2 };
  }
  return { kind: 'other', score: 0.4 };
}

/** 最近 N 条里音乐内容的占比（0–1）；无条目返回 undefined。 */
export function musicRatio(items: MusicItem[]): number | undefined {
  if (items.length === 0) return undefined;
  const total = items.reduce((sum, item) => sum + (classifySubscriptionItem(item).score >= 0.7 ? 1 : 0), 0);
  return Math.round((total / items.length) * 100) / 100;
}

export interface DuplicateMatch {
  primary: SubscriptionUpdateRow;
  workKey: string;
  classification: ContentClassification;
}

/**
 * 在同一个 group 内找“同一条内容”的主更新：
 * 同作品 + 同艺人 + 时长 ±8s + 发布时间 90 天内；只做最佳努力，不做音频指纹。
 */
export function findDuplicate(
  item: MusicItem,
  primaries: SubscriptionUpdateRow[],
  options: { durationToleranceSec?: number; publishedToleranceSec?: number } = {},
): DuplicateMatch | null {
  const key = workKey(item);
  const classification = classifySubscriptionItem(item);
  for (const primary of primaries) {
    if (primary.work_key && primary.work_key !== key) {
      // work_key 只是索引；标题高度相似但被归一成不同 key 时仍允许交给 sameRecording 判定。
      const primaryTitle = normalizeText(canonicalWorkTitle(primary.title ?? ''));
      const itemTitle = normalizeText(canonicalWorkTitle(item.title));
      const titleClose = Math.abs(primaryTitle.length - itemTitle.length) < 8;
      if (
        !titleClose &&
        !primaryTitle.includes(itemTitle) &&
        !itemTitle.includes(primaryTitle)
      ) {
        continue;
      }
    }
    if (
      sameRecording(
        {
          title: item.title,
          artist: item.artist,
          ...(item.duration !== undefined ? { duration: item.duration } : {}),
          ...(item.publishedAt !== undefined ? { publishedAt: item.publishedAt } : {}),
        },
        {
          title: primary.title,
          artist: primary.artist,
          ...(primary.duration !== null ? { duration: primary.duration } : {}),
          ...(primary.published_at !== null ? { publishedAt: primary.published_at } : {}),
        },
        {
          durationToleranceSec: options.durationToleranceSec ?? 8,
          publishedToleranceSec: options.publishedToleranceSec ?? 90 * 86_400,
          ignoreArtist: true,
        },
      )
    ) {
      return { primary, workKey: key, classification };
    }
  }
  // 同 work 但时长/时间不匹配时，不自动合并（可能是同一人的不同录音版本）。
  return null;
}
