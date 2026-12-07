import type { LyricAlignmentRow } from '../../library/index.js';
import { mapLrcWithMapping, parseAnchors } from '../align/mapping.js';
import { parseLrc, toLrc } from '../lrc.js';

/** 解析 lyric_alignments.line_times_json；坏数据返回 null（回退到 anchors 映射）。 */
export function parseLineTimes(lineTimesJson: string | null): number[] | null {
  if (!lineTimesJson) return null;
  try {
    const parsed = JSON.parse(lineTimesJson) as unknown;
    if (!Array.isArray(parsed)) return null;
    const values = parsed.filter(
      (value): value is number => typeof value === 'number' && Number.isFinite(value),
    );
    return values.length === parsed.length && values.length > 0 ? values : null;
  } catch {
    return null;
  }
}

/**
 * 把 AI 补翻得到的 tlyric 从原始时间轴映射到对齐后的时间轴。
 * 优先按逐行 line_times（行数一致时），否则按 anchors/slope/intercept 做时间映射。
 */
export function mapTranslationToAlignment(
  tlyric: string,
  alignment: LyricAlignmentRow,
  duration: number | undefined,
): string {
  const lineTimes = parseLineTimes(alignment.line_times_json);
  const translatedLines = parseLrc(tlyric, { duration });
  if (lineTimes && translatedLines.length === lineTimes.length) {
    return toLrc(
      translatedLines
        .map((line, index) => ({ time: lineTimes[index]!, text: line.text }))
        .sort((a, b) => a.time - b.time),
    );
  }
  return mapLrcWithMapping(
    tlyric,
    parseAnchors(alignment.anchors_json),
    alignment.slope,
    alignment.intercept,
    duration,
  );
}
