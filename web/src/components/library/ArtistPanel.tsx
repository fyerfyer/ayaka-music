import {
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
  UnstyledButton,
} from '@mantine/core';
import {
  IconArrowLeft,
  IconListNumbers,
  IconPlayerPlay,
  IconPlaylistAdd,
  IconSearch,
  IconUsers,
} from '@tabler/icons-react';
import { useDebouncedValue } from '@mantine/hooks';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../../api';
import type { LibraryArtistSummary } from '../../api/types';
import { BatchAddToPlaylistModal } from '../BatchAddToPlaylistModal';
import { CoverImage } from '../CoverImage';
import { EmptyState } from '../EmptyState';
import { PaginationBar } from '../PaginationBar';
import { TrackListItem } from '../TrackListItem';
import { VirtualTrackList } from '../VirtualTrackList';
import { usePlayerStore } from '../../store/player';
import { formatTime } from '../../lib/format';
import { notifyError, notifyInfo } from '../../lib/notify';

function trackKey(item: MusicItem): string {
  return `${item.platform}:${item.id}`;
}

function totalDuration(items: MusicItem[]): number {
  return items.reduce((sum, item) => sum + (item.duration ?? 0), 0);
}

const ARTIST_PAGE_SIZE = 120;

const ArtistTrackRow = memo(function ArtistTrackRow({
  item,
  selected,
  selectedCount,
  onSelectedChange,
  onBatchPlay,
  onBatchAddToPlaylist,
  onBatchAddToQueue,
}: {
  item: MusicItem;
  selected: boolean;
  selectedCount: number;
  onSelectedChange: (key: string, checked: boolean) => void;
  onBatchPlay: () => void;
  onBatchAddToPlaylist: () => void;
  onBatchAddToQueue: () => void;
}) {
  return (
    <TrackListItem
      item={item}
      selected={selected}
      onSelectedChange={(checked) => onSelectedChange(trackKey(item), checked)}
      selectedCount={selectedCount}
      onBatchPlay={onBatchPlay}
      onBatchAddToPlaylist={onBatchAddToPlaylist}
      onBatchAddToQueue={onBatchAddToQueue}
    />
  );
});

