import {
  definePlugin,
  type MediaSource,
  type MusicItem,
  type PluginHealthContext,
  type PluginSearchContext,
  type SearchPageResult,
} from '@ayaka-music-pipe/plugin-sdk';
import {
  configureRadioBrowser,
  fetchStation,
  fetchStats,
  radioBrowserConfig,
  SEARCH_PAGE_SIZE,
  searchStations,
} from './api.js';
import { mapStation } from './mapping.js';

function emptyPage(): SearchPageResult {
  return { isEnd: true, data: [], pageSize: SEARCH_PAGE_SIZE, total: 0 };
}

function streamOf(item: MusicItem): string | undefined {
  const value = item.extra?.urlResolved;
  if (typeof value !== 'string' || !value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

async function loadStation(id: string): Promise<MusicItem | null> {
  const config = radioBrowserConfig();
  const payload = await fetchStation({
    baseUrl: config.baseUrl,
    id,
    timeoutMs: config.timeoutMs,
  });
  return mapStation(payload);
}

/**
 * Radio Browser plugin: search public internet radio stations and play their
 * stream URLs directly. There is no lyrics or container support.
 */
export const radioBrowserPlugin = definePlugin({
  manifest: {
    platform: 'radio-browser',
    version: '0.1.0',
    displayName: 'Radio Browser',
    author: 'ayaka-music-pipe',
    description:
      'Public internet radio directory (radio-browser.info): station search and direct stream playback',
    supportedSearchType: ['music'],
    alternativeSource: { role: 'music', priority: 2 },
    configSchema: [
      {
        key: 'base_url',
        label: 'Radio Browser API base URL',
        type: 'string',
        default: 'https://de1.api.radio-browser.info',
        description: 'Any Radio Browser mirror, e.g. https://de1.api.radio-browser.info',
      },
      {
        key: 'timeout_ms',
        label: 'Request timeout (ms)',
        type: 'number',
        default: 10_000,
        description: 'Between 1000 and 60000',
      },
    ],
  },

  configure: configureRadioBrowser,

  async search(
    query,
    page,
    type,
    context?: PluginSearchContext,
  ): Promise<SearchPageResult> {
    const trimmed = query.trim();
    if (!trimmed || type !== 'music') return emptyPage();

    const config = radioBrowserConfig();
    const payload = await searchStations({
      baseUrl: config.baseUrl,
      query: trimmed,
      page: Math.max(1, Math.trunc(page) || 1),
      timeoutMs: config.timeoutMs,
      ...(context?.signal ? { signal: context.signal } : {}),
    });
    const data = payload
      .map((station) => mapStation(station))
      .filter((item): item is MusicItem => item !== null);

    return {
      isEnd: payload.length < SEARCH_PAGE_SIZE,
      data,
      pageSize: SEARCH_PAGE_SIZE,
    };
  },

  async getMediaSource(item): Promise<MediaSource | null> {
    const direct = streamOf(item);
    if (direct) return { url: direct };

    const loaded = await loadStation(item.id);
    const resolved = loaded ? streamOf(loaded) : undefined;
    if (!resolved) throw new Error(`Radio Browser station ${item.id} has no stream URL`);
    return { url: resolved };
  },

  async getSourceUrl(item): Promise<string> {
    const homepage = item.extra?.homepage;
    if (typeof homepage === 'string' && homepage) return homepage;

    const loaded = await loadStation(item.id);
    const resolved = loaded?.extra?.homepage;
    if (typeof resolved === 'string' && resolved) return resolved;
    throw new Error(`Radio Browser station ${item.id} has no homepage`);
  },

  async health(context?: PluginHealthContext) {
    const startedAt = Date.now();
    const config = radioBrowserConfig();
    try {
      const stats = await fetchStats({
        baseUrl: config.baseUrl,
        timeoutMs: config.timeoutMs,
        ...(context?.signal ? { signal: context.signal } : {}),
      });
      const stations = typeof stats.stations === 'number' ? stats.stations : undefined;
      return {
        ok: true,
        latencyMs: Date.now() - startedAt,
        ...(stations !== undefined ? { details: { stations } } : {}),
      };
    } catch (error) {
      return {
        ok: false,
        latencyMs: Date.now() - startedAt,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },
});

export default radioBrowserPlugin;
