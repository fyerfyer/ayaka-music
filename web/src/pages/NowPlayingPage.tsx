import {
  ActionIcon,
  Badge,
  Button,
  Center,
  Group,
  Loader,
  Paper,
  Progress,
  ScrollArea,
  Stack,
  Switch,
  Text,
  Title,
  Tooltip,
} from '@mantine/core';
import {
  IconArrowBackUp,
  IconDownload,
  IconMusic,
  IconRotate,
  IconSparkles,
  IconWand,
  IconWorldSearch,
} from '@tabler/icons-react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { ApiError } from '../api/client';
import { usePlayerStore, onLyricsEvent, onLyricsAlignEvent } from '../store/player';
import { toAmllLines } from '../lib/lyrics';
import { notifyError, notifyInfo } from '../lib/notify';
import { useUiEffects } from '../lib/uiEffects';
import { CoverImage } from '../components/CoverImage';
import { useConfirm } from '../components/ConfirmProvider';
import { EmptyState } from '../components/EmptyState';
import { usePluginMeta } from '../components/PluginMetaProvider';
import { lyricsSourceLabel } from '../lib/platforms';
import { LyricsCandidateModal } from '../components/lyrics/LyricsCandidateModal';
import type { LyricCredit, LyricsData, PlayerSnapshot } from '../api/types';

/** AMLL/Pixi 单独分包：进入 /now 先渲染页面壳，歌词引擎在后台加载。 */
const LyricPlayer = lazy(() =>
  import('@applemusic-like-lyrics/react').then((module) => ({ default: module.LyricPlayer })),
);

function isLoadingResponse(x: unknown): x is { loading: true } {
  return typeof x === 'object' && x !== null && 'loading' in x;
}

/** 秒 → 带符号显示（+1.2s / -0.5s） */
function formatOffset(ms: number): string {
  const s = ms / 1000;
  return `${s > 0 ? '+' : ''}${s.toFixed(1)}s`;
}

