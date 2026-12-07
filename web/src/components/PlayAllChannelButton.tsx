import { useState } from 'react';
import { Button, type ButtonProps } from '@mantine/core';
import { IconPlayerPlay } from '@tabler/icons-react';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { api } from '../api';
import { notifyError } from '../lib/notify';
import { usePluginMeta } from './PluginMetaProvider';

/**
 * 频道「播放全部」：由后端用插件 getAllWorks 拉全量节目并直接 playCollection，
 * 不把几百条 MusicItem 经浏览器往返。插件未声明该能力时不渲染。
 */
export function PlayAllChannelButton({
  artist,
  size = 'compact-sm',
  variant = 'light',
  label = '播放全部',
}: {
  artist: ArtistItem;
  size?: ButtonProps['size'];
  variant?: ButtonProps['variant'];
  label?: string;
}) {
  const meta = usePluginMeta();
  const [loading, setLoading] = useState(false);
  if (!meta[artist.platform]?.capabilities?.includes('getAllWorks')) return null;

  const playAll = async (): Promise<void> => {
    setLoading(true);
    try {
      await api.playChannel(artist);
    } catch (err) {
      notifyError('播放全部失败', err);
    } finally {
      setLoading(false);
    }
  };

  return (
    <Button
      size={size}
      variant={variant}
      leftSection={<IconPlayerPlay size={14} />}
      loading={loading}
      onClick={() => void playAll()}
      title={`播放「${artist.name}」全部节目`}
      style={{ flexShrink: 0 }}
    >
      {loading ? '正在准备…' : label}
    </Button>
  );
}
