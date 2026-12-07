/**
 * 订阅页播客浏览：一次请求返回频道 + 单集。
 *
 * 只做确定性召回：频道保留插件/合并顺序，单集保留上游时间序；
 * LLM 仅提供最多 3 个频道搜索变体，不参与结果取舍。听书/广播剧过滤由
 * SearchService 负责，超长单集在插件映射时丢弃。
 */
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { errMessage } from '../errors.js';
import { normalizeText } from '../search/text/normalize.js';
import type { SearchAllResponse, SearchOptions } from '../search/types.js';

export interface SubscriptionBrowseDeps {
  searchAll(
    query: string,
    page: number,
    type: 'artist' | 'podcast',
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  expandQuery?: (query: string) => Promise<string[]>;
  /** 频道搜索平台：只查声明为播客频道的来源，歌手/UP 仍在搜索页。 */
  channelPlatforms?: string[];
  /**
   * 本地订阅 + 插件账号已订阅频道。平台搜索索引可能漏掉老频道，
   * 这些已知频道按名字匹配后直接补进结果，避免关注过的频道搜不到。
   */
  listKnownChannels?: () => Promise<ArtistItem[]>;
  now?: () => number;
}

const KNOWN_CHANNELS_TTL_MS = 5 * 60_000;

export interface SubscriptionBrowseInput {
  query: string;
  page?: number;
}

export interface SubscriptionBrowseResult {
  query: string;
  /** 实际使用的 LLM 变体（不含原查询）；扩展失败时为空数组。 */
  expandedQueries: string[];
  channels: ArtistItem[];
  episodes: MusicItem[];
  page: number;
  hasMoreEpisodes: boolean;
  /** 本次浏览各次搜索累计硬过滤掉的听书噪音条数。 */
  filteredCount: number;
  sourceErrors: Record<string, string>;
  elapsedMs: number;
}

/** 单集每页条数；频道不分页，merge/dedupe 后全部返回。 */
const EPISODE_PAGE_LIMIT = 30;
const MAX_EXPANDED_QUERIES = 2;

/** 单集反推频道：频道搜索索引漏掉、但单集能搜到的频道补进浏览结果。 */
function channelFromEpisode(item: MusicItem): ArtistItem | null {
  if (!item.artistId || !item.album) return null;
  return {
    platform: item.platform,
    id: item.artistId,
    name: item.album,
    kind: 'podcast_channel',
    ...(item.cover ? { avatar: item.cover } : {}),
    ...(item.artist ? { ownerName: item.artist } : {}),
    ...(item.publishedAt !== undefined ? { lastPublishedAt: item.publishedAt } : {}),
  };
}

function uniqueVariants(query: string, values: string[]): string[] {
  const seen = new Set<string>([normalizeText(query)]);
  const out: string[] = [];
  for (const value of values) {
    const text = value.trim();
    const key = normalizeText(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= MAX_EXPANDED_QUERIES) break;
  }
  return out;
}

export class SubscriptionBrowseService {
  private knownCache: { at: number; items: ArtistItem[] } | null = null;

  constructor(private readonly deps: SubscriptionBrowseDeps) {}

  private async knownChannels(): Promise<ArtistItem[]> {
    if (!this.deps.listKnownChannels) return [];
    const now = this.deps.now?.() ?? Date.now();
    if (this.knownCache && now - this.knownCache.at <= KNOWN_CHANNELS_TTL_MS) {
      return this.knownCache.items;
    }
    try {
      const items = await this.deps.listKnownChannels();
      this.knownCache = { at: now, items };
      return items;
    } catch {
      return [];
    }
  }

  private async searchChannels(query: string): Promise<SearchAllResponse> {
    return this.deps.searchAll(query, 1, 'artist', this.deps.channelPlatforms, {
      includeTail: false,
      containerMode: 'raw',
      judge: false,
    });
  }

