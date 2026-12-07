/**
 * 发现候选池：所有 origin 共用一个 Map，保证同一频道只 preview/展示一次。
 * 只做便宜的规则过滤；语义判断留给 judge。
 */
import type { ArtistItem, MusicItem, SubscriptionTargetKind } from '@ayaka-music-pipe/plugin-sdk';
import type { TasteProfile } from '../../agent/taste/types.js';
import { isAudiobookNoise } from '../../search/filters/audiobook.js';
import { normalizeText } from '../../search/text/normalize.js';
import {
  inferOwnership,
  inferRelation,
  inferRole,
  matchChannelName,
  type ChannelKind,
  type ChannelRelation,
} from './match.js';
import { BAD_CATEGORY_RE, isFemaleVoice, isMaleVoice, isVerified } from './scoring.js';
import type { ChannelVerdict } from '../types.js';

export type DiscoveryOrigin = 'exact' | 'alias' | 'keyword' | 'tag' | 'episode';

export interface CandidateRecord {
  artist: ArtistItem;
  kind: SubscriptionTargetKind;
  origins: Set<DiscoveryOrigin>;
  sourceQueries: Set<string>;
  sourceTags: Set<string>;
  aliasSource?: string;
  nameMatch: number;
  channelKind: ChannelKind;
  relation: ChannelRelation;
  role: 'creator' | 'collection' | 'related';
  ownership: 'self' | 'fan' | 'unknown';
  matchedAlias?: string;
  /** 平台译名/品味档案别名（强）；外部 MusicBrainz 别名默认弱，只作补充。 */
  aliasStrong?: boolean;
  verified: boolean;
  lowActivity: boolean;
  latest: MusicItem[];
  lastPublishedAt?: number;
  evidence?: string[];
  matchCount?: number;
  /** 单集反查：频道名去装饰后与目标精确一致。 */
  albumStrongHit?: boolean;
  musicRatio?: number;
  latestError?: string;
  semantic?: ChannelVerdict;
  genderMismatch: boolean;
}

function nameKey(value: string): string {
  return normalizeText(value);
}

function exactKnownName(value: string, names: readonly string[]): boolean {
  const key = nameKey(value);
  if (!key) return false;
  return names.some((name) => nameKey(name) === key);
}

function knownException(value: string, names: readonly string[]): boolean {
  const key = nameKey(value);
  return names.some((name) => {
    const candidate = nameKey(name);
    return candidate.length > 0 && (key === candidate || key.includes(candidate));
  });
}

/** 歌手 5 首歌不算“低活跃”；播客/UP 的单集/投稿门槛才用 30/500。 */
function isLowActivity(kind: SubscriptionTargetKind, artist: ArtistItem): boolean {
  if (kind === 'artist') return (artist.worksCount ?? 0) < 3 && (artist.fans ?? 0) < 1_000;
  return (artist.worksCount ?? 0) < 30 && (artist.fans ?? 0) < 500;
}

const RELATION_RANK: Record<ChannelRelation, number> = {
  self: 3,
  unknown: 2,
  fan: 1,
  related: 0,
};

export interface AddCandidateInput {
  artist: ArtistItem;
  kind: SubscriptionTargetKind;
  origin: DiscoveryOrigin;
  query: string;
  tag?: string;
  aliasSource?: string;
  aliasStrong?: boolean;
  vocal?: 'female' | 'male' | 'any';
  taste?: { get(): TasteProfile } | null;
  /** 单集证据频道：名字匹配可能很低，但证据足够时仍保留。 */
  allowLowMatch?: boolean;
  evidence?: string[];
  matchCount?: number;
  albumStrongHit?: boolean;
  latest?: MusicItem[];
  lastPublishedAt?: number;
}

export class CandidatePool {
  private readonly map = new Map<string, CandidateRecord>();

