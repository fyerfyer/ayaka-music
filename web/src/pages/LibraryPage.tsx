import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Group,
  Loader,
  Modal,
  Paper,
  Progress,
  SegmentedControl,
  Stack,
  Tabs,
  Text,
  TextInput,
} from '@mantine/core';
import {
  IconAlertTriangle,
  IconDeviceFloppy,
  IconListNumbers,
  IconMusic,
  IconPlayerPlay,
  IconPlaylistAdd,
  IconRefresh,
  IconSearch,
  IconTrash,
  IconUsers,
  IconWand,
} from '@tabler/icons-react';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useDebouncedValue } from '@mantine/hooks';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import type { DownloadTask, LocalScanState, LocalTrackView, MusicItem } from '../api/types';
import { BatchAddToPlaylistModal } from '../components/BatchAddToPlaylistModal';
import { DownloadTasksPanel } from '../components/library/DownloadTasksPanel';
import { DownloadedTrackRow } from '../components/library/DownloadedTrackRow';
import { LocalTrackRow } from '../components/library/LocalTrackRow';
import { ArtistPanel } from '../components/library/ArtistPanel';
import { EmptyState } from '../components/EmptyState';
import { PaginationBar } from '../components/PaginationBar';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { notifyError, notifyInfo } from '../lib/notify';
import { onLocalScanEvent, onLyricsBatchEvent, type LyricsBatchEvent } from '../store/player';

type LibraryTab = 'local' | 'artists' | 'downloads' | 'tasks';

const LOCAL_PAGE_SIZE = 200;

function tabOf(value: string | null): LibraryTab {
  return value === 'downloads' || value === 'tasks' || value === 'artists' ? value : 'local';
}

function scanPercent(scan: LocalScanState | null): number {
  if (!scan || scan.total === 0) return scan?.status === 'done' ? 100 : 0;
  return Math.min(100, Math.round((scan.processed / scan.total) * 100));
}

