/**
 * Core data types shared by the host and every music source plugin.
 *
 * `(platform, id)` is the global primary key of a `MusicItem`; plugins must keep
 * both values stable for the lifetime of an item.
 */

/** Unified music entry. `(platform, id)` is the global primary key. */
export interface MusicItem {
  platform: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  /** Duration in seconds. */
  duration?: number;
  /** Publish time as Unix seconds; omit when the platform does not expose it. */
  publishedAt?: number;
  type?: 'music' | 'podcast';
  qualities?: Quality[];
  /**
   * Set to `false` when the plugin knows the item cannot be played (VIP-only,
   * region locked, removed). Missing means "assume playable".
   */
  playable?: boolean;
  /** Canonical artist/uploader id when the platform exposes one. */
  artistId?: string;
  /** Platform-private fields (bvid, episode id, stream url, ...). */
  extra?: Record<string, unknown>;
}

/** A container for works: artist, podcast channel, video uploader or feed. */
export interface ArtistItem {
  platform: string;
  id: string;
  name: string;
  avatar?: string;
  fans?: number;
  description?: string;
  worksCount?: number;
  /** Platform verified badge when the plugin can determine it reliably. */
  verified?: boolean;
  /** Most recent publish time as Unix seconds. */
  lastPublishedAt?: number;
  /** Platform categories (audiobook, radio drama, music, ...). */
  categories?: string[];
  /** Transliterations/aliases used only for matching, never as the primary name. */
  aliases?: string[];
  /** Display name of the uploader when it differs from the container name. */
  ownerName?: string;
  /** Subscription target kind; defaults from the plugin manifest when omitted. */
  kind?: 'podcast_channel' | 'artist' | 'up' | 'rss';
  extra?: Record<string, unknown>;
}

/** One page of results. `isEnd` must be accurate for pagination. */
export interface PageResult<T> {
  isEnd: boolean;
  data: T[];
  /** Total upstream count when known. */
  total?: number;
  /** Upstream page size when known. */
  pageSize?: number;
}

export type SearchType = 'music' | 'album' | 'artist' | 'podcast';
export type TrackType = 'music' | 'podcast';
export type Quality = 'low' | 'standard' | 'high' | 'super';
/** Search ordering hint. Plugins are free to ignore it. */
export type SearchSort = 'relevance' | 'latest' | 'popular';

/** Subscription target kind: podcast channel / artist / uploader / generic feed. */
export type SubscriptionTargetKind = 'podcast_channel' | 'artist' | 'up' | 'rss';

/** A subscription target declared by a plugin. */
export interface SubscriptionTarget {
  platform: string;
  kind: SubscriptionTargetKind;
  id: string;
  name: string;
  extra?: Record<string, unknown>;
}

/** Subscription target plus metadata used by UI pickers. */
export interface SubscriptionTargetDetail extends SubscriptionTarget {
  cover?: string;
  description?: string;
  author?: string;
  fans?: number;
  worksCount?: number;
  categories?: string[];
}

/** A resolved playable stream. `headers` are applied by the player (e.g. Referer). */
export interface MediaSource {
  url: string;
  headers?: Record<string, string>;
  quality?: Quality;
  duration?: number;
}

/** Three lyric tracks; all fields are optional. */
export interface LyricResult {
  lrc?: string;
  tlyric?: string;
  romalrc?: string;
}

/** Declarative config field shown in host UIs; validation remains the plugin's job. */
export interface PluginConfigField {
  key: string;
  label: string;
  type: 'string' | 'boolean' | 'number' | 'password';
  default?: string | boolean | number;
  description?: string;
}

/** Alternative-source role; core only reads role/priority, never platform names. */
export type AlternativeSourceRole = 'music' | 'podcast' | 'video' | 'generic';

export interface AlternativeSourceMeta {
  role: AlternativeSourceRole;
  /** Higher priority wins; defaults to 0. */
  priority: number;
}

/** Marks a plugin as a cross-source lyrics search target. */
export interface LyricsSourceMeta {
  /** Higher priority wins. */
  priority: number;
}

