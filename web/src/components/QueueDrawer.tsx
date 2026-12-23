import { memo, useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ActionIcon, Badge, Button, Divider, Drawer, Group, Portal, SegmentedControl, Text } from '@mantine/core';
import { IconGripVertical, IconPlayerPlay, IconPlaylistAdd, IconX } from '@tabler/icons-react';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import type { QueueEntry } from '../api/types';
import { usePlayerStore } from '../store/player';
import { notifyError } from '../lib/notify';
import { BatchAddToPlaylistModal } from './BatchAddToPlaylistModal';
import { useTrackContextMenu } from './useTrackContextMenu';
import { VirtualScrollList } from './VirtualScrollList';

/** 与底栏一致：列表循环 / 单曲循环 / 随机（无限轮换） */
const MODE_DATA = [
  { value: 'repeat-all', label: '列表循环' },
  { value: 'repeat-one', label: '单曲循环' },
  { value: 'shuffle', label: '随机' },
];

type DropEdge = 'above' | 'below' | null;

interface QueueRowProps {
  entry: QueueEntry;
  index: number;
  current: boolean;
  dragging: boolean;
  dropEdge: DropEdge;
  onPlay: (uid: string) => void;
  onRowClick: (uid: string) => void;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>, uid: string, index: number) => void;
}

const QueueTrackRow = memo(function QueueTrackRow({
  entry,
  index,
  current,
  dragging,
  dropEdge,
  track,
  onPlay,
  onRowClick,
  onPointerDown,
}: QueueRowProps & { track: MusicItem }) {
  const menu = useTrackContextMenu(track, { onPlay: () => onPlay(entry.uid) });
  const className = [
    'track-row',
    'queue-row',
    dragging ? 'queue-row-dragging' : '',
    dropEdge === 'above' ? 'queue-row-drop-above' : '',
    dropEdge === 'below' ? 'queue-row-drop-below' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Group
      className={className}
      data-queue-index={index}
      wrap="nowrap"
      gap="xs"
      style={current ? { background: 'var(--mantine-color-grape-light)' } : undefined}
      onContextMenu={menu.openMenuFromEvent}
      onClick={() => onRowClick(entry.uid)}
      onPointerDown={(event) => onPointerDown(event, entry.uid, index)}
    >
      <IconGripVertical size={14} className="queue-drag-handle" aria-hidden />
      <ActionIcon
        size="sm"
        variant={current ? 'light' : 'subtle'}
        radius="xl"
        title="立即播放"
        onClick={(event) => {
          event.stopPropagation();
          onPlay(entry.uid);
        }}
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
        onClick={(event) => {
          event.stopPropagation();
          api.queueRemove(entry.uid).catch((err) => notifyError('移除失败', err));
        }}
      >
        <IconX size={13} />
      </ActionIcon>
      {menu.addModal}
    </Group>
  );
});

const QueueFallbackRow = memo(function QueueFallbackRow({
  entry,
  index,
  current,
  dragging,
  dropEdge,
  onPlay,
  onRowClick,
  onPointerDown,
}: QueueRowProps) {
  const className = [
    'track-row',
    'queue-row',
    dragging ? 'queue-row-dragging' : '',
    dropEdge === 'above' ? 'queue-row-drop-above' : '',
    dropEdge === 'below' ? 'queue-row-drop-below' : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <Group
      className={className}
      data-queue-index={index}
      wrap="nowrap"
      gap="xs"
      style={current ? { background: 'var(--mantine-color-grape-light)' } : undefined}
      onClick={() => onRowClick(entry.uid)}
      onPointerDown={(event) => onPointerDown(event, entry.uid, index)}
    >
      <IconGripVertical size={14} className="queue-drag-handle" aria-hidden />
      <ActionIcon
        size="sm"
        variant={current ? 'light' : 'subtle'}
        radius="xl"
        title="立即播放"
        onClick={(event) => {
          event.stopPropagation();
          onPlay(entry.uid);
        }}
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
        onClick={(event) => {
          event.stopPropagation();
          api.queueRemove(entry.uid).catch((err) => notifyError('移除失败', err));
        }}
      >
        <IconX size={13} />
      </ActionIcon>
    </Group>
  );
});

interface DragVisual {
  uid: string;
  fromIndex: number;
  overIndex: number;
}

interface DragSession {
  uid: string;
  fromIndex: number;
  overIndex: number;
  pointerId: number;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  active: boolean;
  scrollEl: HTMLDivElement;
  raf: number | null;
}