  private async searchEpisodes(query: string, page: number): Promise<SearchAllResponse> {
    return this.deps.searchAll(query, page, 'podcast', undefined, {
      limit: EPISODE_PAGE_LIMIT,
      includeTail: false,
      profile: 'podcast',
      episodesOnly: true,
      judge: false,
      songVersionJudge: false,
      filterVersions: false,
    });
  }

  private async expandedQueries(query: string): Promise<string[]> {
    if (!this.deps.expandQuery) return [];
    try {
      return uniqueVariants(query, await this.deps.expandQuery(query));
    } catch {
      return [];
    }
  }

  async browse(input: SubscriptionBrowseInput): Promise<SubscriptionBrowseResult> {
    const startedAt = this.deps.now?.() ?? Date.now();
    const query = input.query.trim();
    const page = Math.max(1, Math.floor(input.page ?? 1));
    const sourceErrors: Record<string, string> = {};
    const channels: ArtistItem[] = [];
    const seenChannels = new Set<string>();
    let filteredCount = 0;
    const normalizedQuery = normalizeText(query);
    const knownPromise = this.knownChannels();
    const baseChannelsPromise = this.searchChannels(query);

    const recordErrors = (prefix: 'channels' | 'episodes', result: SearchAllResponse): void => {
      filteredCount += result.filteredCount;
      for (const source of result.sources) {
        if (source.status === 'ok' || !source.error) continue;
        const key = `${prefix}:${source.platform}`;
        if (!(key in sourceErrors)) sourceErrors[key] = source.error;
      }
    };

    const appendChannels = (result: SearchAllResponse): void => {
      recordErrors('channels', result);
      for (const channel of result.containers) {
        const key = `${channel.platform}:${channel.id}`;
        if (seenChannels.has(key)) continue;
        seenChannels.add(key);
        channels.push(channel);
      }
    };

    // 已知订阅频道先按名字/简介匹配并置顶；平台搜索索引漏掉的老频道靠这一步补齐。
    for (const channel of await knownPromise) {
      if (channel.kind !== 'podcast_channel') continue;
      const key = `${channel.platform}:${channel.id}`;
      if (seenChannels.has(key)) continue;
      const haystack = normalizeText(
        [channel.name, channel.description, channel.ownerName, ...(channel.aliases ?? [])]
          .filter(Boolean)
          .join(' '),
      );
      if (!normalizedQuery || !haystack.includes(normalizedQuery)) continue;
      seenChannels.add(key);
      channels.push(channel);
    }

    // 变体扩展与检索并行；频道搜索由插件自身做串行限流，core 只按顺序追加。
    const variantsPromise = this.expandedQueries(query);
    try {
      appendChannels(await baseChannelsPromise);
    } catch (err) {
      sourceErrors.channels = errMessage(err);
    }

    let episodes: MusicItem[] = [];
    let hasMoreEpisodes = false;
    try {
      const episodeResult = await this.searchEpisodes(query, page);
      recordErrors('episodes', episodeResult);
      episodes = episodeResult.music;
      hasMoreEpisodes = episodeResult.sources.some(
        (source) => source.status === 'ok' && source.isEnd !== true,
      );
      for (const item of episodes) {
        const channel = channelFromEpisode(item);
        if (!channel) continue;
        const key = `${channel.platform}:${channel.id}`;
        if (seenChannels.has(key)) continue;
        seenChannels.add(key);
        channels.push(channel);
      }
    } catch (err) {
      sourceErrors.episodes = errMessage(err);
    }

    const expandedQueries = await variantsPromise;
    // 变体只为补召回：插件层已做平台限流，这里直接顺序追加。
    for (const variant of expandedQueries) {
      try {
        appendChannels(await this.searchChannels(variant));
      } catch (err) {
        sourceErrors[`channels:${variant}`] = errMessage(err);
      }
    }

    return {
      query,
      expandedQueries,
      channels,
      episodes,
      page,
      hasMoreEpisodes,
      filteredCount,
      sourceErrors,
      elapsedMs: (this.deps.now?.() ?? Date.now()) - startedAt,
    };
  }
}