function LocalPanel() {
  const queryClient = useQueryClient();
  const [q, setQ] = useState('');
  const [sort, setSort] = useState<'recent' | 'title' | 'artist'>('recent');
  const [page, setPage] = useState(1);
  const [scan, setScan] = useState<LocalScanState | null>(null);
  const [removing, setRemoving] = useState<LocalTrackView | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchPlaylistOpen, setBatchPlaylistOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const [batchDeleteFile, setBatchDeleteFile] = useState(false);
  const [debouncedQ] = useDebouncedValue(q, 250);

  const roots = useQuery({ queryKey: ['localRoots'], queryFn: api.localRoots });
  const stats = useQuery({ queryKey: ['localStats'], queryFn: api.localStats });
  const tracks = useQuery({
    queryKey: ['localTracks', debouncedQ, sort, page],
    queryFn: () =>
      api.localTracks({
        q: debouncedQ || undefined,
        sort,
        limit: LOCAL_PAGE_SIZE,
        offset: (page - 1) * LOCAL_PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    void api.localScanStatus().then(({ scan: state }) => setScan(state ?? null)).catch(() => undefined);
    return onLocalScanEvent((event) => {
      setScan(event);
      if (event.status === 'done' || event.status === 'error' || event.status === 'canceled') {
        void queryClient.invalidateQueries({ queryKey: ['localTracks'] });
        void queryClient.invalidateQueries({ queryKey: ['libraryArtists'] });
        void queryClient.invalidateQueries({ queryKey: ['localStats'] });
        void queryClient.invalidateQueries({ queryKey: ['localRoots'] });
      }
    });
  }, [queryClient]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQ, sort]);

  const totalPages = Math.max(1, Math.ceil((tracks.data?.total ?? 0) / LOCAL_PAGE_SIZE));
  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [page]);

  const scanning = scan?.status === 'walking' || scan?.status === 'parsing';
  const startScan = () => {
    void api
      .localScan()
      .then(() => notifyInfo('本地扫描', '已开始扫描配置的音乐目录'))
      .catch((err) => notifyError('扫描失败', err));
  };
  const matchOne = useCallback((item: MusicItem) => {
    void api
      .startLyricsBatch({ scope: 'local', ids: [`${item.platform}:${item.id}`], onlyMissing: true })
      .then(() => notifyInfo('歌词匹配', `已开始匹配：${item.title}`))
      .catch((err) => notifyError('匹配失败', err));
  }, []);
  const revealOne = useCallback((id: string) => {
    void api.revealLocalTrack(id).catch((err) => notifyError('打开目录失败', err));
  }, []);
  const openRemove = useCallback((view: LocalTrackView) => {
    setConfirmDelete(false);
    setRemoving(view);
  }, []);
  const openBatchRemove = useCallback(() => {
    setBatchDeleteFile(false);
    setBatchDeleteOpen(true);
  }, []);
  const remove = async (deleteFile: boolean) => {
    if (!removing) return;
    try {
      await api.removeLocalTrack(removing.item.id, deleteFile);
      notifyInfo('本地音乐', deleteFile ? '文件已删除' : '已从曲库移除');
      setRemoving(null);
      setConfirmDelete(false);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['localTracks'] }),
        queryClient.invalidateQueries({ queryKey: ['libraryArtists'] }),
        queryClient.invalidateQueries({ queryKey: ['localStats'] }),
      ]);
    } catch (err) {
      notifyError('删除失败', err);
    }
  };

  const items = tracks.data?.items ?? [];
  useEffect(() => {
    const live = new Set(items.map((view) => view.item.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [tracks.data]);
  const selectedViews = useMemo(
    () => items.filter((view) => selected.has(view.item.id)),
    [items, selected],
  );
  const selectedItems = useMemo(() => selectedViews.map((view) => view.item), [selectedViews]);
  const selectedItemsRef = useRef<MusicItem[]>([]);
  selectedItemsRef.current = selectedItems;
  const playAllMutation = useMutation({
    mutationFn: () => api.playLibrary('local'),
    onSuccess: () => notifyInfo('开始播放', '本地音乐库全部曲目'),
    onError: (err) => notifyError('播放失败', err),
  });
  const playSelected = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void api
      .playCollection(items, 0)
      .then(() => notifyInfo('开始播放', `已选 ${items.length} 首`))
      .catch((err) => notifyError('播放失败', err));
  }, []);
  const openBatchPlaylist = useCallback(() => setBatchPlaylistOpen(true), []);
  const addSelectedToQueue = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void api
      .queueAdd(items)
      .then(() => notifyInfo('批量入队', `${items.length} 首已加入队列`))
      .catch((err) => notifyError('加入队列失败', err));
  }, []);
  const allSelected = items.length > 0 && selected.size >= items.length;
  const toggle = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(items.map((view) => view.item.id)) : new Set());
  };
  const getLocalKey = useCallback((view: LocalTrackView) => view.item.id, []);
  const estimateLocalRow = useCallback(() => 54, []);
  const removeBatch = async (deleteFile: boolean) => {
    if (selectedViews.length === 0) return;
    const results: PromiseSettledResult<unknown>[] = [];
    for (let index = 0; index < selectedViews.length; index += 4) {
      results.push(
        ...(await Promise.allSettled(
          selectedViews
            .slice(index, index + 4)
            .map((view) => api.removeLocalTrack(view.item.id, deleteFile)),
        )),
      );
    }
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) notifyError('批量删除', `${selectedViews.length - failed} 成功 / ${failed} 失败`);
    else notifyInfo('批量删除', deleteFile ? `已删除 ${selectedViews.length} 个文件` : `已移除 ${selectedViews.length} 条索引`);
    setBatchDeleteOpen(false);
    setBatchDeleteFile(false);
    setSelected(new Set());
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['localTracks'] }),
      queryClient.invalidateQueries({ queryKey: ['libraryArtists'] }),
      queryClient.invalidateQueries({ queryKey: ['localStats'] }),
    ]);
  };
  return (
    <Stack gap="md">
      <Group justify="space-between" wrap="wrap">
        <Group gap="lg">
          <Group gap={6}>
            <IconMusic size={16} />
            <Text size="sm" fw={600}>
              {stats.data?.tracks ?? 0} 首
            </Text>
          </Group>
          <Text size="xs" c="dimmed">
            {stats.data?.albums ?? 0} 专辑 · {stats.data?.artists ?? 0} 歌手
            {stats.data?.missing ? ` · ${stats.data.missing} 个缺失` : ''}
          </Text>
          {tracks.isFetching && !tracks.isLoading && <Loader size={12} />}
        </Group>
        <Group gap="xs">
          <Button
            size="xs"
            variant="light"
            leftSection={<IconPlayerPlay size={13} />}
            loading={playAllMutation.isPending}
            disabled={(stats.data?.tracks ?? 0) === 0}
            onClick={() => playAllMutation.mutate()}
          >
            播放全部
          </Button>
          {scanning ? (
            <Button size="xs" variant="light" color="red" onClick={() => void api.cancelLocalScan()}>
              停止扫描
            </Button>
          ) : (
            <Button size="xs" leftSection={<IconRefresh size={13} />} onClick={startScan}>
              扫描目录
            </Button>
          )}
        </Group>
      </Group>

      {roots.data?.roots.length === 0 && (
        <Alert color="yellow" icon={<IconAlertTriangle size={16} />}>
          还没有配置本地音乐目录。请到「设置 → 本地音乐」添加目录，例如 ~/Music。
        </Alert>
      )}

      {scan && (scanning || scan.status === 'error' || scan.status === 'canceled') && (
        <Paper className="glass-panel" p="sm">
          <Group justify="space-between" mb={4}>
            <Text size="xs">
              {scan.status === 'walking'
                ? '正在遍历目录…'
                : scan.status === 'parsing'
                  ? `正在解析 ${scan.processed}/${scan.total}`
                  : scan.status === 'canceled'
                    ? '扫描已取消'
                    : '扫描失败'}
            </Text>
            <Text size="xs" c="dimmed">
              新增 {scan.added} · 更新 {scan.updated} · 跳过 {scan.skipped} · 缺失 {scan.missing}
            </Text>
          </Group>
          <Progress value={scanPercent(scan)} size="sm" animated={scanning} />
          {scan.errors.length > 0 && (
            <Text size="xs" c="red" mt={4} lineClamp={2}>
              {scan.errors[0]}
            </Text>
          )}
        </Paper>
      )}

      <Group gap="sm" wrap="wrap">
        <TextInput
          size="sm"
          leftSection={<IconSearch size={14} />}
          placeholder="搜索本地标题 / 艺术家 / 专辑"
          value={q}
          onChange={(event) => setQ(event.currentTarget.value)}
          style={{ flex: 1, minWidth: 220 }}
        />
        <SegmentedControl
          size="xs"
          value={sort}
          onChange={(value) => setSort(value as typeof sort)}
          data={[
            { value: 'recent', label: '最近添加' },
            { value: 'title', label: '标题' },
            { value: 'artist', label: '艺术家' },
          ]}
        />
        <Checkbox
          size="sm"
          label="全选本页"
          checked={allSelected}
          indeterminate={selected.size > 0 && !allSelected}
          onChange={(event) => toggleAll(event.currentTarget.checked)}
        />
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
              onClick={playSelected}
            >
              播放所选
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlaylistAdd size={13} />}
              onClick={() => setBatchPlaylistOpen(true)}
            >
              加入歌单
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
              color="red"
              leftSection={<IconTrash size={13} />}
              onClick={() => {
                setBatchDeleteFile(false);
                setBatchDeleteOpen(true);
              }}
            >
              删除
            </Button>
            <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())}>
              清空选择
            </Button>
          </Group>
        </Paper>
      )}

      {tracks.isLoading ? (
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      ) : items.length === 0 ? (
        <EmptyState
          icon={<IconMusic size={22} />}
          title={q ? '没有匹配的本地曲目' : '本地音乐库还是空的'}
          description={q ? '换个关键词试试。' : '在设置里添加音乐目录，然后点「扫描目录」。'}
        />
      ) : (
        <Paper className="glass-panel list-panel" p="xs">
          <VirtualTrackList
            items={items}
            getKey={getLocalKey}
            estimateSize={estimateLocalRow}
            renderItem={(view) => (
              <LocalTrackRow
                view={view}
                selected={selected.has(view.item.id)}
                onSelectedChange={toggle}
                selectedCount={selected.size}
                onBatchPlay={playSelected}
                onBatchAddToPlaylist={openBatchPlaylist}
                onBatchAddToQueue={addSelectedToQueue}
                onReveal={revealOne}
                onMatch={matchOne}
                onRemove={openRemove}
                onBatchRemove={openBatchRemove}
              />
            )}
          />
          <PaginationBar
            page={page}
            totalPages={totalPages}
            totalItems={tracks.data?.total}
            disabled={tracks.isFetching}
            onChange={setPage}
          />
        </Paper>
      )}

      <Modal
        opened={removing !== null}
        onClose={() => {
          setRemoving(null);
          setConfirmDelete(false);
        }}
        title="移除本地曲目"
        size="sm"
      >
        <Stack>
          <Text size="sm">确定处理「{removing?.item.title}」？</Text>
          <Text size="xs" c="dimmed">
            从曲库移除只删除索引，保留磁盘文件；删除文件会同时删掉同名 .lrc / .translation.lrc，操作不可恢复。
          </Text>
          {!confirmDelete ? (
            <Group justify="flex-end">
              <Button variant="default" size="sm" onClick={() => setRemoving(null)}>
                取消
              </Button>
              <Button size="sm" variant="light" onClick={() => void remove(false)}>
                仅移除索引
              </Button>
              <Button size="sm" color="red" onClick={() => setConfirmDelete(true)}>
                删除磁盘文件
              </Button>
            </Group>
          ) : (
            <Alert color="red" icon={<IconAlertTriangle size={16} />}>
              再次确认：将永久删除
              <Text size="xs" ff="monospace" mt={4} style={{ wordBreak: 'break-all' }}>
                {removing?.path}
              </Text>
              <Group justify="flex-end" mt="sm">
                <Button size="xs" variant="default" onClick={() => setConfirmDelete(false)}>
                  返回
                </Button>
                <Button size="xs" color="red" onClick={() => void remove(true)}>
                  确认删除
                </Button>
              </Group>
            </Alert>
          )}
        </Stack>
      </Modal>

      <BatchAddToPlaylistModal
        items={batchPlaylistOpen ? selectedItems : null}
        onClose={() => setBatchPlaylistOpen(false)}
      />

      <Modal
        opened={batchDeleteOpen}
        onClose={() => {
          setBatchDeleteOpen(false);
          setBatchDeleteFile(false);
        }}
        title={`删除 ${selected.size} 首本地曲目`}
        size="sm"
      >
        {!batchDeleteFile ? (
          <Stack>
            <Text size="sm">
              选择「仅移除索引」会保留磁盘文件；「删除磁盘文件」会同时删除音频和同名 .lrc，操作不可恢复。
            </Text>
            <Group justify="flex-end">
              <Button variant="default" size="sm" onClick={() => setBatchDeleteOpen(false)}>
                取消
              </Button>
              <Button size="sm" variant="light" onClick={() => void removeBatch(false)}>
                仅移除索引
              </Button>
              <Button size="sm" color="red" onClick={() => setBatchDeleteFile(true)}>
                删除磁盘文件
              </Button>
            </Group>
          </Stack>
        ) : (
          <Alert color="red" icon={<IconAlertTriangle size={16} />}>
            将永久删除已选 {selected.size} 个文件及同名歌词，确认继续？
            <Group justify="flex-end" mt="sm">
              <Button size="xs" variant="default" onClick={() => setBatchDeleteFile(false)}>
                返回
              </Button>
              <Button size="xs" color="red" onClick={() => void removeBatch(true)}>
                确认删除
              </Button>
            </Group>
          </Alert>
        )}
      </Modal>
    </Stack>
  );
}

