/**
 * 对齐后处理：把侧车返回的逐行匹配结果映射回原始三轨。
 *
 * 关键约束：
 * - 原始 LRC 的时间轴是“先验”，不是随手可丢的旧数据。侧车负责告诉我们对上哪些行；
 *   未匹配/离群行按原始相对间距映射，绝不再用 lyric-align 的 interpolate_gaps
 *   （它会把连续未匹配行压成同一个时间戳，实测 7 行全部落在 00:46.20）。
 * - 译文/罗马音按“旧时间 -> 新时间”的函数映射，不按行位置、也不按 ±3s 最近邻丢弃。
 * - 质量不过关返回 null，调用方保留原始歌词；不把一次坏对齐写进缓存。
 */
import { isNonLyricLine, parseLrc, toLrc, type LrcLine } from '../lrc.js';

export interface AlignedLineResult {
  /** 侧车回显的文本（仅用于调试/校验，映射以 index 为准） */
  text?: string;
  start: number | null;
  end?: number | null;
  matched: boolean;
  score?: number;
}

export interface AlignmentInput {
  /** 原始歌词数组下标 */
  baseIndex: number;
  text: string;
}

export interface AlignAnchor {
  oldTime: number;
  newTime: number;
}

export interface AlignmentQuality {
  matched: number;
  total: number;
  anchors: number;
  inliers: number;
  outliers: number;
  slope: number;
  intercept: number;
  /** 映射后新出现的重复时间行数 / 总行数；原本就同时间的多行不计入 */
  newDuplicateRatio: number;
  accepted: boolean;
  reason?: string;
}

export interface AlignmentMapping {
  slope: number;
  intercept: number;
  anchors: AlignAnchor[];
  quality: AlignmentQuality;
  mapTime(oldTime: number): number;
}

export interface AlignSegmentInfo {
  start: number;
  end: number;
  text: string;
}

export interface ApplyAlignmentOptions {
  duration?: number;
  /** ASR 段边界/文本；用于把同一段里的未匹配行分散到该段实际时间范围 */
  segments?: AlignSegmentInfo[];
  /** 最低匹配率（matched / total），默认 0.3 */
  minMatchedRatio?: number;
  /** 允许的新增重复时间比例，默认 0.15 */
  maxNewDuplicateRatio?: number;
  /** 允许的离群锚点比例，默认 0.4 */
  maxOutlierRatio?: number;
}

export interface AlignedTracks {
  lrc: string;
  tlyric: string | null;
  romalrc: string | null;
  quality: AlignmentQuality;
  /** 与原始 LRC 行序一一对应的新时间（秒）；AI 补翻按行号映射用 */
  lineTimes: number[];
}

export type AlignmentApplyResult =
  | ({ accepted: true; anchors: AlignAnchor[] } & AlignedTracks)
  | { accepted: false; quality: AlignmentQuality };

