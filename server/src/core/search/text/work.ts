/**
 * 作品身份（work）与录音身份（recording）的共享语义。
 *
 * - work：同一首歌，不管谁翻唱、哪个平台搬运；
 * - recording：同一作品 + 同一主艺人 + 同版本 + 时长接近。
 *
 * 推荐默认每个 work 只出一条，covers 模式才允许多个不同翻唱；
 * 订阅的人物组跨源去重也复用这里，保证两处不会各写一套标题正则。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeText } from './normalize.js';
import { textSimilarity } from './similarity.js';
import { normalizeSpaced } from './title.js';

const WORK_NOISE_RE =
  /(?:covered\s+by|cover(?:ed)?|歌ってみた|歌いました|翻唱|翻自|カバー|self\s*cover|翻調|翻调).*$/i;
const WORK_LABEL_RE =
  /\b(?:mv|music\s*video|lyric\s*video|lyrics?|official(?:\s*(?:video|audio))?|audio|visualizer|full\s*(?:ver|version)?|short\s*(?:ver|version)?|tv\s*size|teaser|trailer)\b.*$/i;
const BRACKET_RE = /【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\)/g;

export function primaryArtist(value: string): string {
  return (
    value
      .split(/[/、,&＆×+＋]|\bfeat\.?\b|\bft\.?\b|\s+x\s+/i)
      .map((part) => part.trim())
      .find(Boolean) ?? ''
  );
}

export function artistKey(value: string): string {
  return normalizeText(primaryArtist(value));
}

/** 去掉装饰、搬运说明与版本词，留下用于判断“同一首歌”的核心标题。 */
export function canonicalWorkTitle(title: string): string {
  // 日文 MV/搬运标题常用「歌名」/『歌名』包住歌名；直接取引用内容，
  // 避免 "すりぃ feat.ねね「あんずの花」" 与 "あんずの花" 被判成两首歌。
  const quoted = title.match(/[「『]([^」』]+)[」』]/)?.[1]?.trim();
  const withoutDecor = (quoted || title)
    .replace(BRACKET_RE, ' ')
    .replace(/《([^》]*)》/g, '$1')
    .replace(/^[\s\-–—]+/, ' ')
    .trim();
  // 常见 B 站/播客标题“歌名 / 演唱者”；取第一段，避免把演唱者并进作品名。
  const primary = withoutDecor.split(/\s*[/／⧸]\s*/)[0] ?? withoutDecor;
  const stripped = primary
    .replace(WORK_NOISE_RE, ' ')
    .replace(WORK_LABEL_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalizeSpaced(stripped).trim();
}

/**
 * 作品键：长标题按标题；短标题（≤3 字）容易把不同歌误合并，必须带主艺人。
 * 空标题退回原始标题，保证仍有稳定键。
 */
export function workKey(item: Pick<MusicItem, 'title' | 'artist'>): string {
  const title = canonicalWorkTitle(item.title);
  if (!title) return `raw:${normalizeText(item.title)}`;
  if ([...title.replace(/\s/g, '')].length <= 4) {
    return `${title}|${artistKey(item.artist)}`;
  }
  return title;
}

/** 是否同一首歌（允许跨平台/跨上传者/跨翻唱）。 */
export function sameWork(
  a: Pick<MusicItem, 'title' | 'artist'>,
  b: Pick<MusicItem, 'title' | 'artist'>,
): boolean {
  const ka = workKey(a);
  const kb = workKey(b);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  const ta = canonicalWorkTitle(a.title);
  const tb = canonicalWorkTitle(b.title);
  if (ta.length < 5 || tb.length < 5) return false;
  return textSimilarity(ta, tb) >= 0.92;
}

export interface RecordingOptions {
  /** 时长容差（秒）；默认 10。 */
  durationToleranceSec?: number;
  /** 发布时间容差（秒）；跨源订阅去重默认 90 天；推荐不传表示不限。 */
  publishedToleranceSec?: number;
  /** 跨平台元数据的 artist 常是上传者/频道主，不要求与演唱者一致。 */
  ignoreArtist?: boolean;
  /** 版本 flags；两边都提供时，出现不同的硬版本词则视为不同录音。 */
  flagsA?: readonly string[];
  flagsB?: readonly string[];
}

const VERSION_IDENTITY_FLAGS = new Set([
  'instrumental',
  'karaoke',
  'arrangement',
  'tutorial',
  'cover',
  'live',
  'remix',
  'acoustic',
]);

/** 是否同一条录音；比 sameWork 更严格，用于 covers 模式与多源订阅去重。 */
export function sameRecording(
  a: Pick<MusicItem, 'title' | 'artist' | 'duration' | 'publishedAt'>,
  b: Pick<MusicItem, 'title' | 'artist' | 'duration' | 'publishedAt'>,
  options: RecordingOptions = {},
): boolean {
  if (!sameWork(a, b)) return false;
  if (!options.ignoreArtist && artistKey(a.artist) !== artistKey(b.artist)) return false;

  if (options.flagsA && options.flagsB) {
    const flagsA = new Set(options.flagsA.filter((flag) => VERSION_IDENTITY_FLAGS.has(flag)));
    const flagsB = new Set(options.flagsB.filter((flag) => VERSION_IDENTITY_FLAGS.has(flag)));
    if (flagsA.size !== flagsB.size) return false;
    for (const flag of flagsA) if (!flagsB.has(flag)) return false;
  }

  const tolerance = options.durationToleranceSec ?? 10;
  if (a.duration !== undefined && b.duration !== undefined) {
    if (Math.abs(a.duration - b.duration) > tolerance) return false;
  } else if (a.duration === undefined || b.duration === undefined) {
    // 缺少时长时只接受归一化标题完全一致（模糊相似不足以证明同录音）。
    if (normalizeText(canonicalWorkTitle(a.title)) !== normalizeText(canonicalWorkTitle(b.title))) {
      return false;
    }
  }

  if (options.publishedToleranceSec !== undefined) {
    if (a.publishedAt !== undefined && b.publishedAt !== undefined) {
      if (Math.abs(a.publishedAt - b.publishedAt) > options.publishedToleranceSec) return false;
    }
  }
  return true;
}