function DownloadedPanel() {
  const queryClient = useQueryClient();
  const [removing, setRemoving] = useState<DownloadTask | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchPlaylistOpen, setBatchPlaylistOpen] = useState(false);
  const [batchDeleteOpen, setBatchDeleteOpen] = useState(false);
  const downloads = useQuery({ queryKey: ['downloads'], queryFn: api.downloads });
  const done = useMemo(() => {
    // 同一曲目可能有多条 done 行（历史重复下载）；以曲目主键去重，优先保留文件存在的记录。
    const byTrack = new Map<string, DownloadTask>();
    for (const task of downloads.data?.tasks ?? []) {
      if (task.status !== 'done') continue;
      const key = `${task.platform}:${task.track_id}`;
      const existing = byTrack.get(key);
      if (!existing || (existing.fileExists === false && task.fileExists !== false)) {
        byTrack.set(key, task);
      }
    }
    return [...byTrack.values()];
  }, [downloads.data]);
  const getDownloadKey = useCallback((task: DownloadTask) => task.id, []);
  const estimateDownloadRow = useCallback(() => 54, []);

  useEffect(() => {
    const live = new Set(done.map((task) => task.id));
    setSelected((prev) => {
      const next = new Set([...prev].filter((id) => live.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [downloads.data]);
  const selectedTasks = done.filter((task) => selected.has(task.id));
  const selectedItems = selectedTasks
    .map((task) => task.track)
    .filter((item): item is MusicItem => Boolean(item));
  const selectedItemsRef = useRef<MusicItem[]>([]);
  selectedItemsRef.current = selectedItems;
  const playAllMutation = useMutation({
    mutationFn: () => api.playLibrary('downloads'),
    onSuccess: () => notifyInfo('开始播放', '全部已下载曲目'),
    onError: (err) => notifyError('播放失败', err),
  });
  const playSelected = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void api
      .playCollection(items, 0)
      .then(() => notifyInfo('开始播放', `已选 ${items.length} 首`))
      .catch((err) => notifyError('播放失败', err));
  }, []);
  const openBatchPlaylist = useCallback(() => setBatchPlaylistOpen(true), []);
  const addSelectedToQueue = useCallback(() => {
    const items = selectedItemsRef.current;
    if (items.length === 0) return;
    void api
      .queueAdd(items)
      .then(() => notifyInfo('批量入队', `${items.length} 首已加入队列`))
      .catch((err) => notifyError('加入队列失败', err));
  }, []);
  const allSelected = done.length > 0 && selected.size >= done.length;
  const toggle = useCallback((id: string, checked: boolean) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }, []);
  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(done.map((task) => task.id)) : new Set());
  };
  const removeBatch = async () => {
    const tasks = selectedTasks;
    if (tasks.length === 0) return;
    const results: PromiseSettledResult<unknown>[] = [];
    for (let index = 0; index < tasks.length; index += 4) {
      results.push(
        ...(await Promise.allSettled(
          tasks.slice(index, index + 4).map((task) => api.deleteDownloadFile(task.id)),
        )),
      );
    }
    const failed = results.filter((result) => result.status === 'rejected').length;
    if (failed > 0) notifyError('批量删除', `${tasks.length - failed} 成功 / ${failed} 失败`);
    else notifyInfo('批量删除', `已删除 ${tasks.length} 个下载文件`);
    setBatchDeleteOpen(false);
    setSelected(new Set());
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ['downloads'] }),
      queryClient.invalidateQueries({ queryKey: ['libraryArtists'] }),
      queryClient.invalidateQueries({ queryKey: ['libraryArtistTracks'] }),
    ]);
  };

  const matchOne = useCallback((task: DownloadTask) => {
    if (!task.track) return;
    const title = task.track.title;
    void api
      .startLyricsBatch({
        scope: 'downloads',
        ids: [`${task.track.platform}:${task.track.id}`],
        onlyMissing: true,
      })
      .then(() => notifyInfo('歌词匹配', `已开始匹配：${title}`))
      .catch((err) => notifyError('匹配失败', err));
  }, []);
  const revealOne = useCallback((id: string) => {
    void api.revealDownload(id).catch((err) => notifyError('打开目录失败', err));
  }, []);
  const openRemove = useCallback((task: DownloadTask) => setRemoving(task), []);
  const openBatchDelete = useCallback(() => setBatchDeleteOpen(true), []);
  const remove = async () => {
    if (!removing) return;
    try {
      await api.deleteDownloadFile(removing.id);
      notifyInfo('已下载', '文件与下载记录已删除');
      setRemoving(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['downloads'] }),
        queryClient.invalidateQueries({ queryKey: ['libraryArtists'] }),
        queryClient.invalidateQueries({ queryKey: ['libraryArtistTracks'] }),
      ]);
    } catch (err) {
      notifyError('删除失败', err);
    }
  };

  if (downloads.isLoading) {
    return (
      <Group justify="center" py="xl">
        <Loader size="sm" />
      </Group>
    );
  }
  if (done.length === 0) {
    return (
      <EmptyState
        icon={<IconDeviceFloppy size={22} />}
        title="还没有已下载曲目"
        description="在搜索结果、歌单或 Agent 卡片里点「下载」，完成后会出现在这里。"
      />
    );
  }
  return (
    <>
      <Group gap="sm" wrap="wrap" align="center">
        <Button
          size="xs"
          variant="light"
          leftSection={<IconPlayerPlay size={13} />}
          loading={playAllMutation.isPending}
          onClick={() => playAllMutation.mutate()}
        >
          播放全部
        </Button>
        <Checkbox
          size="sm"
          label="全选"
          checked={allSelected}
          indeterminate={selected.size > 0 && !allSelected}
          onChange={(event) => toggleAll(event.currentTarget.checked)}
        />
        {selected.size > 0 && (
          <>
            <Text size="sm" fw={600}>
              已选 {selected.size} 首
            </Text>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlayerPlay size={13} />}
              onClick={playSelected}
            >
              播放所选
            </Button>
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlaylistAdd size={13} />}
              onClick={() => setBatchPlaylistOpen(true)}
            >
              加入歌单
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
              color="red"
              leftSection={<IconTrash size={13} />}
              onClick={() => setBatchDeleteOpen(true)}
            >
              删除文件
            </Button>
            <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())}>
              清空选择
            </Button>
          </>
        )}
      </Group>
      <Paper className="glass-panel list-panel" p="xs">
        <VirtualTrackList
          items={done}
          getKey={getDownloadKey}
          estimateSize={estimateDownloadRow}
          renderItem={(task) => (
            <DownloadedTrackRow
              task={task}
              selected={selected.has(task.id)}
              onSelectedChange={toggle}
              selectedCount={selected.size}
              onBatchPlay={playSelected}
              onBatchAddToPlaylist={openBatchPlaylist}
              onBatchAddToQueue={addSelectedToQueue}
              onReveal={revealOne}
              onMatch={matchOne}
              onRemove={openRemove}
              onBatchRemove={openBatchDelete}
            />
          )}
        />
      </Paper>
      <Modal opened={removing !== null} onClose={() => setRemoving(null)} title="删除已下载文件" size="sm">
        <Stack>
          <Text size="sm">
            确定删除「{removing?.track?.title ?? removing?.track_id}」的磁盘文件？
          </Text>
          <Text size="xs" c="dimmed">
            会同时删除同名 .lrc / .translation.lrc；曲目历史记录保留。
          </Text>
          <Group justify="flex-end">
            <Button variant="default" size="sm" onClick={() => setRemoving(null)}>
              取消
            </Button>
            <Button size="sm" color="red" onClick={() => void remove()}>
              删除
            </Button>
          </Group>
        </Stack>
      </Modal>

      <BatchAddToPlaylistModal
        items={batchPlaylistOpen ? selectedItems : null}
        onClose={() => setBatchPlaylistOpen(false)}
      />

      <Modal
        opened={batchDeleteOpen}
        onClose={() => setBatchDeleteOpen(false)}
        title={`删除 ${selected.size} 个已下载文件`}
        size="sm"
      >
        <Stack>
          <Text size="sm">
            将永久删除已选 {selected.size} 个音频及同名 .lrc / .translation.lrc。曲目历史记录保留。
          </Text>
          <Group justify="flex-end">
            <Button variant="default" size="sm" onClick={() => setBatchDeleteOpen(false)}>
              取消
            </Button>
            <Button size="sm" color="red" onClick={() => void removeBatch()}>
              确认删除
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