/** 送给侧车匹配的行：非空、非制作名单。返回的下标用于把结果映射回原数组。 */
export function prepareAlignmentInput(lines: LrcLine[]): AlignmentInput[] {
  const out: AlignmentInput[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const text = lines[i]!.text.trim();
    if (!text || isNonLyricLine(text)) continue;
    out.push({ baseIndex: i, text });
  }
  return out;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function roundKey(time: number): string {
  return time.toFixed(2);
}

/**
 * 映射新增的重复行数 / 总行数。
 * 只有“原本不同的旧时间被映射到同一个新时间”才算新增重复；原本就同时间的多行
 * （合法的多行同显）不计入。例：3 行旧时间 10/20/30 全部映射到 5 → 新增 2 行。
 */
function newDuplicateRatio(base: LrcLine[], newTimes: number[]): number {
  const groups = new Map<string, number[]>();
  for (let i = 0; i < base.length; i += 1) {
    const key = roundKey(newTimes[i]!);
    const indices = groups.get(key) ?? [];
    indices.push(i);
    groups.set(key, indices);
  }
  let added = 0;
  for (const indices of groups.values()) {
    if (indices.length <= 1) continue;
    const distinctOld = new Set(indices.map((i) => roundKey(base[i]!.time))).size;
    // d 个原本不同的时间被合并到同一个新时间 = 新增 d-1 个冲突
    if (distinctOld > 1) added += distinctOld - 1;
  }
  return base.length > 0 ? added / base.length : 0;
}

/** Theil-Sen：对匹配点做稳健斜率/截距，避免某几行被拉到间奏后污染整体。 */
function robustFit(anchors: AlignAnchor[]): { slope: number; intercept: number } {
  if (anchors.length === 0) return { slope: 1, intercept: 0 };
  if (anchors.length === 1) {
    return { slope: 1, intercept: anchors[0]!.newTime - anchors[0]!.oldTime };
  }
  const slopes: number[] = [];
  for (let i = 0; i < anchors.length; i += 1) {
    for (let j = i + 1; j < anchors.length; j += 1) {
      const dx = anchors[j]!.oldTime - anchors[i]!.oldTime;
      if (Math.abs(dx) > 0.05) slopes.push((anchors[j]!.newTime - anchors[i]!.newTime) / dx);
    }
  }
  const slope = slopes.length > 0 ? median(slopes) : 1;
  const intercept = median(anchors.map((a) => a.newTime - slope * a.oldTime));
  return { slope, intercept };
}

function dedupeAnchors(anchors: AlignAnchor[]): AlignAnchor[] {
  const byOld = new Map<string, number[]>();
  for (const a of anchors) {
    const key = roundKey(a.oldTime);
    const list = byOld.get(key) ?? [];
    list.push(a.newTime);
    byOld.set(key, list);
  }
  return [...byOld.entries()]
    .map(([key, values]) => ({ oldTime: Number(key), newTime: median(values) }))
    .sort((a, b) => a.oldTime - b.oldTime);
}

/**
 * 局部离群过滤：一个锚点如果偏离左右相邻锚点的连线 > 2.5s，说明它被对到了错误的
 * 段落（典型：间奏后的段落被当成了前一句）。全局仿射的残差阈值会被整首的时长跨度
 * 放大（span*6% 在这首歌是 10s+），抓不住 2–4s 的局部错位；先做局部过滤再拟合。
 */
function localOutlierFilter(anchors: AlignAnchor[]): AlignAnchor[] {
  let current = dedupeAnchors(anchors);
  for (let pass = 0; pass < 2 && current.length >= 3; pass += 1) {
    const kept: AlignAnchor[] = [];
    for (let i = 0; i < current.length; i += 1) {
      const anchor = current[i]!;
      if (i === 0 || i === current.length - 1) {
        kept.push(anchor);
        continue;
      }
      const left = current[i - 1]!;
      const right = current[i + 1]!;
      const span = right.oldTime - left.oldTime;
      const predicted =
        span <= 0
          ? left.newTime
          : left.newTime +
            ((right.newTime - left.newTime) * (anchor.oldTime - left.oldTime)) / span;
      if (Math.abs(anchor.newTime - predicted) <= 2.5) kept.push(anchor);
    }
    if (kept.length === current.length) break;
    current = kept;
  }
  return current;
}

interface BuildMappingResult {
  mapping: AlignmentMapping;
  /** 参与映射的锚点（已剔除离群/逆序） */
  inliers: AlignAnchor[];
}

function buildMapping(
  base: LrcLine[],
  inputs: AlignmentInput[],
  aligned: AlignedLineResult[],
  options: ApplyAlignmentOptions,
): BuildMappingResult | null {
  if (aligned.length !== inputs.length) return null;
  const anchors: AlignAnchor[] = [];
  let matched = 0;
  for (let i = 0; i < aligned.length; i += 1) {
    const result = aligned[i]!;
    const input = inputs[i]!;
    if (!result.matched) continue;
    matched += 1;
    if (result.start === null || !Number.isFinite(result.start) || result.start < 0) continue;
    const line = base[input.baseIndex];
    if (!line || !line.text.trim()) continue;
    anchors.push({ oldTime: line.time, newTime: result.start });
  }

  if (anchors.length === 0) {
    const quality: AlignmentQuality = {
      matched,
      total: inputs.length,
      anchors: 0,
      inliers: 0,
      outliers: 0,
      slope: 1,
      intercept: 0,
      newDuplicateRatio: 1,
      accepted: false,
      reason: '没有任何高置信锚点',
    };
    return {
      mapping: { slope: 1, intercept: 0, anchors: [], quality, mapTime: (t) => Math.max(0, t) },
      inliers: [],
    };
  }

  const oldSpan =
    Math.max(...anchors.map((a) => a.oldTime)) -
    Math.min(...anchors.map((a) => a.oldTime));
  // 先用 Theil-Sen 的全局趋势抓大离群点（它本身对少数离群点稳健），阈值不能随曲长放得太宽
  const residualLimit = Math.max(2.5, Math.min(5, Math.abs(oldSpan) * 0.02));
  let fit = robustFit(anchors);
  let inliers = anchors.filter(
    (a) => Math.abs(a.newTime - (fit.slope * a.oldTime + fit.intercept)) <= residualLimit,
  );
  for (let pass = 0; pass < 3 && inliers.length >= 2; pass += 1) {
    fit = robustFit(inliers);
    const next = anchors.filter(
      (a) => Math.abs(a.newTime - (fit.slope * a.oldTime + fit.intercept)) <= residualLimit,
    );
    if (next.length === inliers.length) break;
    inliers = next;
  }
  // 再做局部过滤，抓全局趋势看不出的 2–4s 局部错位；一次最多剔除 20%，避免邻居被
  // 大离群点污染时连锁误删正常锚点。
  const local = localOutlierFilter(inliers);
  const maxLocalRemoval = Math.max(1, Math.ceil(inliers.length * 0.2));
  if (local.length >= inliers.length - maxLocalRemoval) {
    inliers = local;
    fit = robustFit(inliers);
  }

  // 速度比超出常见变速范围（0.85–1.18）时退化为纯偏移；与设计文档的旧策略一致。
  if (fit.slope < 0.85 || fit.slope > 1.18) {
    fit = { slope: 1, intercept: median(anchors.map((a) => a.newTime - a.oldTime)) };
    inliers = anchors.filter((a) => Math.abs(a.newTime - (a.oldTime + fit.intercept)) <= residualLimit);
  }

  // 去掉逆序锚点：保留时间严格递增的序列，避免分段映射产生负区间。
  const sorted = dedupeAnchors(inliers);
  const monotonic: AlignAnchor[] = [];
  for (const anchor of sorted) {
    const prev = monotonic[monotonic.length - 1];
    if (!prev || anchor.newTime >= prev.newTime) monotonic.push(anchor);
  }
  if (monotonic.length >= 2) {
    const first = monotonic[0]!;
    const last = monotonic[monotonic.length - 1]!;
    fit = {
      slope: last.oldTime > first.oldTime ? (last.newTime - first.newTime) / (last.oldTime - first.oldTime) : 1,
      intercept: 0,
    };
    fit.intercept = first.newTime - fit.slope * first.oldTime;
  }

  const mapTime = (oldTime: number): number => {
    if (monotonic.length === 0) return Math.max(0, fit.slope * oldTime + fit.intercept);
    const first = monotonic[0]!;
    const last = monotonic[monotonic.length - 1]!;
    if (oldTime <= first.oldTime) {
      return Math.max(0, first.newTime + fit.slope * (oldTime - first.oldTime));
    }
    if (oldTime >= last.oldTime) {
      return Math.max(0, last.newTime + fit.slope * (oldTime - last.oldTime));
    }
    for (let i = 0; i < monotonic.length - 1; i += 1) {
      const left = monotonic[i]!;
      const right = monotonic[i + 1]!;
      if (oldTime >= left.oldTime && oldTime <= right.oldTime) {
        const span = right.oldTime - left.oldTime;
        if (span <= 0) return Math.max(0, left.newTime);
        const ratio = (oldTime - left.oldTime) / span;
        return Math.max(0, left.newTime + (right.newTime - left.newTime) * ratio);
      }
    }
    return Math.max(0, fit.slope * oldTime + fit.intercept);
  };

  const mappedTimes = base.map((line) => mapTime(line.time));
  const duplicates = newDuplicateRatio(base, mappedTimes);
  const minMatchedRatio = options.minMatchedRatio ?? 0.3;
  const maxNewDuplicateRatio = options.maxNewDuplicateRatio ?? 0.15;
  const maxOutlierRatio = options.maxOutlierRatio ?? 0.4;
  const outlierCount = anchors.length - monotonic.length;
  const outlierRatio = anchors.length > 0 ? outlierCount / anchors.length : 1;
  const matchedRatio = inputs.length > 0 ? matched / inputs.length : 0;
  const enoughAnchors = monotonic.length >= 2 || (inputs.length <= 4 && monotonic.length >= 1);
  let reason: string | undefined;
  if (matchedRatio < minMatchedRatio) reason = `匹配率过低（${matched}/${inputs.length}）`;
  else if (!enoughAnchors) reason = `有效锚点不足（${monotonic.length}）`;
  else if (duplicates > maxNewDuplicateRatio) reason = `映射产生过多重复时间（${Math.round(duplicates * 100)}%）`;
  else if (outlierRatio > maxOutlierRatio) reason = `离群锚点过多（${Math.round(outlierRatio * 100)}%）`;

  const quality: AlignmentQuality = {
    matched,
    total: inputs.length,
    anchors: anchors.length,
    inliers: monotonic.length,
    outliers: outlierCount,
    slope: fit.slope,
    intercept: fit.intercept,
    newDuplicateRatio: duplicates,
    accepted: reason === undefined,
    ...(reason ? { reason } : {}),
  };

  return {
    mapping: {
      slope: fit.slope,
      intercept: fit.intercept,
      anchors: monotonic,
      quality,
      mapTime,
    },
    inliers: monotonic,
  };
}

interface LineAnchor {
  baseIndex: number;
  oldTime: number;
  newTime: number;
  score: number;
}

interface LineAlignmentResult {
  anchors: AlignAnchor[];
  lineTimes: number[];
  quality: AlignmentQuality;
}

function normalizedText(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, '');
}

