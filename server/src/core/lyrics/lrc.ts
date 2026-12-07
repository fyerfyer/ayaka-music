/**
 * LRC 纯逻辑：解析 / 生成 / 三轨按时间戳合并 / 当前行定位。
 *
 * 解析必须兼容三类真实格式：
 * - 标准 `[mm:ss.xx]` / `[hh:mm:ss.xxx]`
 * - 网易云等常见的 `[mm:ss:cc]`（第三段是厘秒，播放器通常按这个解释）
 * - 增强 LRC 的行内 `<mm:ss.xx>` 词级标签（展示时剥掉，保留文本）
 *
 * 三轨合并不能再用 `Map<时间戳, 行>`：对齐/搬运源里同一个时间戳出现多行是合法的，
 * 用 Map 会让后面的行覆盖前面的译文。这里按时间顺序一对一消费，允许 150ms 抖动。
 */

export interface LrcLine {
  /** 秒（保留原精度） */
  time: number;
  text: string;
}

/**
 * 非歌词行（制作名单/标注）。只匹配“字段名 + 冒号”形式，避免误伤正文
 * （例如歌词「歌を歌う」不能被当成 credit）。
 */
const CREDIT_FIELDS = new Set(
  [
    '作词', '作詞', '作曲', '编曲', '編曲', '制作人', '製作人', 'プロデュース',
    '词', '詞', '曲', 'lyric', 'lyrics', 'music', 'composer', 'arrange', 'arranger',
    'producer', 'vocal', 'vocals', 'guitar', 'bass', 'drums', 'piano', 'strings',
    'mix', 'mixed', 'master', 'mastered', 'illustration', 'movie', 'director',
    '歌', '演唱', '混音', '母带', '錄音', '录音', '和声', 'コーラス', 'イラスト',
    '動画', '監督', '企画', '制作',
  ].map((field) => field.toLowerCase()),
);

/** 播放页/桌面歌词开头展示的主制作名单；其余 credits 不进歌词行。 */
const PRIMARY_CREDIT_FIELDS = new Set(
  ['作词', '作詞', '作曲', '编曲', '編曲', '词', '詞', '曲', 'lyric', 'lyrics', 'music', 'composer', 'arrange', 'arranger'].map(
    (field) => field.toLowerCase(),
  ),
);

export interface LyricCredit {
  role: string;
  value: string;
}

interface CreditParts {
  field: string;
  role: string;
  value: string;
}

function creditParts(text: string): CreditParts | null {
  const value = text.trim();
  const colon = value.search(/[:：]/);
  if (colon <= 0) return null;
  const role = value.slice(0, colon).trim();
  const field = role.toLowerCase();
  if (!CREDIT_FIELDS.has(field)) return null;
  const content = value.slice(colon + 1).trim();
  return { field, role, value: content };
}

export function isCreditLine(text: string): boolean {
  return creditParts(text) !== null;
}

export function isPrimaryCreditLine(text: string): boolean {
  const parts = creditParts(text);
  return parts !== null && PRIMARY_CREDIT_FIELDS.has(parts.field);
}

export function isSeparatorLine(text: string): boolean {
  return /^[-—–_=*~·\s]+$/.test(text.trim());
}

export function isNonLyricLine(text: string): boolean {
  if (!text.trim()) return false;
  return isCreditLine(text) || isSeparatorLine(text);
}

export interface ParseLrcOptions {
  /** 已知曲目时长（秒）：用于消歧 `[01:02:03]` 是 1:02.03 还是 1:02:03。 */
  duration?: number;
}

const TAG_RE = /\[([0-9]{1,3}:[0-9]{1,2}(?::[0-9]{1,3})?(?:[.:][0-9]{1,3})?)\]/g;
const OFFSET_RE = /\[offset:\s*([+-]?\d+)\s*\]/i;
const INLINE_WORD_TAG_RE = /<\d{1,3}:\d{1,2}(?::\d{1,2})?(?:[.:]\d{1,3})?>/g;

