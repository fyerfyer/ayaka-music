/**
 * 搜索结果中的"听书类噪音"过滤（纯函数，core 层通用）：有声书/广播剧/助眠长音频等在
 * 音乐搜索中占比高且极易误命中。插件侧已做源过滤（B 站音乐区、播客分类+时长上限），
 * 这里是聚合出口的最后一道，对 web 搜索与 agent 工具一视同仁；
 * filteredCount 随响应返回（agent 出参/将来 UI 可提示"已过滤 N 条"）。
 */
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';

const NOISE_TITLE_RE =
  /有声书|有声剧|广播剧|听书|睡前故事|晚安故事|童话故事|绘本|益智故事|助眠|哄睡|asmr|全集|完本|连载|持续更新|演播|无删减|有声小说/i;

/** 「第 N 集/章/回」在听书里是强信号，但播客节目标题同样常用，不能一概当噪音。 */
const EPISODE_MARKER_RE = /第\s*\d+\s*[章回节集期话]/i;

export interface AudiobookNoiseOptions {
  /** 播客搜索结果：忽略「第 N 集」这类通用集数标记，仍保留有声书/广播剧等强信号。 */
  podcast?: boolean;
}

function labelOf(item: MusicItem | ArtistItem): string {
  return 'title' in item ? item.title : item.name;
}

export function isAudiobookNoise(title: string, options: AudiobookNoiseOptions = {}): boolean {
  if (NOISE_TITLE_RE.test(title)) return true;
  return options.podcast !== true && EPISODE_MARKER_RE.test(title);
}

export function filterAudiobookNoise<T extends MusicItem | ArtistItem>(
  items: T[],
  options: AudiobookNoiseOptions = {},
): {
  items: T[];
  filteredCount: number;
} {
  const kept: T[] = [];
  let filteredCount = 0;
  for (const item of items) {
    if (isAudiobookNoise(labelOf(item), options)) filteredCount += 1;
    else kept.push(item);
  }
  return { items: kept, filteredCount };
}