/** 字符 bigram Dice 相似度：对中日文和拉丁文都够用，不引入分词依赖。 */
function textSimilarity(a: string, b: string): number {
  const left = normalizedText(a);
  const right = normalizedText(b);
  if (!left || !right) return 0;
  const grams = (value: string): Set<string> => {
    if (value.length <= 2) return new Set([value]);
    const set = new Set<string>();
    for (let i = 0; i < value.length - 1; i += 1) set.add(value.slice(i, i + 2));
    return set;
  };
  const aGrams = grams(left);
  const bGrams = grams(right);
  let intersection = 0;
  for (const gram of aGrams) if (bGrams.has(gram)) intersection += 1;
  return (2 * intersection) / (aGrams.size + bGrams.size);
}

/**
 * 用 ASR 段回填未匹配行：源歌词本身时间戳错误时（多行同一时间），只在锚点之间按
 * 旧时间比例插值仍会把第一段拖到间奏后。这里按文本相似度把未匹配行归到最近的
 * ASR 段，再在该段 [start,end] 内按行序分散；段内已有匹配锚点时以锚点为固定点。
 */
function refineWithSegments(
  base: LrcLine[],
  lineTimes: number[],
  anchorByIndex: Map<number, LineAnchor>,
  segments: AlignSegmentInfo[],
): void {
  if (segments.length === 0) return;
  const groups = new Map<number, number[]>();
  for (let i = 0; i < base.length; i += 1) {
    if (anchorByIndex.has(i)) continue;
    const line = base[i]!;
    if (!line.text.trim()) continue;
    const initial = lineTimes[i]!;
    let best = -1;
    let bestScore = 0;
    for (let s = 0; s < segments.length; s += 1) {
      const segment = segments[s]!;
      if (segment.end < initial - 25 || segment.start > initial + 25) continue;
      const score = textSimilarity(line.text, segment.text);
      if (score > bestScore) {
        bestScore = score;
        best = s;
      }
    }
    if (best >= 0 && bestScore >= 0.15) {
      const list = groups.get(best) ?? [];
      list.push(i);
      groups.set(best, list);
    }
  }

  for (const [segmentIndex, indices] of groups) {
    const segment = segments[segmentIndex]!;
    indices.sort((a, b) => a - b);
    // 固定点不只取“本组内”的锚点：同一 ASR 段里前面的匹配行也要参与分布
    const fixed = [...anchorByIndex.entries()]
      .filter(([index]) => index >= indices[0]! && index <= indices[indices.length - 1]!)
      .map(([index, anchor]) => ({ index, anchor }))
      .filter(({ anchor }) => anchor.newTime >= segment.start - 2 && anchor.newTime <= segment.end + 2)
      .map(({ index }) => index);
    if (fixed.length === 0) {
      const count = indices.length;
      for (let pos = 0; pos < count; pos += 1) {
        const ratio = count === 1 ? 0 : pos / (count - 1);
        lineTimes[indices[pos]!] = segment.start + (segment.end - segment.start) * ratio;
      }
      continue;
    }
    for (let pos = 0; pos < indices.length; pos += 1) {
      const index = indices[pos]!;
      if (anchorByIndex.has(index)) continue;
      let prev: LineAnchor | null = null;
      let next: LineAnchor | null = null;
      for (const other of fixed) {
        const anchor = anchorByIndex.get(other)!;
        if (other < index) prev = anchor;
        else if (other > index && !next) next = anchor;
      }
      if (prev && next && next.baseIndex > prev.baseIndex) {
        const ratio = (index - prev.baseIndex) / (next.baseIndex - prev.baseIndex);
        lineTimes[index] = prev.newTime + (next.newTime - prev.newTime) * ratio;
      } else if (prev && !next) {
        const last = indices[indices.length - 1]!;
        const span = Math.max(1, last - prev.baseIndex);
        const ratio = (index - prev.baseIndex) / span;
        lineTimes[index] = prev.newTime + (segment.end - prev.newTime) * Math.max(0, Math.min(1, ratio));
      } else if (next && !prev) {
        const first = indices[0]!;
        const span = Math.max(1, next.baseIndex - first);
        const ratio = (next.baseIndex - index) / span;
        lineTimes[index] = next.newTime - (next.newTime - segment.start) * Math.max(0, Math.min(1, ratio));
      } else {
        lineTimes[index] = segment.start;
      }
    }
  }
}

