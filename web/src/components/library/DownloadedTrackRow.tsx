import { ActionIcon, Badge, Group } from '@mantine/core';
import { IconFolderOpen, IconTrash, IconWand } from '@tabler/icons-react';
import { memo, useMemo } from 'react';
import type { DownloadTask } from '../../api/types';
import { TrackListItem } from '../TrackListItem';

export interface DownloadedTrackRowProps {
  task: DownloadTask;
  selected: boolean;
  onSelectedChange: (id: string, checked: boolean) => void;
  selectedCount?: number;
  onBatchPlay?: () => void;
  onBatchAddToPlaylist?: () => void;
  onBatchAddToQueue?: () => void;
  onReveal: (id: string) => void;
  onMatch: (task: DownloadTask) => void;
  onRemove: (task: DownloadTask) => void;
  onBatchRemove?: () => void;
}

/** 已下载曲目行：item 对象只在 task 变化时重建，避免 memo 被每次渲染打断。 */
export const DownloadedTrackRow = memo(function DownloadedTrackRow({
  task,
  selected,
  onSelectedChange,
  selectedCount,
  onBatchPlay,
  onBatchAddToPlaylist,
  onBatchAddToQueue,
  onReveal,
  onMatch,
  onRemove,
  onBatchRemove,
}: DownloadedTrackRowProps) {
  const item = useMemo(
    () =>
      task.track
        ? {
            ...task.track,
            // 已下载文件本身就是可播放的本地副本；不要继承在线源的 VIP playable=false。
            playable: task.fileExists !== false,
          }
        : null,
    [task],
  );

  if (!item) return null;

  return (
    <TrackListItem
      item={item}
      selected={selected}
      onSelectedChange={(checked) => onSelectedChange(task.id, checked)}
      selectedCount={selectedCount}
      onBatchPlay={onBatchPlay}
      onBatchAddToPlaylist={onBatchAddToPlaylist}
      onBatchAddToQueue={onBatchAddToQueue}
      onDelete={() => onRemove(task)}
      deleteLabel="删除…"
      {...(onBatchRemove ? { onBatchDelete: onBatchRemove } : {})}
      status={
        task.fileExists === false ? (
          <Badge size="xs" color="red" variant="light">
            文件缺失
          </Badge>
        ) : undefined
      }
      trailing={
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            size="sm"
            variant="subtle"
            onClick={() => onReveal(task.id)}
            title="打开所在目录"
          >
            <IconFolderOpen size={14} />
          </ActionIcon>
          <ActionIcon
            size="sm"
            variant="subtle"
            onClick={() => onMatch(task)}
            title="匹配歌词"
          >
            <IconWand size={14} />
          </ActionIcon>
          <ActionIcon
            size="sm"
            variant="subtle"
            color="red"
            onClick={() => onRemove(task)}
            title="删除文件"
          >
            <IconTrash size={14} />
          </ActionIcon>
        </Group>
      }
    />
  );
});
