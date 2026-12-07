import { memo, useCallback } from 'react';
import { ActionIcon, Badge, Button, Divider, Drawer, Group, SegmentedControl, Text } from '@mantine/core';
import { IconPlayerPlay, IconX } from '@tabler/icons-react';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import type { QueueEntry } from '../api/types';
import { usePlayerStore } from '../store/player';
import { notifyError } from '../lib/notify';
import { useTrackContextMenu } from './useTrackContextMenu';
import { VirtualScrollList } from './VirtualScrollList';

/** 与底栏一致：列表循环 / 单曲循环 / 随机（无限轮换） */
const MODE_DATA = [
  { value: 'repeat-all', label: '列表循环' },
  { value: 'repeat-one', label: '单曲循环' },
  { value: 'shuffle', label: '随机' },
];

const QueueTrackRow = memo(function QueueTrackRow({
  entry,
  track,
  current,
}: {
  entry: QueueEntry;
  track: MusicItem;
  current: boolean;
}) {
  const playFromQueue = () => {
    void api.queuePlayUid(entry.uid).catch((err) => notifyError('播放失败', err));
  };
  const menu = useTrackContextMenu(track, { onPlay: playFromQueue });
  return (
    <Group
      className="track-row"
      wrap="nowrap"
      gap="xs"
      style={current ? { background: 'var(--mantine-color-grape-light)' } : undefined}
      onContextMenu={menu.openMenuFromEvent}
    >
      <ActionIcon
        size="sm"
        variant={current ? 'light' : 'subtle'}
        radius="xl"
        title="立即播放"
        onClick={playFromQueue}
      >
        <IconPlayerPlay size={13} />
      </ActionIcon>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" truncate fw={current ? 650 : 400}>
          {track.title}
        </Text>
        <Text size="xs" c="dimmed" truncate>
          {track.artist}
        </Text>
      </div>
      <ActionIcon
        size="sm"
        variant="subtle"
        radius="xl"
        title={current ? '移除并播放下一首' : '从队列移除'}
        onClick={() => api.queueRemove(entry.uid).catch((err) => notifyError('移除失败', err))}
      >
        <IconX size={13} />
      </ActionIcon>
      {menu.addModal}
    </Group>
  );
});

const QueueFallbackRow = memo(function QueueFallbackRow({
  entry,
  current,
}: {
  entry: QueueEntry;
  current: boolean;
}) {
  return (
    <Group
      className="track-row"
      wrap="nowrap"
      gap="xs"
      style={current ? { background: 'var(--mantine-color-grape-light)' } : undefined}
    >
      <ActionIcon
        size="sm"
        variant={current ? 'light' : 'subtle'}
        radius="xl"
        title="立即播放"
        onClick={() => api.queuePlayUid(entry.uid).catch((err) => notifyError('播放失败', err))}
      >
        <IconPlayerPlay size={13} />
      </ActionIcon>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" truncate fw={current ? 650 : 400}>
          {`${entry.platform}:${entry.id}`}
        </Text>
        <Text size="xs" c="dimmed" truncate>
          曲目元信息缺失
        </Text>
      </div>
      <ActionIcon
        size="sm"
        variant="subtle"
        radius="xl"
        title={current ? '移除并播放下一首' : '从队列移除'}
        onClick={() => api.queueRemove(entry.uid).catch((err) => notifyError('移除失败', err))}
      >
        <IconX size={13} />
      </ActionIcon>
    </Group>
  );
});

const getQueueKey = (entry: QueueEntry) => entry.uid;
const estimateQueueRow = () => 54;

/** 当前播放队列抽屉：实时来自 /ws 快照，支持点歌、移除、清队、切模式。 */
export function QueueDrawer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const queue = usePlayerStore((s) => s.queue);
  const entries = queue?.entries ?? [];
  const currentUid = queue?.currentUid;
  // 每次打开抽屉都重新挂载列表，initialIndex 只用于首次定位，不会在播放推进时抢滚动
  const currentIndex = currentUid ? entries.findIndex((entry) => entry.uid === currentUid) : -1;
  const renderEntry = useCallback(
    (entry: QueueEntry) => {
      const current = entry.uid === currentUid;
      return entry.track ? (
        <QueueTrackRow entry={entry} track={entry.track} current={current} />
      ) : (
        <QueueFallbackRow entry={entry} current={current} />
      );
    },
    [currentUid],
  );
  // 关闭时不渲染整份队列（大队列每次 queue 快照都会白跑一次 map）。
  if (!opened) return null;

  return (
    <Drawer
      opened={opened}
      onClose={onClose}
      title="播放队列"
      position="right"
      size="md"
      classNames={{ content: 'queue-drawer' }}
      styles={{
        content: { display: 'flex', flexDirection: 'column' },
        body: {
          display: 'flex',
          flexDirection: 'column',
          minHeight: 0,
          overflow: 'hidden',
        },
      }}
    >
      <Group mt="sm" mb="sm" gap="xs" align="center" wrap="nowrap" style={{ flexShrink: 0 }}>
        <SegmentedControl
          size="xs"
          value={queue?.mode ?? 'repeat-all'}
          onChange={(v) => api.queueMode(v).catch((err) => notifyError('切换模式失败', err))}
          data={MODE_DATA}
        />
        <Button
          size="xs"
          variant="light"
          disabled={entries.length === 0}
          title="停止播放并清空队列"
          onClick={() => api.queueClear().catch((err) => notifyError('清空队列失败', err))}
        >
          停止并清空
        </Button>
        <Badge size="sm" variant="light" color="gray" ml="auto">
          {entries.length} 首
        </Badge>
      </Group>
      <Divider mb="xs" style={{ flexShrink: 0 }} />
      {entries.length === 0 ? (
        <Text c="dimmed" size="sm" ta="center" py="md">
          队列为空：在搜索结果里点「下一首播放」加入队列。
        </Text>
      ) : (
        <VirtualScrollList
          items={entries}
          getKey={getQueueKey}
          estimateSize={estimateQueueRow}
          renderItem={renderEntry}
          initialIndex={currentIndex >= 0 ? currentIndex : undefined}
          style={{ flex: 1, minHeight: 0 }}
        />
      )}
    </Drawer>
  );
}
