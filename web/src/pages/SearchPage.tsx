import {
  Alert,
  Avatar,
  Badge,
  Button,
  Checkbox,
  Group,
  Loader,
  Paper,
  Popover,
  SegmentedControl,
  Stack,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconBellPlus,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconExternalLink,
  IconFilter,
  IconRss,
  IconSearch,
} from '@tabler/icons-react';
import { useQuery } from '@tanstack/react-query';
import { Fragment, useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { TrackListItem } from '../components/TrackListItem';
import { platformLabel, pluginDisplayNames } from '../lib/platforms';
import { PaginationBar } from '../components/PaginationBar';
import { VirtualTrackList } from '../components/VirtualTrackList';
import { useScrollRestoration } from '../lib/useScrollRestoration';
import {
  channelTargetFromArtist,
  channelUrl,
  isPlainLeftClick,
  useChannelPreview,
} from '../components/channel-preview';
import { useContextMenu, type ContextMenuItem } from '../components/ContextMenu';
import { usePluginMeta } from '../components/PluginMetaProvider';
import { useSubscriptionStatus } from '../components/useSubscriptionStatus';
import { EmptyState } from '../components/EmptyState';

type SearchPageType = 'music' | 'artist';

function parseType(value: string | null): SearchPageType {
  return value === 'artist' ? 'artist' : 'music';
}

function parseOff(value: string | null): Set<string> {
  return new Set(
    (value ?? '')
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean),
  );
}

