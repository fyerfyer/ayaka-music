import { useMemo, useState } from 'react';
import {
  Avatar,
  Badge,
  Button,
  Collapse,
  Group,
  Loader,
  Modal,
  Stack,
  Text,
  TextInput,
  Tooltip,
  UnstyledButton,
} from '@mantine/core';
import {
  IconListNumbers,
  IconSearch,
  IconLink,
  IconWorld,
  IconListDetails,
  IconPlaylistAdd,
  IconPlayerSkipForward,
  IconDeviceFloppy,
  IconCheck,
  IconX,
  IconZoomQuestion,
  IconUserSearch,
  IconRss,
  IconClock,
  IconFileText,
} from '@tabler/icons-react';
import { useAui, type ToolCallMessagePartProps } from '@assistant-ui/react';
import type { ArtistItem, MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../../api';
import type { DiscoveredChannel } from '../../api/types';
import { TrackListItem } from '../TrackListItem';
import { SubscriptionCandidateCard } from '../SubscriptionCandidateCard';
import { SubscribeChannelButton } from '../SubscribeChannelButton';
import {
  channelUrl,
  isPlainLeftClick,
  useChannelPreview,
  type ChannelTarget,
} from '../channel-preview';
import { usePluginMeta } from '../PluginMetaProvider';
import { notifyError, notifyInfo } from '../../lib/notify';

/** search_music / get_artist_works / import_url 的出参（与 server tools/shared.ts 对齐）。 */
interface SlimMusicItem {
  platform: string;
  id: string;
  title: string;
  artist: string;
  album?: string;
  cover?: string;
  duration?: number;
  publishedAt?: number;
  type?: 'music' | 'podcast';
  playable?: boolean;
  extra?: Record<string, unknown>;
}

interface SlimArtistItem {
  platform: string;
  id: string;
  name: string;
  avatar?: string;
  fans?: number;
  description?: string;
  worksCount?: number;
  aliases?: string[];
  ownerName?: string;
  kind?: 'podcast_channel' | 'artist' | 'up' | 'rss';
  verified?: boolean;
}

/** 工具卡默认只渲染前 N 条：旧会话可能累计数百个曲目条目，全量 DOM 会让切线程明显卡顿。 */
const PREVIEW_ITEMS = 5;

const TOOL_META: Record<string, { label: string; icon: React.ReactNode }> = {
  search_music: { label: '音乐搜索', icon: <IconSearch size={13} /> },
  search_music_batch: { label: '批量音乐搜索', icon: <IconSearch size={13} /> },
  search_artists: { label: '歌手/频道搜索', icon: <IconUserSearch size={13} /> },
  get_artist_works: { label: '作品列表', icon: <IconListDetails size={13} /> },
  collect_tracks: { label: '候选收集', icon: <IconListNumbers size={13} /> },
  import_url: { label: '链接导入', icon: <IconLink size={13} /> },
  web_fetch: { label: '读取网页', icon: <IconFileText size={13} /> },
  web_search_batch: { label: '批量联网搜索', icon: <IconWorld size={13} /> },
};

function ToolCardShell({
  icon,
  title,
  subtitle,
  running,
  error,
  children,
  footer,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: React.ReactNode;
  running?: boolean;
  error?: string;
  children?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Stack gap={6} className="agent-tool-card">
      <Group gap={6} wrap="nowrap">
        {running ? <Loader size={13} /> : icon}
        <Text size="sm" fw={600}>
          {title}
        </Text>
        {subtitle && (
          <Text size="xs" c="dimmed" truncate style={{ flex: 1, minWidth: 0 }}>
            {subtitle}
          </Text>
        )}
      </Group>
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
      {running && (
        <Group gap={6} wrap="nowrap">
          <Loader size={14} />
          <Text size="xs" c="dimmed">
            正在执行工具调用…（联网检索可能需要几秒）
          </Text>
        </Group>
      )}
      {children}
      {footer}
    </Stack>
  );
}

/** 工具卡里的整组操作：入队 / 下一首 / 建歌单 / 下载。 */
function TrackBatchActions({ items }: { items: SlimMusicItem[] }) {
  const [playlistModal, setPlaylistModal] = useState(false);
  const [playlistName, setPlaylistName] = useState('');

  const batchDownload = () => {
    void Promise.allSettled(items.map((item) => api.download(item as MusicItem))).then((rs) => {
      const failed = rs.filter((r) => r.status === 'rejected').length;
      if (failed > 0) notifyError('批量下载', `${items.length - failed} 成功 / ${failed} 失败`);
      else notifyInfo('批量下载', `${items.length} 首已加入下载队列`);
    });
  };

  const createPlaylist = async () => {
    const name = playlistName.trim();
    if (!name) return;
    try {
      const playlist = await api.createPlaylist(name);
      await api.addToPlaylist(playlist.id, items as MusicItem[]);
      notifyInfo('已建歌单', `「${name}」已写入 ${items.length} 首`);
      setPlaylistModal(false);
      setPlaylistName('');
    } catch (err) {
      notifyError('建歌单失败', err);
    }
  };

  return (
    <>
      <Group justify="flex-end" gap="xs">
        <Tooltip label="整组加入播放队列">
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconListNumbers size={12} />}
            onClick={() =>
              api.queueAdd(items as MusicItem[]).catch((err) => notifyError('加入队列失败', err))
            }
          >
            入队（{items.length}）
          </Button>
        </Tooltip>
        <Tooltip label="整组插到下一首">
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconPlayerSkipForward size={12} />}
            onClick={() =>
              api.queueAdd(items as MusicItem[], true).catch((err) => notifyError('下一首失败', err))
            }
          >
            下一首
          </Button>
        </Tooltip>
        <Tooltip label="整组建为新歌单">
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconPlaylistAdd size={12} />}
            onClick={() => setPlaylistModal(true)}
          >
            建歌单
          </Button>
        </Tooltip>
        <Tooltip label="批量下载到本地">
          <Button
            size="compact-xs"
            variant="light"
            leftSection={<IconDeviceFloppy size={12} />}
            onClick={batchDownload}
          >
            下载
          </Button>
        </Tooltip>
      </Group>
      <Modal opened={playlistModal} onClose={() => setPlaylistModal(false)} title="整组建歌单" size="sm">
        <Stack>
          <TextInput
            label="歌单名"
            placeholder="比如：最近的术力口翻唱"
            value={playlistName}
            onChange={(e) => setPlaylistName(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void createPlaylist();
            }}
            autoFocus
          />
          <Group justify="flex-end">
            <Button variant="default" size="sm" onClick={() => setPlaylistModal(false)}>
              取消
            </Button>
            <Button size="sm" disabled={!playlistName.trim()} onClick={() => void createPlaylist()}>
              创建并写入 {items.length} 首
            </Button>
          </Group>
        </Stack>
      </Modal>
    </>
  );
}

