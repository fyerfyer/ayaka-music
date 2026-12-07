import { ActionIcon, Group, Popover, Slider, Stack, Text, Tooltip, UnstyledButton } from '@mantine/core';
import {
  IconPlayerPause,
  IconPlayerPlay,
  IconPlayerSkipForward,
  IconPlayerSkipBack,
  IconRepeat,
  IconRepeatOnce,
  IconArrowsShuffle,
  IconList,
  IconVolume,
  IconVolume2,
  IconVolume3,
  IconVolumeOff,
  IconMusic,
  IconDownload,
  IconThumbDown,
  IconThumbUp,
} from '@tabler/icons-react';
import { useNavigate } from 'react-router-dom';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { usePlayerStore } from '../store/player';
import { formatTime } from '../lib/format';
import { notifyError, notifyInfo } from '../lib/notify';
import { CoverImage } from './CoverImage';
import { QueueDrawer } from './QueueDrawer';
import { VerticalVolumeSlider } from './VerticalVolumeSlider';

/** 列表循环 / 单曲循环 / 随机（无限轮换）；三种模式都不会自然停止 */
const MODES = [
  { value: 'repeat-all', label: '列表循环', icon: <IconRepeat size={18} /> },
  { value: 'repeat-one', label: '单曲循环', icon: <IconRepeatOnce size={18} /> },
  { value: 'shuffle', label: '随机播放（无限轮换）', icon: <IconArrowsShuffle size={18} /> },
] as const;

/** 底栏曲目信息：只订阅 track；进度快照复用 track 引用后不会每 500ms 重渲染。 */
function PlayerTrackInfo() {
  const track = usePlayerStore((state) => state.player?.track);
  const navigate = useNavigate();

  return (
    <Group className="player-track" gap="md" wrap="nowrap">
      <UnstyledButton
        onClick={() => void navigate('/now')}
        style={{ flexShrink: 0, borderRadius: 12 }}
        title="打开歌曲信息与歌词"
      >
        {track?.cover ? (
          <CoverImage
            src={track.cover}
            alt={track.title}
            size={56}
            radius={12}
            eager
            style={{ boxShadow: '0 4px 16px rgba(0,0,0,.25)', display: 'block' }}
          />
        ) : (
          <IconMusic size={44} stroke={1.2} />
        )}
      </UnstyledButton>
      <Stack gap={2} style={{ minWidth: 0 }}>
        <UnstyledButton onClick={() => void navigate('/now')} style={{ textAlign: 'left' }}>
          <Text size="sm" fw={650} truncate lh={1.3}>
            {track?.title ?? '未在播放'}
          </Text>
          <Text size="xs" c="dimmed" truncate>
            {track?.artist ?? '—'}
          </Text>
        </UnstyledButton>
      </Stack>
    </Group>
  );
}

function PlayerActions({
  queueOpened,
  onOpenQueue,
}: {
  queueOpened: boolean;
  onOpenQueue: () => void;
}) {
  const track = usePlayerStore((state) => state.player?.track);
  const playing = usePlayerStore((state) => state.player?.state === 'playing');
  const mode = usePlayerStore((state) => state.queue?.mode);
  const [sentiment, setSentiment] = useState<1 | -1 | 0>(0);

  useEffect(() => {
    setSentiment(0);
  }, [track?.platform, track?.id]);

  const sendFeedback = (next: 1 | -1) => {
    if (!track) return;
    const signal = sentiment === next ? 'clear' : next === 1 ? 'like' : 'dislike';
    setSentiment(sentiment === next ? 0 : next);
    api.feedback(track, signal).catch((err) => notifyError('反馈失败', err));
  };

  const setMode = (next: 'repeat-all' | 'repeat-one' | 'shuffle') => {
    api.queueMode(next).catch((err) => notifyError('切换播放模式失败', err));
  };

  const downloadCurrent = () => {
    if (!track) return;
    api
      .download({
        platform: track.platform,
        id: track.id,
        title: track.title,
        artist: track.artist,
        cover: track.cover,
        duration: track.duration,
        type: track.type,
        extra: track.extra,
      })
      .then(() => notifyInfo('已加入下载队列', track.title))
      .catch((err) => notifyError('下载失败', err));
  };

  return (
    <Group className="player-actions" justify="center" gap="xs">
      <Tooltip label="上一首">
        <ActionIcon variant="subtle" radius="xl" onClick={() => api.prev().catch((err) => notifyError('上一首失败', err))}>
          <IconPlayerSkipBack size={18} />
        </ActionIcon>
      </Tooltip>
      <ActionIcon
        size="xl"
        radius="xl"
        variant="filled"
        onClick={() => api.toggle().catch((err) => notifyError('播放控制失败', err))}
        disabled={!track}
        style={{ boxShadow: '0 4px 14px rgba(0,0,0,.28)' }}
      >
        {playing ? <IconPlayerPause size={20} /> : <IconPlayerPlay size={20} />}
      </ActionIcon>
      <Tooltip label="下一首">
        <ActionIcon variant="subtle" radius="xl" onClick={() => api.next().catch((err) => notifyError('下一首失败', err))}>
          <IconPlayerSkipForward size={18} />
        </ActionIcon>
      </Tooltip>
      {MODES.map((m) => (
        <Tooltip key={m.value} label={m.label}>
          <ActionIcon
            className="player-secondary"
            variant={mode === m.value ? 'light' : 'subtle'}
            radius="xl"
            aria-pressed={mode === m.value}
            onClick={() => setMode(m.value)}
          >
            {m.icon}
          </ActionIcon>
        </Tooltip>
      ))}
      <Tooltip label={sentiment === 1 ? '取消喜欢' : '喜欢（用于推荐）'}>
        <ActionIcon
          className="player-secondary"
          variant={sentiment === 1 ? 'light' : 'subtle'}
          color="teal"
          radius="xl"
          aria-label="喜欢当前歌曲"
          aria-pressed={sentiment === 1}
          disabled={!track}
          onClick={() => sendFeedback(1)}
        >
          <IconThumbUp size={18} />
        </ActionIcon>
      </Tooltip>
      <Tooltip label={sentiment === -1 ? '取消不喜欢' : '不喜欢（少推同类）'}>
        <ActionIcon
          className="player-secondary"
          variant={sentiment === -1 ? 'light' : 'subtle'}
          color="red"
          radius="xl"
          aria-label="不喜欢当前歌曲"
          aria-pressed={sentiment === -1}
          disabled={!track}
          onClick={() => sendFeedback(-1)}
        >
          <IconThumbDown size={18} />
        </ActionIcon>
      </Tooltip>
      {track?.platform !== 'local' && (
        <Tooltip label="下载当前歌曲">
          <ActionIcon
            className="player-secondary"
            variant="subtle"
            radius="xl"
            aria-label="下载当前歌曲"
            disabled={!track}
            onClick={downloadCurrent}
          >
            <IconDownload size={18} />
          </ActionIcon>
        </Tooltip>
      )}
      <Tooltip label="播放队列">
        <ActionIcon
          variant={queueOpened ? 'light' : 'subtle'}
          radius="xl"
          aria-label="播放队列"
          onClick={onOpenQueue}
        >
          <IconList size={18} />
        </ActionIcon>
      </Tooltip>
      <PlayerVolumeButton />
    </Group>
  );
}