/**
 * 逐行映射：匹配行直接用 ASR 时间（这是对齐的核心产出），未匹配行在相邻匹配行之间
 * 按旧时间比例/行号比例插值。与旧实现的区别：
 * - 不要求整首服从一个仿射变换，因此源歌词本身时间戳错误（网易云搬运常见多行同一时间）
 *   也能被 ASR 拆开；
 * - 匹配行按行号保证单调，局部错位用“旧时间残差 + 行号邻居”双重过滤；
 * - 原本就同一时间的多行，只有当匹配结果把它们拆到不同时间时才拆开；否则保留同显。
 */
function buildLineAlignment(
  base: LrcLine[],
  inputs: AlignmentInput[],
  aligned: AlignedLineResult[],
  options: ApplyAlignmentOptions,
): LineAlignmentResult | null {
  if (aligned.length !== inputs.length) return null;
  const matched: LineAnchor[] = [];
  let matchedCount = 0;
  for (let i = 0; i < aligned.length; i += 1) {
    const result = aligned[i]!;
    const input = inputs[i]!;
    if (!result.matched) continue;
    matchedCount += 1;
    if (result.start === null || !Number.isFinite(result.start) || result.start < 0) continue;
    const line = base[input.baseIndex];
    if (!line || !line.text.trim()) continue;
    matched.push({
      baseIndex: input.baseIndex,
      oldTime: line.time,
      newTime: result.start,
      score: result.score ?? 0,
    });
  }

  if (matched.length === 0) {
    return {
      anchors: [],
      lineTimes: base.map((line) => line.time),
      quality: {
        matched: matchedCount,
        total: inputs.length,
        anchors: 0,
        inliers: 0,
        outliers: 0,
        slope: 1,
        intercept: 0,
        newDuplicateRatio: 1,
        accepted: false,
        reason: '没有任何高置信锚点',
      },
    };
  }

  // 1) 按行号保证单调；出现 >1s 逆序时保留分数更高的那一行
  const byIndex = [...matched].sort((a, b) => a.baseIndex - b.baseIndex);
  const monotonic: LineAnchor[] = [];
  for (const anchor of byIndex) {
    let dropped = false;
    while (monotonic.length > 0) {
      const prev = monotonic[monotonic.length - 1]!;
      if (anchor.newTime >= prev.newTime - 1) break;
      if (anchor.score >= prev.score) monotonic.pop();
      else {
        dropped = true;
        break;
      }
    }
    if (!dropped) monotonic.push(anchor);
  }

  // 2) 识别“源歌词时间戳不可靠”的组：同一旧时间被 ASR 拆到明显不同的新时间
  const oldGroups = new Map<string, LineAnchor[]>();
  for (const anchor of matched) {
    const key = roundKey(anchor.oldTime);
    const list = oldGroups.get(key) ?? [];
    list.push(anchor);
    oldGroups.set(key, list);
  }
  const unreliableOldTimes = new Set<string>();
  for (const [key, list] of oldGroups) {
    if (list.length < 2) continue;
    const starts = list.map((a) => a.newTime);
    if (Math.max(...starts) - Math.min(...starts) > 0.5) unreliableOldTimes.add(key);
  }
  // 源歌词的旧时间可能不是重复，而是整段都错（例如第一段被写成 5/24/35/40s）。
  // 用相邻锚点的局部速率识别：局部斜率明显偏离全局斜率的区间，旧时间不可作为先验。
  const globalFit = robustFit(monotonic);
  const lowRate = Math.max(0.3, globalFit.slope * 0.5);
  const highRate = Math.min(3, globalFit.slope * 2);
  for (let i = 0; i < monotonic.length; i += 1) {
    const anchor = monotonic[i]!;
    const prev = monotonic[i - 1];
    const next = monotonic[i + 1];
    const rates: number[] = [];
    if (prev && anchor.oldTime - prev.oldTime > 1) {
      rates.push((anchor.newTime - prev.newTime) / (anchor.oldTime - prev.oldTime));
    }
    if (next && next.oldTime - anchor.oldTime > 1) {
      rates.push((next.newTime - anchor.newTime) / (next.oldTime - anchor.oldTime));
    }
    if (rates.some((rate) => rate < lowRate || rate > highRate)) {
      unreliableOldTimes.add(roundKey(anchor.oldTime));
    }
  }

  // 3) 对唯一旧时间的锚点做全局残差过滤（源时间可靠时才用它抓孤立错配）
  let kept = monotonic;
  const reliable = monotonic.filter((a) => !unreliableOldTimes.has(roundKey(a.oldTime)));
  let fit = robustFit(reliable);
  if (reliable.length >= 2) {
    const span = Math.max(...reliable.map((a) => a.oldTime)) - Math.min(...reliable.map((a) => a.oldTime));
    const limit = Math.max(2.5, Math.min(5, Math.abs(span) * 0.02));
    kept = monotonic.filter(
      (a) =>
        unreliableOldTimes.has(roundKey(a.oldTime)) ||
        Math.abs(a.newTime - (fit.slope * a.oldTime + fit.intercept)) <= limit,
    );
  }

  // 4) 行号邻居过滤：抓“全局趋势看不出的孤立 2–8s 错位”；一次最多剔除 20%
  const indexFiltered: LineAnchor[] = [];
  for (let i = 0; i < kept.length; i += 1) {
    const anchor = kept[i]!;
    if (i === 0 || i === kept.length - 1) {
      indexFiltered.push(anchor);
      continue;
    }
    const prev = kept[i - 1]!;
    const next = kept[i + 1]!;
    const span = next.baseIndex - prev.baseIndex;
    const predicted =
      span <= 0
        ? prev.newTime
        : prev.newTime + ((next.newTime - prev.newTime) * (anchor.baseIndex - prev.baseIndex)) / span;
    if (Math.abs(anchor.newTime - predicted) <= 4) indexFiltered.push(anchor);
  }
  const maxLocalRemoval = Math.max(1, Math.ceil(kept.length * 0.2));
  if (indexFiltered.length >= kept.length - maxLocalRemoval) kept = indexFiltered;
  fit = robustFit(kept);

  // 5) 生成每一行的新时间：匹配行用 ASR，未匹配行在前后锚点间插值
  const anchorByIndex = new Map(kept.map((anchor) => [anchor.baseIndex, anchor]));
  const lineTimes = base.map((line, index) => {
    const direct = anchorByIndex.get(index);
    if (direct) return direct.newTime;
    let prev: LineAnchor | null = null;
    let next: LineAnchor | null = null;
    for (const anchor of kept) {
      if (anchor.baseIndex < index) prev = anchor;
      else if (anchor.baseIndex > index && !next) next = anchor;
    }
    if (prev && next) {
      const oldSpan = next.oldTime - prev.oldTime;
      let ratio: number;
      if (oldSpan > 0.05 && line.time >= prev.oldTime && line.time <= next.oldTime) {
        ratio = (line.time - prev.oldTime) / oldSpan;
      } else {
        const indexSpan = next.baseIndex - prev.baseIndex;
        ratio = indexSpan > 0 ? (index - prev.baseIndex) / indexSpan : 0;
      }
      ratio = Math.max(0, Math.min(1, ratio));
      return Math.max(0, prev.newTime + (next.newTime - prev.newTime) * ratio);
    }
    if (prev) return Math.max(0, prev.newTime + fit.slope * (line.time - prev.oldTime));
    if (next) return Math.max(0, next.newTime - fit.slope * (next.oldTime - line.time));
    return Math.max(0, line.time);
  });
  refineWithSegments(base, lineTimes, anchorByIndex, options.segments ?? []);
  for (let i = 1; i < lineTimes.length; i += 1) {
    if (lineTimes[i]! < lineTimes[i - 1]!) lineTimes[i] = lineTimes[i - 1]!;
  }

  const duplicates = newDuplicateRatio(base, lineTimes);
  const minMatchedRatio = options.minMatchedRatio ?? 0.3;
  const maxNewDuplicateRatio = options.maxNewDuplicateRatio ?? 0.15;
  const maxOutlierRatio = options.maxOutlierRatio ?? 0.4;
  const outlierCount = matched.length - kept.length;
  const outlierRatio = matched.length > 0 ? outlierCount / matched.length : 1;
  const matchedRatio = inputs.length > 0 ? matchedCount / inputs.length : 0;
  const enoughAnchors = kept.length >= 2 || (inputs.length <= 4 && kept.length >= 1);
  let reason: string | undefined;
  if (matchedRatio < minMatchedRatio) reason = `匹配率过低（${matchedCount}/${inputs.length}）`;
  else if (!enoughAnchors) reason = `有效锚点不足（${kept.length}）`;
  else if (duplicates > maxNewDuplicateRatio) reason = `映射产生过多重复时间（${Math.round(duplicates * 100)}%）`;
  else if (outlierRatio > maxOutlierRatio) reason = `离群锚点过多（${Math.round(outlierRatio * 100)}%）`;

  return {
    anchors: kept.map((anchor) => ({ oldTime: anchor.oldTime, newTime: anchor.newTime })),
    lineTimes,
    quality: {
      matched: matchedCount,
      total: inputs.length,
      anchors: matched.length,
      inliers: kept.length,
      outliers: outlierCount,
      slope: fit.slope,
      intercept: fit.intercept,
      newDuplicateRatio: duplicates,
      accepted: reason === undefined,
      ...(reason ? { reason } : {}),
    },
  };
}

