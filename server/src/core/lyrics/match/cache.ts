import { createHash } from 'node:crypto';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { itemTags } from './identity.js';

/** 歌词匹配缓存最小接口；Library 直接实现这几个方法。 */
export interface LyricsMatchRow {
  platform: string;
  id: string;
  metadata_hash: string;
  plan_json: string;
  updated_at: string;
}

export interface LyricsMatchCacheStore {
  getLyricsMatch(platform: string, id: string): LyricsMatchRow | null;
  saveLyricsMatchPlan(input: {
    platform: string;
    id: string;
    metadataHash: string;
    planJson: string;
  }): void;
}

/**
 * 匹配器/提示词语义版本：修改 identity/plan 规则、抽取提示词或候选校验时递增。
 * 旧 lyrics 行（match_version 更小）会自动重取。
 */
export const MATCHER_VERSION = 6;

/** 本地文件内嵌描述/原名/译名；变化后旧 plan 也必须失效。 */
function embeddedText(item: MusicItem): string {
  const embedded = item.extra?.embedded;
  const comments = item.extra?.comments;
  const parts: string[] = [];
  if (embedded && typeof embedded === 'object') {
    const record = embedded as Record<string, unknown>;
    for (const key of ['description', 'musicName', 'album', 'programName', 'radioName', 'brand']) {
      const value = record[key];
      if (typeof value === 'string' && value.trim()) parts.push(value.trim());
    }
    for (const key of ['artists', 'aliases', 'transNames']) {
      const value = record[key];
      if (!Array.isArray(value)) continue;
      const strings = value.filter(
        (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
      );
      if (strings.length > 0) parts.push(strings.join(','));
    }
  }
  if (Array.isArray(comments)) {
    const strings = comments.filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim().length > 0,
    );
    if (strings.length > 0) parts.push(strings.join('\u0000'));
  }
  return parts.join('\u0001');
}

function metadataSignature(item: MusicItem): unknown[] {
  return [
    item.title.normalize('NFKC'),
    item.artist.normalize('NFKC'),
    item.album ?? '',
    item.duration ?? null,
    itemTags(item).map((tag) => tag.normalize('NFKC')).sort(),
    embeddedText(item),
  ];
}

/** 曲目元数据变化（标题/艺术家/时长/tags/内嵌描述）时让旧 plan/verdict 失效。 */
export function metadataHash(item: MusicItem): string {
  return createHash('sha1')
    .update(JSON.stringify([MATCHER_VERSION, ...metadataSignature(item)]))
    .digest('hex');
}

/** 手动覆盖用稳定 hash：不随 MATCHER_VERSION 失效，只在曲目元数据变化时失效。 */
export function manualMetadataHash(item: MusicItem): string {
  return createHash('sha1')
    .update(JSON.stringify(['manual', ...metadataSignature(item)]))
    .digest('hex');
}
