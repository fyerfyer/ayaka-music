/**
 * 跨源搜词 adapter：用统一 identity 生成「艺人 + 标题」查询，
 * 在声明 lyricsSource 的插件里搜索同曲候选；歌词按需 load，不在搜索阶段取流。
 * 是否接受由统一 scorer / LLM 排序决定。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginManager } from '../../plugin-host/index.js';
import type { SearchService } from '../../search/sources/service.js';
import { getLogger } from '../../logging.js';
import { normalizeText } from '../../search/text/normalize.js';
import {
  buildProviderQueries,
  isGenericTitle,
  providerQueryText,
  splitArtistNames,
  type LyricsCandidate,
  type LyricsIdentity,
} from '../match/index.js';
import { candidateFromLrc } from './util.js';
import type { LyricsProvider } from './types.js';

const logger = getLogger('lyrics-cross-source');

type SearchLike = Pick<SearchService, 'search' | 'lyricsPlatforms'>;
type ManagerLike = Pick<PluginManager, 'getLyric'>;

export interface CrossSourceOptions {
  enabled: () => boolean;
}

/**
 * 从「翻自 初音ミク」「(Cover 堀江由衣)」「原唱：X」这类候选标题里提取原唱提示，
 * 用于中文译名/翻唱标题的第二轮查询。
 */
function coverArtistHints(candidates: Iterable<LyricsCandidate>): string[] {
  const patterns = [
    /[（(]\s*(?:翻自|翻唱自|原唱|cover(?:ed)?(?:\s*by)?)\s*[:：]?\s*([^）)]+?)\s*[）)]/gi,
    /(?:^|[-–—|])\s*(?:cover(?:ed)?\s*by|原唱)\s*[:：]?\s*(.+)$/gi,
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    for (const pattern of patterns) {
      for (const match of candidate.title.matchAll(pattern)) {
        const text = match[1]?.trim() ?? '';
        const key = normalizeText(text);
        if (key.length < 2 || seen.has(key)) continue;
        seen.add(key);
        out.push(text);
      }
    }
  }
  return out.slice(0, 2);
}

export class CrossSource implements LyricsProvider {
  readonly id = 'cross-source';
  readonly label = '跨源搜词';
  readonly priority = 10;

  constructor(
    private readonly manager: ManagerLike,
    private readonly searchService: SearchLike,
    private readonly options: CrossSourceOptions,
  ) {}

  isEnabled(): boolean {
    return this.options.enabled() && this.searchService.lyricsPlatforms().length > 0;
  }

  private addMusic(
    byKey: Map<string, LyricsCandidate>,
    music: readonly MusicItem[],
  ): void {
    for (const candidate of music.slice(0, 8)) {
      const key = `${candidate.platform}:${candidate.id}`;
      if (byKey.has(key)) continue;
      const base: LyricsCandidate = {
        provider: this.id,
        providerId: key,
        title: candidate.title,
        artists: candidate.artist ? splitArtistNames(candidate.artist) : [],
        ...(candidate.album ? { album: candidate.album } : {}),
        ...(candidate.duration !== undefined ? { duration: candidate.duration } : {}),
        cover: candidate.cover ?? null,
      };
      base.load = async (loadSignal?: AbortSignal): Promise<LyricsCandidate | null> => {
        const lyric = await this.manager
          .getLyric(candidate, loadSignal ? { signal: loadSignal } : {})
          .catch(() => null);
        if (!lyric?.lrc) return null;
        return candidateFromLrc({
          provider: this.id,
          providerId: key,
          title: base.title,
          artists: base.artists,
          ...(base.album ? { album: base.album } : {}),
          ...(base.duration !== undefined ? { duration: base.duration } : {}),
          lrc: lyric.lrc,
          tlyric: lyric.tlyric ?? null,
          romalrc: lyric.romalrc ?? null,
          cover: base.cover ?? null,
        });
      };
      byKey.set(key, base);
    }
  }

  private async runQuery(
    item: MusicItem,
    queryText: string,
    platforms: string[],
    signal?: AbortSignal,
  ) {
    try {
      return await this.searchService.search({
        query: queryText,
        page: 1,
        type: 'music',
        platforms,
        limit: 8,
        includeTail: false,
        // 交给统一 scorer 评分；不要让 SearchService 的 lyrics rank 先用源标题过滤。
        raw: true,
        ...(signal ? { signal } : {}),
      });
    } catch (err) {
      logger.debug(
        {
          key: `${item.platform}:${item.id}`,
          query: queryText,
          err: err instanceof Error ? err.message : String(err),
        },
        '跨源搜词失败',
      );
      return null;
    }
  }

  async search(
    item: MusicItem,
    identity: LyricsIdentity | null,
    signal?: AbortSignal,
  ): Promise<LyricsCandidate[]> {
    if (!this.isEnabled() || !identity) return [];
    const platforms = this.searchService.lyricsPlatforms();
    if (platforms.length === 0) return [];
    const queries = buildProviderQueries(identity, {
      maxTitles: 2,
      maxArtists: 2,
      maxQueries: 3,
      // 非泛标题允许 title-only：local 标签/LLM 原唱可能不可靠，但仍要避免 III 这类泛标题。
      allowTitleOnly: (title) => !isGenericTitle(title),
    });
    if (queries.length === 0) return [];

    const byKey = new Map<string, LyricsCandidate>();
    for (const query of queries) {
      const queryText = providerQueryText(query);
      if (!queryText) continue;
      const res = await this.runQuery(item, queryText, platforms, signal);
      if (res) this.addMusic(byKey, res.music);
    }

    // 中文译名/翻唱标题常带「翻自 初音ミク」「(Cover X)」；用原唱提示再搜一轮。
    const hints = coverArtistHints(byKey.values())
      .filter(
        (hint) =>
          !identity.artists.some((artist) => normalizeText(artist) === normalizeText(hint)),
      )
      .slice(0, 2);
    const title = identity.titles[0];
    for (const hint of hints) {
      if (!title) break;
      const res = await this.runQuery(item, `${hint} ${title}`, platforms, signal);
      if (res) this.addMusic(byKey, res.music);
    }

    logger.debug(
      {
        key: `${item.platform}:${item.id}`,
        queries: queries.length,
        hints,
        candidates: byKey.size,
      },
      '跨源搜词候选收集完成',
    );
    return [...byKey.values()];
  }
}
