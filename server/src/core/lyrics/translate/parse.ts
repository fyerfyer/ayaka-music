import { z } from 'zod';

const numberedLineSchema = z.object({ i: z.number().int().positive(), text: z.string() });
/** 结构化兜底：编号对象数组，或该模型习惯的顶层字符串数组/{items}。 */
export const translatedLinesSchema = z.union([
  z.array(z.string()),
  z.array(numberedLineSchema),
  z.object({ items: z.array(numberedLineSchema) }).transform((o) => o.items),
]);

/** 把结构化输出收敛成与输入等长的译文数组；编号缺失/重复/越界返回 null。 */
export function alignTranslatedLines(
  value: string[] | Array<{ i: number; text: string }>,
  expected: number,
): string[] | null {
  if (value.length > 0 && typeof value[0] === 'string') {
    const lines = value as string[];
    return lines.length === expected ? lines : null;
  }
  const items = value as Array<{ i: number; text: string }>;
  if (items.length !== expected) return null;
  const out = new Array<string>(expected);
  for (const item of items) {
    if (item.i < 1 || item.i > expected || out[item.i - 1] !== undefined) return null;
    out[item.i - 1] = item.text;
  }
  return out.every((line) => line !== undefined) ? out : null;
}

/** 模型可能用全角/半角/句点/顿号分隔编号；只认行首编号，避免把译文正文当编号。 */
const NUMBERED_TRANSLATION_LINE = /^\s*(\d+)\s*[|｜:：.、)）\-–—]\s*(.*)$/;

/**
 * 纯文本输出 -> 等长译文数组。要求每行都有 1..expected 的编号，
 * 缺行、重复、越界或多余编号一律返回 null，交给结构化兜底。
 */
export function parseTranslatedText(raw: string, expected: number): string[] | null {
  let text = raw.trim();
  text = text.replace(/^```(?:text|txt)?\s*/i, '').replace(/\s*```$/i, '').trim();
  // 少数模型会输出全角数字编号（１|…），先归一成半角再解析。
  text = text.replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  const out = new Array<string>(expected);
  let found = 0;
  for (const line of text.split(/\r?\n/)) {
    const match = NUMBERED_TRANSLATION_LINE.exec(line);
    if (!match) continue;
    const index = Number(match[1]);
    if (!Number.isInteger(index) || index < 1 || index > expected) return null;
    if (out[index - 1] !== undefined) return null;
    out[index - 1] = match[2]!.trim();
    found += 1;
  }
  return found === expected ? out : null;
}
