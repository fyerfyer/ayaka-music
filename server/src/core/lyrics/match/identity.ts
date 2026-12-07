/**
 * 歌词身份解析的纯文本工具。
 *
 * 这里不再生成“规则 plan”；只保留标题/艺人候选、归一化和相似度，
 * 供 LLM 输出校验、候选评分和 LRC tags 比较使用。
 *
 * 原则是 extract, don't delete：
 * - 引号/方括号/圆括号内容先分类，是 4K/字幕/歌ってみた 这类噪声才丢弃；
 * - 括号外的正文、破折号/下划线/斜杠两侧都保留为候选；
 * - 不要求这里一次就猜对，最终由 LLM identity + 统一 scorer 决定。
 */
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeText } from '../../search/text/normalize.js';
import { textSimilarity as bigramSimilarity } from '../../search/text/similarity.js';

export type TitleCandidateSource = 'quoted' | 'outside' | 'bracket' | 'separator-left' | 'separator-right';

export interface TitleCandidate {
  text: string;
  confidence: number;
  source: TitleCandidateSource;
}

/** 只用于“这个括号是不是纯元数据”的噪声词；不是歌曲版本语义的唯一来源。 */
const NOISE_WORDS = [
  'official music video',
  'official video',
  'music video',
  'official',
  'mv',
  'pv',
  'op',
  'ed',
  'full ver',
  'full version',
  'lyrics',
  'lyric video',
  '字幕',
  '中文字幕',
  '中日字幕',
  '日文字幕',
  '双语字幕',
  '完整版',
  '完整',
  '高音质',
  '高音質',
  '无损',
  '無損',
  '顶级画质',
  '頂級畫質',
  '画质',
  '畫質',
  '高清',
  '4k',
  '8k',
  '1080p',
  '720p',
  '60fps',
  'hdr',
  'hi-res',
  'hires',
  'hq',
  'hd',
  'mmd',
  '歌ってみた',
  '歌みた',
  '試唱',
  '试唱',
  '翻唱',
  '翻自',
  'covered by',
  'cover',
  '授权转载',
  '授權轉載',
  '转载',
  '轉載',
  '搬运',
  '搬運',
  '中字',
  '字幕版',
  'live',
  '现场',
  '現場',
  '演唱会',
  '演唱會',
  '生放送',
  '直播',
] as const;

const NOISE_WORDS_SORTED = [...NOISE_WORDS].sort((a, b) => b.length - a.length);
const NOISE_SET = new Set(NOISE_WORDS.map((word) => normalizeText(word)));

/**
 * 只从标题尾部去掉明确的视频/音质后缀；不能用完整 NOISE_WORDS 清洗整段标题，
 * 否则 Love Live! / Live and Learn / Official髭男dism 会被误删。
 */
const TRAILING_NOISE_WORDS = [
  'official music video',
  'official video',
  'music video',
  'lyric video',
  'lyrics video',
  'official',
  'full version',
  'full ver',
  'mv',
  'pv',
  '4k',
  '8k',
  '1080p',
  '720p',
  '60fps',
  'hi-res',
  'hires',
  'hdr',
  'hq',
  'hd',
  '字幕',
  '中文字幕',
  '中日字幕',
  '日文字幕',
  '双语字幕',
  '字幕版',
  '完整版',
  '高音质',
  '高音質',
  '无损',
  '無損',
  '顶级画质',
  '頂級畫質',
  '画质',
  '畫質',
  '高清',
] as const;
const TRAILING_NOISE_SORTED = [...TRAILING_NOISE_WORDS].sort((a, b) => b.length - a.length);

const QUOTE_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['「', '」'],
  ['『', '』'],
  ['“', '”'],
  ['"', '"'],
  ['《', '》'],
];

const BRACKET_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['【', '】'],
  ['［', '］'],
  ['[', ']'],
  ['（', '）'],
  ['(', ')'],
  ['{', '}'],
];

const SEPARATORS = [
  ' - ',
  ' – ',
  ' — ',
  ' | ',
  '｜',
  ' / ',
  '／',
  '//',
  ' ⧸ ',
  ' ⁄ ',
  ' _ ',
  ' × ',
  ' ＆ ',
  ' & ',
  ' · ',
] as const;

const TITLE_REJECT_RE =
  /music\s*video|\bmv\b|\bpv\b|4k|8k|copyright|字幕|完整版|主题曲|主題歌|现场|現場|生放送/i;