/** 音乐库艺术家视图：本地音乐 + 已下载曲目，艺术家卡片 + 单艺术家曲目详情。 */
export function ArtistPanel() {
  const [q, setQ] = useState('');
  const [debouncedQ] = useDebouncedValue(q, 250);
  const [activeArtist, setActiveArtist] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [batchPlaylistOpen, setBatchPlaylistOpen] = useState(false);
  const [page, setPage] = useState(1);
  const queryClient = useQueryClient();
  const lastDownload = usePlayerStore((state) => state.lastDownload);

  const artistsQuery = useQuery({
    queryKey: ['libraryArtists', debouncedQ, page],
    queryFn: () =>
      api.libraryArtists({
        q: debouncedQ.trim() || undefined,
        limit: ARTIST_PAGE_SIZE,
        offset: (page - 1) * ARTIST_PAGE_SIZE,
      }),
    placeholderData: keepPreviousData,
  });
  const tracksQuery = useQuery({
    queryKey: ['libraryArtistTracks', activeArtist],
    queryFn: () => api.libraryArtistTracks(activeArtist!),
    enabled: Boolean(activeArtist),
  });

  useEffect(() => {
    if (lastDownload?.status !== 'done') return;
    void queryClient.invalidateQueries({ queryKey: ['libraryArtists'] });
    void queryClient.invalidateQueries({ queryKey: ['libraryArtistTracks'] });
  }, [lastDownload, queryClient]);

  const artists = useMemo(() => artistsQuery.data?.items ?? [], [artistsQuery.data]);
  const totalArtists = artistsQuery.data?.total ?? artists.length;
  const totalPages = Math.max(1, Math.ceil(totalArtists / ARTIST_PAGE_SIZE));
  const currentArtist = useMemo(
    () => artists.find((artist) => artist.artist === activeArtist) ?? null,
    [artists, activeArtist],
  );
  const items = tracksQuery.data?.items ?? [];
  const selectedItems = useMemo(
    () => items.filter((item) => selected.has(trackKey(item))),
    [items, selected],
  );
  const selectedItemsRef = useRef<MusicItem[]>([]);
  selectedItemsRef.current = selectedItems;
  const allSelected = items.length > 0 && selected.size >= items.length;

  useEffect(() => {
    const live = new Set(items.map(trackKey));
    setSelected((previous) => {
      const next = new Set([...previous].filter((key) => live.has(key)));
      return next.size === previous.size ? previous : next;
    });
  }, [tracksQuery.data]);

  useEffect(() => {
    setSelected(new Set());
  }, [activeArtist]);

  useEffect(() => {
    setPage(1);
  }, [debouncedQ]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  useEffect(() => {
    if (activeArtist) return;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [page, activeArtist]);

  const toggle = useCallback((key: string, checked: boolean) => {
    setSelected((previous) => {
      const next = new Set(previous);
      if (checked) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);

  const playItems = useCallback((list: MusicItem[], label: string) => {
    if (list.length === 0) return;
    void api
      .playCollection(list, 0)
      .then(() => notifyInfo('开始播放', `${label} · ${list.length} 首`))
      .catch((err) => notifyError('播放失败', err));
  }, []);

  const addItemsToQueue = useCallback((list: MusicItem[]) => {
    if (list.length === 0) return;
    void api
      .queueAdd(list)
      .then(() => notifyInfo('批量入队', `${list.length} 首已加入队列`))
      .catch((err) => notifyError('加入队列失败', err));
  }, []);

  const addSelectedToQueue = useCallback(() => addItemsToQueue(selectedItemsRef.current), [addItemsToQueue]);
  const playSelected = useCallback(
    () =>
      playItems(
        selectedItemsRef.current,
        activeArtist ? `播放 ${activeArtist} 的所选曲目` : '播放所选',
      ),
    [activeArtist, playItems],
  );
  const openBatchPlaylist = useCallback(() => setBatchPlaylistOpen(true), []);
  const getTrackKey = useCallback((item: MusicItem) => trackKey(item), []);
  const estimateRow = useCallback(() => 54, []);

  if (activeArtist) {
    const artistName = currentArtist?.artist ?? activeArtist;
    const duration = totalDuration(items);
    return (
      <Stack gap="md">
        <Group justify="space-between" align="flex-start" wrap="wrap">
          <Group gap="sm" align="center" wrap="nowrap">
            <Button
              variant="subtle"
              size="xs"
              leftSection={<IconArrowLeft size={14} />}
              onClick={() => setActiveArtist(null)}
            >
              所有艺术家
            </Button>
            <CoverImage
              src={currentArtist?.cover ?? items[0]?.cover}
              alt={artistName}
              size={56}
              radius={12}
              eager
            />
            <Stack gap={0} style={{ minWidth: 0 }}>
              <Title order={3} lineClamp={1}>
                {artistName}
              </Title>
              <Text size="xs" c="dimmed">
                {items.length} 首 · {currentArtist?.albumCount ?? 0} 专辑
                {duration > 0 ? ` · ${formatTime(duration)}` : ''}
              </Text>
            </Stack>
          </Group>
          <Group gap="xs" align="center">
            <Button
              size="xs"
              variant="light"
              leftSection={<IconPlayerPlay size={14} />}
              disabled={items.length === 0}
              onClick={() => playItems(items, `播放 ${artistName}`)}
            >
              播放全部
            </Button>
            <Checkbox
              size="sm"
              label="全选"
              checked={allSelected}
              indeterminate={selected.size > 0 && !allSelected}
              onChange={(event) =>
                setSelected(event.currentTarget.checked ? new Set(items.map(trackKey)) : new Set())
              }
              disabled={items.length === 0}
            />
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
              <Button size="xs" variant="subtle" onClick={() => setSelected(new Set())}>
                清空选择
              </Button>
            </Group>
          </Paper>
        )}

        {tracksQuery.isLoading ? (
          <Group justify="center" py="xl">
            <Loader size="sm" />
          </Group>
        ) : tracksQuery.isError ? (
          <Text size="sm" c="red">
            曲目加载失败：{(tracksQuery.error as Error).message}
          </Text>
        ) : items.length === 0 ? (
          <EmptyState
            icon={<IconUsers size={22} />}
            title="这个艺术家暂无曲目"
            description="文件可能被移动或标记为缺失，重新扫描本地音乐目录后再试。"
          />
        ) : (
          <Paper className="glass-panel list-panel" p="xs">
            <VirtualTrackList
              items={items}
              getKey={getTrackKey}
              estimateSize={estimateRow}
              renderItem={(item) => (
                <ArtistTrackRow
                  item={item}
                  selected={selected.has(trackKey(item))}
                  selectedCount={selected.size}
                  onSelectedChange={toggle}
                  onBatchPlay={playSelected}
                  onBatchAddToPlaylist={openBatchPlaylist}
                  onBatchAddToQueue={addSelectedToQueue}
                />
              )}
            />
          </Paper>
        )}

        <BatchAddToPlaylistModal
          items={batchPlaylistOpen ? selectedItems : null}
          onClose={() => setBatchPlaylistOpen(false)}
        />
      </Stack>
    );
  }

  return (
    <Stack gap="md">
      <Group justify="space-between" wrap="wrap" gap="sm">
        <Group gap="sm">
          <IconUsers size={17} />
          <Text size="sm" fw={600}>
            {totalArtists} 位艺术家
          </Text>
          <Text size="xs" c="dimmed">
            本地音乐与已下载曲目按艺术家标签合并
          </Text>
        </Group>
        <TextInput
          size="xs"
          leftSection={<IconSearch size={13} />}
          placeholder="筛选艺术家"
          value={q}
          onChange={(event) => setQ(event.currentTarget.value)}
          style={{ minWidth: 220 }}
        />
      </Group>

      {artistsQuery.isLoading ? (
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      ) : artistsQuery.isError ? (
        <Text size="sm" c="red">
          艺术家加载失败：{(artistsQuery.error as Error).message}
        </Text>
      ) : artists.length === 0 ? (
        <EmptyState
          icon={<IconUsers size={22} />}
          title={q ? '没有匹配的艺术家' : '还没有艺术家分类'}
          description={q ? '换个关键词试试。' : '扫描本地音乐目录或下载歌曲后，会按音频标签里的艺术家自动分组。'}
        />
      ) : (
        <SimpleGrid cols={{ base: 1, xs: 2, sm: 3, md: 4 }} spacing="sm">
          {artists.map((artist: LibraryArtistSummary) => (
            <UnstyledButton
              key={artist.artist}
              onClick={() => setActiveArtist(artist.artist)}
              style={{ display: 'block', width: '100%', textAlign: 'left' }}
            >
              <Paper className="glass-panel" p="sm">
                <Group gap="sm" wrap="nowrap">
                  <CoverImage src={artist.cover} alt={artist.artist} size={56} radius={12} />
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    <Text size="sm" fw={650} truncate>
                      {artist.artist}
                    </Text>
                    <Text size="xs" c="dimmed">
                      {artist.trackCount} 首 · {artist.albumCount} 专辑
                    </Text>
                    {artist.duration > 0 && (
                      <Text size="xs" c="dimmed">
                        {formatTime(artist.duration)}
                      </Text>
                    )}
                  </Stack>
                </Group>
              </Paper>
            </UnstyledButton>
          ))}
        </SimpleGrid>
      )}
      <PaginationBar
        page={page}
        totalPages={totalPages}
        totalItems={totalArtists}
        disabled={artistsQuery.isFetching}
        onChange={setPage}
      />
    </Stack>
  );
}
