import {
  definePlugin,
  type MediaSource,
  type MusicItem,
  type PageResult,
  type PluginSearchContext,
} from '@ayaka-music-pipe/plugin-sdk';
import { configureRss, rssConfig } from './config.js';
import { fetchFeed } from './feed.js';

/**
 * Generic RSS/Atom podcast plugin: subscription polling and audio enclosure
 * playback. It does not do keyword search; `target.id` is the feed URL.
 *
 * Feed fetches are SSRF-guarded (http/https, public hosts, bounded redirects
 * and body size). Set `sources.rss.allow_private_hosts: true` for self-hosted
 * feeds on the LAN.
 */
export const rssPlugin = definePlugin({
  manifest: {
    platform: 'rss',
    version: '0.2.0',
    displayName: 'RSS Podcasts',
    author: 'ayaka-music-pipe',
    description:
      'Generic RSS/Atom podcast subscriptions; plays audio enclosure URLs directly',
    subscriptionTarget: { kind: 'rss', label: 'RSS feed' },
    configSchema: [
      {
        key: 'allow_private_hosts',
        label: 'Allow private/local feed hosts',
        type: 'boolean',
        default: false,
        description:
          'Enable only for self-hosted feeds on localhost or a LAN; disabled by default for SSRF safety',
      },
    ],
  },

  configure: configureRss,

  async getLatestItems(
    target,
    limit,
    context?: PluginSearchContext,
  ): Promise<PageResult<MusicItem>> {
    if (target.kind !== 'rss') throw new Error('RSS plugin only supports rss subscription targets');
    const feed = await fetchFeed(target.id, context?.signal, {
      allowPrivateHosts: rssConfig().allowPrivateHosts,
    });
    const items = [...feed.items].sort(
      (a, b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0),
    );
    return { isEnd: items.length <= limit, data: items.slice(0, Math.max(1, limit)) };
  },

  async getMediaSource(item): Promise<MediaSource | null> {
    const audioUrl = item.extra?.audioUrl;
    if (typeof audioUrl !== 'string' || !audioUrl) {
      throw new Error('RSS item has no audio enclosure and cannot be played directly');
    }
    return { url: audioUrl };
  },

  getSourceUrl(item): string {
    const link = item.extra?.link;
    if (typeof link === 'string' && link) return link;
    const feedUrl = item.extra?.feedUrl;
    if (typeof feedUrl === 'string' && feedUrl) return feedUrl;
    return item.id;
  },
});

export default rssPlugin;