/** 只有进度条和两侧时间订阅 position/duration，避免整个底栏 2Hz 重渲染。 */
function PlayerProgress() {
  const position = usePlayerStore((state) => state.player?.position ?? 0);
  const duration = usePlayerStore(
    (state) => state.player?.duration ?? state.player?.track?.duration ?? null,
  );
  const hasTrack = usePlayerStore((state) => Boolean(state.player?.track));

  return (
    <Group className="player-progress" gap="xs" wrap="nowrap">
      <Text size="xs" c="dimmed" w={36} ta="right">
        {formatTime(position)}
      </Text>
      <Slider
        style={{ flex: 1 }}
        size="xs"
        min={0}
        max={Math.max(duration ?? 0, 1)}
        value={Math.min(position, duration ?? Infinity)}
        onChangeEnd={(value) => void api.seek(value)}
        label={(value) => formatTime(value)}
        disabled={!hasTrack}
      />
      <Text size="xs" c="dimmed" w={36}>
        {formatTime(duration)}
      </Text>
    </Group>
  );
}

function PlayerVolumeButton() {
  const volume = usePlayerStore((state) => state.player?.volume ?? 100);
  const [value, setValue] = useState(volume);
  const [opened, setOpened] = useState(false);
  const draggingRef = useRef(false);

  useEffect(() => {
    // 拖动期间忽略 WS 快照里的旧音量，避免滑块被服务端状态拽回去。
    if (!draggingRef.current) setValue(volume);
  }, [volume]);

  const VolumeIcon =
    value === 0 ? IconVolumeOff : value < 34 ? IconVolume : value < 67 ? IconVolume2 : IconVolume3;

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="top"
      offset={10}
      withArrow={false}
      shadow="md"
    >
      <Popover.Target>
        <ActionIcon
          className="player-secondary"
          variant={opened ? 'light' : 'subtle'}
          radius="xl"
          aria-label={`音量 ${value}%`}
          title={`音量 ${value}%`}
          onClick={() => setOpened((current) => !current)}
        >
          <VolumeIcon size={18} />
        </ActionIcon>
      </Popover.Target>
      <Popover.Dropdown className="volume-popover">
        <Stack align="center" gap={6}>
          <Group gap={4} justify="center" wrap="nowrap">
            <VolumeIcon size={12} />
            <Text size="xs" c="dimmed" fw={600}>
              {value}%
            </Text>
          </Group>
          <VerticalVolumeSlider
            value={value}
            ariaLabel="音量"
            onChange={(next) => {
              draggingRef.current = true;
              setValue(next);
            }}
            onChangeEnd={(next) => {
              draggingRef.current = false;
              setValue(next);
              void api.volume(next).catch((err) => notifyError('音量设置失败', err));
            }}
          />
        </Stack>
      </Popover.Dropdown>
    </Popover>
  );
}

export function PlayerBar() {
  const [queueOpened, setQueueOpened] = useState(false);

  return (
    <Group className="player-bar" wrap="nowrap" px="sm" gap="lg">
      <PlayerTrackInfo />
      <Stack className="player-center" gap={6} style={{ flex: 1, minWidth: 0 }}>
        <PlayerActions queueOpened={queueOpened} onOpenQueue={() => setQueueOpened(true)} />
        <PlayerProgress />
      </Stack>
      <QueueDrawer opened={queueOpened} onClose={() => setQueueOpened(false)} />
    </Group>
  );
}
