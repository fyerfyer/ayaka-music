import {
  Alert,
  Button,
  Group,
  Loader,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import { IconSearch } from '@tabler/icons-react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import type { DiscoveredChannel, SubscriptionTargetKind } from '../api/types';
import { useScrollRestoration } from '../lib/useScrollRestoration';
import { EmptyState } from './EmptyState';
import { PaginationBar } from './PaginationBar';
import { usePluginMeta } from './PluginMetaProvider';
import { SubscriptionCandidateCard } from './SubscriptionCandidateCard';
import { TrackListItem } from './TrackListItem';
import { platformLabel, type PluginMetaMap } from '../lib/platforms';

type ChannelSort = 'relevance' | 'works' | 'latest' | 'fans';

const CHANNEL_SORT_OPTIONS: Array<{ value: ChannelSort; label: string }> = [
  { value: 'relevance', label: '综合' },
  { value: 'works', label: '节目数' },
  { value: 'latest', label: '最近更新' },
  { value: 'fans', label: '订阅数' },
];

/** 服务端 sourceErrors 的 key 形如 `channels:<platform>` 或 `episodes:variant`。 */
function formatSourceErrorKey(key: string, meta: PluginMetaMap): string {
  if (key === 'channels') return '频道搜索';
  if (key === 'episodes') return '单集搜索';
  const separator = key.indexOf(':');
  if (separator < 0) return platformLabel(key, meta);
  const scope = key.slice(0, separator);
  const target = key.slice(separator + 1);
  const label = platformLabel(target, meta);
  if (scope === 'channels') return `频道 · ${label}`;
  if (scope === 'episodes') return `单集 · ${label}`;
  return key;
}

function toDiscoveredChannel(
  artist: ArtistItem,
  kind: SubscriptionTargetKind,
): DiscoveredChannel {
  return {
    platform: artist.platform,
    kind,
    targetId: artist.id,
    name: artist.name,
    ...(artist.avatar ? { avatar: artist.avatar } : {}),
    ...(artist.description ? { description: artist.description } : {}),
    ...(artist.ownerName ? { ownerName: artist.ownerName } : {}),
    ...(artist.fans !== undefined ? { fans: artist.fans } : {}),
    ...(artist.worksCount !== undefined ? { worksCount: artist.worksCount } : {}),
    ...(artist.lastPublishedAt ? { lastPublishedAt: artist.lastPublishedAt } : {}),
    ...(artist.aliases ? { aliases: artist.aliases } : {}),
    score: 0,
    reasons: [],
    latest: [],
    alreadySubscribed: false,
  };
}

function sortChannels(
  channels: DiscoveredChannel[],
  sort: ChannelSort,
): DiscoveredChannel[] {
  if (sort === 'relevance') return channels;
  const sorted = [...channels];
  if (sort === 'works') {
    sorted.sort((a, b) => (b.worksCount ?? 0) - (a.worksCount ?? 0));
  } else if (sort === 'latest') {
    sorted.sort((a, b) => (b.lastPublishedAt ?? 0) - (a.lastPublishedAt ?? 0));
  } else {
    sorted.sort((a, b) => (b.fans ?? 0) - (a.fans ?? 0));
  }
  return sorted;
}

/** 播客发现：一个搜索框同时查频道与单集，结果按平台原始顺序展示，由用户自己挑选。 */
export function SubscriptionBrowsePanel() {
  const [searchParams, setSearchParams] = useSearchParams();
  const location = useLocation();
  const pluginMeta = usePluginMeta();
  const submittedQuery = searchParams.get('q')?.trim() ?? '';
  const rawPage = Number(searchParams.get('page') ?? '1');
  const submittedPage = Number.isFinite(rawPage) && rawPage > 1 ? Math.floor(rawPage) : 1;
  const [input, setInput] = useState(submittedQuery);
  const [channelSort, setChannelSort] = useState<ChannelSort>('relevance');

  // 浏览器后退/前进时同步输入框回已提交查询。
  useEffect(() => {
    setInput(submittedQuery);
  }, [submittedQuery]);

  const browse = useQuery({
    queryKey: ['subscription-browse', submittedQuery, submittedPage],
    queryFn: () =>
      api.browseSubscriptions({
        query: submittedQuery,
        ...(submittedPage > 1 ? { page: submittedPage } : {}),
      }),
    enabled: submittedQuery.length > 0,
    placeholderData: keepPreviousData,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
  });

  useScrollRestoration(
    location.pathname + location.search,
    !submittedQuery || browse.isSuccess || browse.isError,
  );

  const channels = useMemo(() => {
    const mapped: DiscoveredChannel[] = [];
    for (const artist of browse.data?.channels ?? []) {
      const kind = artist.kind ?? pluginMeta[artist.platform]?.subscriptionTarget?.kind;
      if (!kind) continue;
      mapped.push(toDiscoveredChannel(artist, kind));
    }
    return sortChannels(mapped, channelSort);
  }, [browse.data?.channels, channelSort, pluginMeta]);

  const episodes = browse.data?.episodes ?? [];
  const filteredCount = browse.data?.filteredCount ?? 0;
  const sourceErrors = Object.entries(browse.data?.sourceErrors ?? {});
  // 浏览页不做首屏截断：合集频道经常排在平台原始顺序的后段，全部展示交给用户挑。
  const hasResults = channels.length > 0 || episodes.length > 0;

  const submit = () => {
    const query = input.trim();
    if (!query) return;
    if (query === submittedQuery && submittedPage === 1) {
      void browse.refetch();
      return;
    }
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'discover');
    next.set('q', query);
    next.delete('page');
    setSearchParams(next);
  };

  const changePage = (page: number) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'discover');
    if (page <= 1) next.delete('page');
    else next.set('page', String(page));
    setSearchParams(next, { replace: true });
  };

  return (
    <Stack gap="sm">
      <Group align="flex-end" wrap="wrap">
        <TextInput
          style={{ flex: 1, minWidth: 240 }}
          size="md"
          radius="xl"
          placeholder="搜频道 / UP 主 / 歌手 / 播客单集…"
          leftSection={<IconSearch size={15} />}
          value={input}
          onChange={(event) => setInput(event.currentTarget.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') submit();
          }}
        />
        <Button
          radius="xl"
          size="md"
          loading={browse.isFetching}
          disabled={!input.trim()}
          onClick={submit}
        >
          搜索
        </Button>
      </Group>

      {!submittedQuery && (
        <EmptyState
          icon={<IconSearch size={24} />}
          title="搜播客、频道或单集"
          description="一个搜索框同时查频道与播客单集；结果按平台原始顺序返回，自己挑想订阅的频道或想听的节目。"
        />
      )}

      {submittedQuery && browse.isLoading && (
        <Group gap="xs">
          <Loader size="xs" />
          <Text size="sm" c="dimmed">
            正在搜索…
          </Text>
        </Group>
      )}

      {browse.isError && (
        <Alert color="red" title="搜索失败">
          {(browse.error as Error).message}
        </Alert>
      )}

      {browse.data &&
        (browse.data.expandedQueries.length > 0 ||
          filteredCount > 0 ||
          sourceErrors.length > 0) && (
          <Group gap="sm" wrap="wrap">
            {browse.data.expandedQueries.length > 0 && (
              <Text size="xs" c="dimmed">
                已扩展：{browse.data.expandedQueries.join('、')}
              </Text>
            )}
            {filteredCount > 0 && (
              <Text size="xs" c="dimmed">
                已过滤 {filteredCount} 条听书/无关内容
              </Text>
            )}
            {sourceErrors.length > 0 && (
              <Tooltip
                multiline
                w={320}
                label={sourceErrors
                  .map(([key, message]) => `${formatSourceErrorKey(key, pluginMeta)}：${message}`)
                  .join('\n')}
              >
                <Text size="xs" c="orange.6">
                  {sourceErrors.length} 项来源失败
                </Text>
              </Tooltip>
            )}
          </Group>
        )}

      {browse.data && !hasResults && !browse.isFetching && (
        <Alert color="gray">
          没有找到相关频道或单集。可以换完整名字、日文名/罗马字，或减少关键词后再试。
        </Alert>
      )}

      {channels.length > 0 && (
        <Stack gap="xs">
          <Group justify="space-between" wrap="wrap">
            <Group gap="xs" wrap="nowrap">
              <Text size="sm" fw={600}>
                频道
              </Text>
              <Text size="xs" c="dimmed">
                {channels.length} 个
              </Text>
              {browse.isFetching && <Loader size={12} />}
            </Group>
            <Select
              size="xs"
              w={132}
              value={channelSort}
              onChange={(value) => setChannelSort((value as ChannelSort | null) ?? 'relevance')}
              data={CHANNEL_SORT_OPTIONS}
              allowDeselect={false}
              aria-label="频道排序"
            />
          </Group>
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            {channels.map((channel) => (
              <SubscriptionCandidateCard
                key={`${channel.platform}:${channel.targetId}`}
                candidate={channel}
                compact
              />
            ))}
          </SimpleGrid>
        </Stack>
      )}

      {browse.data && (
        <Stack gap={2}>
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" fw={600}>
              单集
            </Text>
            <Text size="xs" c="dimmed">
              {episodes.length} 条
            </Text>
          </Group>
          {episodes.length === 0 ? (
            <Text size="xs" c="dimmed">
              本页没有单集，可以点开频道查看全部节目。
            </Text>
          ) : (
            episodes.map((item) => (
              <TrackListItem key={`${item.platform}:${item.id}`} item={item} />
            ))
          )}
          <PaginationBar
            page={submittedPage}
            hasPrev={submittedPage > 1}
            hasNext={browse.data.hasMoreEpisodes}
            disabled={browse.isFetching}
            onChange={changePage}
          />
        </Stack>
      )}
    </Stack>
  );
}