function BatchLyricsBar({ scope }: { scope: 'local' | 'downloads' }) {
  const queryClient = useQueryClient();
  const [job, setJob] = useState<LyricsBatchEvent | null>(null);
  const [open, setOpen] = useState(false);
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    void api.latestLyricsBatch().then(({ job: latest }) => {
      if (latest) {
        setJob({
          jobId: latest.id,
          scope: latest.scope,
          status: latest.status,
          total: latest.total,
          done: latest.done,
          matched: latest.matched,
          skipped: latest.skipped,
          failed: latest.failed,
          ...(latest.current ? { current: latest.current } : {}),
          ...(latest.error ? { error: latest.error } : {}),
        });
      }
    }).catch(() => undefined);
    return onLyricsBatchEvent((event) => {
      setJob(event);
      if (event.status !== 'running') {
        void queryClient.invalidateQueries({ queryKey: ['localTracks'] });
        void queryClient.invalidateQueries({ queryKey: ['downloads'] });
        void queryClient.invalidateQueries({ queryKey: ['lyrics'] });
        notifyInfo(
          '批量歌词',
          event.status === 'canceled'
            ? '已停止'
            : `完成：${event.matched} 命中 / ${event.skipped} 跳过 / ${event.failed} 失败`,
        );
      }
    });
  }, [queryClient]);

  const running = job?.status === 'running';
  const start = () => {
    setStarting(true);
    void api
      .startLyricsBatch({ scope, onlyMissing: true, writeSidecar: true })
      .then((created) => {
        setJob({
          jobId: created.id,
          scope: created.scope,
          status: created.status,
          total: created.total,
          done: created.done,
          matched: created.matched,
          skipped: created.skipped,
          failed: created.failed,
        });
        setOpen(false);
        notifyInfo('批量歌词', `已开始处理 ${created.total} 首`);
      })
      .catch((err) => notifyError('批量歌词失败', err))
      .finally(() => setStarting(false));
  };

  const percent = job && job.total > 0 ? Math.round((job.done / job.total) * 100) : 0;
  return (
    <>
      <Group justify="space-between" wrap="wrap" gap="sm">
        <Text size="xs" c="dimmed">
          歌词会写到音频同目录同名 .lrc；已存在的同步歌词默认跳过。
        </Text>
        <Group gap="xs">
          {running && (
            <Button size="xs" variant="light" color="red" onClick={() => void api.cancelLyricsBatch(job.jobId)}>
              停止
            </Button>
          )}
          <Button
            size="xs"
            variant="light"
            leftSection={<IconWand size={13} />}
            disabled={running}
            onClick={() => setOpen(true)}
          >
            一键匹配歌词
          </Button>
        </Group>
      </Group>
      {job && (running || job.status !== 'done') && (
        <Paper className="glass-panel" p="sm">
          <Group justify="space-between" mb={4}>
            <Text size="xs">
              {job.status === 'running'
                ? `匹配中 ${job.done}/${job.total}${job.current ? ` · ${job.current}` : ''}`
                : job.status === 'canceled'
                  ? '已停止'
                  : job.status === 'failed'
                    ? '任务失败'
                    : '已完成'}
            </Text>
            <Text size="xs" c="dimmed">
              命中 {job.matched} · 跳过 {job.skipped} · 失败 {job.failed}
            </Text>
          </Group>
          <Progress value={percent} size="sm" animated={running} />
        </Paper>
      )}
      <Modal opened={open} onClose={() => setOpen(false)} title="匹配歌词" size="sm">
        <Stack>
          <Text size="sm">
            将扫描{scope === 'local' ? '本地音乐库' : '已下载曲目'}，为缺失歌词的曲目请求 LRCLIB / LrcApi，并写入同名 .lrc。
          </Text>
          <Text size="xs" c="dimmed">
            已有同步歌词会跳过；不自动翻译、不自动 Whisper 对齐。任务在后台执行，可关闭此窗口。
          </Text>
          <Group justify="flex-end">
            <Button variant="default" size="sm" onClick={() => setOpen(false)}>
              取消
            </Button>
            <Button size="sm" loading={starting} onClick={start}>
              开始匹配
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

export function LibraryPage() {
  const [params, setParams] = useSearchParams();
  const tab = tabOf(params.get('tab'));
  return (
    <Stack className="app-page app-page-narrow">
      <Tabs
        value={tab}
        keepMounted={false}
        onChange={(value) => {
          if (!value) return;
          const next = new URLSearchParams(params);
          if (value === 'local') next.delete('tab');
          else next.set('tab', value);
          setParams(next, { replace: true });
        }}
      >
        <Tabs.List>
          <Tabs.Tab value="local" leftSection={<IconMusic size={14} />}>
            本地音乐
          </Tabs.Tab>
          <Tabs.Tab value="artists" leftSection={<IconUsers size={14} />}>
            艺术家
          </Tabs.Tab>
          <Tabs.Tab value="downloads" leftSection={<IconDeviceFloppy size={14} />}>
            已下载
          </Tabs.Tab>
          <Tabs.Tab value="tasks" leftSection={<IconRefresh size={14} />}>
            下载任务
          </Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="local" pt="md" keepMounted={false}>
          <Stack gap="md">
            <BatchLyricsBar scope="local" />
            <LocalPanel />
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="artists" pt="md" keepMounted={false}>
          <ArtistPanel />
        </Tabs.Panel>
        <Tabs.Panel value="downloads" pt="md" keepMounted={false}>
          <Stack gap="md">
            <BatchLyricsBar scope="downloads" />
            <DownloadedPanel />
          </Stack>
        </Tabs.Panel>
        <Tabs.Panel value="tasks" pt="md" keepMounted={false}>
          <DownloadTasksPanel />
        </Tabs.Panel>
      </Tabs>
    </Stack>
  );
}