const GENERIC_TITLES = new Set(
  [
    'hello',
    'stay',
    'home',
    'love',
    'blue',
    'again',
    'one',
    'smile',
    'dream',
    'night',
    'summer',
    'winter',
    'rain',
    'snow',
    'flower',
    'voice',
    'song',
    'music',
    'kiss',
    'goodbye',
    'change',
    'answer',
    'story',
    'memory',
    'moon',
    'star',
    'sky',
    'sea',
    'fire',
    'water',
    'light',
    'dark',
    'alive',
    'forever',
    'promise',
    'future',
    'beautiful',
    'crazy',
    'happy',
    'sad',
    'lonely',
    'sweet',
    'sugar',
    'honey',
    'cherry',
    'paradise',
    'identity',
  ].map(normalizeText),
);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripNoiseWords(text: string): string {
  let value = text.normalize('NFKC');
  // 长词优先：先去掉「中日字幕」，不要让「字幕」把它拆成「中日」。
  for (const word of NOISE_WORDS_SORTED) {
    const pattern = /^[\x20-\x7e]+$/.test(word)
      ? new RegExp(`\\b${escapeRegExp(word)}\\b`, 'gi')
      : new RegExp(escapeRegExp(word), 'gi');
    value = value.replace(pattern, ' ');
  }
  return value.replace(/\s+/g, ' ').trim();
}

/** 只去掉标题尾部的视频/音质后缀，保留 Love Live! / Live and Learn 这类正文。 */
function stripTrailingNoise(text: string): string {
  let value = text.normalize('NFKC').trim();
  for (let round = 0; round < 4; round += 1) {
    value = value.replace(/[\s\-–—|/_,:：;；·.]+$/u, '').trim();
    let changed = false;
    for (const word of TRAILING_NOISE_SORTED) {
      const escaped = escapeRegExp(word);
      const pattern = /^[\x20-\x7e]+$/.test(word)
        ? new RegExp(`(?:^|[\\s\\-–—|/])${escaped}[\\s\\-–—|/_,:：;；.]*$`, 'i')
        : new RegExp(`${escaped}[\\s\\-–—|/_,:：;；.]*$`, 'i');
      if (pattern.test(value)) {
        value = value.replace(pattern, '').trim();
        changed = true;
        break;
      }
    }
    if (!changed) break;
  }
  return value.trim();
}

/** 只剥离客串署名，不碰 (Live/Remix/English ver.) 等真正的版本/语言标记。 */
const FEAT_CREDIT_RE = /\s*[（(]\s*(?:feat\.?|ft\.?|with)\s+[^）)]*[）)]\s*/gi;

export function stripFeatCredit(value: string): string {
  return value.replace(FEAT_CREDIT_RE, ' ').replace(/\s+/g, ' ').trim();
}

/** 纯质量/字幕/版本噪声；含真实文字（歌名/人名）的括号不算噪声。 */
export function isNoiseSegment(text: string): boolean {
  // 先比完整串，避免「中日字幕」被短词「字幕」先拆掉后留下「中日」。
  if (NOISE_SET.has(normalizeText(text))) return true;
  const stripped = stripNoiseWords(text);
  if (!stripped) return true;
  const normalized = normalizeText(stripped);
  if (!normalized) return true;
  return NOISE_SET.has(normalized);
}

interface BracketSegment {
  text: string;
  start: number;
  end: number;
  kind: 'quote' | 'bracket';
}

