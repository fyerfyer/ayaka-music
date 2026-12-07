/**
 * MAL 页面 OP/ED 兜底解析：仅在 AnisongDB 失败/为空时使用。
 *
 * MAL 页面结构里主题在 span.theme-song-title / theme-song-artist / theme-song-episode，
 * 这里用宽松正则按 Opening/Ending 两段切分；解析失败返回空数组，不抛异常。
 * 1 req/s + 30 天缓存，避免对 MAL 造成压力。
 */
import type { ProviderResult, SeasonTheme } from '../types.js';
import type { KnowledgeCache } from '../cache.js';
import { createHttpClient, type FetchLike } from '../http.js';

const TTL = 30 * 24 * 60 * 60 * 1000;

function decodeEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => String.fromCodePoint(Number(dec)));
}

function stripHtml(input: string): string {
  return decodeEntities(input.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

function cleanTitle(input: string): string {
  return stripHtml(input)
    .replace(/^["“”]+|["“”]+$/g, '')
    .trim();
}

function section(html: string, heading: 'Opening Theme' | 'Ending Theme'): string {
  const match = new RegExp(`<h2[^>]*>\\s*${heading}\\s*<\\/h2>`, 'i').exec(html);
  if (!match) return '';
  const start = match.index + match[0].length;
  const rest = html.slice(start);
  const next = /<h2[^>]*>/i.exec(rest);
  return next ? rest.slice(0, next.index) : rest;
}

function parseSection(html: string, type: SeasonTheme['type']): SeasonTheme[] {
  const titlePattern = /<span class="theme-song-title">([\s\S]*?)<\/span>/gi;
  const themes: SeasonTheme[] = [];
  const seen = new Set<string>();
  let match: RegExpExecArray | null;
  while ((match = titlePattern.exec(html))) {
    const title = cleanTitle(match[1] ?? '');
    if (!title) continue;
    const tail = html.slice(match.index + match[0].length, match.index + match[0].length + 1_200);
    const artistMatch = /<span class="theme-song-artist">\s*by\s*([\s\S]*?)<\/span>/i.exec(tail);
    const episodeMatch = /<span class="theme-song-episode">\s*\(([^)]*)\)<\/span>/i.exec(tail);
    const artist = artistMatch ? stripHtml(artistMatch[1] ?? '') : '';
    const episode = episodeMatch ? stripHtml(episodeMatch[1] ?? '') : undefined;
    const key = `${title}|${artist}|${episode ?? ''}`;
    if (seen.has(key)) continue;
    seen.add(key);
    themes.push({
      type,
      title,
      artist,
      ...(episode ? { episode } : {}),
    });
  }
  return themes;
}

/** 从 MAL 动画页 HTML 提取 OP/ED；单测直接喂 fixture。 */
export function parseMalThemes(html: string): SeasonTheme[] {
  return [
    ...parseSection(section(html, 'Opening Theme'), 'opening'),
    ...parseSection(section(html, 'Ending Theme'), 'ending'),
  ];
}

export interface MalClient {
  themes(malId: number): Promise<ProviderResult<SeasonTheme>>;
}

export function createMalClient(options: {
  cache: KnowledgeCache;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}): MalClient {
  const timeoutMs = options.timeoutMs ?? 8_000;
  const http = createHttpClient({
    baseUrl: 'https://myanimelist.net',
    timeoutMs,
    minIntervalMs: 1_100,
    ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
  });
  async function themes(malId: number): Promise<ProviderResult<SeasonTheme>> {
    const cacheKey = `mal:themes:${malId}`;
    const cached = options.cache.get<SeasonTheme[]>(cacheKey);
    if (cached) return { items: cached };
    try {
      const html = await http.text(`/anime/${malId}`);
      const items = parseMalThemes(html);
      // 页面结构变化/解析失败时不写 30 天空缓存，下次还能重试。
      if (items.length > 0) options.cache.set(cacheKey, items, TTL);
      return { items };
    } catch (err) {
      return { items: [], error: err instanceof Error ? err.message : String(err) };
    }
  }
  return { themes };
}
