import { ActionIcon, Button, Checkbox, Group, Paper, Stack, Text, Title } from '@mantine/core';
import {
  IconArrowDown,
  IconArrowUp,
  IconDownload,
  IconListNumbers,
  IconPlayerPlay,
  IconPlaylistAdd,
  IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { BatchAddToPlaylistModal } from '../components/BatchAddToPlaylistModal';
import { useConfirm } from '../components/ConfirmProvider';
import { TrackListItem } from '../components/TrackListItem';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { notifyError, notifyInfo } from '../lib/notify';
import { useScrollRestoration } from '../lib/useScrollRestoration';

function trackKey(track: Pick<MusicItem, 'platform' | 'id'>): string {
  return `${track.platform}:${track.id}`;
}

const PlaylistTrackRow = memo(function PlaylistTrackRow({
  track,
  index,
  selected,
  selectedCount,
  isFirst,
  isLast,
  onPlay,
  onSelectedChange,
  onMove,
  onRemove,
  onBatchPlay,
  onBatchDownload,
  onBatchAddToPlaylist,
  onBatchAddToQueue,
  onBatchRemove,
}: {
  track: MusicItem;
  index: number;
  selected: boolean;
  selectedCount: number;
  isFirst: boolean;
  isLast: boolean;
  onPlay: (index: number) => void;
  onSelectedChange: (key: string, checked: boolean) => void;
  onMove: (index: number, dir: -1 | 1) => void;
  onRemove: (track: MusicItem) => void;
  onBatchPlay: () => void;
  onBatchDownload: () => void;
  onBatchAddToPlaylist: () => void;
  onBatchAddToQueue: () => void;
  onBatchRemove: () => void;
}) {
  return (
    <TrackListItem
      item={track}
      selected={selected}
      selectedCount={selectedCount}
      onSelectedChange={(checked) => onSelectedChange(trackKey(track), checked)}
      onPlay={() => onPlay(index)}
      onBatchPlay={onBatchPlay}
      onBatchDownload={onBatchDownload}
      onBatchAddToPlaylist={onBatchAddToPlaylist}
      onBatchAddToQueue={onBatchAddToQueue}
      onDelete={() => onRemove(track)}
      deleteLabel="从歌单移除…"
      onBatchDelete={onBatchRemove}
      batchDeleteLabel={`从歌单移除选中的 ${selectedCount} 首…`}
      trailing={
        <>
          <ActionIcon
            variant="subtle"
            radius="xl"
            disabled={isFirst}
            onClick={() => onMove(index, -1)}
            aria-label="上移"
          >
            <IconArrowUp size={14} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            radius="xl"
            disabled={isLast}
            onClick={() => onMove(index, 1)}
            aria-label="下移"
          >
            <IconArrowDown size={14} />
          </ActionIcon>
          <ActionIcon
            variant="subtle"
            radius="xl"
            color="red"
            onClick={() => onRemove(track)}
            aria-label="从歌单移除"
          >
            <IconTrash size={14} />
          </ActionIcon>
        </>
      }
    />
  );
});

export function PlaylistDetailPage() {
  const { id } = useParams<{ id: string }>();
  const location = useLocation();
  const navigate = useNavigate();
  const playlistId = Number(id);
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchPlaylistOpen, setBatchPlaylistOpen] = useState(false);
  const { data, isLoading, error } = useQuery({
    queryKey: ['playlist', playlistId],
    queryFn: () => api.playlist(playlistId),
    enabled: Number.isFinite(playlistId),
  });
  useScrollRestoration(location.pathname, !isLoading);
  const tracks = useMemo(() => data?.tracks ?? [], [data]);

  useEffect(() => {
    if (!data) return;
    const live = new Set(tracks.map(trackKey));
    setSelected((previous) => {
      const next = new Set([...previous].filter((key) => live.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [data, tracks]);

  const selectedItems = useMemo(
    () => tracks.filter((track) => selected.has(trackKey(track))),
    [tracks, selected],
  );
  const selectedItemsRef = useRef<MusicItem[]>([]);
  selectedItemsRef.current = selectedItems;
  const allSelected = tracks.length > 0 && selected.size >= tracks.length;

  const invalidate = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ['playlist', playlistId] }),
    [playlistId, queryClient],
  );

  const moveMutation = useMutation({
    mutationFn: async ({ index, dir }: { index: number; dir: -1 | 1 }) => {
      const target = index + dir;
      if (target < 0 || target >= tracks.length) return;
      const keys = tracks.map((track) => trackKey(track));
      const [moved] = keys.splice(index, 1);
      keys.splice(target, 0, moved!);
      await api.reorderPlaylist(playlistId, keys);
    },
    onSuccess: invalidate,
  });

  const removeMutation = useMutation({
    mutationFn: (track: MusicItem) =>
      api.removeFromPlaylist(playlistId, track.platform, track.id),
    onSuccess: invalidate,
    onError: (err) => notifyError('从歌单移除失败', err),
  });

  const batchRemoveMutation = useMutation({
    mutationFn: (items: MusicItem[]) =>
      api.removePlaylistItems(
        playlistId,
        items.map((item) => ({ platform: item.platform, id: item.id })),
      ),
    onSuccess: async (result) => {
      notifyInfo('从歌单移除', `已移除 ${result.removed} 首`);
      setSelected(new Set());
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['playlist', playlistId] }),
        queryClient.invalidateQueries({ queryKey: ['playlists'] }),
      ]);
    },
    onError: (err) => notifyError('从歌单移除失败', err),
  });

  const playMutation = useMutation({
    mutationFn: ({ items, startIndex }: { items: MusicItem[]; startIndex: number }) =>
      api.playCollection(items, startIndex),
    onError: (err) => notifyError('播放失败', err),
  });

  const downloadMutation = useMutation({
    mutationFn: (items: MusicItem[]) => api.downloadBatch(items),
    onSuccess: (result) => {
      const summary = `新增 ${result.added} 首 · 复用 ${result.reused} 首 · 失败 ${result.failed} 首`;
      if (result.failed > 0) notifyError('批量下载', new Error(summary));
      else notifyInfo('批量下载', summary);
    },
    onError: (err) => notifyError('批量下载失败', err),
  });

  const deleteMutation = useMutation({
    mutationFn: () => api.deletePlaylist(playlistId),
    onSuccess: async () => {
      notifyInfo('歌单', `已删除「${data?.name ?? '歌单'}」`);
      await queryClient.invalidateQueries({ queryKey: ['playlists'] });
      navigate('/playlists');
    },
    onError: (err) => notifyError('删除歌单失败', err),
  });

  const move = moveMutation.mutate;
  const remove = removeMutation.mutate;
  const playAt = useCallback(
    (startIndex: number) => playMutation.mutate({ items: tracks, startIndex }),
    [playMutation.mutate, tracks],
  );
  const onMove = useCallback((index: number, dir: -1 | 1) => move({ index, dir }), [move]);
  const onRemove = useCallback(
    (track: MusicItem) => {
      void confirm({
        title: '从歌单移除',
        message: `确定把「${track.title}」从当前歌单移除？歌曲本身不会从音乐库删除。`,
        confirmLabel: '移除',
        danger: true,
      }).then((ok) => {
        if (ok) remove(track);
      });
    },
    [confirm, remove],
  );

  const runDownload = useCallback(
    (items: MusicItem[]) => {
      const downloadable = items.filter(
        (item) => item.platform !== 'local' && item.playable !== false,
      );
      if (downloadable.length === 0) {
        notifyInfo('批量下载', '没有可下载的曲目');
        return;
      }
      downloadMutation.mutate(downloadable);
    },
    [downloadMutation.mutate],
  );
  const downloadSelected = useCallback(
    () => runDownload(selectedItemsRef.current),
    [runDownload],
  );
  const downloadAll = useCallback(() => runDownload(tracks), [runDownload, tracks]);
  const playSelected = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    playMutation.mutate({ items, startIndex: 0 });
  }, [playMutation.mutate]);
  const removeSelected = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void confirm({
      title: '从歌单移除',
      message: `确定把选中的 ${items.length} 首从当前歌单移除？歌曲本身不会从音乐库删除。`,
      confirmLabel: '移除',
      danger: true,
    }).then((ok) => {
      if (ok) batchRemoveMutation.mutate(items);
    });
  }, [batchRemoveMutation.mutate, confirm]);
  const addSelectedToQueue = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void api
      .queueAdd(items)
      .then(() => notifyInfo('批量入队', `${items.length} 首已加入队列`))
      .catch((err) => notifyError('加入队列失败', err));
  }, []);
  const openBatchPlaylist = useCallback(() => setBatchPlaylistOpen(true), []);
  const deletePlaylist = useCallback(() => {
    void confirm({
      title: '删除歌单',
      message: `确定删除歌单「${data?.name ?? ''}」？歌单内的曲目不会被删除。`,
      confirmLabel: '删除',
      danger: true,
    }).then((ok) => {
      if (ok) deleteMutation.mutate();
    });
  }, [confirm, data?.name, deleteMutation.mutate]);
  const toggleSelected = useCallback((key: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(tracks.map(trackKey)) : new Set());
  };
  const getTrackKey = useCallback((track: MusicItem) => trackKey(track), []);
  const estimateRow = useCallback(() => 54, []);

  if (isLoading) return <Text>加载中…</Text>;
  if (error || !data) return <Text c="red">歌单不存在或加载失败</Text>;

  return (
    <Stack className="app-page app-page-narrow">
      <Group justify="space-between" align="center" wrap="wrap">
        <Group gap="sm" align="center" wrap="wrap">
          <Title order={3}>{data.name}</Title>
          <Text size="sm" c="dimmed">
            {tracks.length} 首
          </Text>
          <Checkbox
            size="sm"
            label="全选"
            checked={allSelected}
            indeterminate={selected.size > 0 && !allSelected}
            onChange={(event) => toggleAll(event.currentTarget.checked)}
            disabled={tracks.length === 0}
          />
        </Group>
        <Group gap="xs" wrap="wrap">
          <Button
            size="xs"
            variant="light"
            leftSection={<IconPlayerPlay size={14} />}
            disabled={tracks.length === 0}
            loading={playMutation.isPending}
            onClick={() => playAt(0)}
          >
            全部播放
          </Button>
          <Button
            size="xs"
            variant="light"
            leftSection={<IconDownload size={14} />}
            disabled={tracks.length === 0}
            loading={downloadMutation.isPending}
            onClick={downloadAll}
          >
            批量下载
          </Button>
          <Button
            size="xs"
            variant="light"
            color="red"
            leftSection={<IconTrash size={14} />}
            loading={deleteMutation.isPending}
            onClick={deletePlaylist}
          >
            删除歌单
          </Button>
        </Group>
      </Group>

      {selected.size > 0 && (
        <Paper className="glass-panel" p="xs">
          <Group gap="xs" wrap="wrap" align="center">
            <Text size="sm" fw={600}>
              已选 {selected.size} 首
            </Text>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlayerPlay size={13} />}
              loading={playMutation.isPending}
              onClick={playSelected}
            >
              播放所选
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconListNumbers size={13} />}
              onClick={addSelectedToQueue}
            >
              加入队列
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlaylistAdd size={13} />}
              onClick={openBatchPlaylist}
            >
              加入歌单
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconDownload size={13} />}
              loading={downloadMutation.isPending}
              onClick={downloadSelected}
            >
              批量下载
            </Button>
            <Button
              size="xs"
              variant="light"
              color="red"
              leftSection={<IconTrash size={13} />}
              loading={batchRemoveMutation.isPending}
              onClick={removeSelected}
            >
              从歌单移除
            </Button>
            <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())}>
              清空选择
            </Button>
          </Group>
        </Paper>
      )}

      <Paper className="glass-panel list-panel" p="sm">
        {tracks.length > 0 ? (
          <VirtualTrackList
            items={tracks}
            getKey={getTrackKey}
            estimateSize={estimateRow}
            renderItem={(track, index) => (
              <PlaylistTrackRow
                track={track}
                index={index}
                selected={selected.has(trackKey(track))}
                selectedCount={selected.size}
                isFirst={index === 0}
                isLast={index === tracks.length - 1}
                onPlay={playAt}
                onSelectedChange={toggleSelected}
                onMove={onMove}
                onRemove={onRemove}
                onBatchPlay={playSelected}
                onBatchDownload={downloadSelected}
                onBatchAddToPlaylist={openBatchPlaylist}
                onBatchAddToQueue={addSelectedToQueue}
                onBatchRemove={removeSelected}
              />
            )}
          />
        ) : (
          <Text c="dimmed" size="sm">
            空歌单：在搜索结果里用「加入歌单」添加曲目。
          </Text>
        )}
      </Paper>

      <BatchAddToPlaylistModal
        items={batchPlaylistOpen ? selectedItems : null}
        onClose={() => setBatchPlaylistOpen(false)}
      />
    </Stack>
  );
}
