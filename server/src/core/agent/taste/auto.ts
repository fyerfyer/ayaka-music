/**
 * 自动收听画像：从 SQLite 的 history / playlists / downloads / feedback / audio profiles
 * 聚合“最近实际在听什么”。这里是数据投影，不写任何平台特判。
 */
import type { TasteAutoArtist, TasteAutoProfile } from './types.js';

interface TrackLike {
  platform: string;
  id: string;
  title: string;
  artist: string;
}

export interface AutoProfileLibrary {
  recentHistory(limit?: number): Array<{
    platform: string;
    track_id: string;
    played_at: string;
    track: { title: string; artist: string } | null;
  }>;
  listPlaylists(): Array<{ id: number; name: string }>;
  getPlaylistItems(id: number): TrackLike[];
  listDownloads(limit?: number): Array<{
    platform: string;
    track_id: string;
    status: string;
  }>;
  getTrack(platform: string, id: string): TrackLike | null;
  getAudioProfile(platform: string, id: string): { profile_json: string } | null;
  listFeedback(limit?: number): Array<{
    platform: string;
    track_id: string;
    sentiment: number;
  }>;
}

const DECAY_DAYS = 120;

function daysAgo(playedAt: string, now: number): number {
  const parsed = Date.parse(playedAt.includes('T') ? playedAt : `${playedAt.replace(' ', 'T')}Z`);
  if (!Number.isFinite(parsed)) return 0;
  return Math.max(0, (now - parsed) / 86_400_000);
}

function addArtist(
  map: Map<string, { name: string; count: number; weight: number }>,
  name: string,
  weight: number,
): void {
  const key = name.trim().toLowerCase();
  if (!key) return;
  const current = map.get(key) ?? { name: name.trim(), count: 0, weight: 0 };
  current.count += 1;
  current.weight += weight;
  map.set(key, current);
}

function topArtists(
  map: Map<string, { name: string; count: number; weight: number }>,
  limit = 15,
): TasteAutoArtist[] {
  const rows = [...map.values()].filter((row) => row.weight > 0);
  const max = Math.max(...rows.map((row) => row.weight), 1);
  return rows
    .sort((a, b) => b.weight - a.weight || b.count - a.count)
    .slice(0, limit)
    .map((row) => ({
      name: row.name,
      count: row.count,
      score: Math.round((row.weight / max) * 1000) / 1000,
    }));
}

function median(values: number[]): number | undefined {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  if (sorted.length === 0) return undefined;
  return sorted[Math.floor(sorted.length / 2)];
}

function audioInfo(
  library: AutoProfileLibrary,
  platform: string,
  id: string,
): { styles?: string[]; bpm?: number } {
  const row = library.getAudioProfile(platform, id);
  if (!row) return {};
  try {
    const profile = JSON.parse(row.profile_json) as {
      bpm?: number;
      styleTags?: string[];
    };
    return {
      ...(typeof profile.bpm === 'number' ? { bpm: profile.bpm } : {}),
      ...(Array.isArray(profile.styleTags) && profile.styleTags.length > 0
        ? { styles: profile.styleTags.slice(0, 5) }
        : {}),
    };
  } catch {
    return {};
  }
}

function aggregateAudio(
  library: AutoProfileLibrary,
  recent: Array<{ platform: string; track_id: string }>,
  liked: Array<{ platform: string; id: string }>,
): TasteAutoProfile['audio'] {
  const seen = new Set<string>();
  const likedKeys = new Set(liked.map((item) => `${item.platform}:${item.id}`));
  const all = [
    ...recent.slice(0, 24).map((item) => ({ platform: item.platform, id: item.track_id })),
    ...liked,
  ];
  const bpm: number[] = [];
  const styleCounts = new Map<string, number>();
  const moodCounts = new Map<string, number>();
  const likedStyleCounts = new Map<string, number>();
  let analyzed = 0;
  for (const item of all) {
    const key = `${item.platform}:${item.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const row = library.getAudioProfile(item.platform, item.id);
    if (!row) continue;
    try {
      const profile = JSON.parse(row.profile_json) as {
        bpm?: number;
        styleTags?: string[];
        moods?: string[];
      };
      analyzed += 1;
      if (typeof profile.bpm === 'number') bpm.push(profile.bpm);
      for (const tag of profile.styleTags ?? []) {
        styleCounts.set(tag, (styleCounts.get(tag) ?? 0) + 1);
        if (likedKeys.has(key)) likedStyleCounts.set(tag, (likedStyleCounts.get(tag) ?? 0) + 1);
      }
      for (const mood of profile.moods ?? []) {
        moodCounts.set(mood, (moodCounts.get(mood) ?? 0) + 1);
      }
    } catch {
      // 缓存行损坏只跳过，不影响画像。
    }
  }
  const top = (map: Map<string, number>, limit: number): string[] =>
    [...map.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit)
      .map(([value]) => value);
  return {
    ...(median(bpm) !== undefined ? { bpmMedian: Math.round(median(bpm)!) } : {}),
    styles: top(styleCounts, 8),
    moods: top(moodCounts, 6),
    analyzed,
    likedStyles: top(likedStyleCounts, 8),
  };
}

/** 构建自动画像；library 缺失时返回空画像（tests/CLI 可注入替身）。 */
export function buildAutoProfile(library: AutoProfileLibrary | null, now = Date.now()): TasteAutoProfile {
  if (!library) {
    return {
      topArtists: [],
      recentTracks: [],
      liked: [],
      disliked: [],
      audio: { styles: [], moods: [], analyzed: 0, likedStyles: [] },
    };
  }
  const history = library.recentHistory(400);
  const artists = new Map<string, { name: string; count: number; weight: number }>();
  for (const row of history) {
    if (!row.track) continue;
    // 越近权重越高；120 天衰减到约 0.37。
    addArtist(artists, row.track.artist, Math.exp(-daysAgo(row.played_at, now) / DECAY_DAYS));
  }

  for (const playlist of library.listPlaylists()) {
    for (const item of library.getPlaylistItems(playlist.id)) {
      addArtist(artists, item.artist, 2);
    }
  }

  for (const download of library.listDownloads(200)) {
    if (download.status !== 'done') continue;
    const track = library.getTrack(download.platform, download.track_id);
    if (track) addArtist(artists, track.artist, 2.5);
  }

  const liked: TasteAutoProfile['liked'] = [];
  const disliked: TasteAutoProfile['disliked'] = [];
  for (const feedback of library.listFeedback(200)) {
    const track = library.getTrack(feedback.platform, feedback.track_id);
    if (!track) continue;
    const info = audioInfo(library, feedback.platform, feedback.track_id);
    if (feedback.sentiment > 0) {
      liked.push({
        platform: feedback.platform,
        id: feedback.track_id,
        title: track.title,
        artist: track.artist,
        ...info,
      });
      addArtist(artists, track.artist, 4);
    } else if (feedback.sentiment < 0) {
      disliked.push({
        platform: feedback.platform,
        id: feedback.track_id,
        title: track.title,
        artist: track.artist,
        ...info,
      });
      addArtist(artists, track.artist, -4);
    }
  }

  const recentTracks = history
    .filter((row) => row.track)
    .slice(0, 12)
    .map((row) => ({
      platform: row.platform,
      id: row.track_id,
      title: row.track!.title,
      artist: row.track!.artist,
      playedAt: row.played_at,
      ...audioInfo(library, row.platform, row.track_id),
    }));

  return {
    topArtists: topArtists(artists),
    recentTracks,
    liked: liked.slice(0, 12),
    disliked: disliked.slice(0, 12),
    audio: aggregateAudio(library, history, liked),
  };
}
