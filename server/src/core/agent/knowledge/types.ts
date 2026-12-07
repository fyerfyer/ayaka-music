/**
 * 外部元数据源（AniList / AnisongDB / MAL / LLWiki / MusicBrainz / UtaiteDB）
 * 与季番发现的共享类型。
 *
 * 本地实体卡片（YAML KB）已移除；这里只描述“外部线索”，不承担用户口味。
 */

export interface ProviderArtistHit {
  source: ProviderId;
  name: string;
  aliases: string[];
  /** MusicBrainz artist MBID；其它 provider 没有。 */
  mbid?: string;
  type?: string;
  country?: string;
  disambiguation?: string;
  url?: string;
  score?: number;
}

export interface ProviderSongHit {
  source: ProviderId;
  title: string;
  artist: string;
  aliases: string[];
  year?: number;
  url?: string;
  note?: string;
}

export interface ProviderAnimeHit {
  source: ProviderId;
  id?: number;
  idMal?: number;
  title: {
    ja?: string;
    en?: string;
    romaji?: string;
  };
  aliases: string[];
  popularity?: number;
  siteUrl?: string;
  genres: string[];
}

export interface ProviderResult<T> {
  items: T[];
  error?: string;
}

export const PROVIDER_IDS = [
  'anilist',
  'anisongdb',
  'mal',
  'llwiki',
  'musicbrainz',
  'utaitedb',
] as const;
export type ProviderId = (typeof PROVIDER_IDS)[number];

export type SeasonName = 'winter' | 'spring' | 'summer' | 'fall';

export interface SeasonTheme {
  type: 'opening' | 'ending';
  title: string;
  artist: string;
  episode?: string;
}

export interface SeasonAnime {
  title: {
    ja?: string;
    en?: string;
    romaji?: string;
  };
  aliases: string[];
  anilistId?: number;
  malId?: number;
  popularity?: number;
  themes: SeasonTheme[];
}

export interface SeasonAnimeOutput extends SeasonAnime {
  searchQueries: string[];
}

export interface SeasonDiscoveryInput {
  year?: number;
  season?: SeasonName;
  limit?: number;
  types?: Array<'opening' | 'ending'>;
}

export interface SeasonDiscoveryResult {
  requestedSeason: string;
  resolvedSeason: string;
  source: 'anisongdb' | 'anilist+mal' | 'none';
  anime: SeasonAnimeOutput[];
  errors: string[];
  note?: string;
  fallbackHint?: string;
}

export type ExternalSearchSource = 'anilist' | 'anisongdb' | 'musicbrainz' | 'llwiki' | 'utaitedb';
export type ExternalSeasonSource = 'anisongdb' | 'anilist';

export interface ExternalSearchInput {
  mode: 'search';
  query: string;
  sources: ExternalSearchSource[];
  kind?: 'artist' | 'song' | 'anime';
  limit?: number;
}

export interface ExternalSeasonInput {
  mode: 'season';
  sources: ExternalSeasonSource[];
  year?: number;
  season?: SeasonName;
  types?: Array<'opening' | 'ending'>;
  limit?: number;
}

export interface ExternalThemesInput {
  mode: 'themes';
  malId: number;
}

export type ExternalSearchRequest = ExternalSearchInput | ExternalSeasonInput | ExternalThemesInput;

export interface ExternalSeasonData {
  requestedSeason: string;
  resolvedSeason: string;
  anisongdb?: SeasonAnime[];
  anilist?: ProviderAnimeHit[];
  note?: string;
}

export interface ExternalMatch {
  id: string;
  type: 'artist' | 'song' | 'anime';
  name: string;
  names?: Record<string, string>;
  aliases: string[];
  description?: string;
  tags?: string[];
  external?: {
    url?: string;
    anilist?: number;
    mal?: number;
    musicbrainz?: string;
    llwiki?: string;
    anisongdb?: string;
    utaitedb?: number;
  };
  search?: {
    queries: string[];
    preferCover: boolean;
  };
  source: ProviderId;
  note?: string;
}

export interface ExternalSearchResponse {
  mode: ExternalSearchRequest['mode'];
  query?: string;
  sources: ProviderId[];
  matches?: ExternalMatch[];
  season?: ExternalSeasonData;
  themes?: SeasonTheme[];
  errors: Record<string, string>;
  notes?: string;
}
