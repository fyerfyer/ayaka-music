import {
  ActionIcon,
  Alert,
  Avatar,
  Badge,
  Button,
  Group,
  Loader,
  Stack,
  Text,
  TextInput,
  Title,
} from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { IconRss, IconSearch, IconX } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { TrackListItem } from './TrackListItem';
import { VirtualTrackList } from './VirtualTrackList';
import { PaginationBar } from './PaginationBar';
import { channelUrl } from './channel-preview';
import { platformLabel } from '../lib/platforms';
import { usePluginMeta } from './PluginMetaProvider';
import { PlayAllChannelButton } from './PlayAllChannelButton';
import { SubscribeChannelButton } from './SubscribeChannelButton';

function uniqueItems(items: MusicItem[]): MusicItem[] {
  const seen = new Set<string>();
  return items.filter((item) => {
    const key = `${item.platform}:${item.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 频道页 / 预览抽屉共用：按频道拉取作品列表并分页。 */
export function ChannelView({
  artist,
  showBackToSubscriptions = true,
  previewLimit,
  onOpenFull,
  page: controlledPage,
  onPageChange,
  search: controlledSearch,
  onSearchChange,
  searchPage: controlledSearchPage,
  onSearchPageChange,
}: {
  artist: ArtistItem;
  showBackToSubscriptions?: boolean;
  /** 预览抽屉只渲染前 N 条，超出后引导到完整页面（避免抽屉里映射几百行）。 */
  previewLimit?: number;
  /** 预览抽屉的「在完整页面查看」回调；没有时退回普通链接。 */
  onOpenFull?: () => void;
  /** 完整频道页由 URL 控制页码；抽屉内省略，使用组件本地页码。 */
  page?: number;
  onPageChange?: (page: number) => void;
  /** 完整频道页由 URL 控制频道内搜索词/页码；抽屉内省略，使用组件本地状态。 */
  search?: string;
  onSearchChange?: (value: string) => void;
  searchPage?: number;
  onSearchPageChange?: (page: number) => void;
}) {
  const [localPage, setLocalPage] = useState(1);
  const page = controlledPage ?? localPage;
  const setPage = onPageChange ?? setLocalPage;
  useEffect(() => {
    if (controlledPage === undefined) setLocalPage(1);
  }, [artist.platform, artist.id, controlledPage]);

  const previewMode = previewLimit !== undefined;
  const pluginMeta = usePluginMeta();
  const canSearch = Boolean(
    pluginMeta[artist.platform]?.capabilities?.includes('searchArtistWorks'),
  );
  const [localSearch, setLocalSearch] = useState('');
  const searchQ = controlledSearch ?? localSearch;
  const setSearchQ = onSearchChange ?? setLocalSearch;
  const [debouncedSearch] = useDebouncedValue(searchQ, 300);
  const [localSearchPage, setLocalSearchPage] = useState(1);
  const searchPage = controlledSearchPage ?? localSearchPage;
  const setSearchPage = onSearchPageChange ?? setLocalSearchPage;
  useEffect(() => {
    if (onSearchChange) return;
    setLocalSearch('');
    setLocalSearchPage(1);
  }, [artist.platform, artist.id, onSearchChange]);
  useEffect(() => {
    if (onSearchPageChange) return;
    setLocalSearchPage(1);
  }, [debouncedSearch, onSearchPageChange]);
  const searching = canSearch && !previewMode && debouncedSearch.trim().length > 0;

  useEffect(() => {
    if (previewMode) return;
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [debouncedSearch, searchPage, previewMode]);

  const works = useQuery({
    queryKey: ['channel-works', artist.platform, artist.id, page],
    queryFn: () => api.artistWorks(artist, page),
    enabled: Boolean(artist.platform && artist.id) && !searching,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    placeholderData: keepPreviousData,
  });
  const channelSearch = useQuery({
    queryKey: ['channel-search-works', artist.platform, artist.id, debouncedSearch, searchPage],
    queryFn: () => api.searchArtistWorks(artist, debouncedSearch.trim(), searchPage),
    enabled: searching,
    staleTime: 5 * 60_000,
    placeholderData: keepPreviousData,
  });

  const activeQuery = searching ? channelSearch : works;
  const activePage = searching ? searchPage : page;
  const setActivePage = searching ? setSearchPage : setPage;
  const items = useMemo(
    () => uniqueItems(activeQuery.data?.data ?? []),
    [activeQuery.data],
  );
  const getItemKey = useCallback((item: MusicItem) => `${item.platform}:${item.id}`, []);
  const estimateRow = useCallback(() => 54, []);
  const fullPageHref = channelUrl(artist);
  const pageSize = activeQuery.data?.pageSize ?? items.length;
  const totalPages =
    activeQuery.data?.total !== undefined && pageSize > 0
      ? Math.max(1, Math.ceil(activeQuery.data.total / pageSize))
      : undefined;
  const hasNext = Boolean(activeQuery.data && !activeQuery.data.isEnd);
  const visibleItems = previewMode ? items.slice(0, previewLimit) : items;

  const riskControlled =
    activeQuery.isError && /412|风控|权限不足/i.test((activeQuery.error as Error).message);

  return (
    <Stack gap="md">
      <Group align="flex-start" wrap="nowrap">
        <Avatar
          src={artist.avatar}
          size={72}
          radius="md"
          imageProps={{ referrerPolicy: 'no-referrer' }}
        >
          <IconRss size={28} />
        </Avatar>
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs" wrap="nowrap">
            <Title order={3} lineClamp={1}>
              {artist.name}
            </Title>
            <Badge variant="light" color="gray">
              {platformLabel(artist.platform, pluginMeta)}
            </Badge>
            <PlayAllChannelButton artist={artist} />
            <SubscribeChannelButton artist={artist} kind={artist.kind} />
          </Group>
          {artist.description && (
            <Text size="sm" c="dimmed" lineClamp={2}>
              {artist.description}
            </Text>
          )}
          <Group gap="md">
            {artist.fans !== undefined && (
              <Text size="xs" c="dimmed">
                {artist.fans >= 10_000
                  ? `${(artist.fans / 10_000).toFixed(1)} 万订阅`
                  : `${artist.fans} 订阅`}
              </Text>
            )}
            {artist.worksCount !== undefined && (
              <Text size="xs" c="dimmed">
                {artist.worksCount} 条内容
              </Text>
            )}
            {items.length > 0 && (
              <Text size="xs" c="dimmed">
                {previewMode
                  ? `预览 ${visibleItems.length} 条`
                  : searching
                    ? `频道内搜索 · ${activeQuery.data?.total ?? items.length} 条结果`
                    : `第 ${activePage} 页${totalPages !== undefined ? ` / ${totalPages}` : ''} · ${
                        activeQuery.data?.total ?? artist.worksCount ?? items.length
                      } 条`}
              </Text>
            )}
          </Group>
        </Stack>
      </Group>

      {!previewMode && canSearch && (
        <TextInput
          size="xs"
          leftSection={<IconSearch size={14} />}
          rightSection={
            searchQ ? (
              <ActionIcon
                size="sm"
                variant="subtle"
                color="gray"
                aria-label="清除频道内搜索"
                onClick={() => setSearchQ('')}
              >
                <IconX size={13} />
              </ActionIcon>
            ) : undefined
          }
          placeholder="搜索该频道节目（标题 / 上传者）"
          value={searchQ}
          onChange={(event) => setSearchQ(event.currentTarget.value)}
          style={{ maxWidth: 420 }}
        />
      )}

      {activeQuery.isLoading && items.length === 0 && (
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      )}
      {activeQuery.isError && (
        <Alert color={riskControlled ? 'orange' : 'red'} title="加载失败">
          <Text size="sm">{(activeQuery.error as Error).message}</Text>
          <Button
            size="compact-xs"
            variant="light"
            mt="xs"
            loading={activeQuery.isFetching}
            onClick={() => void activeQuery.refetch()}
          >
            重试
          </Button>
        </Alert>
      )}
      {!activeQuery.isLoading && !activeQuery.isError && items.length === 0 && (
        <Text size="sm" c="dimmed">
          {searching
            ? '没有匹配的节目，换个关键词试试。'
            : activePage > 1
              ? '本页没有可展示的内容，可能是平台返回了空页或过滤后为空。'
              : '这个频道暂时没有可展示的内容。'}
        </Text>
      )}

      {previewMode ? (
        <Stack gap={2}>
          {visibleItems.map((item) => (
            <TrackListItem key={`${item.platform}:${item.id}`} item={item} />
          ))}
        </Stack>
      ) : (
        <VirtualTrackList
          items={items}
          getKey={getItemKey}
          estimateSize={estimateRow}
          renderItem={(item) => <TrackListItem item={item} />}
        />
      )}

      {previewMode && hasNext && onOpenFull && (
        <Button variant="light" size="sm" leftSection={<IconRss size={15} />} onClick={onOpenFull}>
          在完整页面查看
          {activeQuery.data?.total !== undefined
            ? `剩余 ${Math.max(0, activeQuery.data.total - visibleItems.length)} 条`
            : '更多内容'}
        </Button>
      )}
      {previewMode && hasNext && !onOpenFull && (
        <Button
          component={Link}
          to={fullPageHref}
          variant="light"
          size="sm"
          leftSection={<IconRss size={15} />}
        >
          在完整页面查看
          {activeQuery.data?.total !== undefined
            ? `剩余 ${Math.max(0, activeQuery.data.total - visibleItems.length)} 条`
            : '更多内容'}
        </Button>
      )}
      {!previewMode && activeQuery.data && (
        <PaginationBar
          page={activePage}
          totalPages={totalPages}
          hasNext={hasNext}
          totalItems={activeQuery.data.total}
          disabled={activeQuery.isFetching}
          onChange={setActivePage}
        />
      )}
      {!previewMode && activeQuery.data && activeQuery.isFetching && <Loader size="xs" />}
      {!previewMode && activeQuery.data && !hasNext && items.length > 0 && activePage === 1 && (
        <Text size="xs" c="dimmed" ta="center">
          已加载全部
        </Text>
      )}

      {showBackToSubscriptions && (
        <Group justify="center" mt="md">
          <Button
            component={Link}
            to="/subscriptions"
            variant="light"
            radius="xl"
            size="sm"
            leftSection={<IconRss size={15} />}
          >
            返回订阅发现
          </Button>
        </Group>
      )}
    </Stack>
  );
}