/**
 * 从 LRC/纯文本里提取制作名单（作词/作曲/编曲等），保持原始出现顺序并去重。
 * 时间戳/元信息标签不影响提取；展示层只选取词曲编等主字段。
 */
export function extractCredits(text: string | null | undefined): LyricCredit[] {
  if (!text) return [];
  const out: LyricCredit[] = [];
  const seen = new Set<string>();
  for (const raw of text.split(/\r?\n/)) {
    const line = raw
      .trim()
      .replace(TAG_RE, '')
      .replace(INLINE_WORD_TAG_RE, '')
      .trim();
    const parts = creditParts(line);
    if (!parts || !parts.value) continue;
    const key = `${parts.field}\u0000${parts.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ role: parts.role, value: parts.value });
  }
  return out;
}

/** 只保留词曲编，供播放页/桌面歌词开头展示。 */
export function primaryCredits(credits: LyricCredit[]): LyricCredit[] {
  return credits.filter((credit) => PRIMARY_CREDIT_FIELDS.has(credit.role.trim().toLowerCase()));
}

interface ParsedTag {
  /** 标准 mm:ss 或 hh:mm:ss 解释（秒） */
  standard: number;
  /** 三段冒号格式的 `mm:ss:cc` 解释（秒） */
  colonFraction: number | null;
}

function fractionValue(raw: string | undefined): number {
  if (!raw) return 0;
  const digits = raw.replace(/[^0-9]/g, '');
  if (!digits) return 0;
  if (digits.length === 1) return Number(digits) / 10;
  if (digits.length === 2) return Number(digits) / 100;
  return Number(digits.slice(0, 3)) / 1000;
}

/**
 * 解析单个时间标签。返回 standard 与 colonFraction 两种候选：
 * - `[00:03.20]` 只有 standard=3.2
 * - `[00:03:20]` standard=3分20秒，colonFraction=3.2秒
 * - `[01:02:03.500]` 带小数点，按 hh:mm:ss.500 解释
 */
export function parseTimestampTag(tag: string): ParsedTag | null {
  const inner = tag.slice(1, -1).trim();
  if (!inner) return null;
  const segs = inner.split(':');
  if (segs.length < 2 || segs.length > 3) return null;

  const last = segs[segs.length - 1]!;
  const dot = last.lastIndexOf('.');
  const hasDot = dot !== -1;
  const secondPart = hasDot ? last.slice(0, dot) : last;
  const fracPart = hasDot ? last.slice(dot + 1) : undefined;

  const nums = [segs[0]!, ...segs.slice(1, -1), secondPart].map((s) => Number(s));
  if (nums.some((n) => !Number.isInteger(n) || n < 0)) return null;
  const frac = fractionValue(fracPart);

  if (segs.length === 2) {
    const [m, s] = nums as [number, number];
    if (s >= 60) return null;
    return { standard: m * 60 + s + frac, colonFraction: null };
  }

  const [a, b, c] = nums as [number, number, number];
  if (hasDot) {
    // `[hh:mm:ss.xxx]`：第三段带小数点，按标准小时格式
    if (b >= 60 || c >= 60) return null;
    return { standard: a * 3600 + b * 60 + c + frac, colonFraction: null };
  }
  // `[mm:ss:cc]`：第三段应是 <100 的厘秒；>=100 只可能是小时格式的秒
  if (c >= 100) return null;
  const standard = a * 3600 + b * 60 + c;
  // 必须保留原始字符串的前导零：`:03` 是 30ms，不是 300ms
  const colonFraction = a * 60 + b + fractionValue(segs[2]!);
  return { standard, colonFraction };
}

function chooseTagTime(tag: ParsedTag, duration: number | undefined): number {
  if (tag.colonFraction === null) return tag.standard;
  if (duration === undefined) return tag.colonFraction;
  const limit = duration * 1.02 + 1;
  const standardFits = tag.standard <= limit;
  const fractionFits = tag.colonFraction <= limit;
  if (fractionFits && !standardFits) return tag.colonFraction;
  if (standardFits && !fractionFits) return tag.standard;
  // 两者都像合法：小时级长音频优先小时解释，其余按 mm:ss:cc
  if (duration >= 3600 && standardFits && tag.standard >= 3600) return tag.standard;
  return tag.colonFraction;
}

/**
 * 解析 LRC 文本：支持一行多时间戳、元信息标签跳过、`[offset:±ms]`、增强 LRC 行内词标签；
 * 结果按时间稳定排序。空文本行保留（标记间奏位置，映射/合并用）。
 */
export function parseLrc(
  text: string | null | undefined,
  options: ParseLrcOptions = {},
): LrcLine[] {
  if (!text) return [];
  const offsetSec = (() => {
    const match = OFFSET_RE.exec(text);
    if (!match) return 0;
    const ms = Number(match[1]!);
    return Number.isFinite(ms) ? ms / 1000 : 0;
  })();

  const lines: Array<LrcLine & { order: number }> = [];
  let order = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const tags = [...line.matchAll(TAG_RE)].map((m) => m[0]);
    if (tags.length === 0) continue; // 元信息行 [ti:..] / [ar:..] / 纯文本
    const content = line
      .replace(TAG_RE, '')
      .replace(INLINE_WORD_TAG_RE, '')
      .trim();
    for (const tagText of tags) {
      const parsed = parseTimestampTag(tagText);
      if (!parsed) continue;
      const time = Math.max(0, chooseTagTime(parsed, options.duration) + offsetSec);
      lines.push({ time, text: content, order: order++ });
    }
  }
  lines.sort((a, b) => a.time - b.time || a.order - b.order);
  return lines.map(({ time, text }) => ({ time, text }));
}

/** 是否含可展示的时间轴（至少一行合法时间戳 + 文本）。 */
export function isSyncedLrc(text: string | null | undefined, duration?: number): boolean {
  return parseLrc(text, { duration }).some((line) => line.text.trim().length > 0);
}

/**
 * 纯文本歌词（无时间轴）→ 行数组。
 * 兼容 LrcApi 的 `[!text]` 前缀、LRC 元信息标签、增强 LRC 行内词标签；
 * 过滤制作名单（作词/作曲等），但不把普通正文误删。
 */
export function parsePlainLyrics(text: string | null | undefined): string[] {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map((raw) =>
      raw
        .trim()
        .replace(/^\[![^\]]+\]/, '')
        .replace(TAG_RE, '')
        .replace(INLINE_WORD_TAG_RE, '')
        .trim(),
    )
    .filter((line) => line.length > 0)
    .filter((line) => !/^\[[^\]]+\]$/.test(line))
    .filter((line) => !isNonLyricLine(line));
}

/**
 * 纯文本歌词合成一条均匀分布的时间轴，仅作为 Whisper 自动对齐的“时间先验”。
 * 不直接用于展示（展示仍走 plainLines 静态面板）。
 */
export function synthesizePlainLrc(lines: string[], duration?: number): string {
  const content = lines.filter((line) => line.trim().length > 0);
  if (content.length === 0) return '';
  const end = duration !== undefined && duration > 5 ? Math.max(0, duration - 2) : Math.max(0, content.length * 4);
  const step = content.length > 1 ? end / (content.length - 1) : 0;
  return toLrc(content.map((text, index) => ({ time: step * index, text })));
}

/** 取歌词正文（保留时间轴文本），用于语言判断/TTS 等只需要文本的场景。 */
export function lyricsText(text: string | null | undefined): string {
  return parsePlainLyrics(text).join('\n');
}

/** 生成 LRC 文本（mm:ss.xx，centisecond 精度）。 */
export function toLrc(lines: LrcLine[]): string {
  const stamp = (t: number): string => {
    const totalCentis = Math.round(Math.max(0, t) * 100);
    const m = Math.floor(totalCentis / 6000);
    const s = Math.floor((totalCentis % 6000) / 100);
    const frac = totalCentis % 100;
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(frac).padStart(2, '0')}`;
  };
  return lines.map((l) => `[${stamp(l.time)}]${l.text}`).join('\n');
}

