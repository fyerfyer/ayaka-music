import type { LyricLine, LyricWord } from '@applemusic-like-lyrics/core';
import type { LyricLineData } from '../api/types';

export interface ToAmllOptions {
  showTranslation: boolean;
  showRoman: boolean;
}

/**
 * 服务端 lines -> AMLL LyricLine[]。
 *
 * 三轨合并/offset/重复时间戳配对全部在服务端完成；前端只负责把一行一个词
 * 的展示模型转成 AMLL 期望的结构。不要再在这里解析 LRC 或按时间戳建 Map。
 */
export function toAmllLines(lines: LyricLineData[], options: ToAmllOptions): LyricLine[] {
  return lines.map((line, index) => {
    const next = lines[index + 1];
    const startTime = line.time;
    const endTime = next ? Math.max(startTime + 1, next.time) : startTime + 4000;
    const word: LyricWord = {
      startTime,
      endTime,
      word: line.text,
    };
    return {
      words: [word],
      startTime,
      endTime,
      translatedLyric: options.showTranslation ? (line.translation ?? '') : '',
      romanLyric: options.showRoman ? (line.roman ?? '') : '',
      isBG: false,
      isDuet: false,
      singerName: '',
    } as LyricLine;
  });
}