/** 音乐条目工具卡片：search_music / get_artist_works / import_url 共用。 */
export function MusicToolCard(props: ToolCallMessagePartProps) {
  const meta = TOOL_META[props.toolName] ?? { label: props.toolName, icon: null };
  const query = (props.args as { query?: string; name?: string; url?: string; title?: string }).query
    ?? (props.args as { name?: string }).name
    ?? (props.args as { url?: string }).url
    ?? (props.args as { title?: string }).title
    ?? ((props.args as { queries?: string[] }).queries?.join(' / ') ?? '');
  const pageArg = (props.args as { page?: unknown }).page;
  const subtitle =
    typeof pageArg === 'number' && pageArg > 1
      ? `${query}${query ? ' · ' : ''}第 ${pageArg} 页`
      : query;
  const result = props.result as
    | {
        items?: SlimMusicItem[];
        error?: string;
        page?: number;
        pageSize?: number;
        total?: number;
        hasMore?: boolean;
        nextPage?: number;
        truncated?: boolean;
      }
    | undefined;
  const items = result?.items ?? [];
  const page = typeof result?.page === 'number' ? result.page : undefined;
  const hasMore = result?.hasMore === true;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const [expanded, setExpanded] = useState(false);
  const visibleItems = expanded ? items : items.slice(0, PREVIEW_ITEMS);

  return (
    <ToolCardShell
      icon={meta.icon}
      title={meta.label}
      subtitle={subtitle}
      running={running}
      error={error}
      footer={
        items.length > 0 ? (
          <Stack gap={4}>
            {hasMore ? (
              <Text size="xs" c="dimmed" ta="right">
                {page != null ? `第 ${page} 页 · 还有更多` : '还有更多'}
              </Text>
            ) : result?.truncated ? (
              <Text size="xs" c="dimmed" ta="right">
                仅展示前 {items.length} 条
              </Text>
            ) : null}
            <TrackBatchActions items={items} />
          </Stack>
        ) : undefined
      }
    >
      {!error && (
        <Stack gap={2}>
          {visibleItems.map((item) => (
            <TrackListItem key={`${item.platform}:${item.id}`} item={item as MusicItem} compact />
          ))}
          {items.length > PREVIEW_ITEMS && (
            <Button
              size="compact-xs"
              variant="subtle"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : `展开全部 ${items.length} 条`}
            </Button>
          )}
          {!running && items.length === 0 && (
            <Text size="xs" c="dimmed">
              无结果
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** search_artists 工具卡片：歌手/UP 主/频道 + 内联展开作品。 */
export function ArtistSearchToolCard(props: ToolCallMessagePartProps) {
  const query = (props.args as { query?: string }).query ?? '';
  const result = props.result as
    | { artists?: SlimArtistItem[]; error?: string; truncated?: boolean }
    | undefined;
  const artists = result?.artists ?? [];
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const preview = useChannelPreview();
  const pluginMeta = usePluginMeta();
  const [active, setActive] = useState<string | null>(null);
  const [works, setWorks] = useState<MusicItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [worksError, setWorksError] = useState<string | null>(null);

  const toggleWorks = (artist: SlimArtistItem) => {
    const key = `${artist.platform}:${artist.id}`;
    if (active === key) {
      setActive(null);
      setWorks([]);
      setWorksError(null);
      return;
    }
    setActive(key);
    setWorks([]);
    setWorksError(null);
    setLoading(true);
    api
      .artistWorks(artist as ArtistItem, 1)
      .then((page) => setWorks(page.data))
      .catch((err) => setWorksError(err instanceof Error ? err.message : String(err)))
      .finally(() => setLoading(false));
  };

  return (
    <ToolCardShell
      icon={<IconUserSearch size={13} />}
      title="歌手/频道搜索"
      subtitle={query}
      running={running}
      error={error}
    >
      {!error && (
        <Stack gap={4}>
          {artists.slice(0, PREVIEW_ITEMS).map((artist) => {
            const key = `${artist.platform}:${artist.id}`;
            const expanded = active === key;
            const target: ChannelTarget = {
              platform: artist.platform,
              id: artist.id,
              name: artist.name,
              ...(artist.avatar ? { avatar: artist.avatar } : {}),
              ...(artist.description ? { description: artist.description } : {}),
              ...(artist.fans !== undefined ? { fans: artist.fans } : {}),
              ...(artist.worksCount !== undefined ? { worksCount: artist.worksCount } : {}),
              ...(artist.kind ? { kind: artist.kind } : {}),
            };
            const href = channelUrl(target);
            const meta = pluginMeta[artist.platform];
            const canPreview = meta?.capabilities
              ? meta.capabilities.includes('getArtistWorks')
              : artist.kind !== 'rss';
            const subscriptionKind = artist.kind ?? meta?.subscriptionTarget?.kind;
            const openChannel = (event: React.MouseEvent<HTMLAnchorElement>) => {
              if (!preview || !isPlainLeftClick(event)) return;
              event.preventDefault();
              preview.open(target);
            };
            return (
              <div key={key}>
                <Group gap={8} wrap="nowrap" py={2} align="flex-start">
                  {canPreview ? (
                    <a href={href} onClick={openChannel} aria-label={`打开 ${artist.name}`}>
                      <Avatar
                        src={artist.avatar}
                        size={36}
                        radius="md"
                        imageProps={{ referrerPolicy: 'no-referrer' }}
                      >
                        {artist.name.slice(0, 1)}
                      </Avatar>
                    </a>
                  ) : (
                    <Avatar
                      src={artist.avatar}
                      size={36}
                      radius="md"
                      imageProps={{ referrerPolicy: 'no-referrer' }}
                    >
                      {artist.name.slice(0, 1)}
                    </Avatar>
                  )}
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <Group gap={6} wrap="nowrap">
                      {canPreview ? (
                        <a href={href} onClick={openChannel} style={{ color: 'inherit', minWidth: 0 }}>
                          <Text size="sm" fw={600} truncate>
                            {artist.name}
                          </Text>
                        </a>
                      ) : (
                        <Text size="sm" fw={600} truncate>
                          {artist.name}
                        </Text>
                      )}
                      <Badge size="xs" variant="light" color="gray" radius="sm">
                        {artist.platform}
                      </Badge>
                    </Group>
                    <Text size="xs" c="dimmed" lineClamp={2}>
                      {[
                        artist.fans !== undefined ? `${Math.round(artist.fans / 10000)} 万粉丝` : '',
                        artist.worksCount !== undefined ? `${artist.worksCount} 作品` : '',
                        artist.description ?? '',
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                    {canPreview && (
                      <Text component="a" href={href} onClick={openChannel} size="xs" c="grape.6" fw={500}>
                        查看节目 →
                      </Text>
                    )}
                  </div>
                  <Stack gap={4} align="flex-end">
                    {subscriptionKind && (
                      <SubscribeChannelButton
                        artist={artist}
                        kind={subscriptionKind}
                        size="compact-xs"
                      />
                    )}
                    <Button size="compact-xs" variant="subtle" onClick={() => toggleWorks(artist)}>
                      {expanded ? '收起' : '内联作品'}
                    </Button>
                  </Stack>
                </Group>
                {expanded && (
                  <Stack gap={2} pl={8}>
                    {loading && (
                      <Text size="xs" c="dimmed">
                        作品加载中…
                      </Text>
                    )}
                    {worksError && (
                      <Text size="xs" c="red">
                        作品加载失败：{worksError}
                      </Text>
                    )}
                    {works.slice(0, 8).map((item) => (
                      <TrackListItem key={`${item.platform}:${item.id}`} item={item} compact />
                    ))}
                  </Stack>
                )}
              </div>
            );
          })}
          {!running && artists.length === 0 && (
            <Text size="xs" c="dimmed">
              无结果
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

interface TrackProfileView {
  source?: 'metadata' | 'hybrid' | 'audio';
  canonicalTitle: string;
  genres: string[];
  moods: string[];
  scenes: string[];
  tags: string[];
  vocal: 'human' | 'synthetic' | 'instrumental' | 'unknown';
  aiCover?: boolean;
  confidence: 'high' | 'medium' | 'low';
  sources: string[];
  notes: string[];
  audio?: {
    bpm: number;
    rhythmScore: number;
    styleTags: string[];
    moods: string[];
  };
}

function ProfileBadges({ profile }: { profile: TrackProfileView }) {
  const labels = [
    ...profile.genres,
    ...profile.moods,
    ...profile.scenes,
    ...(profile.audio ? [`BPM ${profile.audio.bpm}`, `节奏 ${Math.round(profile.audio.rhythmScore * 100)}`] : []),
    profile.aiCover ? 'AI 翻唱' : profile.vocal === 'synthetic' ? '合成音原曲' : profile.vocal === 'human' ? '真人' : '',
    `置信度 ${profile.confidence}`,
  ].filter(Boolean);
  return (
    <Group gap={4} wrap="wrap">
      {labels.map((label, index) => (
        <Badge key={`${label}-${index}`} size="xs" variant="light" color="gray">
          {label}
        </Badge>
      ))}
    </Group>
  );
}

/** analyze_track 工具卡：曲风画像（不上播放列表）。 */
export function AnalyzeTrackToolCard(props: ToolCallMessagePartProps) {
  const result = props.result as
    | { seed?: SlimMusicItem; profile?: TrackProfileView; notes?: string; error?: string }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="曲风分析"
      subtitle={result?.seed ? `${result.seed.title} — ${result.seed.artist}` : ''}
      running={running}
      error={error}
    >
      {result?.profile && (
        <Stack gap={5}>
          <ProfileBadges profile={result.profile} />
          {result.profile.notes.length > 0 && (
            <Text size="xs" c="dimmed">
              {result.profile.notes.join('；')}
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** taste_profile：口味摘要 + 自动画像。 */
export function TasteProfileToolCard(props: ToolCallMessagePartProps) {
  const result = props.result as
    | {
        summary?: string;
        favoriteArtists?: string[];
        maleExceptions?: string[];
        explorationRatio?: number;
        auto?: { topArtists?: Array<{ name: string; count: number }>; liked?: Array<{ title: string; artist: string }> };
        error?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="品味档案"
      subtitle={result?.summary?.slice(0, 80)}
      running={running}
      error={props.isError ? '工具执行失败' : result?.error}
    >
      {result && (
        <Stack gap={4}>
          {result.favoriteArtists && result.favoriteArtists.length > 0 && (
            <Text size="xs">喜欢/熟悉：{result.favoriteArtists.slice(0, 12).join('、')}</Text>
          )}
          {result.maleExceptions && result.maleExceptions.length > 0 && (
            <Text size="xs" c="dimmed">
              男声例外：{result.maleExceptions.join('、')}
            </Text>
          )}
          {result.auto?.topArtists && result.auto.topArtists.length > 0 && (
            <Text size="xs" c="dimmed">
              近期 Top：
              {result.auto.topArtists
                .slice(0, 8)
                .map((artist) => `${artist.name}(${artist.count})`)
                .join('、')}
            </Text>
          )}
          {result.auto?.liked && result.auto.liked.length > 0 && (
            <Text size="xs" c="dimmed">
              最近点赞：
              {result.auto.liked
                .slice(0, 4)
                .map((item) => `${item.title} — ${item.artist}`)
                .join('；')}
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

interface LibraryItemView extends SlimMusicItem {
  sources?: Array<'local' | 'download'>;
  hasLyrics?: boolean;
  addedAt?: string;
  playedAt?: string;
}

interface PlaylistSummaryView {
  id: number;
  name: string;
  itemCount: number;
}

interface LibraryResultView {
  action?: 'overview' | 'search' | 'playlist' | 'recent';
  local?: { tracks: number; albums: number; artists: number; missing: number };
  downloads?: { tracks: number };
  playlistTotal?: number;
  playlists?: PlaylistSummaryView[];
  subscriptions?: { groups: number; sources: number; unread: number };
  scope?: 'local' | 'downloads' | 'all';
  query?: string;
  artist?: string;
  playlist?: PlaylistSummaryView;
  needsChoice?: boolean;
  items?: LibraryItemView[];
  total?: number;
  offset?: number;
  limit?: number;
  hasMore?: boolean;
  nextOffset?: number;
  error?: string;
}

function librarySourceLabel(item: LibraryItemView): string | null {
  if (item.sources?.includes('local')) return '本地';
  if (item.sources?.includes('download')) return '已下载';
  return null;
}

function formatShortPlayedAt(value: string | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

/** library 工具卡：个人库概况 / 搜索 / 歌单 / 最近播放。 */
export function LibraryToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as {
    action?: string;
    scope?: string;
    query?: string;
    playlistName?: string;
    playlistId?: number;
  };
  const result = props.result as LibraryResultView | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const action = result?.action ?? args.action ?? 'overview';
  const items = result?.items ?? [];
  const [expanded, setExpanded] = useState(false);
  const visibleItems = expanded ? items : items.slice(0, PREVIEW_ITEMS);
  const searchQuery = result?.query ?? args.query ?? '';
  const subtitle =
    action === 'overview'
      ? '个人库概况'
      : action === 'search'
        ? `${result?.scope ?? args.scope ?? 'all'}${searchQuery ? ` · ${searchQuery}` : ''}`
        : action === 'recent'
          ? '最近播放'
          : result?.playlist
            ? `歌单「${result.playlist.name}」`
            : args.playlistName
              ? `歌单 · ${args.playlistName}`
              : '全部歌单';

  return (
    <ToolCardShell
      icon={action === 'recent' ? <IconClock size={13} /> : <IconListDetails size={13} />}
      title="个人音乐库"
      subtitle={subtitle}
      running={running}
      error={error}
      footer={items.length > 0 ? <TrackBatchActions items={items} /> : undefined}
    >
      {!error && action === 'overview' && result?.local && (
        <Stack gap={8}>
          <Group gap={5} wrap="wrap">
            <Badge size="xs" variant="light" color="grape">
              本地 {result.local.tracks} 首
            </Badge>
            <Badge size="xs" variant="light" color="gray">
              专辑 {result.local.albums}
            </Badge>
            <Badge size="xs" variant="light" color="gray">
              歌手 {result.local.artists}
            </Badge>
            {result.local.missing > 0 && (
              <Badge size="xs" variant="light" color="orange">
                缺失 {result.local.missing}
              </Badge>
            )}
            <Badge size="xs" variant="light" color="teal">
              已下载 {result.downloads?.tracks ?? 0}
            </Badge>
            <Badge size="xs" variant="light" color="blue">
              歌单 {result.playlistTotal ?? 0}
            </Badge>
            {result.subscriptions && (
              <Badge size="xs" variant="light" color="pink">
                订阅 {result.subscriptions.sources} 源
                {result.subscriptions.unread > 0 ? ` · ${result.subscriptions.unread} 未读` : ''}
              </Badge>
            )}
          </Group>
          {(result.playlists?.length ?? 0) > 0 && (
            <Stack gap={2}>
              {result.playlists!.map((playlist) => (
                <Group key={playlist.id} gap={6} wrap="nowrap">
                  <Text size="sm" fw={600} truncate style={{ flex: 1, minWidth: 0 }}>
                    {playlist.name}
                  </Text>
                  <Badge size="xs" variant="light" color="gray">
                    #{playlist.id}
                  </Badge>
                  <Text size="xs" c="dimmed">
                    {playlist.itemCount} 首
                  </Text>
                </Group>
              ))}
            </Stack>
          )}
        </Stack>
      )}

      {!error && action === 'playlist' && !result?.playlist && (
        <Stack gap={6}>
          {result?.needsChoice && (
            <Text size="xs" c="orange.6">
              找到 {result.playlistTotal ?? 0} 个名字匹配的歌单，需要先确认是哪一个；不会自动猜。
            </Text>
          )}
          {(result?.playlists?.length ?? 0) > 0 ? (
            <Stack gap={2}>
              {result!.playlists!.map((playlist) => (
                <Group key={playlist.id} gap={6} wrap="nowrap">
                  <Text size="sm" fw={600} truncate style={{ flex: 1, minWidth: 0 }}>
                    {playlist.name}
                  </Text>
                  <Badge size="xs" variant="light" color="gray">
                    #{playlist.id}
                  </Badge>
                  <Text size="xs" c="dimmed">
                    {playlist.itemCount} 首
                  </Text>
                </Group>
              ))}
            </Stack>
          ) : (
            !result?.needsChoice &&
            !running && (
              <Text size="xs" c="dimmed">
                没有歌单。
              </Text>
            )
          )}
        </Stack>
      )}

      {!error && action !== 'overview' && items.length > 0 && (
        <Stack gap={2}>
          <Text size="xs" c="dimmed">
            {action === 'recent'
              ? `共 ${result?.total ?? items.length} 条记录`
              : action === 'playlist'
                ? `共 ${result?.total ?? items.length} 首`
                : `共 ${result?.total ?? items.length} 条结果`}
          </Text>
          {visibleItems.map((item) => {
            const playedAt = formatShortPlayedAt(item.playedAt);
            const source = librarySourceLabel(item);
            return (
              <TrackListItem
                key={`${item.platform}:${item.id}`}
                item={item as MusicItem}
                compact
                status={
                  item.hasLyrics ? (
                    <Badge size="xs" variant="light" color="teal">
                      词
                    </Badge>
                  ) : undefined
                }
                trailing={
                  playedAt || source ? (
                    <Group gap={4} wrap="nowrap">
                      {source && (
                        <Badge size="xs" variant="light" color="gray">
                          {source}
                        </Badge>
                      )}
                      {playedAt && (
                        <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
                          {playedAt}
                        </Text>
                      )}
                    </Group>
                  ) : undefined
                }
              />
            );
          })}
          {items.length > PREVIEW_ITEMS && (
            <Button
              size="compact-xs"
              variant="subtle"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : `展开全部 ${items.length} 条`}
            </Button>
          )}
        </Stack>
      )}

      {!error &&
        !running &&
        action !== 'overview' &&
        items.length === 0 &&
        !(action === 'playlist' && !result?.playlist) && (
          <Text size="xs" c="dimmed">
            {action === 'recent'
              ? '暂无播放记录。'
              : action === 'playlist'
                ? '歌单为空。'
                : '没有匹配条目。'}
          </Text>
        )}
    </ToolCardShell>
  );
}

interface SubscriptionSourceView {
  id: number;
  platform: string;
  kind: string;
  target_id: string;
  name: string;
  unreadCount?: number;
  enabled?: number;
  last_error?: string | null;
}

interface SubscriptionGroupView {
  id: number;
  name: string;
  unreadCount: number;
  targets: SubscriptionSourceView[];
}

interface SubscriptionsResultView {
  action?: 'list' | 'updates' | 'check';
  overview?: {
    groups?: SubscriptionGroupView[];
    standalone?: SubscriptionSourceView[];
    unreadTotal?: number;
  };
  updates?: Array<{
    id: number;
    subscription_id: number;
    subscription_name?: string;
    platform: string;
    track_id: string;
    title: string;
    artist: string;
    published_at?: number | null;
    read_at?: string | null;
    source_count?: number;
  }>;
  result?: unknown;
  error?: string;
}

function SubscriptionSourceRow({ source }: { source: SubscriptionSourceView }) {
  return (
    <Group gap={6} wrap="nowrap" align="flex-start">
      <div style={{ flex: 1, minWidth: 0 }}>
        <Text size="sm" fw={600} truncate>
          {source.name}
        </Text>
        <Text size="xs" c="dimmed" truncate>
          {source.platform}/{source.kind} · {source.target_id} · 订阅 #{source.id}
          {source.enabled === 0 ? ' · 已停用' : ''}
          {source.last_error ? ` · ${source.last_error}` : ''}
        </Text>
      </div>
      {(source.unreadCount ?? 0) > 0 && (
        <Badge size="xs" variant="light" color="pink">
          {source.unreadCount} 未读
        </Badge>
      )}
    </Group>
  );
}

/** subscriptions 工具卡：人物组/来源、更新流与检查结果。 */
export function SubscriptionsToolCard(props: ToolCallMessagePartProps) {
  const result = props.result as SubscriptionsResultView | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const action = result?.action ?? 'list';
  const groups = result?.overview?.groups ?? [];
  const standalone = result?.overview?.standalone ?? [];
  const updates = result?.updates ?? [];

  return (
    <ToolCardShell
      icon={<IconRss size={13} />}
      title="我的订阅"
      subtitle={
        action === 'list'
          ? `未读 ${result?.overview?.unreadTotal ?? 0}`
          : action === 'updates'
            ? `${updates.length} 条更新`
            : '检查结果'
      }
      running={running}
      error={error}
    >
      {!error && action === 'list' && (
        <Stack gap={8}>
          {groups.map((group) => (
            <Stack key={group.id} gap={3}>
              <Group gap={6} wrap="nowrap">
                <Text size="sm" fw={700} truncate style={{ flex: 1, minWidth: 0 }}>
                  {group.name}
                </Text>
                {group.unreadCount > 0 && (
                  <Badge size="xs" variant="light" color="pink">
                    {group.unreadCount} 未读
                  </Badge>
                )}
              </Group>
              {group.targets.map((source) => (
                <SubscriptionSourceRow key={source.id} source={source} />
              ))}
            </Stack>
          ))}
          {standalone.length > 0 && (
            <Stack gap={3}>
              <Text size="xs" c="dimmed" fw={600}>
                未分组来源
              </Text>
              {standalone.map((source) => (
                <SubscriptionSourceRow key={source.id} source={source} />
              ))}
            </Stack>
          )}
          {!running && groups.length === 0 && standalone.length === 0 && (
            <Text size="xs" c="dimmed">
              还没有订阅。
            </Text>
          )}
        </Stack>
      )}

      {!error && action === 'updates' && (
        <Stack gap={4}>
          {updates.slice(0, PREVIEW_ITEMS).map((update) => (
            <Group key={update.id} gap={6} wrap="nowrap" align="flex-start">
              <div style={{ flex: 1, minWidth: 0 }}>
                <Text size="sm" fw={600} truncate>
                  {update.title}
                </Text>
                <Text size="xs" c="dimmed" truncate>
                  {update.artist}
                  {update.subscription_name ? ` · ${update.subscription_name}` : ''}
                  {update.published_at
                    ? ` · ${new Date(update.published_at * 1000).toLocaleDateString('zh-CN')}`
                    : ''}
                </Text>
              </div>
              {!update.read_at && (
                <Badge size="xs" variant="light" color="pink">
                  未读
                </Badge>
              )}
            </Group>
          ))}
          {updates.length > PREVIEW_ITEMS && (
            <Text size="xs" c="dimmed">
              仅展示前 {PREVIEW_ITEMS} 条
            </Text>
          )}
          {updates.length === 0 && !running && (
            <Text size="xs" c="dimmed">
              没有符合条件的更新。
            </Text>
          )}
        </Stack>
      )}

      {!error && action === 'check' && (
        <Text size="xs" c="dimmed">
          {result?.result ? JSON.stringify(result.result).slice(0, 500) : '检查完成'}
        </Text>
      )}
    </ToolCardShell>
  );
}

interface WebSearchResultItem {
  title: string;
  url: string;
  snippet: string;
  publishedAt?: string;
}

/** web_search 工具卡片：联网线索列表。 */
export function WebSearchToolCard(props: ToolCallMessagePartProps) {
  const query = (props.args as { query?: string }).query ?? '';
  const result = props.result as
    | {
        results?: WebSearchResultItem[];
        page?: number;
        pageSize?: number;
        total?: number;
        hasMore?: boolean;
        nextPage?: number;
        cached?: boolean;
        error?: string;
      }
    | undefined;
  const results = result?.results ?? [];
  const page = typeof result?.page === 'number' ? result.page : undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;

  return (
    <ToolCardShell
      icon={<IconWorld size={13} />}
      title="联网搜索"
      subtitle={query}
      running={running}
      error={error}
    >
      {!error && (
        <Stack gap={4}>
          {page != null && (
            <Group gap={6} wrap="nowrap">
              <Badge size="xs" variant="light" color="gray">
                第 {page} 页
              </Badge>
              {result?.total != null && (
                <Text size="xs" c="dimmed">
                  共 {result.total} 条
                </Text>
              )}
              {result?.cached && (
                <Badge size="xs" variant="light" color="blue">
                  缓存
                </Badge>
              )}
            </Group>
          )}
          {results.length > 0 && (
            <Stack gap={4}>
              {results.map((r) => (
                <div key={r.url}>
                  <Text size="sm" lh={1.4}>
                    <a href={r.url} target="_blank" rel="noreferrer">
                      {r.title || r.url}
                    </a>
                    {r.publishedAt && (
                      <Badge size="xs" variant="light" color="gray" ml={6}>
                        {r.publishedAt.slice(0, 10)}
                      </Badge>
                    )}
                  </Text>
                  <Text size="xs" c="dimmed" lineClamp={2}>
                    {r.snippet}
                  </Text>
                </div>
              ))}
            </Stack>
          )}
          {result?.hasMore && (
            <Text size="xs" c="dimmed">
              还有更多（可继续翻页）
            </Text>
          )}
          {!running && results.length === 0 && (
            <Text size="xs" c="dimmed">
              无结果
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** 批量联网搜索工具卡片：按查询分组展示当前页线索。 */
export function WebSearchBatchToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { queries?: Array<{ query?: string; page?: number }> };
  const result = props.result as
    | {
        results?: Array<{
          query: string;
          results?: WebSearchResultItem[];
          page?: number;
          total?: number;
          hasMore?: boolean;
          nextPage?: number;
          cached?: boolean;
          error?: string;
        }>;
        error?: string;
      }
    | undefined;
  const groups = result?.results ?? [];
  const queryCount = groups.length || args.queries?.length || 0;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const visibleLimit = 2;

  return (
    <ToolCardShell
      icon={<IconWorld size={13} />}
      title="批量联网搜索"
      subtitle={queryCount > 0 ? `${queryCount} 个查询` : ''}
      running={running}
      error={error}
    >
      {!error && (
        <Stack gap={8}>
          {groups.map((group, groupIndex) => {
            const allResults = group.results ?? [];
            const isExpanded = expanded[groupIndex] === true;
            const visible = isExpanded ? allResults : allResults.slice(0, visibleLimit);
            return (
              <Stack key={`${group.query}:${groupIndex}`} gap={3}>
                <Group gap={6} wrap="nowrap">
                  <Text size="xs" fw={600} style={{ flex: 1, minWidth: 0 }} truncate>
                    {group.query}
                  </Text>
                  {group.error ? (
                    <Badge size="xs" variant="light" color="red">
                      失败
                    </Badge>
                  ) : (
                    <>
                      {group.page != null && (
                        <Badge size="xs" variant="light" color="gray">
                          第 {group.page} 页
                        </Badge>
                      )}
                      {group.total != null && (
                        <Text size="xs" c="dimmed">
                          共 {group.total} 条
                        </Text>
                      )}
                      {group.hasMore && (
                        <Badge size="xs" variant="light" color="gray">
                          还有更多{group.nextPage != null ? `（page=${group.nextPage}）` : ''}
                        </Badge>
                      )}
                      {group.cached && (
                        <Badge size="xs" variant="light" color="blue">
                          缓存
                        </Badge>
                      )}
                    </>
                  )}
                </Group>
                {group.error ? (
                  <Text size="xs" c="red">
                    {group.error}
                  </Text>
                ) : (
                  <>
                    {visible.map((r) => (
                      <div key={r.url}>
                        <Text size="sm" lh={1.35}>
                          <a href={r.url} target="_blank" rel="noreferrer">
                            {r.title || r.url}
                          </a>
                          {r.publishedAt && (
                            <Badge size="xs" variant="light" color="gray" ml={6}>
                              {r.publishedAt.slice(0, 10)}
                            </Badge>
                          )}
                        </Text>
                        <Text size="xs" c="dimmed" lineClamp={2}>
                          {r.snippet}
                        </Text>
                      </div>
                    ))}
                    {allResults.length > visibleLimit && (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, [groupIndex]: !isExpanded }))
                        }
                      >
                        {isExpanded ? '收起' : `展开全部 ${allResults.length} 条`}
                      </Button>
                    )}
                    {!running && allResults.length === 0 && (
                      <Text size="xs" c="dimmed">
                        无结果
                      </Text>
                    )}
                  </>
                )}
              </Stack>
            );
          })}
          {!running && groups.length === 0 && (
            <Text size="xs" c="dimmed">
              无结果
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** 批量音乐搜索工具卡片：按查询分组展示当前页条目（每组默认折叠到前几条）。 */
export function MusicBatchToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { queries?: Array<{ query?: string; page?: number }> };
  const result = props.result as
    | {
        results?: Array<{
          query: string;
          items?: SlimMusicItem[];
          page?: number;
          hasMore?: boolean;
          error?: string;
        }>;
        error?: string;
      }
    | undefined;
  const groups = result?.results ?? [];
  const queryCount = groups.length || args.queries?.length || 0;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const [expanded, setExpanded] = useState<Record<number, boolean>>({});
  const visibleLimit = 3;

  return (
    <ToolCardShell
      icon={<IconSearch size={13} />}
      title="批量音乐搜索"
      subtitle={queryCount > 0 ? `${queryCount} 个查询` : ''}
      running={running}
      error={error}
    >
      {!error && (
        <Stack gap={8}>
          {groups.map((group, groupIndex) => {
            const allItems = group.items ?? [];
            const isExpanded = expanded[groupIndex] === true;
            const visible = isExpanded ? allItems : allItems.slice(0, visibleLimit);
            return (
              <Stack key={`${group.query}:${groupIndex}`} gap={3}>
                <Group gap={6} wrap="nowrap">
                  <Text size="xs" fw={600} style={{ flex: 1, minWidth: 0 }} truncate>
                    {group.query}
                  </Text>
                  {group.error ? (
                    <Badge size="xs" variant="light" color="red">
                      失败
                    </Badge>
                  ) : (
                    group.page != null && (
                      <Badge size="xs" variant="light" color="gray">
                        第 {group.page} 页{group.hasMore ? ' · 还有更多' : ''}
                      </Badge>
                    )
                  )}
                </Group>
                {group.error ? (
                  <Text size="xs" c="red">
                    {group.error}
                  </Text>
                ) : (
                  <>
                    {visible.map((item, itemIndex) => (
                      <TrackListItem
                        key={`${groupIndex}:${item.platform}:${item.id}:${itemIndex}`}
                        item={item as MusicItem}
                        compact
                      />
                    ))}
                    {allItems.length > visibleLimit && (
                      <Button
                        size="compact-xs"
                        variant="subtle"
                        style={{ alignSelf: 'flex-start' }}
                        onClick={() =>
                          setExpanded((prev) => ({ ...prev, [groupIndex]: !isExpanded }))
                        }
                      >
                        {isExpanded ? '收起' : `展开全部 ${allItems.length} 条`}
                      </Button>
                    )}
                    {!running && allItems.length === 0 && (
                      <Text size="xs" c="dimmed">
                        无结果
                      </Text>
                    )}
                  </>
                )}
              </Stack>
            );
          })}
          {!running && groups.length === 0 && (
            <Text size="xs" c="dimmed">
              无结果
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** web_fetch 工具卡片：读取到的网页标题/URL/正文预览。 */
export function WebFetchToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { url?: string; maxChars?: number };
  const result = props.result as
    | {
        url?: string;
        finalUrl?: string;
        status?: number;
        title?: string;
        content?: string;
        totalChars?: number;
        truncated?: boolean;
        error?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const content = result?.content ?? '';
  const [expanded, setExpanded] = useState(false);
  const previewLimit = 1200;
  const visibleContent =
    expanded || content.length <= previewLimit
      ? content
      : `${content.slice(0, previewLimit)}…`;
  const displayUrl = result?.finalUrl ?? result?.url ?? args.url ?? '';
  // 只有成功读取且经服务端校验的 finalUrl 才可点击；失败/运行中只显示纯文本，避免 javascript: 等链接协议注入。
  const safeUrl =
    result !== undefined &&
    !result.error &&
    typeof result.finalUrl === 'string' &&
    /^https?:\/\//i.test(result.finalUrl)
      ? result.finalUrl
      : null;
  const title = result?.title?.trim() || '网页读取';

  return (
    <ToolCardShell
      icon={<IconFileText size={13} />}
      title={title}
      subtitle={
        safeUrl ? (
          <a href={safeUrl} target="_blank" rel="noreferrer">
            {safeUrl}
          </a>
        ) : (
          displayUrl
        )
      }
      running={running}
      error={error}
    >
      {!error && result !== undefined && (
        <Stack gap={4}>
          <Group gap={6} wrap="nowrap">
            {result.status != null && (
              <Badge size="xs" variant="light" color="gray">
                HTTP {result.status}
              </Badge>
            )}
            {result.totalChars != null && (
              <Text size="xs" c="dimmed">
                共 {result.totalChars} 字符
              </Text>
            )}
            {result.truncated && (
              <Badge size="xs" variant="light" color="yellow">
                已截断
              </Badge>
            )}
          </Group>
          {content ? (
            <>
              <Text
                size="xs"
                style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', lineHeight: 1.45 }}
              >
                {visibleContent}
              </Text>
              {content.length > previewLimit && (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  style={{ alignSelf: 'flex-start' }}
                  onClick={() => setExpanded((value) => !value)}
                >
                  {expanded ? '收起正文' : `展开全文（${content.length} 字）`}
                </Button>
              )}
            </>
          ) : (
            <Text size="xs" c="dimmed">
              （正文为空）
            </Text>
          )}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** listenbrainz_similar 工具卡片：相似艺人线索（候选用，需回 search_music 验证可播放）。 */
export function ListenbrainzSimilarToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { artist?: string };
  const result = props.result as
    | {
        artists?: { name: string; match?: number; type?: string; comment?: string; from?: string }[];
        seedArtists?: { name: string; error?: string }[];
        notes?: string;
        errors?: Record<string, string>;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error =
    props.isError
      ? '工具执行失败'
      : result?.errors && Object.keys(result.errors).length > 0
        ? Object.values(result.errors)[0]
        : undefined;
  const artists = result?.artists ?? [];

  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="ListenBrainz 相似艺人"
      subtitle={args.artist ?? ''}
      running={running}
      error={error}
    >
      {!error && artists.length > 0 && (
        <Stack gap={2}>
          {artists.map((a) => (
            <Group key={a.name} gap={6} wrap="nowrap">
              <Text size="sm" style={{ flex: 1, minWidth: 0 }} truncate>
                {a.name}
                {a.type && (
                  <Text span size="xs" c="dimmed">
                    {' '}
                    · {a.type}
                  </Text>
                )}
              </Text>
              {a.from && (
                <Badge size="xs" variant="light" color="gray">
                  来自 {a.from}
                </Badge>
              )}
              {a.match !== undefined && (
                <Badge size="xs" variant="light" color="gray">
                  相似度 {Math.round(a.match * 100)}%
                </Badge>
              )}
            </Group>
          ))}
        </Stack>
      )}
      {!error && result?.notes && (
        <Text size="xs" c="dimmed">
          {result.notes}
        </Text>
      )}
      {!error && !running && artists.length === 0 && (
        <Text size="xs" c="dimmed">
          无结果
        </Text>
      )}
    </ToolCardShell>
  );
}

interface ApprovalArgs {
  name?: string;
  playlistId?: number;
  items?: SlimMusicItem[];
  quality?: string;
}

const WRITE_TOOL_LABEL: Record<string, string> = {
  create_playlist: '创建歌单',
  add_to_playlist: '加入歌单',
  enqueue: '加入播放队列',
  play_next: '下一首播放',
  play_now: '立即播放',
  download_tracks: '批量下载',
};

function approvalSummary(toolName: string, args: ApprovalArgs): string {
  const items = args.items ?? [];
  switch (toolName) {
    case 'create_playlist':
      return `歌单「${args.name ?? ''}」· ${items.length} 首`;
    case 'add_to_playlist':
      return `歌单 #${args.playlistId ?? '?'} · ${items.length} 首`;
    case 'play_now':
      return items[0] ? `${items[0].title} — ${items[0].artist}` : '1 首';
    case 'download_tracks':
      return `${items.length} 首${args.quality ? `（${args.quality}）` : ''}`;
    default:
      return `${items.length} 首`;
  }
}

/**
 * 写工具审批卡：审批状态直接来自 tool part（approval-requested/responded/output-*）。
 * 点击确认/拒绝后 respondToApproval，assistant-ui 的 sendAutomaticallyWhen 会带
 * tool-approval-response 自动发起下一次 chat，服务端原生续跑。
 */
export function ApprovalToolCard(props: ToolCallMessagePartProps) {
  const args = (props.args ?? {}) as ApprovalArgs;
  const items = args.items ?? [];
  const label = WRITE_TOOL_LABEL[props.toolName] ?? props.toolName;
  const approval = props.approval;
  const [busy, setBusy] = useState(false);
  const [declining, setDeclining] = useState(false);
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);

  const respond = async (approved: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await props.respondToApproval({
        approved,
        ...(!approved && reason.trim() ? { reason: reason.trim() } : {}),
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!approval) {
    return (
      <ToolCardShell icon={<IconCheck size={13} />} title={label} subtitle={approvalSummary(props.toolName, args)}>
        <Text size="xs" c="dimmed">
          等待工具执行…
        </Text>
      </ToolCardShell>
    );
  }

  if (approval.approved === false) {
    return (
      <ToolCardShell icon={<IconX size={13} />} title={`已拒绝：${label}`} subtitle={approvalSummary(props.toolName, args)}>
        <Badge size="sm" variant="light" color="red" leftSection={<IconX size={12} />} style={{ alignSelf: 'flex-start' }}>
          用户拒绝{approval.reason ? `：${approval.reason}` : ''}
        </Badge>
      </ToolCardShell>
    );
  }

  if (approval.approved === true) {
    const running = props.result === undefined && !props.isError;
    return (
      <ToolCardShell
        icon={<IconCheck size={13} />}
        title={`已确认：${label}`}
        subtitle={approvalSummary(props.toolName, args)}
        running={running}
        error={props.isError ? '工具执行失败' : undefined}
      >
        {!running && !props.isError && (
          <Badge size="sm" variant="light" color="green" leftSection={<IconCheck size={12} />} style={{ alignSelf: 'flex-start' }}>
            已执行
          </Badge>
        )}
      </ToolCardShell>
    );
  }

  return (
    <ToolCardShell
      icon={<IconCheck size={13} />}
      title={`待确认：${label}`}
      subtitle={approvalSummary(props.toolName, args)}
    >
      {items.length > 0 && (
        <>
          <Text size="xs" c="dimmed" style={{ cursor: 'pointer' }} onClick={() => setExpanded((v) => !v)}>
            {expanded ? '▾' : '▸'} 影响条目（{items.length}）
          </Text>
          <Collapse in={expanded}>
            <Stack gap={2} pl={4}>
              {items.slice(0, 10).map((item) => (
                <Text key={`${item.platform}:${item.id}`} size="xs" c="dimmed" truncate>
                  {item.title} — {item.artist}
                </Text>
              ))}
              {items.length > 10 && (
                <Text size="xs" c="dimmed">
                  …等共 {items.length} 首
                </Text>
              )}
            </Stack>
          </Collapse>
        </>
      )}
      {declining && (
        <TextInput
          size="xs"
          placeholder="拒绝原因（可选，会转告模型）"
          value={reason}
          onChange={(e) => setReason(e.currentTarget.value)}
        />
      )}
      {error && (
        <Text size="xs" c="red">
          {error}
        </Text>
      )}
      <Group gap="xs">
        {busy ? (
          <Loader size={16} />
        ) : declining ? (
          <>
            <Button size="compact-sm" color="red" onClick={() => void respond(false)}>
              确认拒绝
            </Button>
            <Button size="compact-sm" variant="default" onClick={() => setDeclining(false)}>
              取消
            </Button>
          </>
        ) : (
          <>
            <Button
              size="compact-sm"
              color="grape"
              leftSection={<IconCheck size={14} />}
              onClick={() => void respond(true)}
            >
              确认
            </Button>
            <Button
              size="compact-sm"
              variant="light"
              color="red"
              leftSection={<IconX size={14} />}
              onClick={() => setDeclining(true)}
            >
              拒绝
            </Button>
          </>
        )}
      </Group>
    </ToolCardShell>
  );
}

interface RecommendationGroup {
  title: string;
  reason?: string;
  items: SlimMusicItem[];
}

/** present_recommendations 结构化推荐卡：分组 + 理由 + 可操作条目。 */
export function RecommendationsCard(props: ToolCallMessagePartProps) {
  const result = props.result as
    | {
        intro?: string;
        groups?: RecommendationGroup[];
        warnings?: string[];
        error?: string;
      }
    | undefined;
  const groups = result?.groups ?? [];
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  const [expanded, setExpanded] = useState(false);
  const visibleGroups = groups.map((group) => ({
    ...group,
    items: expanded ? group.items : group.items.slice(0, PREVIEW_ITEMS),
  }));
  const hiddenCount = groups.reduce(
    (count, group) => count + Math.max(0, group.items.length - PREVIEW_ITEMS),
    0,
  );
  const canExpand = hiddenCount > 0;

  return (
    <ToolCardShell
      icon={<IconListDetails size={13} />}
      title="推荐清单"
      subtitle={result?.intro}
      running={running}
      error={error}
    >
      {!error && groups.length > 0 && (
        <Stack gap="sm">
          {visibleGroups.map((group) => (
            <Stack key={group.title} gap={4}>
              <Group gap={6} wrap="nowrap">
                <Text size="sm" fw={600}>
                  {group.title}
                </Text>
                <Text size="xs" c="dimmed" truncate style={{ flex: 1, minWidth: 0 }}>
                  {group.reason ?? ''}
                </Text>
              </Group>
              <Stack gap={2} pl={4}>
                {group.items.map((item) => (
                  <TrackListItem key={`${item.platform}:${item.id}`} item={item as MusicItem} compact />
                ))}
              </Stack>
            </Stack>
          ))}
          {canExpand && (
            <Button
              size="compact-xs"
              variant="subtle"
              style={{ alignSelf: 'flex-start' }}
              onClick={() => setExpanded((value) => !value)}
            >
              {expanded ? '收起' : `展开全部 ${hiddenCount} 条`}
            </Button>
          )}
        </Stack>
      )}
      {!error && (result?.warnings?.length ?? 0) > 0 && (
        <Stack gap={2} mt={groups.length > 0 ? 6 : 0}>
          {result!.warnings!.map((warning) => (
            <Text key={warning} size="xs" c="orange.6">
              {warning}
            </Text>
          ))}
        </Stack>
      )}
      {!error && !running && groups.length === 0 && (
        <Text size="xs" c="dimmed">
          无推荐结果
        </Text>
      )}
    </ToolCardShell>
  );
}

interface ClarificationOption {
  id: string;
  label: string;
  description?: string;
}

/** request_clarification 结构化澄清卡：按钮回答后作为用户消息发回。 */
export function ClarificationCard(props: ToolCallMessagePartProps) {
  const aui = useAui();
  const result = props.result as
    | { question?: string; options?: ClarificationOption[]; error?: string }
    | undefined;
  const options = result?.options ?? [];
  const [sent, setSent] = useState<string | null>(null);
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;

  const answer = (option: ClarificationOption) => {
    if (sent) return;
    setSent(option.id);
    const composer = aui.thread.composer();
    composer.setText(option.label);
    composer.send();
  };

  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="需要确认"
      subtitle={result?.question}
      running={running}
      error={error}
    >
      {!error && options.length > 0 && (
        <Stack gap={6}>
          {options.map((option) => (
            <UnstyledButton
              key={option.id}
              className="agent-clarification-option"
              data-selected={sent === option.id || undefined}
              disabled={sent !== null}
              onClick={() => answer(option)}
            >
              <Group gap={8} wrap="nowrap" align="flex-start">
                <Text size="sm" fw={600} style={{ flex: 1, whiteSpace: 'normal' }}>
                  {option.label}
                </Text>
                {sent === option.id && <IconCheck size={15} />}
              </Group>
              {option.description && (
                <Text size="xs" c="dimmed" style={{ whiteSpace: 'normal' }}>
                  {option.description}
                </Text>
              )}
            </UnstyledButton>
          ))}
        </Stack>
      )}
    </ToolCardShell>
  );
}

/** discover_anime_season：季番 OP/ED 分组。 */
export function SeasonToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { year?: number; season?: string };
  const result = props.result as
    | {
        requestedSeason?: string;
        resolvedSeason?: string;
        source?: string;
        anime?: Array<{
          title: Record<string, string>;
          themes: Array<{ type: 'opening' | 'ending'; title: string; artist: string }>;
        }>;
        note?: string;
        fallbackHint?: string;
        errors?: string[];
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : undefined;
  const anime = result?.anime ?? [];

  return (
    <ToolCardShell
      icon={<IconListDetails size={13} />}
      title="季番 OP / ED"
      subtitle={[args.year, args.season].filter(Boolean).join(' ')}
      running={running}
      error={error}
    >
      {result?.resolvedSeason && (
        <Group gap={6}>
          <Badge size="xs" variant="light" color="teal">
            {result.resolvedSeason}
          </Badge>
          {result.source && (
            <Badge size="xs" variant="light" color="gray">
              {result.source}
            </Badge>
          )}
        </Group>
      )}
      {result?.note && (
        <Text size="xs" c="orange">
          {result.note}
        </Text>
      )}
      {anime.slice(0, 12).map((item, index) => {
        const title = item.title.ja ?? item.title.en ?? item.title.romaji ?? '未命名动画';
        return (
          <Stack key={`${title}-${index}`} gap={1}>
            <Text size="sm" fw={600} lineClamp={1}>
              {index + 1}. {title}
            </Text>
            {item.themes.slice(0, 4).map((theme) => (
              <Text key={`${theme.type}-${theme.title}`} size="xs" c="dimmed" lineClamp={1}>
                {theme.type === 'opening' ? 'OP' : 'ED'}「{theme.title}」
                {theme.artist ? ` — ${theme.artist}` : ''}
              </Text>
            ))}
          </Stack>
        );
      })}
      {result?.fallbackHint && (
        <Text size="xs" c="orange">
          {result.fallbackHint}
        </Text>
      )}
      {!running && !error && anime.length === 0 && (
        <Text size="xs" c="dimmed">
          没有拿到可用主题
        </Text>
      )}
    </ToolCardShell>
  );
}

/** external_search：显式外部源查询（search / season / themes）。 */
export function ExternalSearchToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as {
    mode?: 'search' | 'season' | 'themes';
    query?: string;
    sources?: string[];
    year?: number;
    season?: string;
    malId?: number;
  };
  const result = props.result as
    | {
        mode?: 'search' | 'season' | 'themes';
        query?: string;
        sources?: string[];
        matches?: Array<{
          source?: string;
          name?: string;
          type?: string;
          aliases?: string[];
        }>;
        season?: {
          requestedSeason?: string;
          resolvedSeason?: string;
          note?: string;
          anisongdb?: Array<{
            title: Record<string, string>;
            themes: Array<{ type: 'opening' | 'ending'; title: string; artist: string }>;
          }>;
          anilist?: Array<{
            title: Record<string, string>;
            popularity?: number;
            idMal?: number;
          }>;
        };
        themes?: Array<{ type: 'opening' | 'ending'; title: string; artist: string }>;
        errors?: Record<string, string>;
        notes?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : undefined;
  const mode = result?.mode ?? args.mode ?? 'search';
  const sources = result?.sources ?? args.sources ?? [];
  const errors = Object.entries(result?.errors ?? {});
  const matches = result?.matches ?? [];
  const season = result?.season;
  const themes = result?.themes ?? [];
  const titleOf = (title?: Record<string, string>): string =>
    title?.ja ?? title?.en ?? title?.romaji ?? '未命名动画';
  const subtitle =
    mode === 'season'
      ? [args.year, args.season].filter(Boolean).join(' ')
      : mode === 'themes'
        ? `MAL ${args.malId ?? '-'}`
        : args.query;

  return (
    <ToolCardShell
      icon={<IconWorld size={13} />}
      title="外部知识源"
      subtitle={subtitle}
      running={running}
      error={error}
    >
      <Group gap={6}>
        <Badge size="xs" variant="light" color="grape">
          {mode}
        </Badge>
        {sources.map((source) => (
          <Badge key={source} size="xs" variant="light" color="gray">
            {source}
          </Badge>
        ))}
      </Group>

      {mode === 'search' &&
        matches.slice(0, 10).map((match, index) => (
          <Stack key={`${match.source}-${match.name}-${index}`} gap={0}>
            <Text size="sm" fw={600} lineClamp={1}>
              {index + 1}. [{match.source ?? '?'}] {match.name ?? '?'}
            </Text>
            <Text size="xs" c="dimmed" lineClamp={1}>
              {[match.type, match.aliases?.slice(0, 4).join(' / ')].filter(Boolean).join(' · ')}
            </Text>
          </Stack>
        ))}

      {mode === 'season' && (
        <>
          {season?.resolvedSeason && (
            <Group gap={6}>
              <Badge size="xs" variant="light" color="teal">
                {season.resolvedSeason}
              </Badge>
            </Group>
          )}
          {season?.note && (
            <Text size="xs" c="orange">
              {season.note}
            </Text>
          )}
          {(season?.anisongdb ?? []).slice(0, 12).map((item, index) => (
            <Stack key={`${titleOf(item.title)}-${index}`} gap={1}>
              <Text size="sm" fw={600} lineClamp={1}>
                {index + 1}. {titleOf(item.title)}
              </Text>
              {item.themes.slice(0, 3).map((theme) => (
                <Text key={`${theme.type}-${theme.title}`} size="xs" c="dimmed" lineClamp={1}>
                  {theme.type === 'opening' ? 'OP' : 'ED'}「{theme.title}」
                  {theme.artist ? ` — ${theme.artist}` : ''}
                </Text>
              ))}
            </Stack>
          ))}
          {(season?.anilist ?? []).length > 0 && (
            <Text size="xs" c="dimmed">
              AniList：{(season?.anilist ?? []).slice(0, 8).map((item) => titleOf(item.title)).join('、')}
            </Text>
          )}
        </>
      )}

      {mode === 'themes' &&
        themes.slice(0, 20).map((theme, index) => (
          <Text key={`${theme.type}-${theme.title}-${index}`} size="sm" lineClamp={1}>
            {index + 1}. {theme.type === 'opening' ? 'OP' : 'ED'}「{theme.title}」
            {theme.artist ? ` — ${theme.artist}` : ''}
          </Text>
        ))}

      {errors.length > 0 && (
        <Text size="xs" c="orange">
          外部错误：{errors.map(([key, value]) => `${key}=${value}`).join('；')}
        </Text>
      )}
      {result?.notes && (
        <Text size="xs" c="dimmed">
          {result.notes}
        </Text>
      )}
      {!running && !error && mode === 'search' && matches.length === 0 && (
        <Text size="xs" c="dimmed">
          没有拿到外部结果
        </Text>
      )}
    </ToolCardShell>
  );
}

/** find_playable_alternative：VIP/不可播/术曲的替代候选。 */
export function AlternativeToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { title?: string; artist?: string; preference?: string };
  const result = props.result as
    | {
        preference?: string;
        originals?: SlimMusicItem[];
        candidates?: Array<
          SlimMusicItem & { score: number; verdict: string; reasons: string[] }
        >;
        errors?: Record<string, string>;
        notes?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : undefined;
  const candidates = result?.candidates ?? [];
  const originals = result?.originals ?? [];
  const [expanded, setExpanded] = useState(false);
  const visibleCandidates = expanded ? candidates : candidates.slice(0, PREVIEW_ITEMS);
  const verdictColor: Record<string, string> = {
    exact: 'green',
    cover: 'pink',
    alternate: 'yellow',
    unrelated: 'gray',
  };

  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="可播放替代"
      subtitle={[args.title, args.artist].filter(Boolean).join(' — ')}
      running={running}
      error={error}
    >
      {result?.preference && (
        <Badge size="xs" variant="light" color="gray" style={{ alignSelf: 'flex-start' }}>
          偏好：{result.preference}
        </Badge>
      )}
      {originals.length > 0 && (
        <Text size="xs" c="dimmed">
          原曲：{originals.slice(0, 3).map((item) => `${item.title} — ${item.artist}`).join('；')}
        </Text>
      )}
      {visibleCandidates.map((candidate) => (
        <TrackListItem
          key={`${candidate.platform}-${candidate.id}`}
          item={candidate as MusicItem}
          compact
          trailing={
            <Stack gap={2} align="flex-end">
              <Badge size="xs" variant="light" color={verdictColor[candidate.verdict] ?? 'gray'}>
                {candidate.verdict}
              </Badge>
              {candidate.reasons.length > 0 && (
                <Text size="xs" c="dimmed" ta="right" lineClamp={1}>
                  {candidate.reasons.slice(0, 2).join(' / ')}
                </Text>
              )}
            </Stack>
          }
        />
      ))}
      {candidates.length > PREVIEW_ITEMS && (
        <Button
          size="compact-xs"
          variant="subtle"
          style={{ alignSelf: 'flex-start' }}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : `展开全部 ${candidates.length} 条`}
        </Button>
      )}
      {result?.notes && (
        <Text size="xs" c="dimmed">
          {result.notes}
        </Text>
      )}
      {result?.errors && Object.keys(result.errors).length > 0 && (
        <Text size="xs" c="orange">
          错误：{JSON.stringify(result.errors)}
        </Text>
      )}
      {!running && !error && candidates.length === 0 && (
        <Text size="xs" c="dimmed">
          没有找到替代候选
        </Text>
      )}
    </ToolCardShell>
  );
}

/** 未登记工具的兜底渲染。 */
export function FallbackToolCard(props: ToolCallMessagePartProps) {
  const preview = useMemo(() => {
    if (props.result === undefined) return null;
    try {
      return JSON.stringify(props.result).slice(0, 500);
    } catch {
      return String(props.result).slice(0, 500);
    }
  }, [props.result]);
  return (
    <ToolCardShell
      icon={null}
      title={props.toolName}
      running={!props.isError && props.result === undefined}
      error={props.isError ? '工具执行失败' : undefined}
    >
      {preview !== null && (
        <Text size="xs" c="dimmed" style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-all' }}>
          {preview}
        </Text>
      )}
    </ToolCardShell>
  );
}

/** load_skill：只展示加载了哪个 playbook，不把整份 Markdown 当 JSON 渲染。 */
export function SkillToolCard(props: ToolCallMessagePartProps) {
  const args = props.args as { name?: string; file?: string };
  const result = props.result as
    | {
        name?: string;
        content?: string;
        children?: Array<{ name: string; description?: string }>;
        error?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  return (
    <ToolCardShell
      icon={<IconZoomQuestion size={13} />}
      title="加载技能"
      subtitle={[args.name, args.file].filter(Boolean).join(' / ')}
      running={running}
      error={props.isError ? '工具执行失败' : result?.error}
    >
      {result?.content && (
        <Text size="xs" c="dimmed">
          已加载 {result.name ?? args.name ?? 'skill'}（{result.content.length} 字）
          {result.children && result.children.length > 0
            ? ` · 子技能：${result.children.map((child) => child.name).join(' / ')}`
            : ''}
        </Text>
      )}
    </ToolCardShell>
  );
}

interface SubscriptionCandidateView {
  platform: string;
  kind: 'podcast_channel' | 'artist' | 'up' | 'rss';
  targetId: string;
  name: string;
  avatar?: string;
  description?: string;
  fans?: number;
  worksCount?: number;
  musicRatio?: number;
  reasons?: string[];
  latest?: Array<{ platform: string; id: string; title: string; artist?: string }>;
  alreadySubscribed?: boolean;
  score?: number;
  sourceQuery?: string;
  sourceTag?: string;
  nameMatch?: number;
  channelKind?: 'official' | 'fan' | 'playlist' | 'unknown';
  verified?: boolean;
  latestError?: string;
  lowActivity?: boolean;
  semantic?: {
    creator: number;
    content: number;
    target?: number;
    keep: boolean;
    reason?: string;
  };
}

function SubscriptionCandidateList({
  candidates,
  onSubscribed,
}: {
  candidates: SubscriptionCandidateView[];
  onSubscribed?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const visible = expanded ? candidates : candidates.slice(0, PREVIEW_ITEMS);
  return (
    <Stack gap={6}>
      {visible.map((candidate) => (
        <SubscriptionCandidateCard
          key={`${candidate.platform}:${candidate.targetId}`}
          candidate={{
            ...candidate,
            score: candidate.score ?? 0,
            reasons: candidate.reasons ?? [],
            latest: (candidate.latest ?? []) as MusicItem[],
            alreadySubscribed: candidate.alreadySubscribed ?? false,
          } as DiscoveredChannel}
          compact
          onSubscribed={onSubscribed}
        />
      ))}
      {candidates.length > PREVIEW_ITEMS && (
        <Button
          size="compact-xs"
          variant="subtle"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? '收起' : `展开全部 ${candidates.length} 个`}
        </Button>
      )}
    </Stack>
  );
}

/** discover_subscriptions 工具卡：展示可订阅候选（用户点击后直接走 REST 订阅）。 */
export function DiscoverSubscriptionsToolCard(props: ToolCallMessagePartProps) {
  const result = props.result as
    | {
        candidates?: SubscriptionCandidateView[];
        fuzzy?: SubscriptionCandidateView[];
        explorations?: SubscriptionCandidateView[];
        keywordChannels?: SubscriptionCandidateView[];
        keywords?: string[];
        correctedQueries?: Array<{ from: string; to: string }>;
        notes?: string;
        diagnostics?: {
          searches: number;
          previews: number;
          judged: number;
          judgeTimedOut: boolean;
          elapsedMs: number;
        };
        error?: string;
      }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  return (
    <ToolCardShell
      icon={<IconRss size={13} />}
      title="订阅发现"
      subtitle={result?.notes}
      running={running}
      error={error}
    >
      {!error && result?.correctedQueries?.length ? (
        <Text size="xs" c="orange.6">
          {result.correctedQueries.map((item) => `${item.from} → ${item.to}`).join('；')}
        </Text>
      ) : null}
      {!error && result?.diagnostics ? (
        <Text size="xs" c="dimmed">
          搜索 {result.diagnostics.searches} · 预览 {result.diagnostics.previews} · 语义判定{' '}
          {result.diagnostics.judged}
          {result.diagnostics.judgeTimedOut ? '（超时）' : ''} · {result.diagnostics.elapsedMs}ms
        </Text>
      ) : null}
      {!error && result?.candidates && result.candidates.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed">
            精确匹配
          </Text>
          <SubscriptionCandidateList candidates={result.candidates} />
        </>
      )}
      {!error && result?.keywordChannels && result.keywordChannels.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed" mt={6}>
            关键词发现（不是同一个人）
          </Text>
          <SubscriptionCandidateList candidates={result.keywordChannels} />
        </>
      )}
      {!error && result?.fuzzy && result.fuzzy.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed" mt={6}>
            名字相近 / 关联艺人（需确认）
          </Text>
          <SubscriptionCandidateList candidates={result.fuzzy} />
        </>
      )}
      {!error && result?.explorations && result.explorations.length > 0 && (
        <>
          <Text size="xs" fw={600} c="dimmed" mt={6}>
            同类探索（标签结果）
          </Text>
          <SubscriptionCandidateList candidates={result.explorations} />
        </>
      )}
      {!error &&
        !running &&
        (result?.candidates?.length ?? 0) === 0 &&
        (result?.fuzzy?.length ?? 0) === 0 &&
        (result?.keywordChannels?.length ?? 0) === 0 &&
        (result?.explorations?.length ?? 0) === 0 && (
          <Text size="xs" c="dimmed">
            没有候选；换具体名字或标签再试。
          </Text>
        )}
    </ToolCardShell>
  );
}

/** present_subscription_candidates 结构化卡片。 */
export function SubscriptionCandidatesCard(props: ToolCallMessagePartProps) {
  const result = props.result as
    | { intro?: string; candidates?: SubscriptionCandidateView[]; error?: string }
    | undefined;
  const running = !props.isError && result === undefined;
  const error = props.isError ? '工具执行失败' : result?.error;
  return (
    <ToolCardShell
      icon={<IconRss size={13} />}
      title="订阅候选"
      subtitle={result?.intro}
      running={running}
      error={error}
    >
      {!error && result?.candidates && result.candidates.length > 0 && (
        <SubscriptionCandidateList candidates={result.candidates} />
      )}
    </ToolCardShell>
  );
}