/** 目标轨按“旧时间分组 + 组内顺序”映射到新轴；行数与原文一致时直接按行号。 */
function mapTargetTrack(
  targetLrc: string,
  base: LrcLine[],
  lineTimes: number[],
  anchors: AlignAnchor[],
  fit: { slope: number; intercept: number },
  duration: number | undefined,
): string {
  const target = parseLrc(targetLrc, { duration });
  if (target.length === 0) return '';
  if (target.length === base.length) {
    return toLrc(
      target
        .map((line, index) => ({ time: lineTimes[index]!, text: line.text }))
        .sort((a, b) => a.time - b.time),
    );
  }

  const baseGroups = new Map<string, number[]>();
  for (let i = 0; i < base.length; i += 1) {
    const text = base[i]!.text.trim();
    // 译文轨没有制作名单；制作名单不能占用译文行，否则 5.12 的译文会落到“作曲”上
    if (!text || isNonLyricLine(text)) continue;
    const key = roundKey(base[i]!.time);
    const list = baseGroups.get(key) ?? [];
    list.push(i);
    baseGroups.set(key, list);
  }
  const used = new Map<string, number>();
  const mapOldTime = createTimeMapper(anchors, fit.slope, fit.intercept);
  const mapped = target.map((line) => {
    let bestKey: string | null = null;
    let bestDiff = 0.06;
    for (const key of baseGroups.keys()) {
      const diff = Math.abs(Number(key) - line.time);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestKey = key;
      }
    }
    if (bestKey) {
      const indices = baseGroups.get(bestKey)!;
      const position = used.get(bestKey) ?? 0;
      if (position < indices.length) {
        used.set(bestKey, position + 1);
        return { time: lineTimes[indices[position]!]!, text: line.text };
      }
    }
    return { time: mapOldTime(line.time), text: line.text };
  });
  return toLrc(mapped.sort((a, b) => a.time - b.time));
}

