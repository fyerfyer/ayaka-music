import { lazy, Suspense, useState, type MouseEvent as ReactMouseEvent } from 'react';
import { notifications } from '@mantine/notifications';
import { useQueryClient } from '@tanstack/react-query';
import {
  IconBellPlus,
  IconBroadcast,
  IconCopy,
  IconDownload,
  IconLink,
  IconListNumbers,
  IconPlayerPlay,
  IconPlaylistAdd,
  IconThumbDown,
  IconThumbUp,
  IconTrash,
} from '@tabler/icons-react';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { platformLabel, type PluginMetaMap } from '../lib/platforms';
import { notifyError } from '../lib/notify';
import { channelTargetFromItem, useChannelPreview } from './channel-preview';
import { useConfirm } from './ConfirmProvider';
import { useContextMenu, type ContextMenuItem } from './ContextMenu';
import { usePluginMeta } from './PluginMetaProvider';
import { invalidateSubscriptionQueries } from './useSubscriptionStatus';

/** 只有打开「加入歌单」时才需要 Modal/Select，按需加载。 */
const AddToPlaylistModal = lazy(() =>
  import('./AddToPlaylistModal').then((module) => ({ default: module.AddToPlaylistModal })),
);

export function isPodcastItem(item: MusicItem, meta: PluginMetaMap = {}): boolean {
  if (item.type === 'podcast') return true;
  // RSS 等 feed 插件不保证给 type；按插件声明的订阅目标补一次判断。
  if (meta[item.platform]?.subscriptionTarget?.kind === 'podcast_channel') return true;
  return meta[item.platform]?.subscriptionTarget?.kind === 'rss';
}

/** 可复制到浏览器的条目链接；插件通过通用 extra.url/webUrl/link 提供。 */
function shareUrlOf(item: MusicItem): string | null {
  const extra = item.extra ?? {};
  for (const key of ['url', 'webUrl', 'link']) {
    const value = extra[key];
    if (typeof value === 'string' && value.trim()) return value;
  }
  return null;
}

function copyText(value: string, success: string): void {
  void navigator.clipboard
    .writeText(value)
    .then(() => notifications.show({ color: 'teal', message: success }))
    .catch(() => notifyError('复制失败', new Error('浏览器拒绝了剪贴板写入')));
}

export interface TrackContextMenuOptions {
  /** 覆盖默认播放行为（如队列页播放指定 uid） */
  onPlay?: () => void;
  /** 批量选择时把“加入队列/歌单”替换成批量操作 */
  batchSelected?: boolean;
  selectedCount?: number;
  /** 批量选择时右键“播放选中的 N 首” */
  onBatchPlay?: () => void;
  /** 批量选择时右键“下载选中的 N 首”，替代单曲下载项 */
  onBatchDownload?: () => void;
  onBatchAddToPlaylist?: () => void;
  onBatchAddToQueue?: () => void;
  /** 单曲删除；只有支持删除的列表（本地音乐/已下载）传入。 */
  onDelete?: () => void;
  deleteLabel?: string;
  /** 批量删除；只有支持删除的列表传入。 */
  onBatchDelete?: () => void;
  batchDeleteLabel?: string;
}

/**
 * 曲目右键菜单与快捷操作：TrackListItem、播放队列抽屉共用同一份逻辑。
 * 菜单项只在真正打开时构造，避免长列表每帧生成十几个图标元素。
 */
