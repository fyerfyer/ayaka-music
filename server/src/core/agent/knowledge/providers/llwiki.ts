/**
 * LLWiki（llwiki.org）MediaWiki API：LoveLive 歌曲页补全。
 *
 * 歌曲页使用 `{{歌曲信息 ... }}` 模板，字段有 曲名/译名/别名/歌手/作词/作曲/初售日期。
 * 这里只取对检索有用的标题/译名/别名/歌手/年份；模板里的组合链接做少量映射，
 * 解析失败时退回页面标题，不阻断。
 */
import type { ProviderResult, ProviderSongHit } from '../types.js';
import { normalizeKbText } from '../normalize.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const BASE = 'https://llwiki.org/mediawiki/api.php';
const TTL = 30 * 24 * 60 * 60 * 1000;

const LINK_TEMPLATES: Record<string, string> = {
  'muse/link': "μ's",
  'aqours/link': 'Aqours',
  'nijigasaki/link': '虹ヶ咲学園スクールアイドル同好会',
  'liella/link': 'Liella!',
  'hasunosora/link': '蓮ノ空女学院スクールアイドルクラブ',
};

interface LlwikiSearchResponse {
  query?: {
    search?: Array<{ title?: string }>;
  };
}

interface LlwikiParseResponse {
  parse?: {
    title?: string;
    wikitext?: {
      '*': string;
    };
  };
  error?: { info?: string; code?: string };
}

function stripWiki(value: string): string {
  let text = value;
  for (const [template, label] of Object.entries(LINK_TEMPLATES)) {
    text = text.split(`{{${template}}}`).join(label);
  }
  text = text
    .replace(/<ref[^>]*>[\s\S]*?<\/ref>/gi, '')
    .replace(/<ref[^>]*\/>/gi, '')
    .replace(/\[\[[^\]|]+\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\{\{[^{}]*\}\}/g, '')
    .replace(/'''?/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text;
}

function pageUrl(title: string): string {
  const encoded = encodeURIComponent(title.replace(/ /g, '_')).replace(/%2F/g, '/');
  return `https://llwiki.org/wiki/${encoded}`;
}

function splitAliases(value: string | undefined): string[] {
  if (!value) return [];
  return value
    .split(/[、,，/]/)
    .map((part) => stripWiki(part))
    .filter((part) => part.length > 0);
}

/** 从歌曲页 wikitext 解析模板；fixture 单测直接喂文本。 */
export function parseLlwikiSong(wikitext: string, pageTitle: string): ProviderSongHit | null {
  const start = wikitext.indexOf('{{歌曲信息');
  if (start === -1) return null;
  const rest = wikitext.slice(start + '{{歌曲信息'.length);
  const fields = new Map<string, string>();
  for (const line of rest.split(/\r?\n/)) {
    if (line.trim() === '}}') break;
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 1) continue;
    fields.set(trimmed.slice(1, eq).trim(), trimmed.slice(eq + 1).trim());
  }
  const title = stripWiki(fields.get('曲名') ?? '') || pageTitle;
  const artist = stripWiki(fields.get('歌手') ?? '');
  const aliases = [
    ...splitAliases(fields.get('译名')),
    ...splitAliases(fields.get('别名')),
  ].filter((alias) => alias !== title);
  const date = fields.get('初售日期') ?? '';
  const yearMatch = date.match(/(\d{4})/);
  return {
    source: 'llwiki',
    title,
    artist,
    aliases: [...new Set(aliases)],
    ...(yearMatch ? { year: Number(yearMatch[1]) } : {}),
    url: pageUrl(pageTitle),
  };
}

export interface LlwikiClient {
  searchSongs(query: string, limit?: number): Promise<ProviderResult<ProviderSongHit>>;
}

export function createLlwikiClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): LlwikiClient {
  const timeoutMs = options.timeoutMs ?? 6_000;
  const http = createHttpClient({
    baseUrl: 'https://llwiki.org',
    timeoutMs,
    minIntervalMs: 1_100,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });

  async function searchSongs(query: string, limit = 3): Promise<ProviderResult<ProviderSongHit>> {
    const max = Math.max(1, Math.min(limit, 5));
    const cacheKey = `llwiki:search:${normalizeKbText(query)}:${max}`;
    const cached = options.cache.get<ProviderSongHit[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const searchUrl = new URL(BASE);
      searchUrl.searchParams.set('action', 'query');
      searchUrl.searchParams.set('list', 'search');
      searchUrl.searchParams.set('srsearch', query);
      searchUrl.searchParams.set('srlimit', String(Math.max(max * 2, 3)));
      searchUrl.searchParams.set('format', 'json');
      searchUrl.searchParams.set('formatversion', '2');
      const search = await http.json<LlwikiSearchResponse>(searchUrl.toString());
      const titles = (search.query?.search ?? [])
        .map((item) => item.title ?? '')
        .filter(Boolean)
        .slice(0, max);
      const items: ProviderSongHit[] = [];
      for (const title of titles) {
        const parseUrl = new URL(BASE);
        parseUrl.searchParams.set('action', 'parse');
        parseUrl.searchParams.set('page', title);
        parseUrl.searchParams.set('prop', 'wikitext');
        parseUrl.searchParams.set('format', 'json');
        parseUrl.searchParams.set('formatversion', '2');
        parseUrl.searchParams.set('redirects', '1');
        try {
          const parsed = await http.json<LlwikiParseResponse>(parseUrl.toString());
          const wikitext = parsed.parse?.wikitext?.['*'] ?? '';
          const song = wikitext ? parseLlwikiSong(wikitext, parsed.parse?.title ?? title) : null;
          items.push(
            song ?? {
              source: 'llwiki',
              title,
              artist: '',
              aliases: [],
              url: pageUrl(title),
            },
          );
        } catch {
          items.push({
            source: 'llwiki',
            title,
            artist: '',
            aliases: [],
            url: `https://llwiki.org/wiki/${encodeURIComponent(title.replace(/ /g, '_'))}`,
          });
        }
      }
      const deduped = [...new Map(items.map((item) => [normalizeKbText(item.title), item])).values()];
      options.cache.set(cacheKey, deduped, TTL);
      return { items: deduped };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  return { searchSongs };
}