/** 只建映射不落盘；单测/调试用。 */
export function createAlignmentMapping(
  baseLrc: string,
  aligned: AlignedLineResult[],
  options: ApplyAlignmentOptions = {},
): AlignmentMapping | null {
  const base = parseLrc(baseLrc, { duration: options.duration });
  const inputs = prepareAlignmentInput(base);
  return buildMapping(base, inputs, aligned, options)?.mapping ?? null;
}

/**
 * 把对齐结果应用到三轨。`aligned` 必须与 `prepareAlignmentInput(parseLrc(baseLrc))`
 * 的行序一一对应（侧车按输入行序输出）。质量门禁拒绝时返回 accepted:false，
 * 调用方保留原始歌词并把 reason 展示给用户。
 */
export function applyAlignment(
  baseLrc: string,
  tlyric: string | null,
  romalrc: string | null,
  aligned: AlignedLineResult[],
  options: ApplyAlignmentOptions = {},
): AlignmentApplyResult {
  const base = parseLrc(baseLrc, { duration: options.duration });
  const inputs = prepareAlignmentInput(base);
  const built = buildLineAlignment(base, inputs, aligned, options);
  if (!built) {
    return {
      accepted: false,
      quality: {
        matched: 0,
        total: inputs.length,
        anchors: 0,
        inliers: 0,
        outliers: 0,
        slope: 1,
        intercept: 0,
        newDuplicateRatio: 1,
        accepted: false,
        reason: '对齐结果行数与歌词输入不一致',
      },
    };
  }
  if (!built.quality.accepted) {
    return { accepted: false, quality: built.quality };
  }
  if (base.length === 0) {
    return {
      accepted: false,
      quality: { ...built.quality, accepted: false, reason: '原始歌词为空' },
    };
  }

  const lrc = toLrc(
    base
      .map((line, index) => ({ time: built.lineTimes[index]!, text: line.text }))
      .sort((a, b) => a.time - b.time),
  );
  const fit = { slope: built.quality.slope, intercept: built.quality.intercept };
  return {
    accepted: true,
    lrc,
    tlyric: tlyric
      ? mapTargetTrack(tlyric, base, built.lineTimes, built.anchors, fit, options.duration)
      : null,
    romalrc: romalrc
      ? mapTargetTrack(romalrc, base, built.lineTimes, built.anchors, fit, options.duration)
      : null,
    quality: built.quality,
    anchors: built.anchors,
    lineTimes: built.lineTimes,
  };
}

