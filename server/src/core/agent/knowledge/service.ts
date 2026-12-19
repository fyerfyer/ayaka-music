/**
 * 外部元数据服务：只负责显式 provider 查询与季番数据归一。
 *
 * 本地 YAML 实体卡片已移除；用户口味在 core/agent/taste，发现流程由 discovery / similar-music / music-domains Skills 驱动。
 * 这里不做“看到 anime 就查 AniList”这类策略，sources 由 Agent 决定。
 */
import { getLogger } from '../../logging.js';
import { isVocaloidText } from '../../search/text/signals.js';
import { toAnimeMatch, toArtistMatch, toSongMatch } from './mapping.js';
import { discoverSeason } from './season-service.js';
import { currentSeason, parseSeasonLabel, seasonLabel } from './season.js';
import type { KnowledgeProviders } from './providers/index.js';
import type { ListenbrainzSimilarResult } from './providers/listenbrainz.js';
import type {
  ExternalMatch,
  ExternalSearchRequest,
  ExternalSearchResponse,
  ExternalSearchSource,
  ExternalSeasonData,
  ProviderAnimeHit,
  ProviderId,
  ProviderResult,
  SeasonAnime,
  SeasonDiscoveryInput,
  SeasonDiscoveryResult,
  SeasonName,
} from './types.js';

const log = getLogger('knowledge');