/** 歌手行：点开展开该歌手的作品（getArtistWorks 翻页累积）。 */
function ArtistRow({
  artist,
  expanded: expandedProp,
  onExpandedChange,
}: {
  artist: ArtistItem;
  /** 由虚拟列表父级托管展开状态，滚动出视口再回来不会自动收起。 */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  const [expandedLocal, setExpandedLocal] = useState(false);
  const expanded = expandedProp ?? expandedLocal;
  const toggleExpanded = () => {
    if (onExpandedChange) onExpandedChange(!expanded);
    else setExpandedLocal((value) => !value);
  };
  const pluginMeta = usePluginMeta();
  const subscriptionTarget = pluginMeta[artist.platform]?.subscriptionTarget;
  const subscriptionKind = artist.kind ?? subscriptionTarget?.kind;
  const {
    subscribed,
    pending: subscribePending,
    subscribe,
  } = useSubscriptionStatus(artist.platform, artist.id);
  const preview = useChannelPreview();
  const contextMenu = useContextMenu();
  const channel = channelTargetFromArtist(artist);
  const channelHref = channelUrl(channel);
  const openChannel = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!preview || !isPlainLeftClick(event)) return;
    event.preventDefault();
    preview.open(channel);
  };

  // 搜索列表常驻较多频道行：订阅状态从共享的 subscriptions 查询推导，
  // 在任何入口（频道抽屉/订阅页/其他搜索结果）订阅后这里都会同步。
  const subscribeChannel = () => {
    if (!subscriptionKind || subscribed || subscribePending) return;
    void subscribe({
      kind: subscriptionKind,
      name: artist.name,
      ...(artist.avatar ? { cover: artist.avatar } : {}),
      ...(artist.description ? { description: artist.description } : {}),
    })
      .then((inserted) => {
        if (!inserted) return;
        notifications.show({ color: 'teal', message: `已订阅：${artist.name}` });
      })
      .catch((err) => notifications.show({ color: 'red', message: String(err) }));
  };

  const [worksPage, setWorksPage] = useState(1);
  const worksQuery = useQuery({
    queryKey: ['artist-works-inline', artist.platform, artist.id, worksPage],
    queryFn: () => api.artistWorks(artist, worksPage),
    enabled: expanded,
    staleTime: 5 * 60_000,
  });
  const works = worksQuery.data?.data ?? [];
  const worksPageSize = worksQuery.data?.pageSize ?? works.length;
  const worksTotalPages =
    worksQuery.data?.total !== undefined && worksPageSize > 0
      ? Math.max(1, Math.ceil(worksQuery.data.total / worksPageSize))
      : undefined;

  const menuItems: ContextMenuItem[] = [
    {
      key: 'open',
      label: '打开频道预览',
      icon: <IconRss size={16} />,
      onClick: () => preview?.open(channel),
    },
    {
      key: 'external',
      label: '在浏览器新标签打开',
      icon: <IconExternalLink size={16} />,
      onClick: () => window.open(channelHref, '_blank', 'noopener,noreferrer'),
    },
    ...(subscriptionKind
      ? [
          {
            key: 'subscribe',
            label: subscribed ? '已订阅' : '订阅该频道',
            icon: <IconBellPlus size={16} />,
            disabled: subscribed,
            onClick: subscribeChannel,
          },
        ]
      : []),
    { key: 'sep', divider: true },
    {
      key: 'copy',
      label: '复制频道名称',
      icon: <IconCopy size={16} />,
      onClick: () => {
        void navigator.clipboard
          .writeText(artist.name)
          .then(() => notifications.show({ color: 'teal', message: '频道名称已复制' }))
          .catch((err) => notifications.show({ color: 'red', message: String(err) }));
      },
    },
  ];

  return (
    <Stack
      gap={2}
      onContextMenu={(event) => contextMenu.openMenuFromEvent(event, menuItems)}
    >
      <Group py={4} wrap="nowrap" gap="xs">
        <UnstyledButton onClick={toggleExpanded} style={{ flex: 1, minWidth: 0 }}>
          <Group gap="xs" wrap="nowrap">
            {expanded ? <IconChevronDown size={16} /> : <IconChevronRight size={16} />}
            <Avatar
              src={artist.avatar || undefined}
              size={30}
              radius="sm"
              imageProps={{ referrerPolicy: 'no-referrer' }}
            >
              <IconRss size={14} />
            </Avatar>
            <Badge size="sm" variant="light" color="gray">
              {platformLabel(artist.platform, pluginMeta)}
            </Badge>
            <Text size="sm" fw={500} truncate>
              {artist.name}
            </Text>
            {artist.fans !== undefined && (
              <Text size="xs" c="dimmed">
                {Math.round(artist.fans / 10000)} 万粉丝
              </Text>
            )}
            {artist.worksCount !== undefined && (
              <Text size="xs" c="dimmed">
                {artist.worksCount} 条内容
              </Text>
            )}
            <Badge size="xs" variant="outline">
              {artist.kind === 'podcast_channel'
                ? '播客频道'
                : artist.kind === 'up'
                  ? 'UP 主'
                  : artist.kind === 'artist'
                    ? '歌手'
                    : pluginMeta[artist.platform]?.subscriptionTarget?.kind === 'podcast_channel'
                      ? '频道'
                      : '歌手'}
            </Badge>
            <Text size="xs" c="dimmed">
              {expanded ? '收起' : '查看作品'}
            </Text>
          </Group>
        </UnstyledButton>
        <Button
          component="a"
          href={channelHref}
          onClick={openChannel}
          size="compact-xs"
          variant="subtle"
          color="gray"
        >
          频道页
        </Button>
        {subscriptionKind && (
          <Button
            size="compact-xs"
            variant={subscribed ? 'light' : 'default'}
            loading={subscribePending}
            disabled={subscribed}
            onClick={subscribeChannel}
          >
            {subscribed ? '已订阅' : '订阅'}
          </Button>
        )}
      </Group>
      {expanded && (
        <Stack gap={2} pl={28}>
          {works.map((item) => (
            <TrackListItem key={`${item.platform}:${item.id}`} item={item} />
          ))}
          {worksQuery.isLoading && <Text size="sm" c="dimmed">作品加载中…</Text>}
          {worksQuery.isError && (
            <Text size="sm" c="red">作品加载失败：{(worksQuery.error as Error).message}</Text>
          )}
          <PaginationBar
            page={worksPage}
            totalPages={worksTotalPages}
            hasNext={Boolean(worksQuery.data && !worksQuery.data.isEnd)}
            disabled={worksQuery.isFetching}
            compact
            onChange={setWorksPage}
          />
        </Stack>
      )}
    </Stack>
  );
}