/**
 * 用已保存的锚点/斜率重建时间映射；AI 补翻在对齐之后写入新译文时用它把新轨
 * 映射到对齐轴，避免“对齐后再翻译”把译文写回旧时间轴。
 */
export function createTimeMapper(
  anchors: AlignAnchor[],
  slope: number,
  intercept: number,
): (oldTime: number) => number {
  const sorted = [...anchors]
    .filter((a) => Number.isFinite(a.oldTime) && Number.isFinite(a.newTime))
    .sort((a, b) => a.oldTime - b.oldTime);
  const safeSlope = Number.isFinite(slope) && slope > 0 ? slope : 1;
  const safeIntercept = Number.isFinite(intercept) ? intercept : 0;
  return (oldTime: number): number => {
    if (sorted.length === 0) return Math.max(0, safeSlope * oldTime + safeIntercept);
    const first = sorted[0]!;
    const last = sorted[sorted.length - 1]!;
    if (oldTime <= first.oldTime) return Math.max(0, first.newTime + safeSlope * (oldTime - first.oldTime));
    if (oldTime >= last.oldTime) return Math.max(0, last.newTime + safeSlope * (oldTime - last.oldTime));
    for (let i = 0; i < sorted.length - 1; i += 1) {
      const left = sorted[i]!;
      const right = sorted[i + 1]!;
      if (oldTime >= left.oldTime && oldTime <= right.oldTime) {
        const span = right.oldTime - left.oldTime;
        if (span <= 0) return Math.max(0, left.newTime);
        const ratio = (oldTime - left.oldTime) / span;
        return Math.max(0, left.newTime + (right.newTime - left.newTime) * ratio);
      }
    }
    return Math.max(0, safeSlope * oldTime + safeIntercept);
  };
}

/** 解析 lyric_alignments.anchors_json；坏数据返回空数组（由 slope/intercept 兜底）。 */
export function parseAnchors(anchorsJson: string | null): AlignAnchor[] {
  if (!anchorsJson) return [];
  try {
    const parsed = JSON.parse(anchorsJson) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((item) => item as { oldTime?: unknown; newTime?: unknown })
      .filter(
        (item) =>
          typeof item.oldTime === 'number' &&
          Number.isFinite(item.oldTime) &&
          typeof item.newTime === 'number' &&
          Number.isFinite(item.newTime),
      )
      .map((item) => ({ oldTime: item.oldTime as number, newTime: item.newTime as number }));
  } catch {
    return [];
  }
}

/** 用已保存映射把一条 LRC 轨映射到对齐轴（AI 补翻产物用）。 */
export function mapLrcWithMapping(
  lrc: string,
  anchors: AlignAnchor[],
  slope: number,
  intercept: number,
  duration?: number,
): string {
  const mapTime = createTimeMapper(anchors, slope, intercept);
  return toLrc(
    parseLrc(lrc, { duration })
      .map((line) => ({ time: mapTime(line.time), text: line.text }))
      .sort((a, b) => a.time - b.time),
  );
}
