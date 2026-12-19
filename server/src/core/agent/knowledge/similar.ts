/**
 * 曲风画像（纯函数）。
 *
 * 输入来自平台标签（B 站 tags、可播代理 tags）、本地音频画像与标题/艺人信号；
 * 可选合并本地音频画像（TrackProfile.source='audio'）。候选召回/取舍在 similar-music / discovery Skills。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { coreTitle } from '../../search/text/title.js';
import { AI_COVER_RE, SYNTHETIC_VOICE_RE } from '../../search/text/signals.js';
import {
  summarizeAudioProfile,
  type AudioProfile,
  type AudioProfileSummary,
} from '../../audio/index.js';

export interface TrackProfile {
  /** metadata=标签/元数据；hybrid=元数据 + 本地音频画像；audio=仅音频 */
  source: 'metadata' | 'hybrid' | 'audio';
  canonicalTitle: string;
  genres: string[];
  moods: string[];
  scenes: string[];
  tags: string[];
  vocal: 'human' | 'synthetic' | 'instrumental' | 'unknown';
  /** 标题/标签明确是 AI 翻唱；按翻唱处理，不等同于合成音原曲。 */
  aiCover?: boolean;
  confidence: 'high' | 'medium' | 'low';
  sources: string[];
  notes: string[];
  /** 本地音频画像摘要（BPM/节奏/风格），没有音频分析时缺省 */
  audio?: AudioProfileSummary;
}

export interface SimilarSeedInput {
  seed: MusicItem;
  /** 可播代理版本的平台标签（如 B 站 tags），只作为风格线索。 */
  extraTags?: string[];
  audio?: AudioProfile;
}