function mergeUnique(items: Array<MusicItem | ArtistItem>): Array<MusicItem | ArtistItem> {
  const seen = new Set<string>();
  return items.filter((entry) => {
    const key = `${entry.platform}:${entry.id}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** 小结果保持普通 Stack（布局更简单），长结果切到 window 虚拟列表。 */
const SEARCH_VIRTUAL_THRESHOLD = 30;

function SearchResultList<T>({
  items,
  getKey,
  renderItem,
}: {
  items: readonly T[];
  getKey: (item: T, index: number) => string | number;
  renderItem: (item: T, index: number) => ReactNode;
}) {
  const estimateSize = useCallback(() => 58, []);
  if (items.length < SEARCH_VIRTUAL_THRESHOLD) {
    return (
      <Stack gap={2}>
        {items.map((item, index) => (
          <Fragment key={getKey(item, index)}>{renderItem(item, index)}</Fragment>
        ))}
      </Stack>
    );
  }
  return (
    <VirtualTrackList
      items={items}
      getKey={getKey}
      estimateSize={estimateSize}
      renderItem={renderItem}
    />
  );
}

export function SearchPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const query = searchParams.get('q')?.trim() ?? '';
  const type = parseType(searchParams.get('type'));
  const podcastRedirect = searchParams.get('type') === 'podcast';
  const sort = searchParams.get('sort') === 'latest' ? 'latest' : 'relevance';
  const page = Math.max(1, Number(searchParams.get('page') ?? '1') || 1);
  const importUrl = searchParams.get('url')?.trim() ?? '';
  const isUrlMode = importUrl.length > 0;
  const disabledPlatforms = useMemo(() => parseOff(searchParams.get('off')), [searchParams]);
  const [input, setInput] = useState(query);
  const [showAllArtists, setShowAllArtists] = useState(false);
  const [expandedArtists, setExpandedArtists] = useState<Set<string>>(() => new Set());
  const [streaming, setStreaming] = useState<{ key: string; items: Array<MusicItem | ArtistItem> }>({
    key: '',
    items: [],
  });

  // 浏览器返回/收藏链接恢复 q（或链接解析）时，把输入框同步回当前入口。
  useEffect(() => {
    setInput(isUrlMode ? importUrl : query);
  }, [query, importUrl, isUrlMode]);

  // 旧链接的播客搜索统一落到订阅页的「发现」：搜索页只保留单曲/歌手。
  useEffect(() => {
    if (!podcastRedirect) return;
    const next = new URLSearchParams();
    next.set('tab', 'discover');
    if (query) next.set('q', query);
    if (page > 1) next.set('page', String(page));
    navigate(`/subscriptions?${next.toString()}`, { replace: true });
  }, [navigate, page, podcastRedirect, query]);

  const updateParams = useCallback(
    (
      patch: {
        q?: string | null;
        url?: string | null;
        type?: SearchPageType;
        sort?: 'relevance' | 'latest' | null;
        off?: Set<string>;
        page?: number | null;
      },
      replace = false,
    ) => {
      const params = new URLSearchParams(searchParams);
      if (patch.q !== undefined) {
        if (patch.q === null || patch.q.trim() === '') params.delete('q');
        else params.set('q', patch.q.trim());
      }
      if (patch.url !== undefined) {
        if (patch.url === null || patch.url.trim() === '') params.delete('url');
        else params.set('url', patch.url.trim());
      }
      if (patch.type !== undefined) {
        if (patch.type === 'music') params.delete('type');
        else params.set('type', patch.type);
      }
      if (patch.sort !== undefined) {
        if (patch.sort === null || patch.sort === 'relevance') params.delete('sort');
        else params.set('sort', patch.sort);
      }
      if (patch.off !== undefined) {
        const value = [...patch.off].sort().join(',');
        if (value) params.set('off', value);
        else params.delete('off');
      }
      if (patch.page !== undefined) {
        if (patch.page === null || patch.page <= 1) params.delete('page');
        else params.set('page', String(patch.page));
      }
      setSearchParams(params, { replace });
    },
    [searchParams, setSearchParams],
  );

  const resolve = useQuery({
    queryKey: ['import-url', importUrl],
    queryFn: () => api.importUrl(importUrl),
    enabled: isUrlMode,
    staleTime: 10 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
  });

  const plugins = useQuery({ queryKey: ['plugins'], queryFn: api.plugins, staleTime: 60_000 });
  const pluginMeta = usePluginMeta();
  const searchSourcesHint = useMemo(() => {
    const names = pluginDisplayNames(
      (plugins.data?.plugins ?? []).filter((plugin) =>
        (plugin.capabilities ?? []).includes('search'),
      ),
    );
    const suffix = '也可以直接粘贴歌单/视频/单集链接，或在 Agent 里发截图找歌。播客与频道请到「播客」页搜索。';
    return names.length > 0 ? `支持 ${names.join('、')}；${suffix}` : `从已启用的音源插件搜索；${suffix}`;
  }, [plugins.data]);
  // 当前类型实际可搜的插件：music/artist 分别过滤 supportedSearchType；
  // 歌手搜索排除声明为播客频道的插件（播客频道统一在订阅页搜索）。
  const typePlugins = useMemo(() => {
    const searchable = (plugins.data?.plugins ?? []).filter(
      (plugin) => plugin.enabled && (plugin.capabilities ?? []).includes('search'),
    );
    return searchable.filter((plugin) => {
      const supported = plugin.supportedSearchType;
      if (supported && !supported.includes(type)) return false;
      if (type === 'artist' && plugin.subscriptionTarget?.kind === 'podcast_channel') return false;
      return true;
    });
  }, [plugins.data, type]);
  const typePlatforms = useMemo(() => typePlugins.map((plugin) => plugin.platform), [typePlugins]);
  // 始终显式传启用平台列表：未勾选的渠道与当前类型不支持的播客插件不会被查询。
  const enabledPlatforms = typePlatforms.filter((platform) => !disabledPlatforms.has(platform));
  const noPlatforms = plugins.isSuccess && enabledPlatforms.length === 0;
  const disabledVisibleCount = typePlatforms.filter((platform) =>
    disabledPlatforms.has(platform),
  ).length;
  const platformsKey = enabledPlatforms.join(',');

  const searchKey = `${query}|${type}|${platformsKey}|${sort}`;
  const search = useQuery({
    queryKey: ['search', query, type, platformsKey, sort, page],
    queryFn: () => {
      if (page === 1) setStreaming({ key: searchKey, items: [] });
      return api.searchStream(
        query,
        page,
        type,
        enabledPlatforms,
        (source) => {
          // 只有首屏增量投递；翻页不流式，避免增量结果和最终页互相覆盖
          if (page !== 1 || source.status !== 'ok' || source.items.length === 0) return;
          setStreaming((prev) => ({
            key: searchKey,
            items: mergeUnique([...(prev.key === searchKey ? prev.items : []), ...source.items]),
          }));
        },
        undefined,
        sort,
      );
    },
    enabled:
      !isUrlMode &&
      !podcastRedirect &&
      query.trim().length > 0 &&
      enabledPlatforms.length > 0,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
  });

  useScrollRestoration(
    location.pathname + location.search,
    !query || Boolean(search.data) || search.isError,
  );

  // 新查询/类型/渠道/排序/页码变化时清空首屏增量；useQuery 会按新 key 重新请求。
  useEffect(() => {
    setStreaming({ key: '', items: [] });
    setShowAllArtists(false);
    setExpandedArtists(new Set());
  }, [query, type, platformsKey, sort, page]);

  const currentPage = search.data;
  const committed = useMemo(() => search.data?.merged ?? [], [search.data]);
  const streamingItems =
    page === 1 && search.isFetching && streaming.key === searchKey ? streaming.items : [];
  const visibleResults = useMemo(() => {
    const merged = committed.length > 0 ? mergeUnique(committed) : mergeUnique(streamingItems);
    if (type !== 'artist') return merged;
    // 旧链接/旧缓存仍可能带播客频道；歌手类型只保留真人歌手/UP 主。
    return merged.filter(
      (entry): entry is ArtistItem => 'name' in entry && entry.kind !== 'podcast_channel',
    );
  }, [committed, streamingItems, type]);
  // 同名歌手/频道经常几十条，先给一屏可用的量，避免整页全是相似行。
  const shownArtistResults = useMemo(
    () => (type === 'artist' && !showAllArtists ? visibleResults.slice(0, 24) : visibleResults),
    [showAllArtists, type, visibleResults],
  );

  const getResultKey = useCallback(
    (entry: MusicItem | ArtistItem) => `${entry.platform}:${entry.id}`,
    [],
  );
  const toggleArtistExpanded = useCallback((key: string, expanded: boolean) => {
    setExpandedArtists((prev) => {
      const next = new Set(prev);
      if (expanded) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  const renderResultEntry = useCallback(
    (entry: MusicItem | ArtistItem) => {
      if ('name' in entry) {
        const key = `${entry.platform}:${entry.id}`;
        return (
          <ArtistRow
            artist={entry}
            expanded={expandedArtists.has(key)}
            onExpandedChange={(expanded) => toggleArtistExpanded(key, expanded)}
          />
        );
      }
      return <TrackListItem item={entry} />;
    },
    [expandedArtists, toggleArtistExpanded],
  );
  const submit = () => {
    const value = input.trim();
    if (!value) return;
    if (value.startsWith('http://') || value.startsWith('https://') || value.startsWith('BV')) {
      updateParams({ q: null, url: value, page: null });
    } else {
      updateParams({ q: value, url: null, page: null });
    }
  };

  const togglePlatform = (platform: string) => {
    const next = new Set(disabledPlatforms);
    if (next.has(platform)) next.delete(platform);
    else next.add(platform);
    updateParams({ off: next, page: null }, true);
  };

  const sources = currentPage?.sources ?? [];
  const errors = sources.filter((source) => source.status !== 'ok');
  const canMore = sources.some((source) => source.status === 'ok' && source.isEnd === false);

  const filteredCount = currentPage?.filteredCount ?? 0;
  const filteredDetail = [
    (currentPage?.filteredCount ?? 0) > 0 ? `不相关/听书 ${currentPage?.filteredCount}` : '',
    (currentPage?.versionFilteredCount ?? 0) > 0
      ? `伴奏/器乐 ${currentPage?.versionFilteredCount}`
      : '',
  ]
    .filter(Boolean)
    .join(' · ');

  // 旧播客链接等待重定向，避免先按单曲/歌手渲染一帧错误结果。
  if (podcastRedirect) return null;

  return (
    <Stack className="app-page">
      <Stack className="search-toolbar" gap="sm">
      <Group wrap="wrap">
        <TextInput
          style={{ flex: '1 1 280px', minWidth: 240 }}
          radius="xl"
          size="md"
          placeholder="搜歌曲 / 歌手，或粘贴链接（BV 号 / 歌单 / 电台）"
          leftSection={<IconSearch size={16} />}
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && submit()}
        />
        <Button radius="xl" onClick={submit}>
          搜索
        </Button>
        {!isUrlMode && (
          <SegmentedControl
            value={type}
            onChange={(v) => updateParams({ type: v as SearchPageType, page: null }, true)}
            data={[
              { value: 'music', label: '单曲' },
              { value: 'artist', label: '歌手' },
            ]}
          />
        )}
        {!isUrlMode && (
          <SegmentedControl
            value={sort}
            onChange={(v) => updateParams({ sort: v as 'relevance' | 'latest', page: null }, true)}
            data={[
              { value: 'relevance', label: '综合' },
              { value: 'latest', label: '最新发布' },
            ]}
          />
        )}
        {!isUrlMode && typePlatforms.length > 0 && (
          <Popover position="bottom-start" withArrow shadow="md" withinPortal>
            <Popover.Target>
              <Button variant="default" leftSection={<IconFilter size={15} />}>
                筛选
                {disabledVisibleCount > 0
                  ? ` (${enabledPlatforms.length}/${typePlatforms.length})`
                  : ''}
              </Button>
            </Popover.Target>
            <Popover.Dropdown>
              <Stack gap="sm">
                <Group justify="space-between" wrap="nowrap">
                  <Text size="xs" fw={600} c="dimmed">
                    搜索渠道
                  </Text>
                  {disabledVisibleCount > 0 && (
                    <Button
                      variant="subtle"
                      size="compact-xs"
                      onClick={() => {
                        const next = new Set(disabledPlatforms);
                        for (const platform of typePlatforms) next.delete(platform);
                        updateParams({ off: next, page: null }, true);
                      }}
                    >
                      全选
                    </Button>
                  )}
                </Group>
                <Stack gap={6}>
                  {typePlugins.map((plugin) => (
                    <Checkbox
                      key={plugin.platform}
                      size="xs"
                      label={
                        plugin.displayName ?? plugin.platform
                      }
                      checked={!disabledPlatforms.has(plugin.platform)}
                      onChange={() => togglePlatform(plugin.platform)}
                    />
                  ))}
                </Stack>
              </Stack>
            </Popover.Dropdown>
          </Popover>
        )}
      </Group>
      </Stack>

      {!isUrlMode && !query && (
        <EmptyState
          icon={<IconSearch size={24} />}
          title="搜点什么吧"
          description={searchSourcesHint}
        />
      )}

      {!isUrlMode && plugins.isError && (
        <Alert color="yellow">
          渠道列表加载失败：{(plugins.error as Error).message}
        </Alert>
      )}

      {!isUrlMode && query && search.isLoading && !search.data && streamingItems.length === 0 && (
        <Group justify="center" py="xl">
          <Loader size="sm" />
        </Group>
      )}

      {isUrlMode && (
        <Alert
          color="blue"
          title="链接解析"
          withCloseButton
          onClose={() => updateParams({ url: null }, true)}
        >
          {resolve.isPending && <Text size="sm">解析中…</Text>}
          {resolve.data && (
            <Stack gap={4}>
              <Text size="sm">来自 {resolve.data.platform}，共 {resolve.data.items.length} 条</Text>
              {resolve.data.items.map((item) => (
                <TrackListItem key={`${item.platform}:${item.id}`} item={item} />
              ))}
            </Stack>
          )}
          {resolve.error && <Text size="sm">解析失败：{(resolve.error as Error).message}</Text>}
        </Alert>
      )}

      {!isUrlMode && query && (
        <Paper className="glass-panel" p="sm">
      {!isUrlMode && currentPage && (
        <Tooltip
          label={`搜索耗时 ${currentPage.searchMs}ms${currentPage.cached ? '（缓存）' : ''}`}
          disabled={currentPage.searchMs === undefined}
          withArrow
        >
          <Group gap={6} wrap="wrap">
            <Text size="xs" c="dimmed">
              共 {visibleResults.length} 条
            </Text>
            {Object.entries(currentPage.sourceCounts ?? {}).map(([platform, count]) => (
              <Text key={platform} size="xs" c="dimmed">
                · {platformLabel(platform, pluginMeta)} {count}
              </Text>
            ))}
            {filteredCount > 0 && (
              <Text size="xs" c="dimmed" title={filteredDetail}>
                · 已过滤 {filteredCount}
              </Text>
            )}
          </Group>
        </Tooltip>
      )}

      {!isUrlMode && query && noPlatforms && (
        <Alert color="yellow">
          <Text size="sm">当前类型没有可搜索的渠道，或所有渠道都被取消了；请至少勾选一个。</Text>
        </Alert>
      )}

      {!isUrlMode &&
        query &&
        errors.length > 0 &&
        !noPlatforms && (
          <Alert color="yellow">
            {errors.map((source) => (
              <Text key={source.platform} size="sm">
                {source.platform}：{source.error}
              </Text>
            ))}
          </Alert>
        )}

      {!isUrlMode && (
        <SearchResultList
          items={shownArtistResults}
          getKey={getResultKey}
          renderItem={renderResultEntry}
        />
      )}

      {!isUrlMode && type === 'artist' && visibleResults.length > shownArtistResults.length && (
        <Button
          variant="subtle"
          size="compact-sm"
          style={{ alignSelf: 'center' }}
          onClick={() => setShowAllArtists(true)}
        >
          显示全部 {visibleResults.length} 个歌手/UP 主
        </Button>
      )}

      {!isUrlMode &&
        query &&
        plugins.isSuccess &&
        !search.isLoading &&
        !search.isError &&
        !noPlatforms &&
        visibleResults.length === 0 && (
          <EmptyState
            compact
            icon={<IconSearch size={20} />}
            title="没有找到结果"
            description={
              type === 'artist'
                ? '试试更短的关键词、换一个渠道，或去「播客」页搜索播客频道与单集。'
                : '试试更短的关键词、换一个类型，或只保留部分渠道。'
            }
            action={
              type === 'artist' ? (
                <Button
                  component={Link}
                  to={`/subscriptions?tab=discover&q=${encodeURIComponent(query)}`}
                  size="compact-sm"
                  variant="light"
                >
                  去「发现」搜索播客频道
                </Button>
              ) : undefined
            }
          />
        )}

      {!isUrlMode && query && (page > 1 || canMore) && (
        <PaginationBar
          page={page}
          hasNext={canMore}
          hasPrev={page > 1}
          disabled={search.isFetching}
          onChange={(next) => updateParams({ page: next }, true)}
        />
      )}
        </Paper>
      )}
    </Stack>
  );
}
