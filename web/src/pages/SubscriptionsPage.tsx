import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Card,
  Checkbox,
  Divider,
  Group,
  Loader,
  Menu,
  Modal,
  Paper,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Tabs,
  Text,
  TextInput,
  Tooltip,
} from '@mantine/core';
import {
  IconCheck,
  IconCloudDownload,
  IconFolder,
  IconLink,
  IconPlayerPlay,
  IconRefresh,
  IconRss,
  IconTrash,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { useScrollRestoration } from '../lib/useScrollRestoration';
import { api } from '../api';
import type {
  SubscriptionGroupView,
  SubscriptionImportTarget,
  SubscriptionUpdateView,
  SubscriptionView,
} from '../api/types';
import { TrackListItem } from '../components/TrackListItem';
import { usePluginMeta } from '../components/PluginMetaProvider';
import { platformLabel } from '../lib/platforms';
import { PlayAllChannelButton } from '../components/PlayAllChannelButton';
import { SubscriptionBrowsePanel } from '../components/SubscriptionBrowsePanel';
import { formatUnixDate } from '../lib/format';
import { notifyError } from '../lib/notify';
import { onSubscriptionEvent } from '../store/player';

type SubscriptionsTab = 'updates' | 'sources' | 'discover';

function parseTab(value: string | null): SubscriptionsTab {
  return value === 'sources' || value === 'discover' ? value : 'updates';
}

function ConfirmModal({
  opened,
  title,
  message,
  loading,
  confirmLabel = '删除',
  onClose,
  onConfirm,
}: {
  opened: boolean;
  title: string;
  message: string;
  loading?: boolean;
  confirmLabel?: string;
  onClose: () => void;
  onConfirm: () => void;
}) {
  return (
    <Modal opened={opened} onClose={onClose} title={title} size="sm">
      <Text size="sm">{message}</Text>
      <Group justify="flex-end" mt="md">
        <Button variant="default" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button size="sm" color="red" loading={loading} onClick={onConfirm}>
          {confirmLabel}
        </Button>
      </Group>
    </Modal>
  );
}

function SubscriptionSourceRow({
  source,
  groups = [],
}: {
  source: SubscriptionView;
  groups?: Array<{ id: number; name: string }>;
}) {
  const qc = useQueryClient();
  const pluginMeta = usePluginMeta();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    void qc.invalidateQueries({ queryKey: ['subscription-updates'] });
  };
  const check = useMutation({
    mutationFn: () => api.checkSubscription(source.id),
    onSuccess: invalidate,
    onError: (err) => notifyError('检查失败', err),
  });
  const remove = useMutation({
    mutationFn: () => api.deleteSubscription(source.id),
    onSuccess: () => {
      setConfirmOpen(false);
      invalidate();
    },
    onError: (err) => notifyError('删除失败', err),
  });
  const move = useMutation({
    mutationFn: (groupId: number | null) =>
      groupId === null
        ? api.detachSubscriptionFromGroup(source.group_id!, source.id)
        : api.moveSubscriptionToGroup(source.id, groupId),
    onSuccess: invalidate,
    onError: (err) => notifyError('移动失败', err),
  });
  const channelUrl =
    `/channels/${encodeURIComponent(source.platform)}/${encodeURIComponent(source.target_id)}` +
    `?name=${encodeURIComponent(source.name)}` +
    (source.cover ? `&avatar=${encodeURIComponent(source.cover)}` : '');
  // 订阅目标本身即可作为作品容器；只有插件实现 getAllWorks 时按钮才渲染
  const artist: ArtistItem = {
    platform: source.platform,
    id: source.target_id,
    name: source.name,
    kind: source.kind,
    ...(source.cover ? { avatar: source.cover } : {}),
    ...(source.description ? { description: source.description } : {}),
  };
  return (
    <>
      <Group gap="xs" wrap="nowrap" py={5}>
        <Badge size="sm" variant="light" color="gray">
          {platformLabel(source.platform, pluginMeta)}
        </Badge>
        <Text
          component={Link}
          to={channelUrl}
          size="sm"
          fw={500}
          truncate
          style={{ flex: 1, minWidth: 0, color: 'inherit' }}
        >
          {source.name}
        </Text>
        {(source.unreadCount ?? 0) > 0 && (
          <Badge size="xs" variant="light" color="pink">
            {source.unreadCount} 未读
          </Badge>
        )}
        {source.enabled === 0 && (
          <Badge size="xs" variant="light" color="gray">
            已停用
          </Badge>
        )}
        {source.last_error && (
          <Tooltip label={source.last_error} multiline w={320}>
            <Badge size="xs" color="red" variant="light">
              失败 {source.error_count}
            </Badge>
          </Tooltip>
        )}
        {source.last_success_at && (
          <Text size="xs" c="dimmed">
            上次 {formatUnixDate(Math.floor(Date.parse(source.last_success_at) / 1000))}
          </Text>
        )}
        <PlayAllChannelButton artist={artist} size="compact-xs" variant="subtle" />
        <Tooltip label="立即检查">
          <ActionIcon
            variant="subtle"
            size="sm"
            loading={check.isPending}
            onClick={() => check.mutate()}
          >
            <IconRefresh size={14} />
          </ActionIcon>
        </Tooltip>
        {groups.length > 0 && (
          <Menu shadow="md" position="bottom-end" withinPortal>
            <Menu.Target>
              <Tooltip label="移到人物组">
                <ActionIcon variant="subtle" size="sm" loading={move.isPending}>
                  <IconFolder size={14} />
                </ActionIcon>
              </Tooltip>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>移到人物组</Menu.Label>
              {groups.map((group) => (
                <Menu.Item
                  key={group.id}
                  disabled={group.id === source.group_id}
                  onClick={() => move.mutate(group.id)}
                >
                  {group.name}
                </Menu.Item>
              ))}
              {source.group_id !== null && (
                <Menu.Item onClick={() => move.mutate(null)}>取消分组</Menu.Item>
              )}
            </Menu.Dropdown>
          </Menu>
        )}
        <Tooltip label="删除订阅">
          <ActionIcon
            variant="subtle"
            color="red"
            size="sm"
            onClick={() => setConfirmOpen(true)}
          >
            <IconTrash size={14} />
          </ActionIcon>
        </Tooltip>
      </Group>
      <ConfirmModal
        opened={confirmOpen}
        title="删除订阅"
        message={`删除订阅「${source.name}」？已拉取的更新记录会一并删除。`}
        loading={remove.isPending}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => remove.mutate()}
      />
    </>
  );
}