export function useTrackContextMenu(
  item: MusicItem,
  options: TrackContextMenuOptions = {},
) {
  const {
    onPlay,
    batchSelected = false,
    selectedCount = 0,
    onBatchPlay,
    onBatchDownload,
    onBatchAddToPlaylist,
    onBatchAddToQueue,
    onDelete,
    deleteLabel,
    onBatchDelete,
    batchDeleteLabel,
  } = options;
  const [addOpen, setAddOpen] = useState(false);
  const [sentiment, setSentiment] = useState<1 | -1 | 0>(0);
  const confirm = useConfirm();
  const preview = useChannelPreview();
  const pluginMeta = usePluginMeta();
  const contextMenu = useContextMenu();
  const qc = useQueryClient();
  const unplayable = item.playable === false;
  const podcast = isPodcastItem(item, pluginMeta);
  const platformName = platformLabel(item.platform, pluginMeta);
  const isLocal = item.platform === 'local';
  const channel = channelTargetFromItem(item, pluginMeta);
  const plugin = pluginMeta[item.platform];
  const subscriptionTarget = plugin?.subscriptionTarget;
  const canSubscribe = Boolean(channel && subscriptionTarget);
  const canOpenChannel = Boolean(channel && plugin?.capabilities?.includes('getArtistWorks'));
  const shareUrl = shareUrlOf(item);

  const openChannel = () => {
    if (!channel || !canOpenChannel || !preview) return;
    preview.open(channel);
  };

  const play = () => {
    if (unplayable) return;
    if (onPlay) onPlay();
    else void api.play(item).catch((err) => notifyError('播放失败', err));
  };

  const playNext = () => {
    void api
      .queueAdd([item], true)
      .then(() => notifications.show({ color: 'teal', message: `已设为下一首：${item.title}` }))
      .catch((err) => notifyError('加入下一首失败', err));
  };

  const enqueue = () => {
    void api
      .queueAdd([item])
      .then(() => notifications.show({ color: 'teal', message: `已加入队列：${item.title}` }))
      .catch((err) => notifyError('加入队列失败', err));
  };

  const download = () => {
    if (unplayable) return;
    void (async () => {
      try {
        const first = await api.download(item);
        if (first.reused === 'active') {
          notifications.show({ color: 'blue', message: `正在下载：${item.title}` });
          return;
        }
        if (first.reused === 'done') {
          const ok = await confirm({
            title: '文件已存在',
            message: `「${item.title}」已经下载过${first.path ? `：${first.path}` : ''}。要删除旧文件并重新下载吗？`,
            confirmLabel: '覆盖下载',
            danger: true,
          });
          if (!ok) return;
          await api.download(item, undefined, true);
          notifications.show({ color: 'teal', message: `已重新加入下载队列：${item.title}` });
          return;
        }
        notifications.show({ color: 'teal', message: `已加入下载队列：${item.title}` });
      } catch (err) {
        notifyError('下载失败', err);
      }
    })();
  };

  const sendFeedback = (next: 1 | -1) => {
    const signal = sentiment === next ? 'clear' : next === 1 ? 'like' : 'dislike';
    setSentiment(sentiment === next ? 0 : next);
    void api.feedback(item, signal).catch((err) => notifyError('反馈失败', err));
  };

  const subscribe = () => {
    if (!channel || !subscriptionTarget) return;
    void api
      .addSubscription({
        platform: channel.platform,
        targetId: channel.id,
        kind: subscriptionTarget.kind,
        name: channel.name,
        ...(channel.avatar ? { cover: channel.avatar } : {}),
        ...(channel.description ? { description: channel.description } : {}),
      })
      .then(() => {
        invalidateSubscriptionQueries(qc);
        notifications.show({
          color: 'teal',
          message: `${podcast ? '已订阅频道' : '已订阅'}：${channel.name}`,
        });
      })
      .catch((err) => notifyError('订阅失败', err));
  };

  const copyInfo = () => {
    copyText(
      `${item.title} — ${item.artist}（${platformName}）`,
      podcast ? '单集信息已复制' : '歌曲信息已复制',
    );
  };

  const copyLink = () => {
    if (shareUrl) copyText(shareUrl, podcast ? '单集链接已复制' : '链接已复制');
  };

  const buildMenuItems = (): ContextMenuItem[] => {
    const menuItems: ContextMenuItem[] = [
      {
        key: 'play',
        label: unplayable ? '不可播放（VIP/无版权）' : '立即播放',
        icon: <IconPlayerPlay size={16} />,
        disabled: unplayable,
        onClick: play,
      },
      ...(batchSelected && onBatchPlay
        ? [
            {
              key: 'batch-play',
              label: `播放选中的 ${selectedCount} 首`,
              icon: <IconPlayerPlay size={16} />,
              onClick: onBatchPlay,
            },
          ]
        : []),
      {
        key: 'next',
        label: '下一首播放',
        icon: <IconListNumbers size={16} />,
        onClick: playNext,
      },
      {
        key: 'queue',
        label:
          batchSelected && onBatchAddToQueue
            ? `将选中的 ${selectedCount} 首加入队列`
            : '加入队列',
        icon: <IconListNumbers size={16} />,
        onClick: batchSelected && onBatchAddToQueue ? onBatchAddToQueue : enqueue,
      },
      {
        key: 'playlist',
        label:
          batchSelected && onBatchAddToPlaylist
            ? `将选中的 ${selectedCount} 首加入歌单…`
            : '加入歌单…',
        icon: <IconPlaylistAdd size={16} />,
        onClick:
          batchSelected && onBatchAddToPlaylist
            ? onBatchAddToPlaylist
            : () => setAddOpen(true),
      },
      ...(batchSelected && onBatchDownload
        ? [
            {
              key: 'download',
              label: `下载选中的 ${selectedCount} 首`,
              icon: <IconDownload size={16} />,
              onClick: onBatchDownload,
            },
          ]
        : !isLocal
          ? [
              {
                key: 'download',
                label: unplayable ? '不可下载（VIP/无版权）' : '下载',
                icon: <IconDownload size={16} />,
                disabled: unplayable,
                onClick: download,
              },
            ]
          : []),
      { key: 'sep-1', divider: true },
    ];

    if (podcast) {
      menuItems.push(
        {
          key: 'subscribe',
          label: '订阅该频道',
          icon: <IconBellPlus size={16} />,
          disabled: !canSubscribe,
          onClick: subscribe,
        },
        {
          key: 'channel',
          label: '打开频道',
          icon: <IconBroadcast size={16} />,
          disabled: !canOpenChannel,
          onClick: () => openChannel(),
        },
        { key: 'sep-2', divider: true },
        {
          key: 'copy-info',
          label: '复制单集信息',
          icon: <IconCopy size={16} />,
          onClick: copyInfo,
        },
      );
      if (shareUrl) {
        menuItems.push({
          key: 'copy-link',
          label: '复制单集链接',
          icon: <IconLink size={16} />,
          onClick: copyLink,
        });
      }
    } else {
      menuItems.push(
        {
          key: 'like',
          label: sentiment === 1 ? '取消喜欢' : '喜欢（用于推荐）',
          icon: <IconThumbUp size={16} />,
          color: sentiment === 1 ? 'teal' : undefined,
          onClick: () => sendFeedback(1),
        },
        {
          key: 'dislike',
          label: sentiment === -1 ? '取消不喜欢' : '不喜欢（少推同类）',
          icon: <IconThumbDown size={16} />,
          color: sentiment === -1 ? 'red' : undefined,
          onClick: () => sendFeedback(-1),
        },
        { key: 'sep-2', divider: true },
        {
          key: 'channel',
          label: '打开来源频道',
          icon: <IconBroadcast size={16} />,
          disabled: !canOpenChannel,
          onClick: () => openChannel(),
        },
        {
          key: 'subscribe',
          label: '订阅该歌手/UP',
          icon: <IconBellPlus size={16} />,
          disabled: !canSubscribe,
          onClick: subscribe,
        },
        { key: 'sep-3', divider: true },
        {
          key: 'copy-info',
          label: '复制歌曲信息',
          icon: <IconCopy size={16} />,
          onClick: copyInfo,
        },
      );
      if (shareUrl) {
        menuItems.push({
          key: 'copy-link',
          label: '复制链接',
          icon: <IconLink size={16} />,
          onClick: copyLink,
        });
      }
    }
    if (onBatchDelete || onDelete) {
      menuItems.push({ key: 'sep-delete', divider: true });
      if (batchSelected && onBatchDelete) {
        menuItems.push({
          key: 'delete',
          label: batchDeleteLabel ?? `删除选中的 ${selectedCount} 首…`,
          icon: <IconTrash size={16} />,
          color: 'red',
          onClick: onBatchDelete,
        });
      } else if (onDelete) {
        menuItems.push({
          key: 'delete',
          label: deleteLabel ?? '删除…',
          icon: <IconTrash size={16} />,
          color: 'red',
          onClick: onDelete,
        });
      }
    }
    return menuItems;
  };

  const openMenuFromEvent = (event: ReactMouseEvent) => {
    contextMenu.openMenuFromEvent(event, buildMenuItems());
  };

  const openMoreMenu = (anchor: HTMLElement | null) => {
    const rect = anchor?.getBoundingClientRect();
    if (!rect) return;
    contextMenu.openMenu(rect.right - 4, rect.bottom + 4, buildMenuItems());
  };

  return {
    addModal: addOpen ? (
      <Suspense fallback={null}>
        <AddToPlaylistModal item={item} onClose={() => setAddOpen(false)} />
      </Suspense>
    ) : null,
    canSubscribe,
    download,
    platformName,
    isLocal,
    openMenuFromEvent,
    openMoreMenu,
    play,
    playNext,
    podcast,
    subscribe,
    unplayable,
  };
}
