import { ActionIcon, Group } from '@mantine/core';
import { IconFolderOpen, IconTrash, IconWand } from '@tabler/icons-react';
import { memo } from 'react';
import type { LocalTrackView, MusicItem } from '../../api/types';
import { TrackListItem } from '../TrackListItem';

export interface LocalTrackRowProps {
  view: LocalTrackView;
  selected: boolean;
  onSelectedChange: (id: string, checked: boolean) => void;
  selectedCount?: number;
  onBatchPlay?: () => void;
  onBatchAddToPlaylist?: () => void;
  onBatchAddToQueue?: () => void;
  onReveal: (id: string) => void;
  onMatch: (item: MusicItem) => void;
  onRemove?: (view: LocalTrackView) => void;
  onBatchRemove?: () => void;
}

/**
 * 本地曲目行：把 trailing/回调收在 memo 组件内部，父级列表切页/勾选时
 * 只有真正变化的行会重渲染。
 */
export const LocalTrackRow = memo(function LocalTrackRow({
  view,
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
}: LocalTrackRowProps) {
  return (
    <TrackListItem
      item={view.item}
      selected={selected}
      onSelectedChange={(checked) => onSelectedChange(view.item.id, checked)}
      selectedCount={selectedCount}
      onBatchPlay={onBatchPlay}
      onBatchAddToPlaylist={onBatchAddToPlaylist}
      onBatchAddToQueue={onBatchAddToQueue}
      {...(onRemove ? { onDelete: () => onRemove(view), deleteLabel: '删除…' } : {})}
      {...(onBatchRemove ? { onBatchDelete: onBatchRemove } : {})}
      trailing={
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            size="sm"
            variant="subtle"
            onClick={() => onReveal(view.item.id)}
            title="打开所在目录"
          >
            <IconFolderOpen size={14} />
          </ActionIcon>
          <ActionIcon
            size="sm"
            variant="subtle"
            onClick={() => onMatch(view.item)}
            title="匹配歌词"
          >
            <IconWand size={14} />
          </ActionIcon>
          {onRemove && (
            <ActionIcon
              size="sm"
              variant="subtle"
              color="red"
              onClick={() => onRemove(view)}
              title="从曲库移除（保留文件）"
            >
              <IconTrash size={14} />
            </ActionIcon>
          )}
        </Group>
      }
    />
  );
});
