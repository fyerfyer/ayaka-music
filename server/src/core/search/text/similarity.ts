/** 搜索文本相似度：token 覆盖与字符 bigram Dice。 */
import { normalizeText } from './normalize.js';
import { normalizeSpaced } from './title.js';

export function tokenCoverage(query: string, target: string): number {
  const queryTokens = normalizeSpaced(query).split(' ').filter(Boolean);
  if (queryTokens.length === 0) return 0;
  const targetText = ` ${normalizeSpaced(target)} `;
  const hit = queryTokens.filter((token) => targetText.includes(token)).length;
  return hit / queryTokens.length;
}

/** 字符 bigram Dice 相似度：用于同平台近似重复项的保守聚合。 */
export function textSimilarity(a: string, b: string): number {
  const aa = normalizeText(a);
  const bb = normalizeText(b);
  if (!aa || !bb) return aa === bb ? 1 : 0;
  if (aa === bb) return 1;
  if (aa.length < 2 || bb.length < 2) return 0;
  const grams = (value: string): Map<string, number> => {
    const map = new Map<string, number>();
    for (let i = 0; i < value.length - 1; i += 1) {
      const gram = value.slice(i, i + 2);
      map.set(gram, (map.get(gram) ?? 0) + 1);
    }
    return map;
  };
  const ga = grams(aa);
  const gb = grams(bb);
  let overlap = 0;
  for (const [gram, count] of ga) overlap += Math.min(count, gb.get(gram) ?? 0);
  return (2 * overlap) / (aa.length - 1 + bb.length - 1);
}
