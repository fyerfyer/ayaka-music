/**
 * 单集证据频道：从播客单集反查“谁在持续上传这个名字的节目”。
 *
 * 冷门唱见往往没有官方歌手/UP 主账号，但翻唱被粉丝电台收录；当前频道搜索只看频道名，
 * 会漏掉这些频道。这里用通用字段（artistId=频道 id、album=频道名、artist=上传者）聚合，
 * 不读平台私有 extra，也不把“只提到一次名字”的综合频道当成候选。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeFolded, stripChannelDecorations } from '../../search/text/variants.js';

export interface EpisodeChannelEvidence {
  platform: string;
  /** 频道 id（MusicItem.artistId）。 */
  id: string;
  /** 频道名（MusicItem.album）。 */
  name: string;
  ownerName?: string;
  /** 命中的单集（最多 5 条，用于展示证据）。 */
  episodes: MusicItem[];
  /** 命中的节目标题（最多 3 条）。 */
  evidence: string[];
  matchCount: number;
  lastPublishedAt?: number;
  /** 频道名本身包含目标名字/别名。 */
  albumHit: boolean;
  /** 去掉【自用】等装饰后，频道名与目标名字精确一致。 */
  albumStrongHit: boolean;
  /** 单集响应里带的频道规模（用于避免把 1000+ 期合集标成小频道）。 */
  worksCount?: number;
  fans?: number;
}

interface Group {
  platform: string;
  id: string;
  name: string;
  ownerName?: string;
  episodes: MusicItem[];
  evidence: string[];
  matchCount: number;
  lastPublishedAt?: number;
  albumHit: boolean;
  albumStrongHit: boolean;
  worksCount?: number;
  fans?: number;
}

export function collectEpisodeChannels(
  query: string,
  aliases: string[],
  episodes: MusicItem[],
): EpisodeChannelEvidence[] {
  const targets = [query, ...aliases]
    .map((value) => normalizeFolded(value))
    // 单字别名（如“花”）会把「听见花开」这类无关频道当 albumHit，至少 2 字才算证据。
    .filter((value) => value.length >= 2);
  if (targets.length === 0) return [];

  const groups = new Map<string, Group>();
  for (const episode of episodes) {
    if (episode.type !== 'podcast' || !episode.artistId || !episode.album) continue;
    const title = normalizeFolded(episode.title);
    const album = normalizeFolded(episode.album);
    const titleHit = targets.some((target) => title.includes(target));
    const albumHit = targets.some((target) => album.includes(target));
    if (!titleHit && !albumHit) continue;

    // 频道名去掉【自用】/自收集/转载等装饰后与目标精确一致：
    // 这是“自用合集按目标作品命名”的强证据，即使单集标题没有重复出现名字也应保留。
    const albumClean = normalizeFolded(stripChannelDecorations(episode.album ?? ''));
    const albumStrongHit = targets.some((target) => albumClean === target);

    const key = `${episode.platform}:${episode.artistId}`;
    const group = groups.get(key) ?? {
      platform: episode.platform,
      id: episode.artistId,
      name: episode.album,
      ...(episode.artist ? { ownerName: episode.artist } : {}),
      episodes: [],
      evidence: [],
      matchCount: 0,
      albumHit: false,
      albumStrongHit: false,
    };
    if (titleHit) {
      group.matchCount += 1;
      if (group.evidence.length < 3) group.evidence.push(episode.title);
    }
    if (albumHit) group.albumHit = true;
    if (albumStrongHit) group.albumStrongHit = true;
    if (group.episodes.length < 5) group.episodes.push(episode);
    if (episode.publishedAt !== undefined) {
      group.lastPublishedAt = Math.max(group.lastPublishedAt ?? 0, episode.publishedAt);
    }
    groups.set(key, group);
  }

  return [...groups.values()]
    .filter(
      (group) =>
        group.albumStrongHit ||
        (group.matchCount >= 1 && (group.albumHit || group.matchCount >= 2)),
    )
    .sort((a, b) => {
      if (a.albumStrongHit !== b.albumStrongHit) return a.albumStrongHit ? -1 : 1;
      if (a.albumHit !== b.albumHit) return a.albumHit ? -1 : 1;
      if (b.matchCount !== a.matchCount) return b.matchCount - a.matchCount;
      return (b.lastPublishedAt ?? 0) - (a.lastPublishedAt ?? 0);
    })
    .slice(0, 12)
    .map((group) => ({
      platform: group.platform,
      id: group.id,
      name: group.name,
      ...(group.ownerName ? { ownerName: group.ownerName } : {}),
      episodes: group.episodes,
      evidence: group.evidence,
      matchCount: group.matchCount,
      ...(group.lastPublishedAt !== undefined
        ? { lastPublishedAt: group.lastPublishedAt }
        : {}),
      ...(group.worksCount !== undefined ? { worksCount: group.worksCount } : {}),
      ...(group.fans !== undefined ? { fans: group.fans } : {}),
      albumHit: group.albumHit,
      albumStrongHit: group.albumStrongHit,
    }));
}
