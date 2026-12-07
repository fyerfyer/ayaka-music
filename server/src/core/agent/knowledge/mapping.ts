/**
 * 外部 provider hit → ExternalMatch 的映射（纯函数）。
 * 这里只做字段归一与建议词生成，不做 provider 选择。
 */
import type {
  ExternalMatch,
  ProviderAnimeHit,
  ProviderArtistHit,
  ProviderSongHit,
} from './types.js';
import { normalizeText } from '../../search/text/normalize.js';

export function unique<T>(values: T[]): T[] {
  return [...new Set(values)];
}

export function externalId(source: string, name: string): string {
  return `external/${source}/${normalizeText(name).slice(0, 48) || 'unknown'}`;
}

export function coverQueries(queries: string[]): string[] {
  const out: string[] = [];
  for (const query of queries) {
    if (/歌ってみた|翻唱|covered|cover/i.test(query)) {
      out.push(query);
      continue;
    }
    out.push(`${query} 歌ってみた`, `${query} 翻唱`);
  }
  return out;
}

export function toArtistMatch(hit: ProviderArtistHit): ExternalMatch {
  const description = [hit.type, hit.country, hit.disambiguation].filter(Boolean).join(' · ');
  return {
    id: externalId(hit.source, hit.name),
    type: 'artist',
    name: hit.name,
    aliases: hit.aliases,
    ...(description ? { description } : {}),
    source: hit.source,
    external: { ...(hit.url ? { url: hit.url } : {}) },
    search: {
      queries: [hit.name, `${hit.name} 歌ってみた`],
      preferCover: hit.source === 'utaitedb',
    },
  };
}

export function toSongMatch(hit: ProviderSongHit, vocaloidContext: boolean): ExternalMatch {
  const title = hit.artist ? `${hit.title} — ${hit.artist}` : hit.title;
  const queries = [hit.title, `${hit.title} ${hit.artist}`.trim()];
  const preferCover = hit.source === 'utaitedb' || vocaloidContext;
  return {
    id: externalId(hit.source, `${hit.title} ${hit.artist}`),
    type: 'song',
    name: title,
    aliases: hit.aliases,
    ...(hit.note ? { description: hit.note } : {}),
    ...(hit.year ? { tags: [String(hit.year)] } : {}),
    source: hit.source,
    external: { ...(hit.url ? { url: hit.url } : {}) },
    search: {
      queries: preferCover ? coverQueries(queries).slice(0, 4) : queries,
      preferCover,
    },
  };
}

export function toAnimeMatch(hit: ProviderAnimeHit): ExternalMatch {
  const name = hit.title.ja ?? hit.title.en ?? hit.title.romaji ?? '未命名动画';
  const names = Object.fromEntries(
    Object.entries(hit.title).filter((entry): entry is [string, string] => Boolean(entry[1])),
  );
  return {
    id: externalId(hit.source, name),
    type: 'anime',
    name,
    names,
    aliases: hit.aliases,
    ...(hit.genres.length > 0 ? { description: hit.genres.join(' / ') } : {}),
    source: hit.source,
    external: {
      ...(hit.id ? { anilist: hit.id } : {}),
      ...(hit.idMal ? { mal: hit.idMal } : {}),
      ...(hit.siteUrl ? { url: hit.siteUrl } : {}),
    },
    search: {
      queries: [name, `${name} OP`, `${name} ED`],
      preferCover: false,
    },
  };
}
