/** 订阅发现的别名收集：平台译名优先，其次是 MusicBrainz/UtaiteDB 的别名。 */
import { normalizeFolded } from '../../search/text/variants.js';

export interface AliasSeed {
  name: string;
  aliases?: string[];
  source: string;
}

export interface AliasQueryCandidate {
  query: string;
  source: string;
}

const JUNK_ALIAS_RE = /^(?:unknown|n\/a|null|none|\[unknown\])$/i;

function usable(value: string, query: string, seen: Set<string>): boolean {
  const alias = value.trim();
  if (alias.length < 2 || JUNK_ALIAS_RE.test(alias)) return false;
  const key = normalizeFolded(alias);
  if (!key || key === normalizeFolded(query) || seen.has(key)) return false;
  seen.add(key);
  return true;
}

/**
 * 从平台容器/外部 provider 命中里挑出可补搜的别名。
 * `seeds` 的顺序就是优先级：平台 transNames 放在 provider 别名前面。
 */
export function pickAliasQueries(
  query: string,
  seeds: AliasSeed[],
  max: number,
): AliasQueryCandidate[] {
  if (max <= 0) return [];
  const seen = new Set<string>([normalizeFolded(query)]);
  const out: AliasQueryCandidate[] = [];
  for (const seed of seeds) {
    const values = [seed.name, ...(seed.aliases ?? [])];
    for (const value of values) {
      if (out.length >= max) return out;
      if (!usable(value, query, seen)) continue;
      out.push({ query: value.trim(), source: seed.source });
    }
  }
  return out;
}
