import type { PluginInfo } from '../api/types';

export type PluginMetaMap = Record<string, PluginInfo>;

/** 平台展示名：优先插件 manifest.displayName，缺失时回退 platform id。 */
export function platformLabel(platform: string, meta?: PluginMetaMap): string {
  if (platform === 'local') return '本地';
  const displayName = meta?.[platform]?.displayName?.trim();
  return displayName ? displayName : platform;
}

/** 通用歌词来源标签；插件平台的直取/跨源结果回退到插件 displayName。 */
const LYRICS_SOURCE_LABELS: Record<string, string> = {
  direct: '当前平台',
  lrcapi: 'LrcApi',
  lrclib: 'LRCLIB',
  'cross-source': '跨源搜词',
  // 历史 SQLite 行的 source；只做展示映射，不迁移数据。
  'netease-cross': '跨源搜词',
  manual: '手动选择',
  none: '无',
};

export function lyricsSourceLabel(source: string | null | undefined, meta?: PluginMetaMap): string {
  if (!source) return '—';
  return LYRICS_SOURCE_LABELS[source] ?? meta?.[source]?.displayName ?? source;
}

/** 供空态/说明文案使用的插件展示名列表。 */
export function pluginDisplayNames(plugins: PluginInfo[] | undefined): string[] {
  const names = (plugins ?? [])
    .filter((plugin) => plugin.enabled)
    .map((plugin) => plugin.displayName?.trim() || plugin.platform);
  return [...new Set(names)];
}
