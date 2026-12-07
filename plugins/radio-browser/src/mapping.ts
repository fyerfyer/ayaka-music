/**
 * Pure mapping from Radio Browser station JSON to `MusicItem`.
 *
 * Kept free of network access so fixtures can cover the edge cases.
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';

export interface RadioStation {
  stationuuid?: unknown;
  name?: unknown;
  url?: unknown;
  url_resolved?: unknown;
  homepage?: unknown;
  favicon?: unknown;
  tags?: unknown;
  country?: unknown;
  codec?: unknown;
  bitrate?: unknown;
  lastcheckok?: unknown;
}

const PLATFORM = 'radio-browser';

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function httpUrl(value: unknown): string | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  try {
    const url = new URL(raw);
    return url.protocol === 'http:' || url.protocol === 'https:' ? raw : undefined;
  } catch {
    return undefined;
  }
}

export function parseTags(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.filter((tag): tag is string => typeof tag === 'string')
    : text(value).split(',');
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const tag of raw) {
    const normalized = tag.trim();
    if (!normalized) continue;
    const key = normalized.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(normalized);
  }
  return tags;
}

function positiveNumber(value: unknown): number | undefined {
  const parsed = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : undefined;
}

/**
 * Map one station. Returns null for rows without a stable id or name.
 * `url_resolved` is preferred because the original `url` may be an `.m3u`
 * playlist or a redirector.
 */
export function mapStation(raw: unknown): MusicItem | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const station = raw as RadioStation;

  const id = text(station.stationuuid);
  const title = text(station.name);
  if (!id || !title) return null;

  const streamUrl = text(station.url_resolved) || text(station.url);
  const homepage = httpUrl(station.homepage);
  const cover = httpUrl(station.favicon);
  const tags = parseTags(station.tags);
  const country = text(station.country);
  const codec = text(station.codec);
  const bitrate = positiveNumber(station.bitrate);
  const artist = country || tags.slice(0, 3).join(', ') || 'Radio Browser';

  const extra: Record<string, unknown> = {
    ...(streamUrl ? { urlResolved: streamUrl } : {}),
    ...(homepage ? { homepage } : {}),
    tags,
    ...(country ? { country } : {}),
    ...(codec ? { codec } : {}),
    ...(bitrate ? { bitrate } : {}),
  };

  return {
    platform: PLATFORM,
    id,
    title,
    artist,
    ...(cover ? { cover } : {}),
    type: 'music',
    playable: Boolean(streamUrl),
    extra,
  };
}
