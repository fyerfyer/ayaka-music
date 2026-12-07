/**
 * 订阅发现的频道名匹配与频道类型判断（纯函数）。
 *
 * 目标不是“包含 query 就算匹配”：B 站里大量用户名包含同一个词，但属于不同的人/企划。
 * 这里把匹配分成完全一致、允许后缀、额外人名、无关几档，并识别粉丝/搬运/歌单频道。
 *
 * 平台别名（网易云 trans/transNames、MusicBrainz 别名）与繁简/异体字折叠都参与匹配；
 * 但“前缀 + 另一个中日文名字”只进 fuzzy，避免把 向日葵なっつofficial 当成 向日葵 本人。
 */
import type { SubscriptionTargetKind } from '@ayaka-music-pipe/plugin-sdk';
import {
  foldVariants,
  normalizeFolded,
  stripChannelDecorations,
} from '../../search/text/variants.js';
import { normalizeSpaced } from '../../search/text/title.js';
import type {
  DiscoveredChannelKind,
  SubscriptionOwnership,
  SubscriptionRole,
} from '../types.js';

export type ChannelKind = DiscoveredChannelKind;
export type ChannelRelation = 'self' | 'fan' | 'related' | 'unknown';

export interface ChannelNameMatch {
  /** 0–1；低于 0.5 的候选不进入发现结果。 */
  score: number;
  kind: ChannelKind;
  reason?: string;
  /** 命中的平台别名（主名字未命中时）。 */
  matchedAlias?: string;
}

export interface ChannelMatchOptions {
  aliases?: string[];
}

const LATIN_SUFFIXES = new Set([
  'official',
  'channel',
  'ch',
  'music',
  'cover',
  'covers',
  'fans',
  'fan',
  'fandom',
  'bilibili',
  'bili',
  'yt',
  'youtube',
  'radio',
  'station',
  'tv',
  'studio',
  'project',
  'bot',
]);

const CJK_SUFFIXES = [
  '官方',
  '频道',
  '粉絲',
  '粉丝',
  '搬运',
  '搬運',
  '个人向',
  '個人向',
  '个人',
  '应援',
  '應援',
  '音乐',
  '音樂',
  '电台',
  '電台',
  '歌单',
  '歌單',
  '合集',
  '精选',
  '精選',
  '收藏',
  '循环',
  '循環',
  '冷门',
  '冷門',
  '资源',
  '資源',
  '存档',
  '存檔',
  '非官方',
  '字幕',
  '组',
  '組',
  '频道主',
];

const PLAYLIST_RE =
  /歌单|歌單|合集|精选|精選|收藏|循环|循環|歌ってみた集|おすすめ.*集|オススメ.*集|playlist|collection/i;
const FAN_RE = /粉丝|粉絲|个人向|個人向|搬运|搬運|应援|應援|非官方|存档|存檔|资源|資源|冷门|冷門|fandom|fan\b|\bbot\b|官方入驻|官方入駐/i;
const OFFICIAL_NAME_RE = /official|官方/i;

function hasCjk(value: string): boolean {
  return /[\u3040-\u30ff\u3400-\u9fff]/u.test(value);
}

function words(value: string): string[] {
  return normalizeSpaced(foldVariants(value))
    .split(' ')
    .map((part) => part.trim())
    .filter(Boolean);
}

function isAllowedExtra(token: string): boolean {
  if (LATIN_SUFFIXES.has(token)) return true;
  return CJK_SUFFIXES.includes(token);
}

function classifyKind(name: string, description?: string): ChannelKind {
  const text = `${name} ${description ?? ''}`;
  if (PLAYLIST_RE.test(text)) return 'playlist';
  if (FAN_RE.test(text)) return 'fan';
  if (OFFICIAL_NAME_RE.test(name)) return 'official';
  return 'unknown';
}

