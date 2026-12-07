import { Avatar, Badge, Button, Card, Group, Stack, Text } from '@mantine/core';
import { IconRss } from '@tabler/icons-react';
import { notifications } from '@mantine/notifications';
import type { DiscoveredChannel } from '../api/types';
import { notifyError } from '../lib/notify';
import { formatUnixDate } from '../lib/format';
import {
  channelUrl,
  isPlainLeftClick,
  useChannelPreview,
  type ChannelTarget,
} from './channel-preview';
import { usePluginMeta } from './PluginMetaProvider';
import { platformLabel } from '../lib/platforms';
import { useSubscriptionStatus } from './useSubscriptionStatus';

/** 订阅发现候选卡：页面与 Agent 工具卡共用。 */
export function SubscriptionCandidateCard({
  candidate,
  onSubscribed,
  compact = false,
}: {
  candidate: DiscoveredChannel;
  onSubscribed?: () => void;
  compact?: boolean;
}) {
  const { subscribed, checked, pending, subscribe } = useSubscriptionStatus(
    candidate.platform,
    candidate.targetId,
  );
  // 总览还没加载完时先用发现结果里的快照，避免“已订阅”闪成“订阅”；
  // 一旦总览返回，按钮状态完全以服务端为准（取消订阅后也会同步）。
  const done = subscribed || (!checked && candidate.alreadySubscribed);
  const preview = useChannelPreview();
  const pluginMeta = usePluginMeta();
  const canPreview = Boolean(
    pluginMeta[candidate.platform]?.capabilities?.includes('getArtistWorks'),
  );
  const channel: ChannelTarget = {
    platform: candidate.platform,
    id: candidate.targetId,
    name: candidate.name,
    ...(candidate.avatar ? { avatar: candidate.avatar } : {}),
    ...(candidate.description ? { description: candidate.description } : {}),
    ...(candidate.fans !== undefined ? { fans: candidate.fans } : {}),
    ...(candidate.worksCount !== undefined ? { worksCount: candidate.worksCount } : {}),
    kind: candidate.kind,
  };
  const channelHref = channelUrl(channel);
  const openChannel = (event: React.MouseEvent<HTMLAnchorElement>) => {
    if (!preview || !isPlainLeftClick(event)) return;
    event.preventDefault();
    preview.open(channel);
  };

  const subscribeCandidate = () => {
    if (done || pending) return;
    void subscribe({
      kind: candidate.kind,
      name: candidate.name,
      ...(candidate.avatar ? { cover: candidate.avatar } : {}),
      ...(candidate.ownerName ? { author: candidate.ownerName } : {}),
      ...(candidate.description ? { description: candidate.description } : {}),
    })
      .then((inserted) => {
        if (!inserted) return;
        notifications.show({ color: 'teal', message: `已订阅：${candidate.name}` });
        onSubscribed?.();
      })
      .catch((err) => notifyError('订阅失败', err));
  };

  return (
    <Card withBorder radius="md" padding={compact ? 'sm' : 'md'}>
      <Group align="flex-start" wrap="nowrap">
        {canPreview ? (
          <a href={channelHref} onClick={openChannel} aria-label={`打开 ${candidate.name}`}>
            <Avatar
              src={candidate.avatar}
              radius="md"
              size={compact ? 36 : 48}
              imageProps={{ referrerPolicy: 'no-referrer' }}
            >
              <IconRss size={18} />
            </Avatar>
          </a>
        ) : (
          <Avatar
            src={candidate.avatar}
            radius="md"
            size={compact ? 36 : 48}
            imageProps={{ referrerPolicy: 'no-referrer' }}
          >
            <IconRss size={18} />
          </Avatar>
        )}
        <Stack gap={4} style={{ flex: 1, minWidth: 0 }}>
          <Group gap={6} wrap="nowrap">
            {canPreview ? (
              <Text
                component="a"
                href={channelHref}
                onClick={openChannel}
                fw={600}
                size="sm"
                truncate
                style={{ color: 'inherit' }}
              >
                {candidate.name}
              </Text>
            ) : (
              <Text fw={600} size="sm" truncate>
                {candidate.name}
              </Text>
            )}
            <Badge size="xs" variant="light" color="gray">
              {platformLabel(candidate.platform, pluginMeta)}
            </Badge>
            <Badge size="xs" variant="light" color="blue">
              {candidate.kind === 'artist'
                ? '歌手'
                : candidate.kind === 'up'
                  ? 'UP 主'
                  : candidate.kind === 'podcast_channel'
                    ? '播客频道'
                    : candidate.kind}
            </Badge>
            {done && (
              <Badge size="xs" variant="light" color="teal">
                已订阅
              </Badge>
            )}
            {candidate.role === 'collection' && (
              <Badge size="xs" variant="light" color="grape">
                合集/频道
              </Badge>
            )}
            {candidate.relation === 'self' && candidate.role !== 'collection' && (
              <Badge size="xs" variant="light" color="blue">
                本人/官方
              </Badge>
            )}
            {candidate.relation === 'fan' && candidate.role !== 'collection' && (
              <Badge size="xs" variant="light" color="yellow">
                粉丝/搬运（非本人）
              </Badge>
            )}
            {candidate.relation === 'related' && candidate.role !== 'collection' && (
              <Badge size="xs" variant="light" color="gray">
                相关频道
              </Badge>
            )}
            {candidate.channelKind === 'playlist' && (
              <Badge size="xs" variant="light" color="orange">
                歌单/合集
              </Badge>
            )}
            {candidate.channelKind === 'official' && candidate.verified && (
              <Badge size="xs" variant="light" color="blue">
                官方认证
              </Badge>
            )}
            {candidate.lowActivity && (
              <Badge size="xs" variant="light" color="gray">
                小频道
              </Badge>
            )}
            {candidate.llm?.bucket === 'reject' && (
              <Badge size="xs" variant="light" color="red">
                LLM 未推荐
              </Badge>
            )}
            {candidate.semantic && !candidate.semantic.keep && candidate.llm?.bucket !== 'reject' && (
              <Badge size="xs" variant="light" color="red">
                语义：非音乐/非目标
              </Badge>
            )}
          </Group>
          <Text size="xs" c="dimmed" lineClamp={2}>
            {candidate.description || candidate.reasons.slice(0, 2).join('；')}
          </Text>
          {(candidate.ownerName || candidate.matchedAlias) && (
            <Group gap={6}>
              {candidate.ownerName && candidate.ownerName !== candidate.name && (
                <Text size="xs" c="dimmed">
                  上传者：{candidate.ownerName}
                </Text>
              )}
              {candidate.matchedAlias && (
                <Text size="xs" c="dimmed">
                  别名匹配：{candidate.matchedAlias}
                </Text>
              )}
            </Group>
          )}
          <Group gap={6}>
            {candidate.llm ? (
              <Text size="xs" fw={600} c="teal.6">
                语义匹配{' '}
                {Math.round(
                  (candidate.llm.queryFit * 0.6 + candidate.llm.musicFit * 0.4) * 100,
                )}
                %
              </Text>
            ) : (
              candidate.score > 0 && (
                <Text size="xs" fw={600} c="teal.6">
                  {candidate.score.toFixed(1)} 分
                </Text>
              )
            )}
            {candidate.fans !== undefined && (
              <Text size="xs" c="dimmed">
                {candidate.fans >= 10_000
                  ? `${(candidate.fans / 10_000).toFixed(1)} 万订阅`
                  : `${candidate.fans} 订阅`}
              </Text>
            )}
            {candidate.worksCount !== undefined && (
              <Text size="xs" c="dimmed">
                {candidate.worksCount} 条内容
              </Text>
            )}
            {candidate.lastPublishedAt && (
              <Text size="xs" c="dimmed">
                最近 {formatUnixDate(candidate.lastPublishedAt)}
              </Text>
            )}
            {(candidate.llm || candidate.musicRatio !== undefined) && (
              <Badge
                size="xs"
                variant="dot"
                color={
                  (candidate.llm?.musicFit ?? candidate.musicRatio ?? 0) >= 0.7 ? 'teal' : 'gray'
                }
              >
                音乐{' '}
                {Math.round(
                  (candidate.llm?.musicFit ?? candidate.musicRatio ?? 0) * 100,
                )}
                %
              </Badge>
            )}
          </Group>
          {candidate.llm?.reason && (
            <Text size="xs" c="dimmed" lineClamp={2}>
              AI：{candidate.llm.reason}
            </Text>
          )}
          {candidate.reasons.length > 0 && (
            <Text size="xs" c="dimmed" lineClamp={2}>
              {candidate.reasons.join('；')}
            </Text>
          )}
          {(candidate.sourceQuery || candidate.sourceTag) && (
            <Text size="xs" c="dimmed">
              来源：{candidate.sourceTag ? `标签 ${candidate.sourceTag}` : `搜索「${candidate.sourceQuery}」`}
            </Text>
          )}
          {candidate.latestError && (
            <Text size="xs" c="orange.6" lineClamp={1}>
              {candidate.latestError}
            </Text>
          )}
          {candidate.evidence && candidate.evidence.length > 0 && (
            <Text size="xs" c="dimmed" lineClamp={2}>
              收录：{candidate.evidence.slice(0, 2).join(' / ')}
              {candidate.matchCount ? `（共 ${candidate.matchCount} 条）` : ''}
            </Text>
          )}
          {canPreview && (
            <Text
              size="xs"
              component="a"
              href={channelHref}
              onClick={openChannel}
              c="grape.6"
              fw={500}
            >
              查看节目 →
            </Text>
          )}
          {!compact && candidate.latest.length > 0 && (
            <Stack gap={1}>
              {candidate.latest.slice(0, 2).map((item) => (
                <Text key={`${item.platform}:${item.id}`} size="xs" c="dimmed" truncate>
                  · {item.title}
                </Text>
              ))}
            </Stack>
          )}
        </Stack>
        <Button
          size="compact-sm"
          variant={done ? 'light' : 'filled'}
          loading={pending}
          disabled={done}
          onClick={subscribeCandidate}
        >
          {done ? '已订阅' : '订阅'}
        </Button>
      </Group>
    </Card>
  );
}