function formatAlignmentTime(value: string): string {
  const iso = value.includes('T') ? value : `${value.replace(' ', 'T')}Z`;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function stageLabel(stage: string): string {
  switch (stage) {
    case 'audio':
      return '准备音频';
    case 'separate':
      return '分离人声';
    case 'transcribe':
      return '转写音频';
    case 'align':
      return '对齐歌词';
    default:
      return '对齐中';
  }
}

/**
 * 歌词时间轴偏移微调：音频与歌词源时间轴不一致时手动校准；
 * 写库后点歌词跳转/桌面歌词/下载副产物全部生效。
 */
function LyricOffsetControl({ platform, id, offsetMs }: { platform: string; id: string; offsetMs: number }) {
  const queryClient = useQueryClient();
  const mutation = useMutation({
    mutationFn: (next: number) => api.setLyricOffset(platform, id, next),
    onSuccess: (data) => {
      queryClient.setQueryData(['lyrics', platform, id], data);
    },
  });
  const STEPS = [-5000, -1000, -100, 100, 1000, 5000] as const;
  return (
    <Group gap={6}>
      <Text size="xs" c="dimmed">歌词偏移</Text>
      {STEPS.map((step) => (
        <Button
          key={step}
          size="compact-xs"
          variant="light"
          loading={mutation.isPending}
          onClick={() => mutation.mutate(offsetMs + step)}
        >
          {step > 0 ? `+${step / 1000}` : `${step / 1000}`}s
        </Button>
      ))}
      <Text size="xs" c={offsetMs !== 0 ? 'blue' : 'dimmed'} fw={500}>
        {formatOffset(offsetMs)}
      </Text>
      {offsetMs !== 0 && (
        <Tooltip label="重置为 0">
          <ActionIcon size="sm" variant="subtle" loading={mutation.isPending} onClick={() => mutation.mutate(0)}>
            <IconRotate size={13} />
          </ActionIcon>
        </Tooltip>
      )}
    </Group>
  );
}

/** 词曲编制作名单：无时间轴歌词/无歌词时在歌词区顶部展示。 */
function CreditsBlock({ credits }: { credits: LyricCredit[] }) {
  if (credits.length === 0) return null;
  return (
    <Stack gap={2} align="center" py="md" px="xl">
      {credits.map((credit) => (
        <Text key={`${credit.role}-${credit.value}`} size="sm" c="dimmed" ta="center">
          {credit.role} : {credit.value}
        </Text>
      ))}
    </Stack>
  );
}

/** 歌词面板：只有这里订阅 position/playing，左侧封面和操作按钮不跟随 500ms 进度重渲染。 */
function LyricPanel({
  track,
  amllLines,
  plainLines,
  credits,
  lyricsLoading,
  showRefresh,
  error,
  seeking,
  onSeekLine,
  onRefresh,
  onManualSearch,
  refreshPending,
}: {
  track: NonNullable<PlayerSnapshot['track']>;
  amllLines: ReturnType<typeof toAmllLines>;
  plainLines: string[];
  credits: LyricCredit[];
  lyricsLoading: boolean;
  showRefresh: boolean;
  error: string | null;
  seeking: boolean;
  onSeekLine: (index: number) => void;
  onRefresh: () => void;
  onManualSearch: () => void;
  refreshPending: boolean;
}) {
  const position = usePlayerStore((s) => s.player?.position ?? 0);
  const playing = usePlayerStore((s) => s.player?.state === 'playing');
  const effects = useUiEffects();
  const highQuality = effects === 'high';

  return (
    <Stack style={{ flex: 1, minWidth: 0, minHeight: 0 }} gap={0}>
      {amllLines.length > 0 ? (
        <div className="lyric-panel" style={{ flex: 1, minHeight: 0 }}>
          <Suspense
            fallback={
              <Center h="100%">
                <Loader size="sm" />
              </Center>
            }
          >
            <LyricPlayer
              style={{ height: '100%', width: '100%' }}
              lyricLines={amllLines}
              currentTime={position * 1000}
              playing={playing}
              isSeeking={seeking}
              enableBlur={highQuality}
              enableSpring={highQuality}
              onLyricLineClick={(event) => onSeekLine(event.lineIndex)}
            />
          </Suspense>
        </div>
      ) : plainLines.length > 0 ? (
        <div className="lyric-panel plain-lyric-panel" style={{ flex: 1, minHeight: 0 }}>
          <ScrollArea h="100%" type="auto" offsetScrollbars>
            <Stack gap="sm" py="xl" px="xl">
              <CreditsBlock credits={credits} />
              {plainLines.map((line, index) => (
                <Text key={`${index}-${line}`} size="lg" fw={500} ta="center" style={{ lineHeight: 1.7 }}>
                  {line}
                </Text>
              ))}
            </Stack>
          </ScrollArea>
        </div>
      ) : (
        <Stack justify="center" h="100%" align="center">
          <CreditsBlock credits={credits} />
          <Text c="dimmed" ta="center">
            {lyricsLoading ? '歌词加载中…' : track ? '暂无歌词（可在设置里检查歌词源）' : '从搜索或歌单开始播放一首歌'}
          </Text>
          {!lyricsLoading && error && (
            <Text size="xs" c="red" ta="center" maw={520}>
              {error}
            </Text>
          )}
          {showRefresh && (
            <Group gap="xs">
              <Button
                variant="subtle"
                size="xs"
                loading={refreshPending}
                onClick={onRefresh}
              >
                重新匹配歌词
              </Button>
              <Button variant="light" size="xs" onClick={onManualSearch}>
                手动搜索原曲
              </Button>
            </Group>
          )}
        </Stack>
      )}
    </Stack>
  );
}

export function NowPlayingPage() {
  const track = usePlayerStore((s) => s.player?.track);
  const pluginMeta = usePluginMeta();
  const queryClient = useQueryClient();
  const confirm = useConfirm();
  const [showTranslation, setShowTranslation] = useState(true);
  const [showRoman, setShowRoman] = useState(false);
  const [alignPending, setAlignPending] = useState(false);
  const [alignStage, setAlignStage] = useState('audio');
  const [alignProgress, setAlignProgress] = useState(0);
  const [seeking, setSeeking] = useState(false);
  const [candidateModalOpen, setCandidateModalOpen] = useState(false);
  const [candidateManualFirst, setCandidateManualFirst] = useState(false);
  const alignPendingRef = useRef(false);
  const seekTimerRef = useRef<number | undefined>(undefined);

  useEffect(() => () => window.clearTimeout(seekTimerRef.current), []);

  const lyricsQuery = useQuery({
    queryKey: ['lyrics', track?.platform, track?.id],
    queryFn: () => api.lyrics(track!.platform, track!.id),
    enabled: !!track,
  });

  // 服务端后台取词/对齐完成后经 WS 'lyrics' 事件回推：写进当前曲目的 query 缓存
  useEffect(() => {
    if (!track) return;
    const { platform, id } = track;
    return onLyricsEvent((payload) => {
      if (payload.platform !== platform || payload.id !== id) return;
      if (payload.data) {
        queryClient.setQueryData(['lyrics', platform, id], payload.data);
      } else if (payload.error && alignPendingRef.current) {
        alignPendingRef.current = false;
        setAlignPending(false);
        notifyError('歌词对齐失败', payload.error);
      } else if (payload.error) {
        // 后台任务失败时不能继续停在 {loading:true}，否则页面会一直显示“歌词加载中”。
        queryClient.setQueryData(['lyrics', platform, id], {
          lrc: null,
          tlyric: null,
          romalrc: null,
          lines: [],
          plainLines: [],
          credits: [],
          synced: false,
          source: 'none',
          aiTranslated: false,
          translationMeta: null,
          cover: null,
          offsetMs: 0,
          alignment: null,
          aligned: false,
          fromCache: false,
          matchConfidence: null,
          matchReason: payload.error,
        });
        notifyError('歌词获取失败', payload.error);
      }
    });
  }, [track, queryClient]);

  // 对齐进度：取音频/分离人声/转写/对齐/完成
  useEffect(() => {
    if (!track) return;
    const { platform, id } = track;
    return onLyricsAlignEvent((payload) => {
      if (payload.platform !== platform || payload.id !== id) return;
      if (payload.stage === 'done') {
        alignPendingRef.current = false;
        setAlignPending(false);
        setAlignProgress(1);
        notifyInfo('歌词对齐完成', '时间轴已按实际音频重新对齐，可点「还原原词」回退');
        return;
      }
      if (payload.stage === 'error') {
        alignPendingRef.current = false;
        setAlignPending(false);
        setAlignProgress(0);
        notifyError('歌词对齐失败', payload.message ?? '未知错误');
        return;
      }
      alignPendingRef.current = true;
      setAlignPending(true);
      setAlignStage(payload.stage);
      setAlignProgress(Math.max(0, Math.min(1, payload.progress)));
    });
  }, [track]);

  const alignMutation = useMutation({
    mutationFn: () => api.alignLyrics(track!.platform, track!.id),
    onSuccess: (res) => {
      if (res.started) {
        alignPendingRef.current = true;
        setAlignPending(true);
        setAlignStage('audio');
        setAlignProgress(0.01);
      } else {
        notifyInfo('歌词对齐', res.message ?? '任务进行中');
      }
    },
    onError: (err) => notifyError('歌词对齐失败', err),
  });

  const revertMutation = useMutation({
    mutationFn: () => api.revertLyricsAlign(track!.platform, track!.id),
    onSuccess: (data) => {
      queryClient.setQueryData(['lyrics', track!.platform, track!.id], data);
      notifyInfo('已还原原始歌词', '对齐产物已删除，使用原始时间轴');
    },
    onError: (err) => notifyError('还原失败', err),
  });

  const translateMutation = useMutation({
    mutationFn: (force: boolean) => api.translate(track!.platform, track!.id, force),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['lyrics', track?.platform, track?.id] });
    },
  });

  const refreshLyricsMutation = useMutation({
    mutationFn: () => api.rematchLyrics(track!.platform, track!.id),
    onSuccess: (res) => {
      queryClient.setQueryData(['lyrics', track!.platform, track!.id], res);
      notifyInfo('正在重新匹配歌词', '已清掉旧身份 plan，多源匹配完成后自动刷新');
    },
    onError: (err) => notifyError('重新匹配歌词失败', err),
  });

  const downloadMutation = useMutation({
    mutationFn: async (): Promise<'queued' | 'active' | 'redownload' | 'canceled'> => {
      if (!track) throw new Error('未在播放');
      const item = {
        platform: track.platform,
        id: track.id,
        title: track.title,
        artist: track.artist,
        cover: track.cover,
        duration: track.duration,
        type: track.type,
        extra: track.extra,
      };
      const first = await api.download(item);
      if (first.reused === 'active') return 'active';
      if (first.reused === 'done') {
        const ok = await confirm({
          title: '文件已存在',
          message: `「${track.title}」已经下载过${first.path ? `：${first.path}` : ''}。要删除旧文件并重新下载吗？`,
          confirmLabel: '覆盖下载',
          danger: true,
        });
        if (!ok) return 'canceled';
        await api.download(item, undefined, true);
        return 'redownload';
      }
      return 'queued';
    },
    onSuccess: (result) => {
      if (result === 'canceled') return;
      if (result === 'active') notifyInfo('正在下载', track?.title ?? '');
      else if (result === 'redownload') notifyInfo('已重新加入下载队列', track?.title ?? '');
      else notifyInfo('已加入下载队列', track?.title ?? '');
    },
    onError: (err) => notifyError('下载失败', err),
  });

  const resp = lyricsQuery.data;
  const lyrics: LyricsData | undefined = resp && !isLoadingResponse(resp) ? resp : undefined;
  const lyricsLoading = lyricsQuery.isLoading || (resp !== undefined && isLoadingResponse(resp));
  const amllLines = useMemo(
    () =>
      toAmllLines(lyrics?.lines ?? [], {
        showTranslation,
        showRoman,
      }),
    [lyrics, showTranslation, showRoman],
  );

  const synced = Boolean(lyrics?.synced && lyrics.lines.length > 0);
  const plainLines = lyrics?.plainLines ?? [];
  const hasLyrics = synced || plainLines.length > 0;
  const cover = track?.cover ?? lyrics?.cover ?? null;
  const hasTlyric = synced && Boolean(lyrics?.lines.some((line) => line.translation));
  const hasRoman = synced && Boolean(lyrics?.lines.some((line) => line.roman));
  const alignment = lyrics?.alignment;
  const alignRatio = alignment && alignment.total > 0 ? alignment.matched / alignment.total : 1;

  const seekToLine = (index: number): void => {
    const target = lyrics?.lines[index];
    if (!target) return;
    setSeeking(true);
    window.clearTimeout(seekTimerRef.current);
    seekTimerRef.current = window.setTimeout(() => setSeeking(false), 500);
    void api.seek(target.time / 1000);
  };

  if (!track) {
    return (
      <Center className="now-playing-page" w="100%">
        <EmptyState
          icon={<IconMusic size={26} />}
          title="还没有在播放"
          description="从搜索、歌单或 Agent 推荐里选一首歌开始；播放后这里会显示封面与滚动歌词。"
        />
      </Center>
    );
  }

  return (
    <Group align="stretch" gap="xl" wrap="nowrap" className="now-playing-page">
      <Stack className="now-playing-left" gap="md" justify="flex-start">
        <div className="now-cover-wrap">
          {cover ? (
            <CoverImage
              src={cover}
              alt={track.title}
              radius={16}
              eager
              style={{ width: '100%', height: '100%' }}
            />
          ) : (
            <Center h="100%">
              <IconMusic size={120} stroke={1} />
            </Center>
          )}
        </div>
        <Stack gap={6}>
          <Title order={2} lineClamp={2} style={{ letterSpacing: '-0.01em' }}>
            {track?.title ?? '未在播放'}
          </Title>
          <Text c="dimmed">{track?.artist ?? '—'}</Text>
          {track?.platform !== 'local' && (
            <Button
              size="compact-sm"
              variant="light"
              leftSection={<IconDownload size={14} />}
              loading={downloadMutation.isPending}
              disabled={!track}
              onClick={() => downloadMutation.mutate()}
              style={{ alignSelf: 'flex-start' }}
            >
              下载
            </Button>
          )}
          {lyrics && (
            <Group gap={4} wrap="wrap">
              <Badge size="sm" variant="light" color={lyrics.source === 'none' ? 'gray' : 'blue'}>
                歌词源：{lyricsSourceLabel(lyrics.source, pluginMeta)}
              </Badge>
              {lyrics.matchConfidence && (
                <Tooltip label={lyrics.matchReason ?? '匹配依据'}>
                  <Badge
                    size="sm"
                    variant="light"
                    color={
                      lyrics.matchConfidence === 'high'
                        ? 'teal'
                        : lyrics.matchConfidence === 'medium'
                          ? 'yellow'
                          : 'gray'
                    }
                  >
                    {lyrics.matchConfidence === 'high'
                      ? '高置信'
                      : lyrics.matchConfidence === 'medium'
                        ? '待确认'
                        : '低置信'}
                  </Badge>
                </Tooltip>
              )}
              {!synced && plainLines.length > 0 && (
                <Badge size="sm" variant="light" color="yellow">
                  未同步
                </Badge>
              )}
              {lyrics.aiTranslated && (
                <Tooltip label={lyrics.translationMeta ? `模型：${lyrics.translationMeta.model}` : 'AI 翻译'}>
                  <Badge size="sm" color="grape">
                    AI 补翻
                  </Badge>
                </Tooltip>
              )}
              {alignment && (
                <Tooltip
                  label={`${alignment.model} · ${alignment.device}/${alignment.computeType}${alignment.separate ? ' · 人声分离' : ''} · ${formatAlignmentTime(alignment.createdAt)}`}
                >
                  <Badge size="sm" variant="light" color={alignRatio < 0.5 ? 'yellow' : 'teal'}>
                    自动对齐 {alignment.matched}/{alignment.total}
                    {alignRatio < 0.5 ? '（置信度低）' : ''}
                  </Badge>
                </Tooltip>
              )}
            </Group>
          )}
        </Stack>
      </Stack>

      <Stack className="now-playing-right" gap="sm">
        <Paper className="now-toolbar" p="xs">
          <Stack gap="xs">
            <Group gap="sm" wrap="wrap" align="center">
              <Switch
                size="sm"
                label="译文"
                checked={showTranslation}
                onChange={(e) => setShowTranslation(e.currentTarget.checked)}
                disabled={!hasTlyric}
              />
              <Switch
                size="sm"
                label="罗马音"
                checked={showRoman}
                onChange={(e) => setShowRoman(e.currentTarget.checked)}
                disabled={!hasRoman}
              />
              <Tooltip label="打开网页搜索原曲并选择歌词的弹窗（不会自动修改当前歌词）">
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  leftSection={<IconWorldSearch size={13} />}
                  onClick={() => {
                    setCandidateManualFirst(true);
                    setCandidateModalOpen(true);
                  }}
                >
                  网页搜索歌词
                </Button>
              </Tooltip>
              {lyrics && track && hasLyrics && (
                <Tooltip label="清掉旧匹配结果，重新走多源匹配">
                  <Button
                    size="xs"
                    variant="subtle"
                    color="gray"
                    leftSection={<IconRotate size={13} />}
                    loading={refreshLyricsMutation.isPending}
                    onClick={() => refreshLyricsMutation.mutate()}
                  >
                    重新匹配
                  </Button>
                </Tooltip>
              )}
              {lyrics && track && (
                <Button
                  size="xs"
                  variant="subtle"
                  color="gray"
                  onClick={() => {
                    void api
                      .lyricsFeedback(track.platform, track.id, 'wrong', lyrics.source)
                      .catch(() => undefined);
                    setCandidateManualFirst(false);
                    setCandidateModalOpen(true);
                  }}
                >
                  歌词不对
                </Button>
              )}
              {synced && hasLyrics && !hasTlyric && (
                <Button
                  size="xs"
                  variant="light"
                  leftSection={<IconSparkles size={14} />}
                  loading={translateMutation.isPending}
                  onClick={() => translateMutation.mutate(false)}
                >
                  AI 补翻
                </Button>
              )}
              {synced && hasLyrics && hasTlyric && lyrics?.aiTranslated && (
                <Tooltip label="用当前翻译模型重新生成译文（会覆盖现有 AI 译文）">
                  <Button
                    size="xs"
                    variant="subtle"
                    leftSection={<IconSparkles size={14} />}
                    loading={translateMutation.isPending}
                    onClick={() => translateMutation.mutate(true)}
                  >
                    重新翻译
                  </Button>
                </Tooltip>
              )}
            </Group>
            {hasLyrics && track && (
              <Group gap="sm" wrap="wrap" align="center">
                {synced && (
                  <LyricOffsetControl
                    platform={track.platform}
                    id={track.id}
                    offsetMs={lyrics?.offsetMs ?? 0}
                  />
                )}
                <Tooltip
                  label={
                    synced
                      ? '用本机 Whisper 转写实际音频，重对齐歌词时间轴（搬运视频/变速版歌词轴不符时）'
                      : '纯文本歌词会用均匀时间轴做先验，由 Whisper 从实际音频生成时间轴'
                  }
                >
                  <Button
                    size="compact-xs"
                    variant="light"
                    leftSection={<IconWand size={13} />}
                    loading={alignPending || alignMutation.isPending}
                    onClick={() => alignMutation.mutate()}
                  >
                    {alignPending ? `${stageLabel(alignStage)}…` : lyrics?.aligned ? '重新对齐' : '自动对齐'}
                  </Button>
                </Tooltip>
                {lyrics?.aligned && (
                  <Tooltip label="删除对齐产物，恢复原始三轨时间轴">
                    <Button
                      size="compact-xs"
                      variant="subtle"
                      color="gray"
                      leftSection={<IconArrowBackUp size={13} />}
                      loading={revertMutation.isPending}
                      onClick={() => revertMutation.mutate()}
                    >
                      还原原词
                    </Button>
                  </Tooltip>
                )}
              </Group>
            )}
            {alignPending && <Progress value={alignProgress * 100} size="xs" radius="xl" animated />}
            {translateMutation.error && (
              <Text size="sm" c="red">
                {(translateMutation.error as ApiError).message}
              </Text>
            )}
          </Stack>
        </Paper>
        <LyricPanel
          track={track}
          amllLines={amllLines}
          plainLines={plainLines}
          credits={lyrics?.credits ?? []}
          lyricsLoading={lyricsLoading}
          showRefresh={!lyricsLoading && !hasLyrics}
          error={!lyricsLoading && !hasLyrics ? lyrics?.matchReason ?? null : null}
          seeking={seeking}
          onSeekLine={seekToLine}
          onRefresh={() => refreshLyricsMutation.mutate()}
          onManualSearch={() => {
            setCandidateManualFirst(true);
            setCandidateModalOpen(true);
          }}
          refreshPending={refreshLyricsMutation.isPending}
        />
      </Stack>
      {track && (
        <LyricsCandidateModal
          opened={candidateModalOpen}
          onClose={() => setCandidateModalOpen(false)}
          platform={track.platform}
          id={track.id}
          defaultTitle={track.title}
          defaultArtist={track.artist}
          autoLoad={!candidateManualFirst}
          onSelected={(data) =>
            queryClient.setQueryData(['lyrics', track.platform, track.id], data)
          }
        />
      )}
    </Group>
  );
}