/** 从名字尾部剥掉一个频道后缀，返回剩余部分（用于 `Alpha_Beta粉丝` 这类）。 */
function stripSuffix(token: string): string {
  for (const suffix of CJK_SUFFIXES) {
    if (token.endsWith(suffix) && token.length > suffix.length) {
      return token.slice(0, -suffix.length);
    }
  }
  return token;
}

function matchOne(query: string, name: string, kind: ChannelKind): ChannelNameMatch {
  const rawQuery = query.trim();
  const rawName = name.trim();
  if (!rawQuery || !rawName) return { score: 0, kind };
  const q = normalizeFolded(rawQuery);
  const n = normalizeFolded(rawName);
  if (!q || !n) return { score: 0, kind };

  if (n === q) return { score: 1, kind };

  const qWords = words(rawQuery);
  const nWords = words(rawName);
  const latinQuery = /^[a-z0-9][a-z0-9 .&'_-]*$/i.test(foldVariants(rawQuery));
  const cjkQuery = hasCjk(rawQuery);

  if (latinQuery) {
    // 用空格分词后比较；`Alpha_Beta` / `ALPHA-TANAKA` 会拆成两个词。
    if (qWords.length > 0 && nWords.length >= qWords.length) {
      const startsWithQuery = qWords.every((word, index) => nWords[index] === word);
      if (startsWithQuery) {
        const extra = nWords.slice(qWords.length);
        if (extra.length === 0) return { score: 1, kind };
        if (extra.every(isAllowedExtra)) {
          return {
            score: kind === 'playlist' ? 0.78 : 0.9,
            kind,
            reason: '名字包含查询 + 频道后缀',
          };
        }
        const stripped = extra.map(stripSuffix).filter(Boolean);
        if (extra.length === 1 && hasCjk(extra[0]!) && stripped[0] !== extra[0]) {
          return { score: kind === 'playlist' ? 0.58 : 0.72, kind, reason: '额外人名/后缀' };
        }
        if (extra.length <= 2 && extra.some((token) => hasCjk(token))) {
          return { score: kind === 'playlist' ? 0.5 : 0.64, kind, reason: '额外人名' };
        }
        return { score: 0.22, kind, reason: '额外拉丁词，疑似另一个人' };
      }

      // query 不在开头但出现在名字里（`前缀_Alpha`）。
      if (qWords.every((word) => nWords.includes(word))) {
        return { score: kind === 'playlist' ? 0.42 : 0.56, kind, reason: 'query 在名字中后段' };
      }
    }

    // 没有空格分隔的 `Alpha个人向` 这类。
    if (n.startsWith(q)) {
      const suffix = n.slice(q.length);
      if (isAllowedExtra(suffix) || CJK_SUFFIXES.some((item) => suffix.startsWith(item))) {
        return { score: kind === 'playlist' ? 0.78 : 0.88, kind, reason: '名字前缀匹配' };
      }
      if (hasCjk(suffix)) {
        return { score: kind === 'playlist' ? 0.5 : 0.66, kind, reason: '前缀 + 额外人名' };
      }
      return { score: 0.25, kind, reason: '前缀 + 额外拉丁词' };
    }

    // 日文/中文名 + 英文罗马字混写（示例艺人Marine / MarineChサンプルアーティスト）。
    // 完整 query 对不上，但至少一个较长的英文词出现在名字里：放 fuzzy，不硬丢。
    const matchedTokens = qWords.filter((word) => word.length >= 4 && n.includes(word));
    if (matchedTokens.length > 0 && matchedTokens.length / qWords.length >= 0.5) {
      return { score: 0.5, kind, reason: '部分英文名匹配' };
    }
  }

  if (cjkQuery) {
    if (n.startsWith(q)) {
      const suffix = n.slice(q.length);
      if (!suffix) return { score: 1, kind };
      if (isAllowedExtra(suffix) || CJK_SUFFIXES.some((item) => suffix.startsWith(item))) {
        return { score: kind === 'playlist' ? 0.78 : 0.9, kind, reason: '名字包含查询 + 频道后缀' };
      }
      // 纯拉丁后缀（示例艺人Marine）可能是本人的罗马字，放 fuzzy 上沿。
      if (/^[a-z0-9]+$/i.test(suffix)) {
        return { score: 0.8, kind, reason: '名字 + 罗马字后缀' };
      }
      // 前缀相同但后面是另一个中日文名字（向日葵なっつofficial / 向日葵远程控制），不是本人。
      return { score: kind === 'playlist' ? 0.5 : 0.62, kind, reason: '前缀 + 另一个名字' };
    }
    if (n.endsWith(q)) {
      const prefix = n.slice(0, -q.length);
      if (prefix && isAllowedExtra(prefix)) {
        return { score: kind === 'playlist' ? 0.78 : 0.9, kind, reason: '频道后缀 + 查询' };
      }
      return { score: kind === 'playlist' ? 0.45 : 0.65, kind, reason: '查询在名字尾部' };
    }
    if (n.includes(q)) return { score: kind === 'playlist' ? 0.45 : 0.6, kind, reason: '名字包含查询' };
    const coverage = qWords.filter((word) => nWords.includes(word)).length / Math.max(1, qWords.length);
    if (coverage >= 0.8) return { score: 0.62, kind, reason: '分词覆盖率较高' };
    return { score: 0.2, kind };
  }

  // 混合文本的兜底：只在开头/结尾出现时给中等分。
  if (n.startsWith(q) || n.endsWith(q)) return { score: 0.7, kind, reason: '名字首尾包含查询' };
  if (n.includes(q)) return { score: 0.45, kind, reason: '名字仅部分包含查询' };
  return { score: 0.1, kind };
}

/**
 * 名字匹配：
 * - `Alpha` / `Alpha个人向` / `Alpha_Official` 高；
 * - `Alpha_Beta粉丝` 中（额外人名 + 粉丝后缀）；
 * - `ALPHA-TANAKA` 低（额外拉丁人名，可能是另一个人）；
 * - `前缀_Alpha` 低到中（query 在尾部）。
 * - 平台别名（网易云 transNames 等）命中时取别名分，并返回 matchedAlias。
 */
export function matchChannelName(
  query: string,
  name: string,
  description?: string,
  options: ChannelMatchOptions = {},
): ChannelNameMatch {
  if (!query.trim() || !name.trim()) return { score: 0, kind: 'unknown' };
  const kind = classifyKind(name, description);
  let best = matchOne(query, name, kind);
  let matchedAlias: string | undefined;

  // 频道名外的【自用】/自收集/转载等装饰不应降低匹配分：
  // `【自用】示例企劃` 去掉前缀后就是精确匹配。
  const strippedName = stripChannelDecorations(name);
  if (normalizeFolded(strippedName) !== normalizeFolded(name)) {
    const stripped = matchOne(query, strippedName, kind);
    if (stripped.score > best.score) {
      best = {
        ...stripped,
        reason: stripped.reason ? `${stripped.reason}（去频道装饰）` : '去频道装饰后匹配',
      };
    }
  }

  for (const alias of options.aliases ?? []) {
    const value = alias.trim();
    if (!value || normalizeFolded(value) === normalizeFolded(name)) continue;
    for (const aliasValue of [value, stripChannelDecorations(value)]) {
      if (!aliasValue.trim()) continue;
      const result = matchOne(query, aliasValue, kind);
      if (result.score > best.score) {
        best = result;
        matchedAlias = value;
      }
    }
  }

  return {
    ...best,
    ...(matchedAlias
      ? { matchedAlias, reason: best.reason ? `${best.reason}（别名 ${matchedAlias}）` : `别名匹配（${matchedAlias}）` }
      : {}),
  };
}

function matchesName(value: string, names: string[]): boolean {
  const target = normalizeFolded(value);
  if (!target) return false;
  return names.some((name) => {
    const candidate = normalizeFolded(name);
    return candidate.length > 0 && (candidate === target || candidate.includes(target) || target.includes(candidate));
  });
}

/**
 * 官方/本人 vs 粉丝/搬运 vs 只相关。
 * - 网易云歌手账号：self；
 * - B 站 UP：认证或粉丝量足够才算 self，小号/假 official 只算 unknown/fan；
 * - 播客频道：上传者就是目标名字才算 self，否则是粉丝/搬运；
 * - 单集证据频道（名字不匹配）由调用方标 related。
 */
export function inferRelation(input: {
  kind: SubscriptionTargetKind;
  name: string;
  query: string;
  aliases?: string[];
  ownerName?: string;
  fans?: number;
  verified?: boolean;
  channelKind: ChannelKind;
  nameScore: number;
}): ChannelRelation {
  if (input.kind === 'artist') return 'self';
  if (input.kind === 'rss') return 'self';
  if (input.channelKind === 'fan' || input.channelKind === 'playlist') return 'fan';

  const owner = input.ownerName?.trim();
  const names = [input.query, input.name, ...(input.aliases ?? [])];
  const ownerMatches = owner ? matchesName(owner, names) : false;

  if (input.kind === 'podcast_channel') {
    if (ownerMatches) return 'self';
    return input.nameScore >= 0.5 ? 'fan' : 'related';
  }

  if (input.kind === 'up') {
    if (input.verified || (input.fans ?? 0) >= 10_000) return 'self';
    if (input.nameScore >= 0.85) return 'unknown';
    return 'related';
  }

  return input.nameScore >= 0.5 ? 'unknown' : 'related';
}

/**
 * 候选角色：创作者本人 vs 合集/频道 vs 只相关。
 *
 * 播客/UP 的名字与查询高度匹配、但上传者不是本人时，它不是“假账号”，而是一个
 * 可能值得订阅的合集频道；这里显式区分 role 与 relation，避免候选过滤器一刀切。
 */
export function inferRole(input: {
  kind: SubscriptionTargetKind;
  channelKind: ChannelKind;
  relation: ChannelRelation;
  nameScore: number;
}): SubscriptionRole {
  if (input.kind === 'artist' || input.kind === 'rss') return 'creator';
  if (input.channelKind === 'playlist' || input.channelKind === 'fan') {
    return input.nameScore >= 0.5 ? 'collection' : 'related';
  }
  if (input.relation === 'self') return 'creator';
  if (input.nameScore >= 0.85) return 'collection';
  return 'related';
}

/** 维护者：本人/官方、粉丝/搬运/自用合集、未知。 */
export function inferOwnership(input: {
  kind: SubscriptionTargetKind;
  channelKind: ChannelKind;
  relation: ChannelRelation;
  nameScore: number;
}): SubscriptionOwnership {
  if (input.kind === 'artist' || input.kind === 'rss') return 'self';
  if (input.relation === 'self') return 'self';
  if (input.channelKind === 'fan' || input.channelKind === 'playlist') return 'fan';
  if (input.relation === 'fan') return 'fan';
  if (input.nameScore >= 0.85) return 'unknown';
  return 'unknown';
}

/** 频道类型对发现评分的加减分；官方疑似假号也会被压。 */
export function channelKindAdjustment(input: {
  kind: ChannelKind;
  name: string;
  verified?: boolean;
  fans?: number;
}): { delta: number; reason?: string } {
  if (input.kind === 'playlist') return { delta: -12, reason: '歌单/合集频道' };
  if (input.verified) return { delta: 5, reason: '平台认证' };
  if (input.kind === 'fan') return { delta: -6, reason: '粉丝/搬运频道' };
  if (input.kind === 'official') {
    if (/official|官方/i.test(input.name)) {
      // 大账号的官方名通常可信，只是平台未给组织认证；小账号才需要重罚。
      if ((input.fans ?? 0) >= 10_000) return { delta: 0, reason: '官方名（平台未认证组织）' };
      return { delta: -10, reason: '名字含官方但未认证，谨慎判断' };
    }
  }
  return { delta: 0 };
}
