import { isNonLyricLine } from '../lrc.js';

/** 没有冒号、只剩字段名的制作行（部分 LRC 会把 `作曲` 单独放一行）。 */
const STANDALONE_CREDIT_FIELDS = new Set(
  ['作词', '作詞', '作曲', '编曲', '編曲', 'lyrics', 'lyric', 'music', 'composer', 'arranger', 'arrange', 'producer'].map(
    (field) => field.toLowerCase(),
  ),
);

function isStandaloneCreditLine(text: string): boolean {
  const key = text
    .trim()
    .replace(/[\s:：]+$/g, '')
    .toLowerCase();
  return STANDALONE_CREDIT_FIELDS.has(key);
}

/**
 * 候选歌词预览：默认返回全部正文，过滤 credits/空行。
 * LLM 输入等对 token 敏感的场景传 limit 截断。
 */
export function previewLyrics(lrc: string | undefined, limit?: number): string[] {
  if (!lrc) return [];
  const lines = lrc
    .split(/\r?\n/)
    .map((line) => line.replace(/\[[^\]]*\]/g, '').trim())
    .filter((line) => line.length > 0 && !isNonLyricLine(line) && !isStandaloneCreditLine(line));
  if (limit === undefined) return lines;
  return lines.slice(0, Math.max(0, limit));
}