export interface KnowledgeServiceOptions {
  external: boolean;
  providers?: KnowledgeProviders | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class KnowledgeService {
  private readonly providers: KnowledgeProviders | null;
  private externalEnabled: boolean;

  constructor(options: KnowledgeServiceOptions) {
    this.providers = options.providers ?? null;
    this.externalEnabled = options.external;
    log.info({ external: options.external }, '外部元数据服务已初始化');
  }

  /** 设置页切换外部查询后即时生效（provider 客户端本身无网络副作用）。 */
  setExternal(enabled: boolean): void {
    this.externalEnabled = enabled;
  }

  /** ListenBrainz 相似艺人：免费、无需 key；外部查询关闭时返回可读错误。 */
  async similarArtists(artist: string, limit = 15): Promise<ListenbrainzSimilarResult> {
    if (!this.externalEnabled) {
      return {
        seedArtists: [],
        artists: [],
        errors: { external: '外部查询未启用（agent.knowledge.external=false）' },
      };
    }
    if (!this.providers?.listenbrainz) {
      return {
        seedArtists: [],
        artists: [],
        errors: { listenbrainz: 'ListenBrainz provider 未配置' },
      };
    }
    try {
      return await this.providers.listenbrainz.similarArtists(artist, limit);
    } catch (err) {
      return {
        seedArtists: [],
        artists: [],
        errors: { listenbrainz: errorMessage(err) },
      };
    }
  }

  /** 显式外部查询：sources 由 Agent 决定，最多 2 个；不做自动 provider 路由。 */
  async externalSearch(input: ExternalSearchRequest): Promise<ExternalSearchResponse> {
    const sources: ProviderId[] =
      input.mode === 'search'
        ? [...new Set(input.sources)]
        : input.mode === 'season'
          ? [...new Set(input.sources)]
          : ['mal'];
    const errors: Record<string, string> = {};

    if (!this.externalEnabled) {
      return {
        mode: input.mode,
        ...(input.mode === 'search' ? { query: input.query } : {}),
        sources,
        errors: { external: '外部查询未启用（agent.knowledge.external=false）' },
      };
    }
    if (!this.providers) {
      return {
        mode: input.mode,
        ...(input.mode === 'search' ? { query: input.query } : {}),
        sources,
        errors: { external: '外部 provider 未配置' },
      };
    }

    if (input.mode === 'search') return this.externalSearchQuery(input, sources, errors);
    if (input.mode === 'season') return this.externalSeason(input, sources, errors);
    return this.externalThemes(input, errors);
  }

  private async externalSearchQuery(
    input: Extract<ExternalSearchRequest, { mode: 'search' }>,
    sources: ProviderId[],
    errors: Record<string, string>,
  ): Promise<ExternalSearchResponse> {
    const providers = this.providers!;
    const limit = clamp(input.limit ?? 5, 1, 10);
    const planned = sources.slice(0, 2) as ExternalSearchSource[];
    const matches: ExternalMatch[] = [];
    const vocaloidContext = isVocaloidText(input.query);

    const run = async (source: ExternalSearchSource): Promise<void> => {
      try {
        if (source === 'anilist') {
          if (!providers.anilist) {
            errors.anilist = 'provider 未配置';
            return;
          }
          const result = await providers.anilist.searchAnime(input.query, limit);
          if (result.error) errors.anilist = result.error;
          for (const hit of result.items) matches.push(toAnimeMatch(hit));
          return;
        }
        if (source === 'anisongdb') {
          if (!providers.anisongdb) {
            errors.anisongdb = 'provider 未配置';
            return;
          }
          const result = await providers.anisongdb.searchSongs(input.query, Math.min(limit, 5));
          if (result.error) errors.anisongdb = result.error;
          for (const hit of result.items) matches.push(toSongMatch(hit, vocaloidContext));
          return;
        }
        if (source === 'llwiki') {
          if (!providers.llwiki) {
            errors.llwiki = 'provider 未配置';
            return;
          }
          const result = await providers.llwiki.searchSongs(input.query, Math.min(limit, 3));
          if (result.error) errors.llwiki = result.error;
          for (const hit of result.items) matches.push(toSongMatch(hit, vocaloidContext));
          return;
        }
        if (source === 'musicbrainz') {
          if (!providers.musicbrainz) {
            errors.musicbrainz = 'provider 未配置';
            return;
          }
          const result = await providers.musicbrainz.searchArtists(input.query, limit);
          if (result.error) errors.musicbrainz = result.error;
          for (const hit of result.items) matches.push(toArtistMatch(hit));
          return;
        }
        if (source === 'utaitedb') {
          if (!providers.utaitedb) {
            errors.utaitedb = 'provider 未配置';
            return;
          }
          if (input.kind === 'song') {
            const result = await providers.utaitedb.searchSongs(input.query, limit);
            if (result.error) errors.utaitedb = result.error;
            for (const hit of result.items) matches.push(toSongMatch(hit, vocaloidContext));
          } else {
            const result = await providers.utaitedb.searchArtists(input.query, limit);
            if (result.error) errors.utaitedb = result.error;
            for (const hit of result.items) matches.push(toArtistMatch(hit));
          }
        }
      } catch (err) {
        errors[source] = errorMessage(err);
      }
    };

    await Promise.allSettled(planned.map((source) => run(source)));

    return {
      mode: 'search',
      query: input.query,
      sources: planned,
      matches,
      errors,
      notes: '外部结果只是线索；推荐前必须用 collect_tracks / search_music 验证。',
    };
  }

  private async externalSeason(
    input: Extract<ExternalSearchRequest, { mode: 'season' }>,
    sources: ProviderId[],
    errors: Record<string, string>,
  ): Promise<ExternalSearchResponse> {
    const providers = this.providers!;
    const now = new Date();
    const fallback = currentSeason(now);
    const year = input.year ?? fallback.year;
    const season: SeasonName = input.season ?? fallback.season;
    const requestedSeason = seasonLabel(year, season);
    const limit = clamp(input.limit ?? 20, 1, 30);
    let resolvedSeason = requestedSeason;
    let note: string | undefined;

    if (providers.anisongdb && sources.includes('anisongdb')) {
      try {
        const available = await providers.anisongdb.latestSeason(requestedSeason);
        if (available && available !== requestedSeason) {
          resolvedSeason = available;
          note = `AnisongDB 尚未收录 ${requestedSeason}，已回退到最近有数据的 ${available}。`;
        }
      } catch (err) {
        errors.anisongdb = errorMessage(err);
      }
    }

    const resolved = parseSeasonLabel(resolvedSeason) ?? { year, season };
    const allowedTypes = new Set(input.types ?? ['opening', 'ending']);
    const [anisongResult, anilistResult] = await Promise.all([
      providers.anisongdb && sources.includes('anisongdb')
        ? providers.anisongdb.season(resolvedSeason)
        : Promise.resolve<ProviderResult<SeasonAnime>>({ items: [] }),
      providers.anilist && sources.includes('anilist')
        ? providers.anilist.season(resolved.year, resolved.season, limit)
        : Promise.resolve<ProviderResult<ProviderAnimeHit>>({ items: [] }),
    ]);
    if (anisongResult.error) errors.anisongdb = anisongResult.error;
    if (anilistResult.error) errors.anilist = anilistResult.error;

    const anisongdb = anisongResult.items
      .map((item) => ({
        ...item,
        themes: item.themes.filter((theme) => allowedTypes.has(theme.type)),
      }))
      .filter((item) => item.themes.length > 0)
      .slice(0, limit);
    const seasonData: ExternalSeasonData = {
      requestedSeason,
      resolvedSeason,
      ...(anisongdb.length > 0 ? { anisongdb } : {}),
      ...(anilistResult.items.length > 0 ? { anilist: anilistResult.items } : {}),
      ...(note ? { note } : {}),
    };

    return {
      mode: 'season',
      sources,
      season: seasonData,
      errors,
      notes: 'AnisongDB 提供主题，AniList 提供热度/idMal；合并后仍需 collect_tracks / search_music 验证。',
    };
  }

  private async externalThemes(
    input: Extract<ExternalSearchRequest, { mode: 'themes' }>,
    errors: Record<string, string>,
  ): Promise<ExternalSearchResponse> {
    const providers = this.providers!;
    if (!providers.mal) {
      return {
        mode: 'themes',
        sources: ['mal'],
        errors: { mal: 'provider 未配置' },
      };
    }
    try {
      const result = await providers.mal.themes(input.malId);
      if (result.error) errors.mal = result.error;
      return {
        mode: 'themes',
        sources: ['mal'],
        themes: result.items,
        errors,
        notes: 'MAL 仅作季番主题兜底。',
      };
    } catch (err) {
      errors.mal = errorMessage(err);
      return { mode: 'themes', sources: ['mal'], errors };
    }
  }

  /** 供 eval / 内部确定性季番指标使用；Agent 侧用 external_search 的 season 模式。 */
  async discoverSeason(input: SeasonDiscoveryInput = {}): Promise<SeasonDiscoveryResult> {
    return discoverSeason(this.providers, this.externalEnabled, input);
  }
}
