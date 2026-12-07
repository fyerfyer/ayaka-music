/**
 * 本地音频标签读取：music-metadata 解析 title/artist/album/duration/内嵌封面/内嵌歌词。
 * 标签缺失时按「Artist - Title」文件名兜底；不在这里做业务入库。
 */
import path from 'node:path';
import { parseFile } from 'music-metadata';
import { extractEmbeddedMetadata, type LocalEmbeddedMetadata } from './embedded.js';

export interface LocalCover {
  data: Buffer;
  mime: string;
}

export interface LocalLyrics {
  lrc: string;
  /** sidecar 翻译轨；内嵌歌词通常没有 */
  tlyric?: string;
  source: 'sidecar' | 'embedded';
}

export interface LocalMetadata {
  title: string;
  artist: string;
  album?: string;
  duration?: number;
  cover?: LocalCover;
  lyrics?: LocalLyrics;
  /** 原始 comments（未解析的普通注释）；163 key 会解析进 embedded */
  comments?: string[];
  /** 内嵌身份线索（网易云 163 key / 普通简介） */
  embedded?: LocalEmbeddedMetadata;
}

function clean(value: string | undefined): string {
  return value?.trim() ?? '';
}

/** 文件名兜底：`Artist - Title.mp3`；没有分隔符时整段作为标题。 */
export function parseFileName(filePath: string): { title: string; artist: string } {
  const base = path.basename(filePath, path.extname(filePath)).replace(/_/g, ' ').trim();
  const index = base.indexOf(' - ');
  if (index > 0) {
    return {
      artist: base.slice(0, index).trim() || '未知艺术家',
      title: base.slice(index + 3).trim() || base,
    };
  }
  return { title: base || '未知曲目', artist: '未知艺术家' };
}

function lrcFromSyncText(syncText: Array<{ timestamp?: number; text?: string }>): string {
  const lines = syncText
    .filter((line) => typeof line.timestamp === 'number' && line.text?.trim())
    .map((line) => {
      const total = Math.max(0, (line.timestamp ?? 0) / 1000);
      const minutes = Math.floor(total / 60);
      const seconds = (total % 60).toFixed(2).padStart(5, '0');
      return `[${String(minutes).padStart(2, '0')}:${seconds}]${line.text!.trim()}`;
    });
  return lines.join('\n');
}

function embeddedLyrics(common: {
  lyrics?: Array<{ text?: string; syncText?: Array<{ timestamp?: number; text?: string }> }>;
}): string | null {
  for (const entry of common.lyrics ?? []) {
    const synced = entry.syncText && entry.syncText.length > 0 ? lrcFromSyncText(entry.syncText) : '';
    if (synced) return synced;
    if (entry.text?.trim()) return entry.text.trim();
  }
  return null;
}

export async function readLocalMetadata(filePath: string): Promise<LocalMetadata> {
  const fallback = parseFileName(filePath);
  let title = fallback.title;
  let artist = fallback.artist;
  let album: string | undefined;
  let duration: number | undefined;
  let cover: LocalCover | undefined;
  let lyrics: LocalLyrics | undefined;
  let comments: string[] | undefined;
  let embedded: LocalEmbeddedMetadata | undefined;

  try {
    const parsed = await parseFile(filePath, { duration: true, skipCovers: false });
    const common = parsed.common;
    title = clean(common.title) || title;
    artist = clean(common.artist) || clean(common.artists?.join(' / ')) || artist;
    album = clean(common.album) || undefined;
    if (typeof parsed.format.duration === 'number' && parsed.format.duration > 0) {
      duration = Math.round(parsed.format.duration);
    }
    const picture = common.picture?.find(
      (entry) =>
        entry.data?.length > 0 &&
        entry.data.length <= 8 * 1024 * 1024 &&
        entry.format?.startsWith('image/'),
    );
    if (picture) {
      cover = { data: Buffer.from(picture.data), mime: picture.format };
    }
    const embeddedLrc = embeddedLyrics(common);
    if (embeddedLrc) lyrics = { lrc: embeddedLrc, source: 'embedded' };
    comments = (common.comments ?? [])
      .map((entry) => entry.text)
      .filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
    if (comments.length === 0) comments = undefined;
    embedded = extractEmbeddedMetadata(comments ?? []);
  } catch {
    // 损坏/不支持的文件仍用文件名兜底，扫描不因单文件失败中断
  }

  return {
    title,
    artist,
    ...(album ? { album } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(cover ? { cover } : {}),
    ...(lyrics ? { lyrics } : {}),
    ...(comments ? { comments } : {}),
    ...(embedded ? { embedded } : {}),
  };
}
