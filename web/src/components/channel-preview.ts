import { createContext, useContext, type MouseEvent } from 'react';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginMetaMap } from '../lib/platforms';

/** 频道预览所需的最小元数据；与 `/channels/:platform/:id` 的 query 参数一致。 */
export interface ChannelTarget {
  platform: string;
  id: string;
  name: string;
  avatar?: string;
  description?: string;
  fans?: number;
  worksCount?: number;
  kind?: 'podcast_channel' | 'artist' | 'up' | 'rss';
}

export interface ChannelPreviewApi {
  open(target: ChannelTarget): void;
}

export const ChannelPreviewContext = createContext<ChannelPreviewApi | null>(null);

export function useChannelPreview(): ChannelPreviewApi | null {
  return useContext(ChannelPreviewContext);
}

export function channelTargetFromArtist(artist: ArtistItem): ChannelTarget {
  return {
    platform: artist.platform,
    id: artist.id,
    name: artist.name,
    ...(artist.avatar ? { avatar: artist.avatar } : {}),
    ...(artist.description ? { description: artist.description } : {}),
    ...(artist.fans !== undefined ? { fans: artist.fans } : {}),
    ...(artist.worksCount !== undefined ? { worksCount: artist.worksCount } : {}),
    ...(artist.kind ? { kind: artist.kind } : {}),
  };
}

/** 从曲目/单集推导来源频道；只读通用 artistId、feedUrl 等字段。 */
export function channelTargetFromItem(
  item: MusicItem,
  meta: PluginMetaMap = {},
): ChannelTarget | null {
  const extra = item.extra ?? {};
  const rawId =
    item.artistId ??
    (typeof extra.channelId === 'string' ? extra.channelId : undefined) ??
    (typeof extra.feedUrl === 'string' ? extra.feedUrl : undefined);
  if (!rawId) return null;
  const id = String(rawId);
  const podcast = item.type === 'podcast';
  const name = podcast
    ? item.album || item.artist || id
    : item.artist || item.album || id;
  const declaredKind = meta[item.platform]?.subscriptionTarget?.kind;
  const kind = declaredKind ?? (podcast ? 'podcast_channel' : undefined);
  return {
    platform: item.platform,
    id,
    name,
    ...(item.cover ? { avatar: item.cover } : {}),
    ...(kind ? { kind } : {}),
  };
}

export function channelUrl(target: ChannelTarget): string {
  const params = new URLSearchParams();
  params.set('name', target.name);
  if (target.avatar) params.set('avatar', target.avatar);
  if (target.description) params.set('description', target.description);
  if (target.fans !== undefined) params.set('fans', String(target.fans));
  if (target.worksCount !== undefined) params.set('works', String(target.worksCount));
  if (target.kind) params.set('kind', target.kind);
  return `/channels/${encodeURIComponent(target.platform)}/${encodeURIComponent(target.id)}?${params.toString()}`;
}

/** 普通左键返回 true；Ctrl/Cmd/Shift/中键交给浏览器（新标签/新窗口）。 */
export function isPlainLeftClick(event: MouseEvent): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
}

/** 给链接/按钮挂上「左键预览、修饰键新标签」的行为。 */
export function channelLinkHandler(target: ChannelTarget, preview: ChannelPreviewApi | null) {
  return {
    href: channelUrl(target),
    onClick: (event: MouseEvent<HTMLElement>) => {
      if (!preview || !isPlainLeftClick(event)) return;
      event.preventDefault();
      preview.open(target);
    },
  };
}
