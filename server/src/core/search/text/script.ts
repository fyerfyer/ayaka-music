/**
 * 文字体系判断：用于搜索排序与跨源歌词匹配。
 *
 * 只做「日文假名 / 韩文 / 汉字 / 拉丁」粗分类，不引入语言识别模型。
 * 不把纯汉字判成日语：`繚乱縁舞` 这类标题既可能是日文也可能是中文，
 * 必须结合艺术家/专辑/歌词正文一起看。
 */

export type ScriptFamily = 'ja' | 'ko' | 'zh' | 'latin' | 'mixed' | 'unknown';

const KANA_RE = /[\u3040-\u30ff\u31f0-\u31ff]/u;
const HANGUL_RE = /[\uac00-\ud7af\u1100-\u11ff]/u;
const HAN_RE = /[\u3400-\u9fff\uf900-\ufaff]/u;
const LATIN_RE = /\p{Script=Latin}/u;
/** 日文长音符/重复记号/小写假名常见符号；单独出现时也倾向日语。 */
const JA_MARK_RE = /[々〆ヶー]/u;

export function hasKana(text: string): boolean {
  return KANA_RE.test(text);
}

export function hasHangul(text: string): boolean {
  return HANGUL_RE.test(text);
}

export function hasHan(text: string): boolean {
  return HAN_RE.test(text);
}

/** 单段文本的文字体系；混合文字返回 mixed。 */
export function detectScriptFamily(text: string): ScriptFamily {
  if (!text.trim()) return 'unknown';
  const kana = KANA_RE.test(text) || JA_MARK_RE.test(text);
  const hangul = HANGUL_RE.test(text);
  const han = HAN_RE.test(text);
  const latin = LATIN_RE.test(text);

  if (kana) return 'ja';
  if (hangul) return 'ko';
  if (han && !latin) return 'zh';
  if (han && latin) return 'mixed';
  if (latin) return 'latin';
  return 'unknown';
}

/**
 * 文字体系亲和度：给搜索排序用。
 * 日文查询强烈偏向日文候选；中文查询只轻微偏向中文，避免把日文原曲压死。
 */
export function scriptAffinity(query: string, candidate: string): number {
  const q = detectScriptFamily(query);
  const c = detectScriptFamily(candidate);
  if (q === 'ja') {
    if (c === 'ja') return 14;
    if (c === 'zh') return -24;
    if (c === 'mixed' || c === 'latin') return 0;
    return -6;
  }
  if (q === 'ko') {
    if (c === 'ko') return 14;
    if (c === 'ja' || c === 'zh' || c === 'latin') return -12;
    return 0;
  }
  if (q === 'zh') {
    if (c === 'zh') return 6;
    // 汉字标题的日文原曲很常见，不惩罚
    return 0;
  }
  return 0;
}

/**
 * 跨源歌词候选的文字体系亲和度（比搜索排序更克制）：
 * 日文源命中日文候选 +2，命中纯中文候选 -3。其余组合不加不减。
 */
export function lyricsScriptAffinity(sourceText: string, candidateText: string): number {
  const source = detectScriptFamily(sourceText);
  const candidate = detectScriptFamily(candidateText);
  if (source === 'ja') {
    if (candidate === 'ja') return 2;
    if (candidate === 'zh') return -3;
  }
  if (source === 'ko') {
    if (candidate === 'ko') return 2;
    if (candidate === 'zh' || candidate === 'ja' || candidate === 'latin') return -2;
  }
  return 0;
}

/**
 * 跨源歌词的语言不一致判断：源是日文、歌词正文却是纯中文时拒绝。
 * 只做单向强判断，避免把中文源 + 日文原曲歌词误杀。
 */
export function lyricsLanguageMismatch(sourceText: string, lyricsText: string): boolean {
  const source = detectScriptFamily(sourceText);
  const lyrics = detectScriptFamily(lyricsText);
  return source === 'ja' && lyrics === 'zh';
}