export interface PluginManifest {
  /**
   * Plugin protocol version. `1` is the current version. New plugins should let
   * `definePlugin()` fill it in; hand-written plugins may omit it for
   * compatibility with older packages.
   */
  apiVersion?: string;
  /** Unique plugin id; also used as `MusicItem.platform`. */
  platform: string;
  /** Plugin implementation version (semver recommended). */
  version: string;
  displayName?: string;
  author?: string;
  description?: string;
  supportedSearchType?: SearchType[];
  /** Preference when used as a fallback source for unplayable items. */
  alternativeSource?: AlternativeSourceMeta;
  /** Preference when used for cross-source lyrics search. */
  lyricsSource?: LyricsSourceMeta;
  /** Subscription target the plugin can poll. */
  subscriptionTarget?: {
    kind: SubscriptionTargetKind;
    label?: string;
  };
  configSchema?: PluginConfigField[];
}

/** Runtime context for one search call. */
export interface PluginSearchContext {
  signal?: AbortSignal;
  sort?: SearchSort;
  /** Only return items published after this Unix second. */
  publishedAfter?: number;
  /** Only return items published before this Unix second. */
  publishedBefore?: number;
  /** Only return episodes; skip channel/extra lookup requests. */
  episodesOnly?: boolean;
}

/** Search results may contain music items, containers, or both. */
export type SearchPageResult =
  | PageResult<MusicItem>
  | PageResult<ArtistItem>
  | PageResult<MusicItem | ArtistItem>;

/** Plugin-private config injected from YAML `sources.<platform>`. */
export type PluginConfig = Record<string, unknown>;

/** Context passed to `health()` probes. */
export interface PluginHealthContext {
  signal?: AbortSignal;
}

/**
 * Result of a lightweight connectivity/config check.
 *
 * `ok: false` is not a crash: the host should keep the plugin available and
 * surface the message (the remote service may just be down).
 */
export interface PluginHealth {
  ok: boolean;
  message?: string;
  /** Optional measured latency in milliseconds. */
  latencyMs?: number;
  /** Any additional diagnostic data; must be JSON-serialisable. */
  details?: Record<string, unknown>;
}

/**
 * Music source plugin protocol. All capabilities are optional; the host routes
 * requests only to plugins that implement the matching method.
 */
export interface MusicSourcePlugin {
  manifest: PluginManifest;
  /**
   * Called by the host before registration with YAML `sources.<platform>`.
   * Validate and store plugin config here; throw to make the host skip the
   * plugin and record a load error.
   */
  configure?(config: PluginConfig): void;
  search?(
    query: string,
    page: number,
    type: SearchType,
    context?: PluginSearchContext,
  ): Promise<SearchPageResult>;
  getMediaSource?(item: MusicItem, quality?: Quality): Promise<MediaSource | null>;
  getLyric?(item: MusicItem): Promise<LyricResult | null>;
  /** Fill in cover/album/duration for a known platform id. */
  getTrackDetail?(item: MusicItem): Promise<MusicItem | null>;
  getArtistWorks?(artist: ArtistItem, page: number, type?: string): Promise<PageResult<MusicItem>>;
  /** Fetch every work in a container ("play all"). */
  getAllWorks?(artist: ArtistItem, context?: PluginSearchContext): Promise<MusicItem[]>;
  searchArtistWorks?(
    artist: ArtistItem,
    query: string,
    page: number,
    context?: PluginSearchContext,
  ): Promise<PageResult<MusicItem>>;
  /** Fetch the latest items of a subscription target, newest first. */
  getLatestItems?(
    target: SubscriptionTarget,
    limit: number,
    context?: PluginSearchContext,
  ): Promise<PageResult<MusicItem>>;
  /** List channels already subscribed by the plugin account. */
  listSubscriptionTargets?(): Promise<SubscriptionTargetDetail[]>;
  /** Resolve a channel URL/ID; return null when unrecognised. */
  resolveSubscriptionTarget?(urlOrId: string): Promise<SubscriptionTargetDetail | null>;
  /** Import an external playlist URL. */
  importPlaylist?(url: string): Promise<MusicItem[]>;
  /** Resolve a single track URL. */
  resolveUrl?(url: string): Promise<MusicItem[] | null>;
  /**
   * Return the source page URL so the downloader can use yt-dlp.
   * Without this capability the host downloads `getMediaSource()` directly.
   */
  getSourceUrl?(item: MusicItem): string | Promise<string>;
  /** Lightweight connectivity/config check used by host diagnostics. */
  health?(context?: PluginHealthContext): Promise<PluginHealth>;
}