/** 去掉标题里的搬运/版本装饰，尽量还原原曲名。 */
export function canonicalizeTitle(title: string): string {
  // B 站/官方 MV 常见「歌名」/『歌名』前缀；先取引用里的歌名，避免把艺人名并进作品名。
  const quoted = title.match(/[「『]([^」』]+)[」』]/)?.[1]?.trim();
  const base = quoted || title;
  const withoutDecor = base.replace(/【[^】]*】/g, ' ').replace(/\[[^\]]*\]/g, ' ');
  const primary = withoutDecor.split(/\s*[/／]\s*/)[0] || withoutDecor;
  return coreTitle(primary)
    .replace(/(?:covered\s+by|cover|歌ってみた|翻唱|翻自|カバー).*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseExtraTags(extra: Record<string, unknown> | undefined): string[] {
  const raw = extra?.tags;
  if (Array.isArray(raw)) return raw.filter((tag): tag is string => typeof tag === 'string');
  if (typeof raw === 'string') return raw.split(/[,，、]/).map((tag) => tag.trim()).filter(Boolean);
  return [];
}

const INSTRUMENTAL_RE = /off\s*vocal|instrumental|inst\b|伴奏|カラオケ|纯音乐|卡拉OK/i;

const GENRE_RULES: Array<[RegExp, string]> = [
  [/city\s*pop|シティポップ/i, 'city-pop'],
  [/j-?pop|jpop|japanese\s*pop|日本流行/i, 'j-pop'],
  [/anime|anisong|アニソン|动漫|动画/i, 'anison'],
  [/vocaloid|ボカロ|术力口/i, 'vocaloid'],
  [/utaite|歌い手|唱见/i, 'utaite'],
  [/girls?\s*band|ガールズバンド|乐队/i, 'band'],
  [/rock|ロック|guitar|吉他/i, 'rock'],
  [/metal|メタル/i, 'metal'],
  [/punk|パンク/i, 'punk'],
  [/electronic|edm|techno|house|dubstep|电子/i, 'electronic'],
  [/idol|アイドル|偶像/i, 'idol'],
  [/hip.?hop|rap|ラップ/i, 'hip-hop'],
  [/r&b|rnb/i, 'r&b'],
  [/jazz|ジャズ/i, 'jazz'],
  [/classical|classic|古典|钢琴|piano/i, 'classical'],
  [/folk|acoustic|アコースティック|民谣/i, 'acoustic'],
  [/lo-?fi/i, 'lo-fi'],
  [/ambient|アンビエント|氛围/i, 'ambient'],
  [/eurobeat|ユーロビート/i, 'eurobeat'],
  [/denpa|電波|电波/i, 'denpa'],
  [/kawaii|かわいい|可爱/i, 'kawaii'],
];

const MOOD_RULES: Array<[RegExp, string]> = [
  [/happy|joy| upbeat|明るい|快乐|开心/i, 'happy'],
  [/sad|悲しい|悲伤|切ない/i, 'sad'],
  [/melancholy|melancholic|忧郁|哀伤/i, 'melancholic'],
  [/energetic|energy|元気|高能|燃/i, 'energetic'],
  [/party|dance|パーティ|派对/i, 'party'],
  [/dark|暗い|黑暗|阴郁/i, 'dark'],
  [/relax|chill|calm|癒し|放松|治愈/i, 'relaxed'],
  [/dreamy|浮游|梦幻/i, 'dreamy'],
  [/romantic|love|恋|浪漫/i, 'romantic'],
  [/aggressive|激しい|激烈|攻击/i, 'aggressive'],
  [/uplifting|positive|前向き| uplifting/i, 'uplifting'],
];

function matchRules(tags: string[], rules: Array<[RegExp, string]>): string[] {
  const text = tags.join(' ');
  return [...new Set(rules.filter(([re]) => re.test(text)).map(([, label]) => label))];
}

export function buildTrackProfile(input: SimilarSeedInput): TrackProfile {
  const seedTags = [...parseExtraTags(input.seed.extra), ...(input.extraTags ?? [])];
  const audio = input.audio ? summarizeAudioProfile(input.audio) : undefined;
  const audioTags = audio?.styleTags ?? [];
  const tags = [...new Set([...seedTags, ...audioTags])]
    .map((tag) => tag.trim())
    .filter(Boolean);
  const titleAndArtist = `${input.seed.title} ${input.seed.artist}`;
  const aiCover = AI_COVER_RE.test(`${titleAndArtist} ${tags.join(' ')}`);
  const genres = [...new Set([...matchRules(tags, GENRE_RULES), ...audioTags])].slice(0, 12);
  const moods = [...new Set([...matchRules(tags, MOOD_RULES), ...(audio?.moods ?? [])])];
  const scenes = [
    ...(genres.includes('vocaloid') ? ['vocaloid'] : []),
    ...(genres.includes('utaite') ? ['utaite'] : []),
    ...(genres.includes('anison') ? ['anison'] : []),
    ...(/vtuber|バーチャル/i.test(tags.join(' ')) || /vtuber/i.test(input.seed.artist) ? ['vtuber'] : []),
  ];
  const vocal = INSTRUMENTAL_RE.test(titleAndArtist)
    ? 'instrumental'
    : aiCover
      ? 'human'
      : SYNTHETIC_VOICE_RE.test(titleAndArtist) || /synthetic/i.test(tags.join(' '))
        ? 'synthetic'
        : /cover|utaite|歌い手|唱见|vocalist|singer|female\s*vocal/i.test(tags.join(' '))
          ? 'human'
          : 'unknown';
  const confidence: TrackProfile['confidence'] = audio
    ? audioTags.length >= 3
      ? 'high'
      : 'medium'
    : seedTags.length >= 2
      ? 'medium'
      : 'low';
  const notes: string[] = [];
  if (!audio && seedTags.length === 0) {
    notes.push('平台未提供曲风标签，画像主要来自标题/艺人信号，置信度低');
  }
  if (audio) {
    notes.push(
      `本地音频画像：BPM ${audio.bpm} · 节奏感 ${Math.round(audio.rhythmScore * 100)}/100 · ` +
        `${audio.styleTags.slice(0, 5).join(' / ')}${audio.moods.length > 0 ? ` · ${audio.moods.join(' / ')}` : ''}`,
    );
  }
  if (input.extraTags && input.extraTags.length > 0) {
    notes.push('风格线索包含可播版本（同曲视频/翻唱）的平台标签');
  }
  if (aiCover) notes.push('识别为 AI 翻唱；按翻唱处理，不是合成音原曲');
  else if (vocal === 'synthetic') notes.push('识别为合成音原曲（VOCALOID/UTAU/VoiSona 等），不是真人翻唱');
  if (vocal === 'instrumental') notes.push('识别为伴奏/纯音乐');
  return {
    source: audio ? (seedTags.length > 0 ? 'hybrid' : 'audio') : 'metadata',
    canonicalTitle: canonicalizeTitle(input.seed.title) || input.seed.title,
    genres,
    moods,
    scenes,
    tags,
    vocal,
    ...(aiCover ? { aiCover: true } : {}),
    confidence,
    sources: [
      ...(seedTags.length > 0 ? ['platform-tags'] : []),
      ...(input.extraTags && input.extraTags.length > 0 ? ['surrogate-tags'] : []),
      ...(audio ? ['audio'] : []),
      ...(tags.length > 0 ? ['title-signals'] : []),
    ],
    notes,
    ...(audio ? { audio } : {}),
  };
}
