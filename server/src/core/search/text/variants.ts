/**
 * 中日文异体字/繁简折叠与检索变体生成。
 *
 * 音乐平台的艺人名经常混用繁简与日文异体字（示例频道 / 示例频道、寶鐘瑪琳 / 示例艺人，
 * 以及 示例企劃 / 示例企划）。匹配时统一折叠到简体侧；检索时还需要反向生成
 * 日文新字体/繁体写法，否则平台搜索会漏结果。转换结果做小容量缓存，避免重复跑词典。
 *
 * 只在订阅发现/容器排序等低频路径使用；音乐候选的标题/艺人语义仍走原 normalizeText。
 */
import * as OpenCC from 'opencc-js';
import { normalizeSpaced } from './title.js';
import { normalizeText } from './normalize.js';

const toSimplified = OpenCC.Converter({ from: 'jp', to: 'cn' });
const toTraditional = OpenCC.Converter({ from: 'cn', to: 't' });
const toJapanese = OpenCC.Converter({ from: 't', to: 'jp' });
const MAX_CACHE = 4096;
const cache = new Map<string, string>();

/**
 * 简体 -> 日文新字体的短语/单字补充。
 *
 * OpenCC 的 t2jp 能把 楽園/図書館 这类词转对，但 計画 会被转成 計劃（繁体侧），
 * 而平台上的日文写法是 計画。这里补一小张高频词表；只用于生成检索变体，
 * 不用于匹配折叠（匹配用 jp->cn，方向是安全的）。
 */
const JP_PHRASES: Array<[string, string]> = [
  ['計劃', '計画'],
  ['計畫', '計画'],
  ['计划', '計画'],
  ['圖書館', '図書館'],
  ['图书馆', '図書館'],
  ['樂園', '楽園'],
  ['乐园', '楽園'],
  ['變態', '変態'],
  ['变态', '変態'],
  ['實際', '実際'],
  ['实际', '実際'],
  ['實驗', '実験'],
  ['实验', '実験'],
  ['實現', '実現'],
  ['实现', '実現'],
  ['真實', '真実'],
  ['真实', '真実'],
  ['龍', '竜'],
  ['龙', '竜'],
  ['亞', '亜'],
  ['亚', '亜'],
  ['彈', '弾'],
  ['弹', '弾'],
  ['廣', '広'],
  ['广', '広'],
  ['賣', '売'],
  ['卖', '売'],
  ['讀', '読'],
  ['读', '読'],
  ['圓', '円'],
  ['圆', '円'],
  ['藝', '芸'],
  ['艺', '芸'],
  ['齡', '齢'],
  ['龄', '齢'],
  ['歷', '歴'],
  ['历', '歴'],
  ['戰', '戦'],
  ['战', '戦'],
  ['氣', '気'],
  ['气', '気'],
  ['關', '関'],
  ['关', '関'],
  ['鐵', '鉄'],
  ['铁', '鉄'],
  ['櫻', '桜'],
  ['樱', '桜'],
  ['劍', '剣'],
  ['剑', '剣'],
  ['獸', '獣'],
  ['兽', '獣'],
  ['惡', '悪'],
  ['恶', '悪'],
  ['實', '実'],
  ['实', '実'],
  ['變', '変'],
  ['变', '変'],
  ['圖', '図'],
  ['图', '図'],
  ['說', '説'],
  ['说', '説'],
  ['傳', '伝'],
  ['传', '伝'],
  ['轉', '転'],
  ['转', '転'],
  ['單', '単'],
  ['单', '単'],
  ['歲', '歳'],
  ['岁', '歳'],
  ['兒', '児'],
  ['儿', '児'],
  ['殼', '殻'],
  ['壳', '殻'],
  ['邊', '辺'],
  ['边', '辺'],
  ['戶', '戸'],
  ['户', '戸'],
  ['龜', '亀'],
  ['龟', '亀'],
  ['污', '汚'],
  ['冰', '氷'],
  ['淨', '浄'],
  ['净', '浄'],
  ['聽', '聴'],
  ['听', '聴'],
];

/** 繁简/异体字折叠（保留原文长度以外的所有字符，包括假名/拉丁）。 */
export function foldVariants(value: string): string {
  if (!value) return value;
  const cached = cache.get(value);
  if (cached !== undefined) return cached;
  let folded: string;
  try {
    folded = toSimplified(value);
  } catch {
    folded = value;
  }
  if (cache.size >= MAX_CACHE) cache.clear();
  cache.set(value, folded);
  return folded;
}

/** foldVariants + normalizeText：订阅匹配统一用这个。 */
export function normalizeFolded(value: string): string {
  return normalizeText(foldVariants(value));
}

function applyJapaneseSurface(value: string): string {
  let out = value;
  for (const [from, to] of JP_PHRASES) {
    if (out.includes(from)) out = out.split(from).join(to);
  }
  return out;
}

function japaneseSurface(value: string): string {
  try {
    return applyJapaneseSurface(toJapanese(toTraditional(value)));
  } catch {
    return applyJapaneseSurface(value);
  }
}

/**
 * 生成检索变体：原文 + 简体折叠 + 繁体 + 日文新字体。
 *
 * 只用于低频检索（订阅发现/播客单集），并对 normalize 后相同的写法去重；
 * 调用方负责限制变体数量和请求间隔。
 */
export function queryVariants(value: string, max = 4): string[] {
  const raw = value.trim();
  if (!raw) return [];
  const candidates = [
    raw,
    foldVariants(raw),
    japaneseSurface(raw),
    japaneseSurface(foldVariants(raw)),
    (() => {
      try {
        return toTraditional(raw);
      } catch {
        return raw;
      }
    })(),
  ];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const candidate of candidates) {
    const text = candidate.trim();
    if (!text) continue;
    const key = normalizeText(text);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= Math.max(1, max)) break;
  }
  return out;
}

// 只剥“自用/自收集”这类无身份含义的频道装饰；个人向/粉丝/搬运/歌单是语义信号，
// 不能剥掉后把粉丝频道误判成本人。
const DECORATION_PREFIX = /^(?:自用|自收集|自用向|自留)[\s/|·_-]*/u;
const DECORATION_SUFFIX = /[\s/|·_-]*(?:自用|自收集|自用向|自留)$/u;

/**
 * 去掉频道名外的装饰：`【自用】示例企劃` -> `示例企劃`。
 *
 * 只剥离开头/结尾的独立装饰词，避免误删名字中间的 `自用`/`合集`。
 * 返回保留空格的文本，交给 matchChannelName 再归一化。
 */
export function stripChannelDecorations(value: string): string {
  let text = value
    .normalize('NFKC')
    .replace(/[【】\[\]()（）]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    text = text.replace(DECORATION_PREFIX, '').replace(DECORATION_SUFFIX, '').trim();
    if (text === before) break;
  }
  return normalizeSpaced(text) || text;
}
