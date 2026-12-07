import {
  ActionIcon,
  Button,
  Center,
  Group,
  Loader,
  Modal,
  Stack,
  Text,
  Tooltip,
} from '@mantine/core';
import { IconHistory, IconTrash } from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { api } from '../api';
import { useScrollRestoration } from '../lib/useScrollRestoration';
import type { HistoryItem } from '../api/types';
import { EmptyState } from '../components/EmptyState';
import { TrackListItem } from '../components/TrackListItem';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { notifyError, notifyInfo } from '../lib/notify';
import { usePlayerStore } from '../store/player';

function dayKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function dayLabel(date: Date): string {
  const today = new Date();
  const yesterday = new Date();
  yesterday.setDate(today.getDate() - 1);
  const key = dayKey(date);
  if (key === dayKey(today)) return '今天';
  if (key === dayKey(yesterday)) return '昨天';
  return key;
}

function timeLabel(date: Date): string {
  return date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
}

interface DayGroup {
  key: string;
  label: string;
  items: Array<{ row: HistoryItem; playedAt: Date }>;
}

type HistoryEntry =
  | { kind: 'day'; key: string; label: string; count: number }
  | { kind: 'row'; key: string; row: HistoryItem; playedAt: Date };

function groupByDay(items: HistoryItem[]): DayGroup[] {
  const groups = new Map<string, DayGroup>();
  for (const row of items) {
    const playedAt = new Date(row.playedAt);
    if (Number.isNaN(playedAt.getTime())) continue;
    const key = dayKey(playedAt);
    const group = groups.get(key) ?? { key, label: dayLabel(playedAt), items: [] };
    group.items.push({ row, playedAt });
    groups.set(key, group);
  }
  return [...groups.values()].sort((a, b) => (a.key < b.key ? 1 : -1));
}

const HistoryTrackRow = memo(function HistoryTrackRow({
  row,
  playedAt,
}: {
  row: HistoryItem;
  playedAt: Date;
}) {
  return (
    <Group gap="xs" wrap="nowrap" align="center">
      <Text size="xs" c="dimmed" w={44} ta="right" style={{ flexShrink: 0 }}>
        {timeLabel(playedAt)}
      </Text>
      <div style={{ flex: 1, minWidth: 0 }}>
        {row.track ? (
          <TrackListItem item={row.track} />
        ) : (
          <Text size="sm" c="dimmed" px="sm" py={6}>
            曲目已从索引中移除（{row.platform}:{row.trackId}）
          </Text>
        )}
      </div>
    </Group>
  );
});

export function HistoryPage() {
  const queryClient = useQueryClient();
  const location = useLocation();
  const [clearOpen, setClearOpen] = useState(false);
  const history = useQuery({
    queryKey: ['history', 100],
    queryFn: () => api.history(100),
    staleTime: 10_000,
  });
  useScrollRestoration(location.pathname, !history.isLoading);
  const clear = useMutation({
    mutationFn: () => api.clearHistory(),
    onSuccess: () => {
      queryClient.setQueryData(['history', 100], { items: [] });
      setClearOpen(false);
      notifyInfo('历史记录已清空', '最近播放列表已清空');
    },
    onError: (err) => notifyError('清空历史失败', err),
  });

  const groups = useMemo(() => groupByDay(history.data?.items ?? []), [history.data]);
  const entries = useMemo(() => {
    const out: HistoryEntry[] = [];
    for (const group of groups) {
      out.push({
        kind: 'day',
        key: `day:${group.key}`,
        label: group.label,
        count: group.items.length,
      });
      for (const { row, playedAt } of group.items) {
        out.push({ kind: 'row', key: `row:${row.id}`, row, playedAt });
      }
    }
    return out;
  }, [groups]);
  const count = history.data?.items.length ?? 0;

  // 只订阅曲目主键：播放进度每 500ms 更新一次，不能让整页历史跟着重渲染。
  const currentTrackKey = usePlayerStore((state) =>
    state.player?.track ? `${state.player.track.platform}:${state.player.track.id}` : '',
  );
  useEffect(() => {
    if (!currentTrackKey) return;
    void queryClient.invalidateQueries({ queryKey: ['history', 100] });
  }, [currentTrackKey, queryClient]);

  const getEntryKey = useCallback((entry: HistoryEntry) => entry.key, []);
  const estimateEntry = useCallback(
    (entry: HistoryEntry) => (entry.kind === 'day' ? 32 : 56),
    [],
  );

  return (
    <Stack className="app-page" gap="md">
      <Group justify="space-between">
        <div>
          <Text fw={600}>最近播放</Text>
          <Text size="xs" c="dimmed">
            保留最近 100 条播放记录；点击任意条目可直接重播。
          </Text>
        </div>
        <Tooltip label="清空全部播放历史">
          <ActionIcon
            variant="light"
            color="red"
            size="lg"
            disabled={count === 0}
            onClick={() => setClearOpen(true)}
            aria-label="清空历史"
          >
            <IconTrash size={17} />
          </ActionIcon>
        </Tooltip>
      </Group>

      {history.isLoading && (
        <Center py="xl">
          <Loader size="sm" />
        </Center>
      )}
      {history.isError && (
        <Text size="sm" c="red">
          历史记录加载失败：{(history.error as Error).message}
        </Text>
      )}
      {!history.isLoading && !history.isError && count === 0 && (
        <EmptyState
          icon={<IconHistory size={26} />}
          title="还没有播放记录"
          description="从搜索、歌单或 Agent 里播放一首歌后，这里会按时间倒序显示最近 100 条。"
        />
      )}

      {entries.length > 0 && (
        <VirtualTrackList
          items={entries}
          getKey={getEntryKey}
          estimateSize={estimateEntry}
          overscan={8}
          renderItem={(entry) =>
            entry.kind === 'day' ? (
              <Group gap="xs" px={4} py={6}>
                <Text size="sm" fw={600}>
                  {entry.label}
                </Text>
                <Text size="xs" c="dimmed">
                  {entry.count} 条
                </Text>
              </Group>
            ) : (
              <HistoryTrackRow row={entry.row} playedAt={entry.playedAt} />
            )
          }
        />
      )}

      <Modal opened={clearOpen} onClose={() => setClearOpen(false)} title="清空播放历史？" size="sm">
        <Stack gap="md">
          <Text size="sm">这会删除全部播放历史（包括口味画像使用的历史数据），无法恢复。</Text>
          <Group justify="flex-end">
            <Button variant="default" onClick={() => setClearOpen(false)}>
              取消
            </Button>
            <Button color="red" loading={clear.isPending} onClick={() => clear.mutate()}>
              清空
            </Button>
          </Group>
        </Stack>
      </Modal>
    </Stack>
  );
}
