import type { SearchEntry } from '../text/normalize.js';
import { detectEntryVersions } from './detect.js';
import { HARD_VERSION_FLAGS, type VersionFlag, type VersionInfo } from './rules.js';

export function isHardVersionWanted(flag: VersionFlag, wanted: Set<VersionFlag>): boolean {
  return wanted.has(flag);
}

/** 默认硬过滤：命中任一硬版本且用户没有明确要它 → 隐藏。 */
export function shouldFilterVersion(info: VersionInfo, wanted: Set<VersionFlag>): boolean {
  return HARD_VERSION_FLAGS.some((flag) => info.flags.includes(flag) && !wanted.has(flag));
}

export function filterVersionNoise<T extends SearchEntry>(
  items: T[],
  wanted: Set<VersionFlag>,
  options: { enabled?: boolean } = {},
): { items: T[]; filteredCount: number } {
  if (options.enabled === false) return { items, filteredCount: 0 };
  const kept: T[] = [];
  let filteredCount = 0;
  for (const item of items) {
    if (shouldFilterVersion(detectEntryVersions(item), wanted)) filteredCount += 1;
    else kept.push(item);
  }
  return { items: kept, filteredCount };
}
