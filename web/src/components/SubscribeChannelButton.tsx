import { Button } from '@mantine/core';
import { notifications } from '@mantine/notifications';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import type { SubscriptionTargetKind } from '../api/types';
import { notifyError } from '../lib/notify';
import { usePluginMeta } from './PluginMetaProvider';
import { useSubscriptionStatus } from './useSubscriptionStatus';

/**
 * 频道订阅按钮：Agent 搜索结果 / 频道预览抽屉 / 频道页共用。
 * kind 优先用条目自带值，缺省回退插件 manifest 的 subscriptionTarget。
 */
export function SubscribeChannelButton({
  artist,
  kind,
  size = 'compact-sm',
}: {
  artist: Pick<
    ArtistItem,
    'platform' | 'id' | 'name' | 'avatar' | 'description' | 'ownerName' | 'kind'
  >;
  kind?: SubscriptionTargetKind;
  size?: 'compact-xs' | 'compact-sm' | 'sm';
}) {
  const meta = usePluginMeta()[artist.platform];
  const resolvedKind = kind ?? artist.kind ?? meta?.subscriptionTarget?.kind;
  const { subscribed, pending, subscribe } = useSubscriptionStatus(artist.platform, artist.id);
  if (!resolvedKind) return null;

  const onSubscribe = () => {
    if (subscribed || pending) return;
    void subscribe({
      kind: resolvedKind,
      name: artist.name,
      ...(artist.avatar ? { cover: artist.avatar } : {}),
      ...(artist.ownerName ? { author: artist.ownerName } : {}),
      ...(artist.description ? { description: artist.description } : {}),
    })
      .then((inserted) => {
        if (!inserted) return;
        notifications.show({ color: 'teal', message: `已订阅：${artist.name}` });
      })
      .catch((err) => notifyError('订阅失败', err));
  };

  return (
    <Button
      size={size}
      variant={subscribed ? 'light' : 'filled'}
      loading={pending}
      disabled={subscribed}
      onClick={onSubscribe}
    >
      {subscribed ? '已订阅' : '订阅'}
    </Button>
  );
}