export interface MergedLine {
  time: number;
  text: string;
  translation: string | null;
  roman: string | null;
}

export interface MergeTracksOptions {
  /** 允许的时间戳抖动（秒）；网易云双轨通常完全一致，搬运/AI 轨可能有几十毫秒偏差。 */
  toleranceSec?: number;
  /** 已知曲目时长，传给 parseLrc 消歧三段冒号格式。 */
  duration?: number;
}

/**
 * 按时间顺序一对一合并三轨：同一时间戳多行时依次消费译文的同名多行，
 * 不再用 Map 让最后一行覆盖前面所有行。译文行时间早于当前原文行超过容差时视为孤儿跳过。
 */
export function mergeTracks(
  lrc: string | null | undefined,
  tlyric: string | null | undefined,
  romalrc: string | null | undefined,
  options: MergeTracksOptions = {},
): MergedLine[] {
  const tolerance = options.toleranceSec ?? 0.15;
  const base = parseLrc(lrc, { duration: options.duration });
  const translations = parseLrc(tlyric, { duration: options.duration });
  const romans = parseLrc(romalrc, { duration: options.duration });

  const consume = (
    source: LrcLine[],
    baseLine: LrcLine,
    cursor: { index: number },
  ): string | null => {
    while (cursor.index < source.length) {
      const candidate = source[cursor.index]!;
      if (candidate.time < baseLine.time - tolerance) {
        cursor.index += 1;
        continue;
      }
      if (candidate.time > baseLine.time + tolerance) return null;
      cursor.index += 1;
      return candidate.text;
    }
    return null;
  };

  const tCursor = { index: 0 };
  const rCursor = { index: 0 };
  return base.map((line) => {
    // 制作名单不消费译文/罗马音：源轨没有这些行，若不跳过，5.12 的译文会落到“作曲”上
    // （实测 INTERNET OVERDOSE 的 5.12 组里“作曲/编曲/正文”三行同时间）。
    const credit = isNonLyricLine(line.text);
    return {
      time: line.time,
      text: line.text,
      translation: credit ? null : consume(translations, line, tCursor),
      roman: credit ? null : consume(romans, line, rCursor),
    };
  });
}

