import {
  ActionIcon,
  Avatar,
  Badge,
  Checkbox,
  Group,
  Text,
  UnstyledButton,
} from '@mantine/core';
import {
  IconBellPlus,
  IconDots,
  IconDownload,
  IconListNumbers,
  IconMicrophone2,
  IconMusic,
  IconPlayerPlay,
  IconVipOff,
} from '@tabler/icons-react';
import { memo, useEffect, useRef, useState, type ReactNode } from 'react';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { formatTime, formatUnixDate } from '../lib/format';
import { useTrackContextMenu } from './useTrackContextMenu';

export const TrackListItem = memo(function TrackListItem({
  item,
  onPlay,
  trailing,
  status,
  compact = false,
  selected,
  onSelectedChange,
  selectedCount = 0,
  onBatchPlay,
  onBatchDownload,
  onBatchAddToPlaylist,
  onBatchAddToQueue,
  onDelete,
  deleteLabel,
  onBatchDelete,
  batchDeleteLabel,
}: {
  item: MusicItem;
  /** 覆盖默认播放行为（如队列页播放指定 uid） */
  onPlay?: () => void;
  trailing?: ReactNode;
  /** 不随 hover 隐藏的状态徽标（如已下载文件缺失）。 */
  status?: ReactNode;
  /** Agent 工具卡密集列表：使用更小封面；操作按钮仍只在 hover/focus 时挂载 */
  compact?: boolean;
  /** 传入时显示批量选择框（音乐库批量操作） */
  selected?: boolean;
  onSelectedChange?: (selected: boolean) => void;
  /** 当前列表已选数量；配合 selected 时右键菜单提供批量加入歌单/队列。 */
  selectedCount?: number;
  /** 批量选择时右键“播放选中的 N 首”。 */
  onBatchPlay?: () => void;
  /** 批量选择时右键“下载选中的 N 首”，替代单曲下载。 */
  onBatchDownload?: () => void;
  onBatchAddToPlaylist?: () => void;
  onBatchAddToQueue?: () => void;
  /** 单曲删除；只有本地音乐/已下载等支持删除的列表传入。 */
  onDelete?: () => void;
  deleteLabel?: string;
  /** 批量删除；只有支持删除的列表传入。 */
  onBatchDelete?: () => void;
  batchDeleteLabel?: string;
}) {
  // 行内按钮影响滚动性能：桌面默认只在 hover/focus 时挂载，触屏常显。
  const [actionsVisible, setActionsVisible] = useState(false);
  const moreRef = useRef<HTMLButtonElement>(null);
  const menu = useTrackContextMenu(item, {
    ...(onPlay ? { onPlay } : {}),
    batchSelected: selected === true && selectedCount > 0,
    selectedCount,
    ...(onBatchPlay ? { onBatchPlay } : {}),
    ...(onBatchDownload ? { onBatchDownload } : {}),
    ...(onBatchAddToPlaylist ? { onBatchAddToPlaylist } : {}),
    ...(onBatchAddToQueue ? { onBatchAddToQueue } : {}),
    ...(onDelete ? { onDelete } : {}),
    ...(deleteLabel ? { deleteLabel } : {}),
    ...(onBatchDelete ? { onBatchDelete } : {}),
    ...(batchDeleteLabel ? { batchDeleteLabel } : {}),
  });
  const unplayable = menu.unplayable;
  const podcast = menu.podcast;
  const isLocal = menu.isLocal;

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    if (window.matchMedia('(hover: none)').matches) setActionsVisible(true);
  }, []);

  const publishedDate = formatUnixDate(item.publishedAt);

  return (
    <Group
      className="track-row"
      gap="sm"
      wrap="nowrap"
      onMouseEnter={() => setActionsVisible(true)}
      onMouseLeave={() => setActionsVisible(false)}
      onFocusCapture={() => setActionsVisible(true)}
      onBlurCapture={() => setActionsVisible(false)}
      onContextMenu={menu.openMenuFromEvent}
    >
      {onSelectedChange && (
        <Checkbox
          checked={selected ?? false}
          onChange={(event) => onSelectedChange(event.currentTarget.checked)}
          aria-label={`选择 ${item.title}`}
          onClick={(event) => event.stopPropagation()}
          style={{ flexShrink: 0 }}
        />
      )}
      <UnstyledButton
        className="track-main"
        onClick={menu.play}
        disabled={unplayable}
        title={unplayable ? '不可播放（VIP/无版权）' : '点击播放'}
        aria-label={unplayable ? `${item.title}（不可播放）` : `播放 ${item.title}`}
      >
        <Avatar
          src={item.cover || undefined}
          size={compact ? 32 : 42}
          radius="md"
          className="track-cover"
          imageProps={{
            referrerPolicy: 'no-referrer',
            loading: 'lazy',
            decoding: 'async',
          }}
        >
          {podcast ? <IconMicrophone2 size={compact ? 15 : 18} /> : <IconMusic size={compact ? 15 : 18} />}
        </Avatar>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Group gap={8} wrap="nowrap">
            <Text size="sm" truncate fw={600} lh={1.4}>
              {item.title}
            </Text>
            {unplayable && (
              <Badge
                size="xs"
                color="red"
                variant="light"
                leftSection={<IconVipOff size={10} />}
                title="VIP/无版权，不可播放"
              >
                不可播
              </Badge>
            )}
            {status}
          </Group>
          <Group gap={6} wrap="nowrap">
            <Badge size="xs" variant="light" color="gray" radius="sm">
              {menu.platformName}
            </Badge>
            {publishedDate && (
              <Badge size="xs" variant="outline" color="gray" radius="sm" title="发布时间">
                {publishedDate}
              </Badge>
            )}
            <Text size="xs" c="dimmed" truncate>
              {item.artist}
              {item.album ? ` · ${item.album}` : ''}
              {item.duration ? ` · ${formatTime(item.duration)}` : ''}
            </Text>
          </Group>
        </div>
      </UnstyledButton>
      {actionsVisible && (
        <Group className="track-actions" gap={2} wrap="nowrap" style={{ flexShrink: 0 }}>
          <ActionIcon
            variant={unplayable ? 'subtle' : 'light'}
            radius="xl"
            disabled={unplayable}
            onClick={menu.play}
            title={unplayable ? '不可播放' : '立即播放'}
          >
            <IconPlayerPlay size={15} />
          </ActionIcon>
          <ActionIcon variant="subtle" radius="xl" onClick={menu.playNext} title="下一首播放">
            <IconListNumbers size={15} />
          </ActionIcon>
          {isLocal ? null : podcast ? (
            menu.canSubscribe && (
              <ActionIcon variant="subtle" radius="xl" onClick={menu.subscribe} title="订阅该频道">
                <IconBellPlus size={15} />
              </ActionIcon>
            )
          ) : (
            <ActionIcon
              variant="subtle"
              radius="xl"
              disabled={unplayable}
              onClick={menu.download}
              title={unplayable ? '不可下载' : '下载'}
            >
              <IconDownload size={15} />
            </ActionIcon>
          )}
          <ActionIcon
            ref={moreRef}
            variant="subtle"
            radius="xl"
            aria-label="更多操作"
            title="更多操作"
            onClick={() => menu.openMoreMenu(moreRef.current)}
          >
            <IconDots size={15} />
          </ActionIcon>
          {!compact && trailing}
        </Group>
      )}
      {compact && trailing}
      {menu.addModal}
    </Group>
  );
});
