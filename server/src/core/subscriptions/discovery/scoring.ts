/** 订阅发现的纯评分/信号函数：不含网络、不含候选收集。 */
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import type { TasteProfile } from '../../agent/taste/types.js';
import { normalizeText } from '../../search/text/normalize.js';
import { detectVocalGender, hasMaleVoiceHint, type VoiceHints } from '../../search/text/signals.js';

export const MUSIC_INTENT_RE =
  /歌ってみた|歌枠|歌回|歌い手|歌姫|歌声|歌唱|歌曲|翻唱|cover|ボカロ|vocaloid|utaite|唱见|vtuber|バーチャル|vsinger|オリジナル|原创|music/i;
export const TALK_INTENT_RE =
  /杂谈|雜談|ラジオ|radio|トーク|talk|おしゃべり|访谈|訪談|闲聊|直播回放|助眠|睡前|有声书|有聲書|广播剧|廣播劇/i;
export const BAD_CATEGORY_RE = /有声书|有聲書|广播剧|廣播劇|助眠|睡前|相声|相聲|评书|評書/i;
export const RISK_CONTROL_RE = /412|-352|405|406|-460|风控|risk/i;

export function activityOf(lastPublishedAt: number | undefined, now: number): number {
  if (!lastPublishedAt) return 0.2;
  const days = (now - lastPublishedAt * 1000) / 86_400_000;
  if (!Number.isFinite(days) || days < 0) return 0.8;
  if (days <= 30) return 1;
  if (days <= 90) return 0.75;
  if (days <= 180) return 0.45;
  if (days <= 365) return 0.2;
  return 0.05;
}

export function scaleOf(artist: ArtistItem): number {
  const fans = artist.fans ?? 0;
  const works = artist.worksCount ?? 0;
  const fanScore = Math.min(1, Math.log10(fans + 1) / 5);
  const workScore =
    works >= 50 ? 1 : works >= 20 ? 0.8 : works >= 5 ? 0.5 : works >= 1 ? 0.25 : 0;
  return fanScore * 0.6 + workScore * 0.4;
}

export function timestampOf(artist: ArtistItem): number | undefined {
  return artist.lastPublishedAt !== undefined && artist.lastPublishedAt > 0
    ? artist.lastPublishedAt
    : undefined;
}

export function intentOf(artist: ArtistItem, includeTalk: boolean): number {
  const text = `${artist.name} ${artist.description ?? ''}`;
  if (BAD_CATEGORY_RE.test(text)) return 0;
  if (!includeTalk && TALK_INTENT_RE.test(text) && !MUSIC_INTENT_RE.test(text)) return 0.1;
  return MUSIC_INTENT_RE.test(text) ? 1 : 0.55;
}

export function isVerified(artist: ArtistItem): boolean {
  return artist.verified === true;
}

export function isMaleVoice(text: string, hints?: VoiceHints): boolean {
  return detectVocalGender(text, hints) === 'male' || hasMaleVoiceHint(text, hints);
}

export function isFemaleVoice(text: string, hints?: VoiceHints): boolean {
  return detectVocalGender(text, hints) === 'female';
}

export function isMaleException(
  name: string,
  taste?: { get(): TasteProfile } | null,
): boolean {
  const profile = taste?.get();
  if (!profile) return false;
  const normalized = normalizeText(name);
  return profile.maleExceptions.some((value) => {
    const candidate = normalizeText(value);
    return candidate.length > 0 && (normalized === candidate || normalized.includes(candidate));
  });
}

export function knownNamesOf(taste?: { get(): TasteProfile } | null): string[] {
  const profile = taste?.get();
  if (!profile) return [];
  const values = [
    ...profile.favoriteArtists,
    ...profile.voiceHints.female,
    ...profile.voiceHints.male,
    ...profile.voiceHints.group,
    ...profile.maleExceptions,
    ...profile.auto.topArtists.map((artist) => artist.name),
  ];
  return [...new Set(values)];
}

/** 只读 artists.md 的 `- 别名：...`；用于发现页的第二轮关联搜索。 */
export function aliasesOf(
  query: string,
  taste?: { get(): TasteProfile } | null,
): string[] {
  const profile = taste?.get();
  if (!profile) return [];
  const key = normalizeText(query);
  for (const [name, aliases] of Object.entries(profile.artistAliases ?? {})) {
    if (normalizeText(name) === key) return aliases;
    if (aliases.some((alias) => normalizeText(alias) === key)) {
      return [name, ...aliases.filter((alias) => normalizeText(alias) !== key)];
    }
  }
  return [];
}
