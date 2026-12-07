import { normalizeText } from '../../search/text/normalize.js';
import { isGenericTitle, stripFeatCredit } from './identity.js';
import type { LyricsIdentity } from './types.js';

export interface ProviderQuery {
  title: string;
  artist: string;
}

export interface BuildProviderQueriesOptions {
  maxTitles?: number;
  maxArtists?: number;
  maxQueries?: number;
  /** 默认：泛标题不生成 title-only 查询。 */
  allowTitleOnly?: (title: string) => boolean;
}

function unique(values: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const text = value.trim();
    const key = normalizeText(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
  }
  return out;
}

/**
 * 平台无关的查询变体：每个平台 adapter 自己决定取前几个、怎么拼参数。
 * 只生成「标题 + 艺人」「标题 + 别名艺人」「标题」三种；绝不生成艺人单查。
 */
export function buildProviderQueries(
  identity: LyricsIdentity,
  options: BuildProviderQueriesOptions = {},
): ProviderQuery[] {
  const titles = unique(identity.titles.map(stripFeatCredit)).slice(0, options.maxTitles ?? 2);
  if (titles.length === 0) return [];
  const artists = unique([
    ...identity.artists,
    ...(identity.coverArtist ? [identity.coverArtist] : []),
  ]).slice(0, options.maxArtists ?? 3);
  const allowTitleOnly = options.allowTitleOnly ?? ((title: string) => !isGenericTitle(title));
  const out: ProviderQuery[] = [];
  const seen = new Set<string>();
  const push = (title: string, artist: string): void => {
    const titleKey = normalizeText(title);
    const artistKey = normalizeText(artist);
    if (!titleKey) return;
    // 歌名和艺人同名时不要生成“艺术家单查”形态。
    if (artistKey && artistKey === titleKey) return;
    const key = `${titleKey}\u0000${artistKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ title, artist });
  };

  for (const title of titles) {
    for (const artist of artists) push(title, artist);
    if (allowTitleOnly(title)) push(title, '');
  }
  return out.slice(0, options.maxQueries ?? 6);
}

/** 网易云等自由文本搜索用：艺人在前，标题在后。 */
export function providerQueryText(query: ProviderQuery): string {
  return [query.artist, query.title].filter(Boolean).join(' ').trim();
}
