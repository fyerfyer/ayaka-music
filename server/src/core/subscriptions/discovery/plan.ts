/** 订阅发现查询计划：纠错、别名、关键词去重、类别自动识别与全局预算。 */
import type { TasteProfile } from '../../agent/taste/types.js';
import { queryVariants } from '../../search/text/variants.js';
import { aliasesOf, knownNamesOf } from './scoring.js';
import { correctKnownName, uniqueQueries, type QueryCorrection } from './query.js';
import type { SubscriptionDiscoveryConfig } from '../types.js';

export type DiscoveryMode = 'auto' | 'name' | 'category';

export interface AliasQuery {
  query: string;
  source: string;
}

export interface DiscoveryPlan {
  mode: DiscoveryMode;
  exact: string[];
  aliases: AliasQuery[];
  keywords: string[];
  /** 类别查询自动推导的标签（如 utaite/vtuber）；作为平台关键词兜底，显式 tags 仍由调用方合并。 */
  tags: string[];
  corrections: QueryCorrection[];
  /** 所有实际要发 artist 搜索的词（已去重），用于预算/诊断。 */
  searchQueries: string[];
}

interface CategoryRule {
  test: RegExp;
  tags: string[];
  keywords: string[];
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    test: /唱见|唱見|歌い手|utaite|歌ってみた|歌枠|歌回|翻唱|\bcover\b/i,
    tags: ['utaite'],
    keywords: ['歌ってみた', '歌枠', '歌い手'],
  },
  {
    test: /vtuber|バーチャル|虚拟主播|虛擬主播|\bvtb\b/i,
    tags: ['vtuber'],
    keywords: ['Vtuber', '歌枠'],
  },
  {
    test: /ボカロ|vocaloid|术曲|术力口|術曲|術力口/i,
    tags: ['vocaloid'],
    keywords: ['歌ってみた', 'ボカロ'],
  },
];

interface CategoryDetection {
  mode: DiscoveryMode;
  queries: string[];
  tags: string[];
  keywords: string[];
}

const CATEGORY_ONLY_RE =
  /^(?:日本|日系|女性|女声|男性|男声|女|男|的|类|系|向|一些|推荐|求|找|来个|来点|音乐|歌曲|翻唱|频道|播客|主播|唱见|唱見|歌い手|utaite|vtuber|vtb|バーチャル|虚拟主播|虛擬主播|ボカロ|vocaloid|术曲|术力口|術曲|術力口|歌ってみた|歌枠|歌回|\s)+$/i;

/**
 * 类别查询识别：
 * - “日本女唱见 / VTuber / 术曲” → 无名字，走 tags + 频道关键词；
 * - “Alpha 唱见” → 保留 Alpha 做精确搜索，同时补歌ってみた关键词；
 * - 普通名字 → name 模式，不自动跑外部相似源。
 */
export function detectCategory(queries: string[], mode: DiscoveryMode = 'auto'): CategoryDetection {
  const tags = new Set<string>();
  const keywords = new Set<string>();
  const names: string[] = [];
  let matched = false;

  for (const query of queries) {
    const raw = query.trim();
    if (!raw) continue;
    let residual = raw;
    let hit = false;
    for (const rule of CATEGORY_RULES) {
      if (!rule.test.test(raw)) continue;
      hit = true;
      matched = true;
      for (const tag of rule.tags) tags.add(tag);
      for (const keyword of rule.keywords) keywords.add(keyword);
      residual = residual.replace(rule.test, ' ').replace(/\s+/g, ' ').trim();
    }
    if (hit) {
      if (residual && !CATEGORY_ONLY_RE.test(residual)) names.push(residual);
      continue;
    }
    names.push(raw);
  }

  if (mode === 'name') {
    return { mode: 'name', queries: queries.map((q) => q.trim()).filter(Boolean), tags: [], keywords: [] };
  }
  if (mode === 'category') {
    return {
      mode: 'category',
      queries: names,
      tags: [...tags],
      keywords: [...keywords],
    };
  }
  if (matched && names.length === 0) {
    return { mode: 'category', queries: [], tags: [...tags], keywords: [...keywords] };
  }
  return {
    mode: 'name',
    queries: names.length > 0 ? names : queries.map((q) => q.trim()).filter(Boolean),
    tags: [...tags],
    keywords: [...keywords],
  };
}

function key(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

export function buildDiscoveryPlan(
  input: {
    queries: string[];
    keywords?: string[];
    tags?: string[];
    mode?: DiscoveryMode;
  },
  taste: { get(): TasteProfile } | null | undefined,
  config: SubscriptionDiscoveryConfig,
): DiscoveryPlan {
  const category = detectCategory(input.queries, input.mode ?? 'auto');
  const corrections: QueryCorrection[] = [];
  const corrected: string[] = [];
  for (const query of uniqueQueries(category.queries, Math.max(1, config.maxQueries))) {
    const fixed = correctKnownName(query, knownNamesOf(taste));
    if (fixed) {
      corrections.push({ from: query, to: fixed });
      corrected.push(fixed);
    } else {
      corrected.push(query);
    }
  }
  // 每个名字附带简体/繁体/日文新字体变体：平台搜索对 計画/计划 不做等价，
  // 只搜原写法会漏掉用日文命名的频道（如 【自用】示例企劃）。
  const expanded = corrected.flatMap((query) => queryVariants(query, 3));
  const exact = uniqueQueries(expanded, config.maxQueries);
  const seen = new Set(exact.map(key));

  const aliases: AliasQuery[] = [];
  for (const query of exact) {
    if (aliases.length >= config.maxAliases) break;
    for (const alias of aliasesOf(query, taste)) {
      if (aliases.length >= config.maxAliases) break;
      const value = alias.trim();
      const aliasKey = key(value);
      if (!aliasKey || seen.has(aliasKey)) continue;
      seen.add(aliasKey);
      aliases.push({ query: value, source: query });
    }
  }

  const keywords: string[] = [];
  for (const keyword of uniqueQueries(
    [...(input.keywords ?? []), ...category.keywords],
    config.maxKeywords,
  )) {
    const keywordKey = key(keyword);
    if (!keywordKey || seen.has(keywordKey)) continue;
    seen.add(keywordKey);
    keywords.push(keyword);
  }

  const tags = [...new Set([...(input.tags ?? []), ...category.tags])].slice(0, config.maxTags);

  return {
    mode: category.mode,
    exact,
    aliases,
    keywords,
    tags,
    corrections,
    searchQueries: [
      ...exact,
      ...aliases.map((entry) => entry.query),
      ...keywords,
    ],
  };
}
