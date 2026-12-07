/**
 * 歌曲版本识别：标题 + 艺术家字段 → VersionFlag[]。
 * 艺术家只用于识别器乐演奏者（如「Animenz Piano」），避免把标题「Piano Man」误判成器乐版。
 */
import type { SearchEntry } from '../text/normalize.js';
import {
  HARD_VERSION_FLAGS,
  VERSION_RULES,
  type VersionFlag,
  type VersionInfo,
} from './rules.js';

const ARTIST_ARRANGEMENT_RE =
  /\bpiano\b|钢琴|鋼琴|\bguitar\b|吉他|口琴|harmonica|八音盒|音乐盒|オルゴール|music\s*box/i;

const LIVE_CONFIRM_RE =
  /现场|現場|演唱会|演唱會|生演奏|直播|歌回|歌枠|歌切|live\s*(?:at|ver|version|tour|concert|house)|concert|tour/i;

export interface DetectVersionsOptions {
  /**
   * 是否把艺术家字段当作器乐演奏者信号。播客的 artist 常是频道名（如「Piano Radio」），
   * 不应据此判定为钢琴改编，因此 podcast 条目传 false。
   */
  artistSignals?: boolean;
}

/** 标题 + 艺术家上的版本识别；艺术家只用于识别器乐演奏者。 */
export function detectVersions(
  title: string,
  artist = '',
  options: DetectVersionsOptions = {},
): VersionInfo {
  const flags: VersionFlag[] = [];
  for (const rule of VERSION_RULES) {
    if (rule.re.test(title) && !flags.includes(rule.flag)) flags.push(rule.flag);
  }
  if (options.artistSignals !== false && ARTIST_ARRANGEMENT_RE.test(artist) && !flags.includes('arrangement')) {
    flags.push('arrangement');
  }
  // 「Love Live!」是企划名，不是 Live 版本；只有现场/演唱会/直播等信号才保留 live
  if (flags.includes('live') && /love\s*live/i.test(title) && !LIVE_CONFIRM_RE.test(title)) {
    flags.splice(flags.indexOf('live'), 1);
  }
  return { flags, hard: flags.some((flag) => HARD_VERSION_FLAGS.includes(flag)) };
}

/** 调用方已确定条目类型时（ArtistItem 没有 title/artist）只处理音乐条目。 */
export function detectEntryVersions(item: SearchEntry): VersionInfo {
  if (!('title' in item)) return { flags: [], hard: false };
  return detectVersions(item.title, item.artist, { artistSignals: item.type !== 'podcast' });
}