function SubscriptionGroupCard({
  group,
  groups,
}: {
  group: SubscriptionGroupView;
  groups: Array<{ id: number; name: string }>;
}) {
  const qc = useQueryClient();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const removeGroup = useMutation({
    mutationFn: () => api.deleteSubscriptionGroup(group.id),
    onSuccess: () => {
      setConfirmOpen(false);
      void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      void qc.invalidateQueries({ queryKey: ['subscription-updates'] });
    },
    onError: (err) => notifyError('删除人物组失败', err),
  });
  return (
    <Card withBorder radius="md" padding="md">
      <Group justify="space-between" mb={6} wrap="nowrap">
        <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
          <IconRss size={16} />
          <Text fw={600} truncate>
            {group.name}
          </Text>
          {group.unreadCount > 0 && (
            <Badge size="sm" color="teal" variant="filled">
              {group.unreadCount} 未读
            </Badge>
          )}
        </Group>
        <Tooltip label="删除人物组">
          <ActionIcon size="sm" variant="subtle" color="red" onClick={() => setConfirmOpen(true)}>
            <IconTrash size={14} />
          </ActionIcon>
        </Tooltip>
      </Group>
      {group.description && (
        <Text size="xs" c="dimmed" mb={6}>
          {group.description}
        </Text>
      )}
      <Stack gap={0}>
        {group.targets.map((target) => (
          <SubscriptionSourceRow key={target.id} source={target} groups={groups} />
        ))}
      </Stack>
      <ConfirmModal
        opened={confirmOpen}
        title="删除人物组"
        message={`删除人物组「${group.name}」？组内来源会变成未分组，不会被删除。`}
        loading={removeGroup.isPending}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => removeGroup.mutate()}
      />
    </Card>
  );
}