  add(input: AddCandidateInput): CandidateRecord | null {
    const { artist } = input;
    if (isAudiobookNoise(artist.name)) return null;
    if (artist.worksCount === 0) return null;
    const categories = artist.categories ?? [];
    if (categories.some((value) => BAD_CATEGORY_RE.test(value))) return null;

    const profile = input.taste?.get();
    const matched = matchChannelName(input.query, artist.name, artist.description, {
      aliases: artist.aliases,
    });
    const keywordOnly = input.origin === 'keyword';
    if (!keywordOnly && !input.allowLowMatch && matched.score < 0.5) return null;
    if (input.origin === 'tag' && !input.allowLowMatch && matched.score < 0.8) return null;

    const lowActivity = isLowActivity(input.kind, artist);
    if (input.origin === 'tag' && (artist.fans ?? 0) < 1_000 && (artist.worksCount ?? 0) < 50) {
      return null;
    }

    let genderMismatch = false;
    if (input.vocal === 'female') {
      if (
        profile &&
        exactKnownName(artist.name, profile.voiceHints.male) &&
        !knownException(artist.name, profile.maleExceptions)
      ) {
        return null;
      }
      genderMismatch =
        !knownException(artist.name, profile?.maleExceptions ?? []) &&
        isMaleVoice(`${artist.name} ${artist.description ?? ''}`, profile?.voiceHints);
    } else if (input.vocal === 'male') {
      if (profile && exactKnownName(artist.name, profile.voiceHints.female)) return null;
      genderMismatch = isFemaleVoice(
        `${artist.name} ${artist.description ?? ''}`,
        profile?.voiceHints,
      );
    }

    const relation = inferRelation({
      kind: input.kind,
      name: artist.name,
      query: input.query,
      ...(artist.aliases ? { aliases: artist.aliases } : {}),
      ...(artist.ownerName ? { ownerName: artist.ownerName } : {}),
      ...(artist.fans !== undefined ? { fans: artist.fans } : {}),
      ...(artist.verified !== undefined ? { verified: artist.verified } : {}),
      channelKind: matched.kind,
      nameScore: matched.score,
    });
    const role = inferRole({
      kind: input.kind,
      channelKind: matched.kind,
      relation,
      nameScore: matched.score,
    });
    const ownership = inferOwnership({
      kind: input.kind,
      channelKind: matched.kind,
      relation,
      nameScore: matched.score,
    });

    const key = `${artist.platform}:${artist.id}`;
    const existing = this.map.get(key);
    if (existing) {
      existing.origins.add(input.origin);
      existing.sourceQueries.add(input.query);
      if (input.tag) existing.sourceTags.add(input.tag);
      if (!existing.aliasSource && input.aliasSource) existing.aliasSource = input.aliasSource;
      if (input.aliasStrong) existing.aliasStrong = true;
      if (
        matched.score > existing.nameMatch ||
        RELATION_RANK[relation] > RELATION_RANK[existing.relation]
      ) {
        existing.nameMatch = Math.max(existing.nameMatch, matched.score);
        existing.channelKind = matched.kind;
        existing.relation = relation;
        existing.role = role;
        existing.ownership = ownership;
        existing.verified = isVerified(artist);
        if (matched.matchedAlias) existing.matchedAlias = matched.matchedAlias;
      }
      if (lowActivity) existing.lowActivity = true;
      if (genderMismatch) existing.genderMismatch = true;
      if (input.evidence?.length) {
        existing.evidence = [...new Set([...(existing.evidence ?? []), ...input.evidence])].slice(0, 6);
        existing.matchCount = Math.max(existing.matchCount ?? 0, input.matchCount ?? input.evidence.length);
      }
      if (input.albumStrongHit) existing.albumStrongHit = true;
      if (input.latest?.length && existing.latest.length === 0) existing.latest = input.latest;
      if (input.lastPublishedAt !== undefined) {
        existing.lastPublishedAt = Math.max(existing.lastPublishedAt ?? 0, input.lastPublishedAt);
      }
      return existing;
    }

    const record: CandidateRecord = {
      artist,
      kind: input.kind,
      origins: new Set([input.origin]),
      sourceQueries: new Set([input.query]),
      sourceTags: new Set(input.tag ? [input.tag] : []),
      ...(input.aliasSource ? { aliasSource: input.aliasSource } : {}),
      ...(input.aliasStrong ? { aliasStrong: true } : {}),
      nameMatch: keywordOnly ? 0 : matched.score,
      channelKind: matched.kind,
      relation,
      role,
      ownership,
      ...(matched.matchedAlias ? { matchedAlias: matched.matchedAlias } : {}),
      verified: isVerified(artist),
      lowActivity,
      latest: input.latest ?? [],
      ...(input.lastPublishedAt !== undefined ? { lastPublishedAt: input.lastPublishedAt } : {}),
      ...(input.evidence?.length ? { evidence: input.evidence.slice(0, 6) } : {}),
      ...(input.matchCount !== undefined ? { matchCount: input.matchCount } : {}),
      ...(input.albumStrongHit ? { albumStrongHit: true } : {}),
      genderMismatch,
    };
    this.map.set(key, record);
    return record;
  }

  get(key: string): CandidateRecord | undefined {
    return this.map.get(key);
  }

  values(): CandidateRecord[] {
    return [...this.map.values()];
  }

  get size(): number {
    return this.map.size;
  }
}