/** 根据指针纵坐标找最近/命中的队列行索引（虚拟列表只含可见行，按可见范围钳制）。 */
function findDropIndex(scrollEl: HTMLElement, y: number, fallback: number): number {
  const rows = Array.from(scrollEl.querySelectorAll<HTMLElement>('[data-queue-index]'));
  if (rows.length === 0) return fallback;
  let nearest = fallback;
  let nearestDist = Number.POSITIVE_INFINITY;
  for (const row of rows) {
    const rect = row.getBoundingClientRect();
    const idx = Number(row.dataset.queueIndex);
    if (y >= rect.top && y <= rect.bottom) return idx;
    const dist = Math.abs(y - (rect.top + rect.height / 2));
    if (dist < nearestDist) {
      nearestDist = dist;
      nearest = idx;
    }
  }
  const first = rows[0]!;
  const last = rows[rows.length - 1]!;
  if (y < first.getBoundingClientRect().top) return Number(first.dataset.queueIndex);
  if (y > last.getBoundingClientRect().bottom) return Number(last.dataset.queueIndex);
  return nearest;
}

const getQueueKey = (entry: QueueEntry) => entry.uid;
const estimateQueueRow = () => 54;

/** 当前播放队列抽屉：实时来自 /ws 快照，支持点歌、拖拽排序、加入歌单、移除、清队、切模式。 */
export function QueueDrawer({ opened, onClose }: { opened: boolean; onClose: () => void }) {
  const queue = usePlayerStore((s) => s.queue);
  const entries = queue?.entries ?? [];
  const currentUid = queue?.currentUid;
  const [addPlaylistOpen, setAddPlaylistOpen] = useState(false);
  const [dragVisual, setDragVisual] = useState<DragVisual | null>(null);
  const scrollElRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragSession | null>(null);
  const ghostRef = useRef<HTMLDivElement>(null);
  const suppressClickUntilRef = useRef(0);
  // 每次打开抽屉都重新挂载列表，initialIndex 只用于首次定位，不会在播放推进时抢滚动
  const currentIndex = currentUid ? entries.findIndex((entry) => entry.uid === currentUid) : -1;

  const playUid = useCallback((uid: string) => {
    void api.queuePlayUid(uid).catch((err) => notifyError('播放失败', err));
  }, []);
  const onRowClick = useCallback(
    (uid: string) => {
      // 拖拽松手后会紧跟一次 click，不能把它当成点播
      if (Date.now() < suppressClickUntilRef.current) return;
      playUid(uid);
    },
    [playUid],
  );
  const startDrag = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>, uid: string, index: number) => {
      if (event.button !== 0) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('button, a, input, textarea, select, [role="button"]')) return;
      const scrollEl = scrollElRef.current;
      if (!scrollEl) return;
      dragRef.current = {
        uid,
        fromIndex: index,
        overIndex: index,
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
        active: false,
        scrollEl,
        raf: null,
      };
    },
    [],
  );

  useEffect(() => {
    if (!opened) return;
    const updateOverIndex = (session: DragSession) => {
      const over = findDropIndex(session.scrollEl, session.lastY, session.overIndex);
      if (over === session.overIndex) return;
      session.overIndex = over;
      setDragVisual((prev) => (prev ? { ...prev, overIndex: over } : prev));
    };
    const onMove = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      session.lastX = event.clientX;
      session.lastY = event.clientY;
      if (!session.active) {
        if (Math.hypot(event.clientX - session.startX, event.clientY - session.startY) < 6) return;
        session.active = true;
        document.body.style.userSelect = 'none';
        document.body.style.cursor = 'grabbing';
        setDragVisual({ uid: session.uid, fromIndex: session.fromIndex, overIndex: session.fromIndex });
        const tick = () => {
          const active = dragRef.current;
          if (!active || !active.active) return;
          const rect = active.scrollEl.getBoundingClientRect();
          const edge = 48;
          let delta = 0;
          if (active.lastY < rect.top + edge) delta = -Math.ceil((rect.top + edge - active.lastY) / 4);
          else if (active.lastY > rect.bottom - edge) delta = Math.ceil((active.lastY - (rect.bottom - edge)) / 4);
          if (delta !== 0) {
            const before = active.scrollEl.scrollTop;
            active.scrollEl.scrollTop = before + Math.max(-18, Math.min(18, delta));
            if (active.scrollEl.scrollTop !== before) updateOverIndex(active);
          }
          active.raf = requestAnimationFrame(tick);
        };
        session.raf = requestAnimationFrame(tick);
      }
      if (event.cancelable) event.preventDefault();
      updateOverIndex(session);
      const ghost = ghostRef.current;
      if (ghost) {
        ghost.style.transform = `translate3d(${event.clientX + 14}px, ${event.clientY + 14}px, 0)`;
      }
    };
    const onEnd = (event: PointerEvent) => {
      const session = dragRef.current;
      if (!session || event.pointerId !== session.pointerId) return;
      dragRef.current = null;
      if (session.raf !== null) cancelAnimationFrame(session.raf);
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      if (session.active) {
        suppressClickUntilRef.current = Date.now() + 250;
        if (session.overIndex !== session.fromIndex) {
          void api
            .queueMove(session.fromIndex, session.overIndex)
            .catch((err) => notifyError('调整顺序失败', err));
        }
      }
      setDragVisual(null);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      const session = dragRef.current;
      if (session?.raf != null) cancelAnimationFrame(session.raf);
      dragRef.current = null;
      document.body.style.userSelect = '';
      document.body.style.cursor = '';
      setDragVisual(null);
    };
  }, [opened]);

  const renderEntry = useCallback(
    (entry: QueueEntry, index: number) => {
      const current = entry.uid === currentUid;
      const dragging = dragVisual?.uid === entry.uid;
      let dropEdge: DropEdge = null;
      if (dragVisual && !dragging && dragVisual.overIndex === index) {
        dropEdge = dragVisual.fromIndex < dragVisual.overIndex ? 'below' : 'above';
      }
      const rowProps: QueueRowProps = {
        entry,
        index,
        current,
        dragging,
        dropEdge,
        onPlay: playUid,
        onRowClick,
        onPointerDown: startDrag,
      };
      return entry.track ? (
        <QueueTrackRow {...rowProps} track={entry.track} />
      ) : (
        <QueueFallbackRow {...rowProps} />
      );
    },
    [currentUid, dragVisual, playUid, onRowClick, startDrag],
  );

  const queueTracks = useMemo(() => {
    const seen = new Set<string>();
    const items: MusicItem[] = [];
    for (const entry of entries) {
      if (!entry.track) continue;
      const key = `${entry.platform}:${entry.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(entry.track);
    }
    return items;
  }, [entries]);

  // 关闭时不渲染整份队列（大队列每次 queue 快照都会白跑一次 map）。
  if (!opened) return null;

  const dragEntry = dragVisual ? entries[dragVisual.fromIndex] : undefined;
  const dragSession = dragRef.current;

  return (
    <>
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
        <Group mt="sm" mb="sm" gap="xs" align="center" wrap="wrap" style={{ flexShrink: 0 }}>
          <SegmentedControl
            size="xs"
            value={queue?.mode ?? 'repeat-all'}
            onChange={(v) => api.queueMode(v).catch((err) => notifyError('切换模式失败', err))}
            data={MODE_DATA}
          />
          <Badge size="sm" variant="light" color="gray" ml="auto">
            {entries.length} 首
          </Badge>
        </Group>
        <Group mb="sm" gap="xs" align="center" wrap="wrap" style={{ flexShrink: 0 }}>
          <Button
            size="xs"
            variant="light"
            leftSection={<IconPlaylistAdd size={14} />}
            disabled={queueTracks.length === 0}
            title="将当前播放队列全部加入已有歌单或新建歌单"
            onClick={() => setAddPlaylistOpen(true)}
          >
            全部加入歌单
          </Button>
          <Button
            size="xs"
            variant="light"
            disabled={entries.length === 0}
            title="停止播放并清空队列"
            onClick={() => api.queueClear().catch((err) => notifyError('清空队列失败', err))}
          >
            停止并清空
          </Button>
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
            scrollRef={scrollElRef}
            style={{ flex: 1, minHeight: 0 }}
          />
        )}
      </Drawer>
      {dragVisual && dragEntry && (
        <Portal>
          <div
            ref={ghostRef}
            className="queue-drag-ghost"
            style={{
              transform: dragSession
                ? `translate3d(${dragSession.lastX + 14}px, ${dragSession.lastY + 14}px, 0)`
                : undefined,
            }}
          >
            <Text size="sm" fw={600} truncate>
              {dragEntry.track?.title ?? `${dragEntry.platform}:${dragEntry.id}`}
            </Text>
            <Text size="xs" c="dimmed" truncate>
              {dragEntry.track?.artist ?? '曲目元信息缺失'}
            </Text>
          </div>
        </Portal>
      )}
      <BatchAddToPlaylistModal
        items={addPlaylistOpen && queueTracks.length > 0 ? queueTracks : null}
        onClose={() => setAddPlaylistOpen(false)}
      />
    </>
  );
}