function dayLabel(publishedAt: number | null): string {
  if (!publishedAt) return '未知时间';
  const date = new Date(publishedAt * 1000);
  const today = new Date();
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const startOfDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const diffDays = Math.round((startOfToday - startOfDate) / 86_400_000);
  if (diffDays === 0) return '今天';
  if (diffDays === 1) return '昨天';
  if (diffDays > 1 && diffDays < 7) return `${diffDays} 天前`;
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(
    date.getDate(),
  ).padStart(2, '0')}`;
}

function UpdateCard({
  update,
  onMarkRead,
  marking,
}: {
  update: SubscriptionUpdateView;
  onMarkRead: (id: number) => void;
  marking: boolean;
}) {
  const unread = !update.read_at;
  return (
    <Paper
      withBorder
      radius="md"
      p="xs"
      style={unread ? { borderLeft: '3px solid var(--mantine-color-teal-5)' } : undefined}
    >
      <Group justify="space-between" mb={2} wrap="nowrap">
        <Group gap={6} wrap="nowrap" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed" truncate>
            {update.group_name ?? update.subscription_name}
          </Text>
          {unread && (
            <Badge size="xs" color="teal" variant="filled">
              未读
            </Badge>
          )}
          {update.source_count > 1 && (
            <Badge size="xs" color="blue" variant="light">
              {update.source_count} 个来源
            </Badge>
          )}
          {update.published_at && (
            <Text size="xs" c="dimmed" style={{ whiteSpace: 'nowrap' }}>
              {formatUnixDate(update.published_at)}
            </Text>
          )}
        </Group>
        {unread && (
          <Button
            size="compact-xs"
            variant="subtle"
            leftSection={<IconCheck size={12} />}
            loading={marking}
            onClick={() => onMarkRead(update.id)}
          >
            已读
          </Button>
        )}
      </Group>
      <TrackListItem item={update.track} compact />
    </Paper>
  );
}

export function SubscriptionsPage() {
  const qc = useQueryClient();
  const pluginMeta = usePluginMeta();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = parseTab(searchParams.get('tab'));
  const [filter, setFilter] = useState<'unread' | 'all'>('unread');
  const [groupFilter, setGroupFilter] = useState<string>('all');
  const [groupName, setGroupName] = useState('');
  const [rssUrl, setRssUrl] = useState('');
  const [channelUrlInput, setChannelUrlInput] = useState('');
  const [channelPlatform, setChannelPlatform] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importSelected, setImportSelected] = useState<string[]>([]);

  const resolvablePlugins = useMemo(
    () =>
      Object.values(pluginMeta).filter(
        (plugin) =>
          plugin.enabled &&
          plugin.subscriptionTarget &&
          (plugin.capabilities ?? []).includes('resolveSubscriptionTarget'),
      ),
    [pluginMeta],
  );
  const importablePlugins = useMemo(
    () =>
      Object.values(pluginMeta).filter(
        (plugin) =>
          plugin.enabled &&
          plugin.subscriptionTarget &&
          (plugin.capabilities ?? []).includes('listSubscriptionTargets'),
      ),
    [pluginMeta],
  );
  useEffect(() => {
    if (resolvablePlugins.some((plugin) => plugin.platform === channelPlatform)) return;
    setChannelPlatform(resolvablePlugins[0]?.platform ?? '');
  }, [resolvablePlugins, channelPlatform]);

  const overview = useQuery({ queryKey: ['subscriptions'], queryFn: api.subscriptions });
  const importable = useQuery({
    queryKey: ['subscription-importable', importablePlugins.map((plugin) => plugin.platform).join(',')],
    queryFn: async () => {
      const results = await Promise.allSettled(
        importablePlugins.map(async (plugin) => ({
          platform: plugin.platform,
          targets: (await api.importableSubscriptions(plugin.platform)).targets,
        })),
      );
      const targets = results.flatMap((result) =>
        result.status === 'fulfilled' ? result.value.targets : [],
      );
      const errors = results.flatMap((result, index) =>
        result.status === 'rejected'
          ? [`${platformLabel(importablePlugins[index]?.platform ?? '', pluginMeta)}：${(result.reason as Error).message}`]
          : [],
      );
      return { targets, errors };
    },
    enabled: importOpen && importablePlugins.length > 0,
    staleTime: 0,
  });
  const targetKey = (target: { platform: string; id: string }): string =>
    `${target.platform}:${target.id}`;
  useEffect(() => {
    if (!importOpen || !importable.data) return;
    setImportSelected(
      importable.data.targets
        .filter((target) => !target.alreadySubscribed)
        .map((target) => targetKey(target)),
    );
  }, [importOpen, importable.data]);
  const updates = useQuery({
    queryKey: ['subscription-updates', filter, groupFilter],
    queryFn: () =>
      api.subscriptionUpdates({
        unreadOnly: filter === 'unread',
        limit: 150,
        ...(groupFilter === 'all' ? {} : { groupId: Number(groupFilter) }),
      }),
  });
  useScrollRestoration(location.pathname + location.search, !overview.isLoading && !updates.isLoading);

  const invalidate = () => {
    void qc.invalidateQueries({ queryKey: ['subscriptions'] });
    void qc.invalidateQueries({ queryKey: ['subscription-updates'] });
  };

  useEffect(() => onSubscriptionEvent(invalidate), [qc]);

  const checkAll = useMutation({
    mutationFn: () => api.checkSubscription(),
    onSuccess: invalidate,
    onError: (err) => notifyError('检查订阅失败', err),
  });

  const markAll = useMutation({
    mutationFn: () =>
      api.markSubscriptionRead({
        all: true,
        ...(groupFilter === 'all' ? {} : { groupId: Number(groupFilter) }),
      }),
    onSuccess: invalidate,
    onError: (err) => notifyError('标记已读失败', err),
  });

  const markOne = useMutation({
    mutationFn: (id: number) => api.markSubscriptionRead({ ids: [id] }),
    onSuccess: invalidate,
    onError: (err) => notifyError('标记已读失败', err),
  });

  const playUpdates = useMutation({
    mutationFn: (tracks: Array<SubscriptionUpdateView['track']>) =>
      api.playCollection(tracks, 0),
    onError: (err) => notifyError('播放全部音乐失败', err),
  });

  const createGroup = useMutation({
    mutationFn: () => api.createSubscriptionGroup({ name: groupName.trim() }),
    onSuccess: () => {
      setGroupName('');
      invalidate();
    },
    onError: (err) => notifyError('创建人物组失败', err),
  });

  const addRss = useMutation({
    mutationFn: () => {
      const url = rssUrl.trim();
      let name = url;
      try {
        name = new URL(url).hostname;
      } catch {
        // 服务端/插件会给出非法 URL 错误
      }
      return api.addSubscription({ platform: 'rss', targetId: url, name });
    },
    onSuccess: () => {
      setRssUrl('');
      invalidate();
    },
    onError: (err) => notifyError('添加 RSS 失败', err),
  });

  const addChannel = useMutation({
    mutationFn: async () => {
      if (!channelPlatform) throw new Error('没有支持链接/ID 添加的插件');
      const target = await api.resolveSubscription({
        platform: channelPlatform,
        url: channelUrlInput.trim(),
      });
      if (target.alreadySubscribed) return { target, inserted: false };
      await api.addSubscription({
        platform: target.platform,
        targetId: target.id,
        kind: target.kind,
        name: target.name,
        ...(target.cover ? { cover: target.cover } : {}),
        ...(target.author ? { author: target.author } : {}),
        ...(target.description ? { description: target.description } : {}),
        ...(target.extra ? { extra: target.extra } : {}),
      });
      return { target, inserted: true };
    },
    onSuccess: ({ target, inserted }) => {
      setChannelUrlInput('');
      invalidate();
      notifications.show({
        color: 'teal',
        message: inserted ? `已添加频道：${target.name}` : `已订阅过：${target.name}`,
      });
    },
    onError: (err) => notifyError('添加频道失败', err),
  });

  const importSubscriptions = useMutation({
    mutationFn: async () => {
      const targets = (importable.data?.targets ?? []).filter(
        (target) => importSelected.includes(targetKey(target)) && !target.alreadySubscribed,
      );
      if (targets.length === 0) throw new Error('请选择要导入的频道');
      const byPlatform = new Map<string, typeof targets>();
      for (const target of targets) {
        const list = byPlatform.get(target.platform) ?? [];
        list.push(target);
        byPlatform.set(target.platform, list);
      }
      let inserted = 0;
      let skipped = 0;
      for (const [platform, items] of byPlatform) {
        const result = await api.importSubscriptions({ platform, targets: items });
        inserted += result.inserted;
        skipped += result.skipped;
      }
      return { inserted, skipped };
    },
    onSuccess: ({ inserted, skipped }) => {
      setImportOpen(false);
      invalidate();
      notifications.show({
        color: 'teal',
        message: `已导入 ${inserted} 个频道${skipped > 0 ? `，跳过 ${skipped} 个已订阅` : ''}`,
      });
    },
    onError: (err) => notifyError('导入订阅失败', err),
  });

  const groups = overview.data?.groups ?? [];
  const standalone = overview.data?.standalone ?? [];
  const totalSources =
    groups.reduce((count, group) => count + group.targets.length, 0) + standalone.length;
  const unreadTotal = overview.data?.unreadTotal ?? 0;
  const updateList = updates.data?.updates ?? [];
  // 排除明确判成杂谈/听书的条目；other 是"标题无音乐信号但时长像歌"的未识别条目，
  // 播客歌回/纯歌名节目常落在这里，一并纳入连播。
  const musicUpdates = updateList.filter((update) => update.content_kind !== 'talk');
  const importTargets = importable.data?.targets ?? [];
  const importSelectable = importTargets.filter((target) => !target.alreadySubscribed);
  const selectedImportCount = importSelectable.filter((target) =>
    importSelected.includes(targetKey(target)),
  ).length;
  const allImportSelected =
    importSelectable.length > 0 &&
    importSelectable.every((target) => importSelected.includes(targetKey(target)));

  const groupedUpdates = useMemo(() => {
    const sections: Array<{ label: string; updates: SubscriptionUpdateView[] }> = [];
    for (const update of updateList) {
      const label = dayLabel(update.published_at);
      const last = sections[sections.length - 1];
      if (last?.label === label) last.updates.push(update);
      else sections.push({ label, updates: [update] });
    }
    return sections;
  }, [updateList]);

  const groupOptions = [
    { value: 'all', label: '所有人物/来源' },
    ...groups.map((group) => ({ value: String(group.id), label: group.name })),
  ];

  return (
    <Stack gap="md" className="app-page">
      <Group justify="space-between">
        <div>
          <Text size="sm" c="dimmed">
            播客 / UP 主 / 歌手的订阅与发现；搜索后自己挑选频道或单集。首次订阅不会把历史内容标成未读。
          </Text>
        </div>
        <Group gap="xs">
          {unreadTotal > 0 && (
            <Badge color="teal" size="lg" variant="light">
              {unreadTotal} 未读
            </Badge>
          )}
          <Button
            leftSection={<IconRefresh size={15} />}
            variant="light"
            loading={checkAll.isPending}
            onClick={() => checkAll.mutate()}
          >
            全部检查
          </Button>
        </Group>
      </Group>

      <Tabs
        value={tab}
        onChange={(value) => {
          if (!value) return;
          const next = new URLSearchParams(searchParams);
          if (value === 'updates') next.delete('tab');
          else next.set('tab', value);
          setSearchParams(next, { replace: true });
        }}
        keepMounted={false}
        className="glass-panel subs-surface"
      >
        <Tabs.List>
          <Tabs.Tab value="updates">更新流</Tabs.Tab>
          <Tabs.Tab value="sources">
            我的订阅{totalSources > 0 ? ` (${totalSources})` : ''}
          </Tabs.Tab>
          <Tabs.Tab value="discover">发现</Tabs.Tab>
        </Tabs.List>

        <Tabs.Panel value="updates" pt="md">
          <Group justify="space-between" mb="sm" wrap="wrap">
            <Group gap="xs" wrap="wrap">
              <SegmentedControl
                size="xs"
                value={filter}
                onChange={(value) => setFilter(value as 'unread' | 'all')}
                data={[
                  { label: '未读', value: 'unread' },
                  { label: '全部', value: 'all' },
                ]}
              />
              <Select
                size="xs"
                w={190}
                value={groupFilter}
                onChange={(value) => setGroupFilter(value ?? 'all')}
                data={groupOptions}
                allowDeselect={false}
                searchable
                placeholder="所有人物/来源"
              />
            </Group>
            <Group gap="xs" wrap="wrap">
              {musicUpdates.length > 0 && (
                <Button
                  size="compact-sm"
                  variant="light"
                  leftSection={<IconPlayerPlay size={14} />}
                  loading={playUpdates.isPending}
                  onClick={() => playUpdates.mutate(musicUpdates.map((update) => update.track))}
                >
                  播放全部音乐 ({musicUpdates.length})
                </Button>
              )}
              {unreadTotal > 0 && (
                <Button
                  size="compact-sm"
                  variant="subtle"
                  loading={markAll.isPending}
                  onClick={() => markAll.mutate()}
                >
                  全部标为已读
                </Button>
              )}
            </Group>
          </Group>
          {updates.isLoading && <Loader size="sm" />}
          {updates.isError && <Text c="red">更新加载失败：{(updates.error as Error).message}</Text>}
          {!updates.isLoading && updateList.length === 0 && (
            <Text c="dimmed" size="sm">
              {filter === 'unread'
                ? '没有未读更新。可以切到「全部」查看历史，或去「发现」搜索频道。'
                : '暂无更新。去「发现」搜索频道，或点右上角「全部检查」。'}
            </Text>
          )}
          <Stack gap="md">
            {groupedUpdates.map((section) => (
              <Stack key={section.label} gap={6}>
                <Text size="xs" fw={600} c="dimmed">
                  {section.label}
                </Text>
                <Stack gap="xs">
                  {section.updates.map((update) => (
                    <UpdateCard
                      key={update.id}
                      update={update}
                      onMarkRead={(id) => markOne.mutate(id)}
                      marking={markOne.isPending && markOne.variables === update.id}
                    />
                  ))}
                </Stack>
              </Stack>
            ))}
          </Stack>
        </Tabs.Panel>

        <Tabs.Panel value="sources" pt="md">
          {(resolvablePlugins.length > 0 || importablePlugins.length > 0) && (
            <Paper withBorder radius="md" p="md" mb="md">
              <Stack gap="sm">
                <Group gap="xs">
                  <IconCloudDownload size={16} />
                  <Text fw={600} size="sm">
                    添加频道
                  </Text>
                </Group>
                {resolvablePlugins.length > 0 && (
                  <Group align="flex-end" wrap="wrap">
                    {resolvablePlugins.length > 1 && (
                      <Select
                        label="来源"
                        value={channelPlatform}
                        onChange={(value) => setChannelPlatform(value ?? '')}
                        data={resolvablePlugins.map((plugin) => ({
                          value: plugin.platform,
                          label: platformLabel(plugin.platform, pluginMeta),
                        }))}
                        allowDeselect={false}
                        style={{ flex: '0 1 180px', minWidth: 150 }}
                      />
                    )}
                    <TextInput
                      label="频道链接或 ID"
                      description={`由 ${platformLabel(channelPlatform, pluginMeta)} 解析`}
                      placeholder="分享链接或频道 ID"
                      value={channelUrlInput}
                      onChange={(event) => setChannelUrlInput(event.currentTarget.value)}
                      style={{ flex: '1 1 420px', minWidth: 280 }}
                    />
                    <Button
                      variant="light"
                      leftSection={<IconLink size={15} />}
                      disabled={!channelUrlInput.trim() || !channelPlatform}
                      loading={addChannel.isPending}
                      onClick={() => addChannel.mutate()}
                    >
                      添加
                    </Button>
                    {importablePlugins.length > 0 && (
                      <Button
                        variant="light"
                        leftSection={<IconCloudDownload size={15} />}
                        onClick={() => setImportOpen(true)}
                      >
                        从账号订阅导入
                      </Button>
                    )}
                  </Group>
                )}
                {resolvablePlugins.length === 0 && importablePlugins.length > 0 && (
                  <Button
                    variant="light"
                    leftSection={<IconCloudDownload size={15} />}
                    onClick={() => setImportOpen(true)}
                  >
                    从账号订阅导入
                  </Button>
                )}
                <Text size="xs" c="dimmed">
                  部分平台的私密/自用频道不会出现在公开搜索索引里；可以粘贴分享链接，或从当前账号的订阅列表导入。
                </Text>
              </Stack>
            </Paper>
          )}
          <Group mb="md" align="flex-end" wrap="wrap">
            <TextInput
              label="新建人物组"
              description="把同一人物在不同平台的频道绑定在一起"
              placeholder="例如 某位艺人"
              value={groupName}
              onChange={(event) => setGroupName(event.currentTarget.value)}
              style={{ flex: '1 1 260px', maxWidth: 360 }}
            />
            <Button
              variant="light"
              disabled={!groupName.trim()}
              loading={createGroup.isPending}
              onClick={() => createGroup.mutate()}
            >
              创建
            </Button>
            <TextInput
              label="添加 RSS"
              description="播客 RSS/Atom feed URL；只直接播放音频 enclosure"
              placeholder="https://example.com/feed.xml"
              value={rssUrl}
              onChange={(event) => setRssUrl(event.currentTarget.value)}
              style={{ flex: '1 1 320px', minWidth: 260 }}
            />
            <Button
              variant="light"
              disabled={!rssUrl.trim()}
              loading={addRss.isPending}
              onClick={() => addRss.mutate()}
            >
              添加 RSS
            </Button>
          </Group>
          {overview.isLoading && <Loader size="sm" />}
          <SimpleGrid cols={{ base: 1, md: 2 }} spacing="md">
            {groups.map((group) => (
              <SubscriptionGroupCard key={group.id} group={group} groups={groups} />
            ))}
            {standalone.length > 0 && (
              <Card withBorder radius="md" padding="md">
                <Group gap="xs" mb={6}>
                  <IconRss size={16} />
                  <Text fw={600}>未分组频道</Text>
                </Group>
                <Stack gap={0}>
                  {standalone.map((source) => (
                    <SubscriptionSourceRow key={source.id} source={source} groups={groups} />
                  ))}
                </Stack>
              </Card>
            )}
          </SimpleGrid>
          {groups.length === 0 && standalone.length === 0 && !overview.isLoading && (
            <Text c="dimmed" size="sm">
              还没有订阅。去「发现」搜索频道，或在搜索结果/频道页点「订阅」。
            </Text>
          )}
        </Tabs.Panel>

        <Tabs.Panel value="discover" pt="md">
          <SubscriptionBrowsePanel />
        </Tabs.Panel>
      </Tabs>

      <Modal
        opened={importOpen}
        onClose={() => setImportOpen(false)}
        title="导入账号订阅"
        size="lg"
      >
        <Stack gap="sm">
          {importable.isLoading && <Loader size="sm" />}
          {importable.isError && (
            <Alert color="red" title="读取订阅失败">
              {(importable.error as Error).message}
            </Alert>
          )}
          {importable.data && importTargets.length === 0 && (
            <Text size="sm" c="dimmed">
              当前账号没有可导入的已订阅频道；可以先在插件对应平台订阅，或改用链接/ID 添加。
            </Text>
          )}
          {importTargets.length > 0 && (
            <>
              <Group justify="space-between">
                <Checkbox
                  checked={allImportSelected}
                  indeterminate={selectedImportCount > 0 && !allImportSelected}
                  onChange={(event) =>
                    setImportSelected(
                      event.currentTarget.checked
                        ? importSelectable.map((target) => targetKey(target))
                        : [],
                    )
                  }
                  label="全选未订阅"
                />
                <Text size="xs" c="dimmed">
                  已选 {selectedImportCount} / {importSelectable.length}
                </Text>
              </Group>
              <div style={{ maxHeight: 420, overflowY: 'auto' }}>
                <Stack gap="xs">
                  {importTargets.map((target: SubscriptionImportTarget) => {
                    const key = targetKey(target);
                    const checked = importSelected.includes(key);
                    return (
                      <Card key={key} withBorder radius="sm" p="sm">
                        <Group gap="sm" wrap="nowrap" align="flex-start">
                          <Checkbox
                            checked={target.alreadySubscribed || checked}
                            disabled={target.alreadySubscribed}
                            onChange={(event) =>
                              setImportSelected((previous) =>
                                event.currentTarget.checked
                                  ? [...new Set([...previous, key])]
                                  : previous.filter((id) => id !== key),
                              )
                            }
                          />
                          <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
                            <Group gap={6} wrap="nowrap">
                              <Text size="sm" fw={500} truncate>
                                {target.name}
                              </Text>
                              <Badge size="xs" variant="light" color="gray">
                                {platformLabel(target.platform, pluginMeta)}
                              </Badge>
                              {target.alreadySubscribed && (
                                <Badge size="xs" color="teal" variant="light">
                                  已订阅
                                </Badge>
                              )}
                            </Group>
                            <Text size="xs" c="dimmed" truncate>
                              {target.author ? `上传者：${target.author} · ` : ''}
                              {target.worksCount ?? '?'} 期
                              {target.categories?.[0] ? ` · ${target.categories[0]}` : ''}
                            </Text>
                          </Stack>
                        </Group>
                      </Card>
                    );
                  })}
                </Stack>
              </div>
              <Group justify="flex-end">
                <Button variant="default" onClick={() => setImportOpen(false)}>
                  取消
                </Button>
                <Button
                  loading={importSubscriptions.isPending}
                  disabled={selectedImportCount === 0}
                  onClick={() => importSubscriptions.mutate()}
                >
                  导入 {selectedImportCount} 个
                </Button>
              </Group>
            </>
          )}
        </Stack>
      </Modal>

      <Divider />
      <Text size="xs" c="dimmed">
        跨源去重只会在同一人物组内做，按「标题 + 时长 + 发布时间」最佳努力判断；同一首歌的不同录音仍会分别显示。
      </Text>
    </Stack>
  );
}
