/**
 * 查询意图：用户明确点名要的歌曲版本（伴奏/纯音乐/翻唱/切片……）。
 * querySubject 也在这里，因为它依赖同一套意图词表来剥离版本词。
 */
import { normalizeSpaced } from '../text/title.js';
import type { VersionFlag, VersionRule } from './rules.js';

/** 「Love Live」是企划名，不是 live 版本；查意图时先整体保护，避免拆出 live 词。 */
const LOVE_LIVE_RE = /love\s*live/gi;

const INTENT_RULES: VersionRule[] = [
  {
    flag: 'karaoke',
    re: /\bkaraoke\b|卡拉\s*ok|カラオケ|伴唱|跟唱/i,
  },
  {
    flag: 'tutorial',
    re: /教程|教学|教學|鼓谱|鼓譜|总谱|總譜|乐谱|樂譜|\btab\b|lesson/i,
  },
  {
    flag: 'instrumental',
    re: /(?<![无無])伴奏|纯音乐|純音樂|instrumental|off\s*vocal|\binst\b|カラオケ|无人声|無人聲|消音/i,
  },
  {
    flag: 'arrangement',
    re: /钢琴版|鋼琴版|piano\s*(?:ver|version|cover)|器乐|器樂|演奏版|吉他版|口琴|八音盒|音乐盒|纯音乐|純音樂/i,
  },
  {
    flag: 'cover',
    re: /翻唱|cover|歌ってみた|翻自|中文填词|中文填詞|粤语版|粵語版/i,
  },
  {
    flag: 'live',
    re: /\blive\b|现场|現場|演唱会|演唱會|歌回|歌枠/i,
  },
  {
    flag: 'remix',
    re: /remix|bootleg|mashup|dj\s*版/i,
  },
  {
    flag: 'short',
    re: /tv\s*size|tv\s*サイズ|tv\s*版|short|一分钟|1\s*分钟|15\s*秒|30\s*秒/i,
  },
  {
    flag: 'clip',
    re: /切片|片段|杂谈|雜談|访谈|訪談|talk\s*show|脱口秀|radio\s*(?:edit|ver|version)|电台版|電台版|preview|试听|試聽/i,
  },
  {
    flag: 'acoustic',
    re: /acoustic|不插电|不插電/i,
  },
];

export function parseQueryIntent(query: string): Set<VersionFlag> {
  const wanted = new Set<VersionFlag>();
  const protectedQuery = query.replace(LOVE_LIVE_RE, ' lovelive ');
  for (const rule of INTENT_RULES) {
    if (rule.re.test(protectedQuery)) wanted.add(rule.flag);
  }
  // 「纯音乐」既可能是 instrumental，也可能接受钢琴/器乐改编
  if (wanted.has('instrumental') && /纯音乐|純音樂/.test(query)) wanted.add('arrangement');
  return wanted;
}

/** 去掉查询里的版本词，得到歌曲名主体（用于「Snow halation 伴奏」这类查询）。 */
export function querySubject(query: string): string {
  let value = ` ${normalizeSpaced(query).replace(/love\s*live/gi, ' lovelive ')} `;
  for (const rule of INTENT_RULES) {
    value = value.replace(rule.re, ' ');
  }
  return value.replace(/lovelive/gi, 'love live').replace(/\s+/g, ' ').trim();
}
