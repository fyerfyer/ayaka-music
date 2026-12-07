/** 订阅发现的查询归一化与保守名字纠错（纯函数）。 */
import { normalizeText } from '../../search/text/normalize.js';

export interface QueryCorrection {
  from: string;
  to: string;
}

/** 拉丁名字才做编辑距离纠错；CJK 名字宁可不猜。 */
function isLatinName(value: string): boolean {
  return /^[a-z0-9][a-z0-9 .&'_-]*$/i.test(value);
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(current[j - 1]! + 1, prev[j]! + 1, prev[j - 1]! + cost);
    }
    prev = current;
  }
  return prev[b.length]!;
}

/**
 * 只把「明显是同一个名字」的拼写错误纠正到已知名字：
 * - 拉丁字母；
 * - 长度 ≥4；
 * - 长度差 ≤1（长名字允许 2）；
 * - 编辑距离 1（长名字允许 2）。
 * 返回 null 表示不改。调用方必须把纠正结果显式展示给用户。
 */
export function correctKnownName(query: string, knownNames: readonly string[]): string | null {
  const raw = query.trim();
  if (!isLatinName(raw)) return null;
  const q = normalizeText(raw);
  if (q.length < 4) return null;
  let best: { name: string; distance: number } | null = null;
  let tie = false;
  const seen = new Set<string>();
  for (const name of knownNames) {
    const candidate = name.trim();
    if (!candidate || !isLatinName(candidate)) continue;
    const c = normalizeText(candidate);
    if (!c || c === q || seen.has(c)) continue;
    seen.add(c);
    if (Math.abs(c.length - q.length) > (q.length >= 8 ? 2 : 1)) continue;
    const distance = levenshtein(q, c);
    const limit = q.length >= 8 ? 2 : 1;
    if (distance > limit) continue;
    if (!best || distance < best.distance) {
      best = { name: candidate, distance };
      tie = false;
    } else if (distance === best.distance) {
      tie = true;
    }
  }
  return best && !tie ? best.name : null;
}

/** 查询去重（不改变用户输入的大小写，只按归一化值判重）。 */
export function uniqueQueries(queries: readonly string[], max = 8): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of queries) {
    const value = raw.trim();
    const key = normalizeText(value);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
    if (out.length >= max) break;
  }
  return out;
}
