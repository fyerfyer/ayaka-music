/**
 * RSS 2.0 / Atom 播客 feed 解析（纯函数，便于 fixture 测试）。
 *
 * 只取订阅需要的最小字段：标题、作者/频道、封面、发布时间、音频 enclosure、源链接。
 * 没有音频 enclosure 的条目也保留（playable=false），方便用户看到视频/文章更新。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { XMLParser } from 'fast-xml-parser';
import {
  assertAllowedFeedUrl,
  FeedUrlError,
  MAX_FEED_BYTES,
  MAX_REDIRECTS,
  readBodyLimited,
  type FeedFetchPolicy,
} from './url-policy.js';

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: '@_',
  textNodeName: '#text',
  trimValues: true,
  parseTagValue: false,
  parseAttributeValue: false,
  removeNSPrefix: false,
});

type Node = Record<string, unknown>;

function list(value: unknown): unknown[] {
  if (Array.isArray(value)) return value;
  return value === undefined || value === null ? [] : [value];
}

function text(value: unknown): string {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (value && typeof value === 'object') {
    const node = value as Node;
    return text(node['#text'] ?? node.__cdata ?? '');
  }
  return '';
}

function attr(value: unknown, key: string): string {
  if (!value || typeof value !== 'object') return '';
  const raw = (value as Node)[`@_${key}`];
  return typeof raw === 'string' ? raw.trim() : '';
}

function firstNode(root: Node, ...keys: string[]): unknown {
  for (const key of keys) {
    if (root[key] !== undefined) return root[key];
  }
  return undefined;
}

function durationSec(value: unknown): number | undefined {
  const raw = text(value);
  if (!raw) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(raw)) {
    const seconds = Number(raw);
    return Number.isFinite(seconds) && seconds > 0 ? Math.round(seconds) : undefined;
  }
  const parts = raw.split(':').map((part) => Number(part));
  if (parts.every((part) => Number.isFinite(part))) {
    const seconds = parts.reduce((sum, part) => sum * 60 + part, 0);
    return seconds > 0 ? Math.round(seconds) : undefined;
  }
  return undefined;
}

function unixSeconds(value: string): number | undefined {
  if (!value.trim()) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : undefined;
}

function coverOf(node: Node): string | undefined {
  const itunes = firstNode(node, 'itunes:image');
  const itunesHref = attr(itunes, 'href');
  if (itunesHref) return itunesHref;
  const image = firstNode(node, 'image');
  if (typeof image === 'object' && image) {
    const url = text((image as Node).url ?? (image as Node)['#text']);
    if (url) return url;
  }
  const thumbnail = firstNode(node, 'media:thumbnail');
  const thumbUrl = attr(thumbnail, 'url');
  if (thumbUrl) return thumbUrl;
  return undefined;
}

function linkOf(node: Node): string | undefined {
  const link = node.link;
  if (typeof link === 'string' && link.trim()) return link.trim();
  for (const entry of list(link)) {
    if (typeof entry === 'string') return entry;
    if (entry && typeof entry === 'object') {
      const rel = attr(entry, 'rel');
      const href = attr(entry, 'href');
      if (href && (!rel || rel === 'alternate' || rel === 'self')) return href;
      const value = text((entry as Node)['#text']);
      if (value) return value;
    }
  }
  const guid = node.guid;
  if (typeof guid === 'string' && /^https?:/i.test(guid)) return guid;
  return undefined;
}

function audioUrlOf(node: Node): string | undefined {
  for (const entry of list(node.enclosure)) {
    const url = attr(entry, 'url');
    const type = attr(entry, 'type');
    if (url && (!type || /audio|mpeg|mp4|ogg|m4a/i.test(type))) return url;
  }
  for (const entry of list(node.link)) {
    if (!entry || typeof entry !== 'object') continue;
    const rel = attr(entry, 'rel');
    const type = attr(entry, 'type');
    const href = attr(entry, 'href');
    if (href && (rel === 'enclosure' || /audio/i.test(type))) return href;
  }
  const media = node['media:content'];
  for (const entry of list(media)) {
    const url = attr(entry, 'url');
    const type = attr(entry, 'type');
    if (url && (!type || /audio/i.test(type))) return url;
  }
  return undefined;
}

function itemId(node: Node, feedUrl: string, index: number): string {
  const guid = text(node.guid ?? node.id);
  if (guid) return guid;
  const link = linkOf(node);
  if (link) return link;
  return `${feedUrl}#${index}-${text(node.title)}`;
}

function mapItem(
  node: Node,
  options: { feedUrl: string; feedTitle: string; index: number },
): MusicItem | null {
  const title = text(node.title);
  if (!title) return null;
  const audioUrl = audioUrlOf(node);
  const link = linkOf(node);
  const author =
    text(node['itunes:author']) ||
    text((node.author as Node | undefined)?.name) ||
    text(node.author) ||
    options.feedTitle;
  const publishedAt =
    unixSeconds(text(node.pubDate)) ??
    unixSeconds(text(node.published)) ??
    unixSeconds(text(node.updated));
  const duration =
    durationSec(node['itunes:duration']) ??
    durationSec(attr(node['media:content'], 'duration'));
  const id = itemId(node, options.feedUrl, options.index);
  return {
    platform: 'rss',
    id,
    title,
    artist: author,
    ...(options.feedTitle ? { album: options.feedTitle } : {}),
    ...(coverOf(node) ? { cover: coverOf(node) } : {}),
    ...(duration !== undefined ? { duration } : {}),
    ...(publishedAt !== undefined ? { publishedAt } : {}),
    type: 'podcast',
    playable: Boolean(audioUrl),
    extra: {
      feedUrl: options.feedUrl,
      ...(link ? { link } : {}),
      ...(audioUrl ? { audioUrl } : {}),
    },
  };
}

export interface ParsedFeed {
  title: string;
  description?: string;
  link?: string;
  cover?: string;
  items: MusicItem[];
}

export function parseFeed(xml: string, feedUrl: string): ParsedFeed {
  const parsed = parser.parse(xml) as Node;
  const rss = parsed.rss as Node | undefined;
  if (rss) {
    const channel = (rss.channel ?? rss) as Node;
    const title = text(channel.title) || new URL(feedUrl).hostname;
    const items = list(channel.item)
      .map((node, index) =>
        node && typeof node === 'object'
          ? mapItem(node as Node, { feedUrl, feedTitle: title, index })
          : null,
      )
      .filter((item): item is MusicItem => item !== null);
    return {
      title,
      ...(text(channel.description) ? { description: text(channel.description) } : {}),
      ...(linkOf(channel) ? { link: linkOf(channel) } : {}),
      ...(coverOf(channel) ? { cover: coverOf(channel) } : {}),
      items,
    };
  }

  const feed = parsed.feed as Node | undefined;
  if (feed) {
    const title = text(feed.title) || new URL(feedUrl).hostname;
    const items = list(feed.entry)
      .map((node, index) =>
        node && typeof node === 'object'
          ? mapItem(node as Node, { feedUrl, feedTitle: title, index })
          : null,
      )
      .filter((item): item is MusicItem => item !== null);
    return {
      title,
      ...(text(feed.subtitle) ? { description: text(feed.subtitle) } : {}),
      ...(linkOf(feed) ? { link: linkOf(feed) } : {}),
      ...(coverOf(feed) ? { cover: coverOf(feed) } : {}),
      items,
    };
  }

  throw new Error('不是有效的 RSS/Atom feed');
}

export async function fetchFeed(
  url: string,
  signal?: AbortSignal,
  options: FeedFetchPolicy = {},
): Promise<ParsedFeed> {
  const timeout = AbortSignal.timeout(15_000);
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const policy = { allowPrivateHosts: options.allowPrivateHosts ?? false };

  let current = await assertAllowedFeedUrl(url, policy);
  for (let redirects = 0; ; redirects += 1) {
    const res = await fetch(current, {
      headers: {
        'user-agent': 'ayaka-music-pipe/0.1 (+local podcast subscription)',
        accept: 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
      },
      redirect: 'manual',
      signal: combined,
    });

    if (res.status >= 300 && res.status < 400) {
      if (redirects >= MAX_REDIRECTS) {
        await res.body?.cancel().catch(() => undefined);
        throw new FeedUrlError(`RSS feed exceeded ${MAX_REDIRECTS} redirects`);
      }
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => undefined);
      if (!location) throw new FeedUrlError(`RSS redirect ${res.status} has no Location header`);
      current = await assertAllowedFeedUrl(new URL(location, current).toString(), policy);
      continue;
    }

    if (!res.ok) {
      await res.body?.cancel().catch(() => undefined);
      throw new FeedUrlError(`RSS HTTP ${res.status}: ${current}`);
    }

    const xml = await readBodyLimited(res, options.maxBytes ?? MAX_FEED_BYTES);
    return parseFeed(xml, current.toString());
  }
}