/**
 * 展示用行选择：保留第一句正文之前的词曲编 credits，丢弃正文中途/末尾的 credits
 * 与分隔线；没有正文时保留词曲编（纯 credits 的 LRC 也能显示）。
 * 翻译/对齐仍使用原始 LRC，不受这里影响。
 */
export function selectDisplayLines(
  lines: MergedLine[],
  isHeader: (text: string) => boolean = () => false,
): MergedLine[] {
  const displayable = lines.filter(
    (line) => line.text.trim().length > 0 && !isHeader(line.text),
  );
  const firstLyricIndex = displayable.findIndex((line) => !isNonLyricLine(line.text));
  return displayable.filter((line, index) => {
    if (isSeparatorLine(line.text)) return false;
    if (!isCreditLine(line.text)) return true;
    if (!isPrimaryCreditLine(line.text)) return false;
    return firstLyricIndex === -1 || index < firstLyricIndex;
  });
}

/**
 * 时间轴整体平移（毫秒，正值=歌词延后）：写盘副产物用——
 * 产物脱离本应用也要与音频同步，所以直接改写成偏移后的绝对时间戳（钳到 0 起）。
 * 偏移为 0 时原样返回（含元信息行不动）。
 */
export function shiftLrc(lrc: string, offsetMs: number, duration?: number): string {
  if (!offsetMs) return lrc;
  const delta = offsetMs / 1000;
  return toLrc(
    parseLrc(lrc, { duration }).map((l) => ({ time: Math.max(0, l.time + delta), text: l.text })),
  );
}

/** 当前行下标：最后一个 time <= position 的行；无（position 在第一行前）返回 -1。 */
export function currentLineIndex(lines: Array<Pick<LrcLine, 'time'>>, position: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let ans = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (lines[mid]!.time <= position) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