function bracketSegments(text: string): BracketSegment[] {
  const out: BracketSegment[] = [];
  for (const [open, close] of [...QUOTE_PAIRS, ...BRACKET_PAIRS]) {
    let from = 0;
    while (from < text.length) {
      const start = text.indexOf(open, from);
      if (start < 0) break;
      const end = text.indexOf(close, start + open.length);
      if (end < 0) break;
      out.push({
        text: text.slice(start + open.length, end).trim(),
        start,
        end: end + close.length,
        kind: QUOTE_PAIRS.some(([o]) => o === open) ? 'quote' : 'bracket',
      });
      from = end + close.length;
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

function removeSegments(text: string, segments: readonly BracketSegment[]): string {
  let out = '';
  let cursor = 0;
  for (const segment of segments) {
    if (segment.start < cursor) continue;
    out += text.slice(cursor, segment.start) + ' ';
    cursor = segment.end;
  }
  out += text.slice(cursor);
  return out.replace(/\s+/g, ' ').trim();
}

/** 从搬运标题里抽引号中的歌名（噪声括号会跳过）。 */
export function extractQuotedTitle(title: string): string | null {
  const quoted = bracketSegments(title)
    .filter((segment) => segment.kind === 'quote')
    .map((segment) => segment.text)
    .filter((value) => value && !isNoiseSegment(value) && !TITLE_REJECT_RE.test(value));
  return quoted[0] ?? null;
}

function addCandidate(
  out: TitleCandidate[],
  seen: Set<string>,
  text: string,
  confidence: number,
  source: TitleCandidateSource,
): void {
  const value = text.replace(/\s+/g, ' ').trim().replace(/^[-–—:：\s]+|[-–—:：\s]+$/g, '');
  if (!value || isNoiseSegment(value)) return;
  const key = normalizeText(value);
  if (!key || seen.has(key)) return;
  seen.add(key);
  out.push({ text: value, confidence, source });
}

/** 生成有序歌名候选（不保证第一个一定正确；LLM plan 会全部用于校验）。 */
export function titleCandidates(title: string): TitleCandidate[] {
  const raw = title.normalize('NFKC');
  const out: TitleCandidate[] = [];
  const seen = new Set<string>();
  const segments = bracketSegments(raw);

  for (const segment of segments) {
    if (segment.kind === 'quote') {
      addCandidate(out, seen, segment.text, 0.95, 'quoted');
    }
  }

  // 不再因为“有引号”就直接 return：引号里可能是 Producer/作者而不是歌名，
  // outside 候选仍然要保留，最终由 LLM plan 和 scorer 决定。
  const outside = removeSegments(raw, segments);
  addCandidate(out, seen, stripTrailingNoise(outside), 0.9, 'outside');

  for (const segment of segments) {
    if (segment.kind === 'bracket') {
      addCandidate(out, seen, segment.text, 0.65, 'bracket');
    }
  }

  for (const separator of SEPARATORS) {
    let from = 0;
    while (from < raw.length) {
      const index = raw.indexOf(separator, from);
      if (index < 0) break;
      const left = raw.slice(0, index);
      const right = raw.slice(index + separator.length);
      addCandidate(out, seen, stripTrailingNoise(removeSegments(left, bracketSegments(left))), 0.75, 'separator-left');
      addCandidate(out, seen, stripTrailingNoise(removeSegments(right, bracketSegments(right))), 0.8, 'separator-right');
      from = index + separator.length;
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence);
}

/** 去掉艺人名尾部常见的频道/官方后缀；只处理尾部，避免误伤 Official髭男dism。 */
function stripArtistSuffix(value: string): string {
  return value
    .replace(/\s*[-–—]\s*(?:official|公式)\s*$/i, '')
    .replace(/\s*(?:official|公式|channel|ch\.?)\s*$/i, '')
    .trim();
}

function stripArtistPrefix(value: string): string {
  return value
    .replace(/^\s*(?:hololive|ホロライブ|にじさんじ|nijisanji)\s*[/／]\s*/i, '')
    .trim();
}

function artistParts(value: string): string[] {
  const cleaned = stripArtistPrefix(value.normalize('NFKC').trim());
  if (!cleaned) return [];
  return cleaned
    .split(/\s*(?:[/、,;&＆×⧸⁄]|\bfeat\.?\b|\bft\.?\b|\bwith\b)\s*/i)
    .map((part) => stripArtistSuffix(part.trim()))
    .filter(Boolean);
}

/** 展示/候选用的艺人拆分（保留原始大小写与文字，不归一化）。 */
export function splitArtistNames(value: string): string[] {
  return [...new Set(artistParts(value))];
}

/** 用于评分的归一化艺人列表（保留原串和拆分后的每一段）。 */
export function splitArtists(value: string): string[] {
  const parts = artistParts(value).map((part) => normalizeText(part)).filter((part) => part.length >= 2);
  const whole = normalizeText(stripArtistSuffix(value));
  return [...new Set([...(whole.length >= 2 ? [whole] : []), ...parts])];
}

/** 从 `Artist - Song` / `Artist《Song》` / 括号里的演唱者抽艺术家候选。 */
export function extractArtistCandidates(title: string): string[] {
  const raw = title.normalize('NFKC');
  const cleaned = raw
    .replace(/[【［\[][^】］\]]*[】］\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const out = new Set<string>();
  const add = (value: string | undefined): void => {
    const text = stripArtistSuffix(
      (value ?? '')
        .trim()
        .replace(/^[-–—:：\s「『“"《【[（(]+|[-–—:：\s」』”"》】\]）)]+$/g, ''),
    );
    if (text.length < 2 || text.length > 40) return;
    if (TITLE_REJECT_RE.test(text) || isNoiseSegment(text)) return;
    out.add(text);
  };
  const addWithParts = (value: string | undefined): void => {
    if (!value) return;
    // `MIMI covered by 佳鏡院`：左边是原唱，右边是翻唱者；不要把整串当艺人。
    const covered = value.match(/^(.{1,40}?)\s+covered\s+by\s+(.{1,40})$/i);
    if (covered) {
      add(covered[1]);
      add(covered[2]);
      return;
    }
    add(value);
    for (const part of artistParts(value)) add(part);
  };

  for (const separator of [' - ', ' – ', ' — ', ' / ', ' ⧸ ', ' ⁄ ', ' _ ', ' | ', '｜', ' × ']) {
    const index = cleaned.indexOf(separator);
    if (index > 0) addWithParts(cleaned.slice(0, index));
    if (index > 0) addWithParts(cleaned.slice(index + separator.length));
  }
  const quoted = cleaned.match(/^(.{2,40}?)\s*[《「『“"]/);
  if (quoted) addWithParts(quoted[1]);
  const by = cleaned.match(/\b(?:by|feat\.?|ft\.?)\s+(.{2,40})/i);
  if (by) addWithParts(by[1]);

  // 括号里的角色名/演唱者（初音ミク、重音テト、DECO*27 等）
  for (const segment of bracketSegments(raw)) {
    if (segment.kind === 'bracket') addWithParts(segment.text);
  }

  // 引号里是歌名时，前面整段可能是“艺人 + 装饰”，取最后一个空格前的 token 作为兜底
  const quoteTitle = extractQuotedTitle(title);
  if (quoteTitle) {
    const prefix = cleaned.split(quoteTitle)[0]?.trim();
    if (prefix) {
      const tokens = prefix.split(/\s+/).filter(Boolean);
      add(tokens[tokens.length - 1]);
    }
  }
  return [...out];
}

/** B 站等插件的 tags 放在 extra.tags；core 只做通用读取。 */
export function itemTags(item: MusicItem): string[] {
  const tags = item.extra?.tags;
  if (!Array.isArray(tags)) return [];
  return tags.filter((value): value is string => typeof value === 'string' && value.trim().length > 0);
}

/**
 * 泛标题/短标题：这类标题单独命中不可信，必须有艺人/时长/专辑佐证。
 * 注意只把“确实没有辨识度”的标题算进来，不把 2 字日文歌名一刀切。
 */
export function isGenericTitle(title: string): boolean {
  const key = normalizeText(title);
  if (!key) return true;
  if (key.length <= 1) return true;
  if (/^[ivxlcdm]+$/i.test(key)) return true;
  if (/^(.)\1+$/u.test(key)) return true;
  if (GENERIC_TITLES.has(key)) return true;
  return false;
}

/**
 * 歌曲标题相似度：复用搜索侧的字符 bigram Dice；额外给“包含关系”固定高分，
 * 用于标题带装饰/罗马音的长短版本匹配与 LLM 抽取防幻觉校验。
 */
export function textSimilarity(a: string, b: string): number {
  const left = normalizeText(a);
  const right = normalizeText(b);
  if (!left || !right) return 0;
  if (left === right) return 1;
  if (left.includes(right) || right.includes(left)) return 0.9;
  return bigramSimilarity(a, b);
}

/** 网易云占位“歌词”文本：命中即拒绝该候选。 */
const PLACEHOLDER_TEXT_RE =
  /^(暂无歌词|没有歌词|纯音乐[，,]?请欣赏|此歌曲为没有填词的纯音乐.?请您欣赏)$/;

export function isPlaceholderText(lrc: string): boolean {
  const lines = lrc
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter(Boolean);
  return lines.length > 0 && lines.every((line) => PLACEHOLDER_TEXT_RE.test(line));
}
