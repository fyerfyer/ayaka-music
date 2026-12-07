import {
  Alert,
  Anchor,
  Badge,
  Button,
  Group,
  Loader,
  Modal,
  Paper,
  ScrollArea,
  Stack,
  Text,
  TextInput,
} from '@mantine/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import type {
  LyricsCandidateView,
  LyricsCandidatesResponse,
  LyricsData,
  LyricsWebSearchCandidate,
  LyricsWebSearchResponse,
} from '../../api/types';
import { formatTime } from '../../lib/format';
import { notifyError, notifyInfo } from '../../lib/notify';
import { lyricsSourceLabel } from '../../lib/platforms';
import { usePluginMeta } from '../PluginMetaProvider';

function confidenceColor(value: LyricsCandidateView['confidence']): string {
  return value === 'high' ? 'teal' : value === 'medium' ? 'yellow' : 'gray';
}

function confidenceLabel(value: 'high' | 'medium' | 'low'): string {
  return value === 'high' ? '高置信' : value === 'medium' ? '待确认' : '低置信';
}

function CandidateRow({
  candidate,
  pending,
  onSelect,
}: {
  candidate: LyricsCandidateView;
  pending: boolean;
  onSelect: () => void;
}) {
  const pluginMeta = usePluginMeta();
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const previewLines = previewExpanded ? candidate.preview : candidate.preview.slice(0, 6);
  return (
    <Stack
      gap={6}
      p="sm"
      style={{
        border: '1px solid var(--glass-border)',
        borderRadius: 12,
        background: 'var(--glass-bg)',
      }}
    >
      <Group justify="space-between" align="flex-start" gap="sm">
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Text fw={600} lineClamp={2}>
            {candidate.title || '（无标题）'}
          </Text>
          <Text size="sm" c="dimmed" lineClamp={1}>
            {candidate.artists.join(' / ') || '未知艺人'}
            {candidate.album ? ` · ${candidate.album}` : ''}
            {candidate.duration ? ` · ${formatTime(candidate.duration)}` : ''}
          </Text>
        </Stack>
        <Group gap={6} wrap="wrap" justify="flex-end">
          {candidate.recommended && (
            <Badge size="sm" variant="filled" color="blue">
              LLM 推荐
            </Badge>
          )}
          <Badge size="sm" variant="light">
            {lyricsSourceLabel(candidate.provider, pluginMeta)}
          </Badge>
          <Badge size="sm" variant="subtle" color="gray">
            评分 {candidate.score}
          </Badge>
          <Badge size="sm" variant="light" color={confidenceColor(candidate.confidence)}>
            {confidenceLabel(candidate.confidence)}
          </Badge>
          {candidate.hasTranslation && (
            <Badge size="sm" variant="light" color="grape">
              译文
            </Badge>
          )}
          {candidate.hasRoman && (
            <Badge size="sm" variant="light" color="teal">
              罗马音
            </Badge>
          )}
          {!candidate.accepted && (
            <Badge size="sm" variant="light" color="red">
              未通过校验
            </Badge>
          )}
        </Group>
      </Group>
      {!candidate.recommended && candidate.reasons.length > 0 && (
        <Text size="xs" c="dimmed">
          {candidate.reasons.join(' · ')}
        </Text>
      )}
      {candidate.preview.length > 0 && (
        <Stack gap={1}>
          {previewLines.map((line, index) => (
            <Text
              key={`${index}-${line}`}
              size="xs"
              c="dimmed"
              lineClamp={previewExpanded ? undefined : 1}
            >
              {line}
            </Text>
          ))}
          {candidate.preview.length > 6 && (
            <Button
              size="compact-xs"
              variant="subtle"
              onClick={() => setPreviewExpanded((value) => !value)}
              style={{ alignSelf: 'flex-start' }}
            >
              {previewExpanded
                ? '收起预览'
                : `展开全部预览（${candidate.preview.length} 行）`}
            </Button>
          )}
        </Stack>
      )}
      <Group justify="flex-end">
        <Button size="compact-xs" variant="light" loading={pending} onClick={onSelect}>
          用这份歌词
        </Button>
      </Group>
    </Stack>
  );
}

function WebCandidateRow({
  candidate,
  onUse,
}: {
  candidate: LyricsWebSearchCandidate;
  onUse: () => void;
}) {
  return (
    <Stack
      gap={6}
      p="sm"
      style={{
        border: '1px solid var(--glass-border)',
        borderRadius: 12,
        background: 'var(--glass-bg)',
      }}
    >
      <Group justify="space-between" align="flex-start" gap="sm">
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Text fw={600} lineClamp={2}>
            {candidate.title}
          </Text>
          <Text size="sm" c="dimmed" lineClamp={1}>
            {candidate.artists.join(' / ') || '未知艺人'}
          </Text>
        </Stack>
        <Badge size="sm" variant="light" color={confidenceColor(candidate.confidence)}>
          {confidenceLabel(candidate.confidence)}
        </Badge>
      </Group>
      {candidate.reason && (
        <Text size="xs" c="dimmed">
          {candidate.reason}
        </Text>
      )}
      <Group justify="space-between" align="center">
        <Anchor href={candidate.evidenceUrl} target="_blank" rel="noreferrer" size="xs" lineClamp={1}>
          查看来源
        </Anchor>
        <Button size="compact-xs" variant="light" onClick={onUse}>
          用这个搜索
        </Button>
      </Group>
    </Stack>
  );
}

export function LyricsCandidateModal({
  opened,
  onClose,
  platform,
  id,
  defaultTitle = '',
  defaultArtist = '',
  autoLoad = true,
  onSelected,
}: {
  opened: boolean;
  onClose: () => void;
  platform: string;
  id: string;
  defaultTitle?: string;
  defaultArtist?: string;
  /** 从“手动搜索原曲”打开时跳过自动候选 fan-out，直接让用户输入。 */
  autoLoad?: boolean;
  onSelected: (data: LyricsData) => void;
}) {
  const pluginMeta = usePluginMeta();
  const [manualTitle, setManualTitle] = useState(defaultTitle);
  const [manualArtist, setManualArtist] = useState(defaultArtist);
  const [webQuery, setWebQuery] = useState(() => [defaultTitle, '原曲'].filter(Boolean).join(' '));
  const [manualResult, setManualResult] = useState<LyricsCandidatesResponse | null>(null);
  const [webResult, setWebResult] = useState<LyricsWebSearchResponse | null>(null);

  useEffect(() => {
    if (!opened) return;
    setManualTitle(defaultTitle);
    setManualArtist(defaultArtist);
    setWebQuery([defaultTitle, '原曲'].filter(Boolean).join(' '));
    setManualResult(null);
    setWebResult(null);
  }, [opened, defaultTitle, defaultArtist]);

  const candidates = useQuery({
    queryKey: ['lyricsCandidates', platform, id],
    queryFn: () => api.lyricsCandidates(platform, id, true),
    enabled: opened && autoLoad,
    staleTime: 0,
    retry: false,
  });
  const search = useMutation({
    mutationFn: (input: { title: string; artist: string }) =>
      api.searchLyricsManual(platform, id, input.title, input.artist),
    onSuccess: (data) => setManualResult(data),
    onError: (err) => notifyError('手动搜索失败', err),
  });
  const webSearch = useMutation({
    mutationFn: () =>
      api.searchLyricsWeb(platform, id, webQuery.trim() || manualTitle.trim()),
    onSuccess: (data) => setWebResult(data),
    onError: (err) => notifyError('网页搜索失败', err),
  });
  const saveIdentity = useMutation({
    mutationFn: () =>
      api.saveLyricsIdentity(platform, id, {
        titles: [manualTitle.trim()],
        artists: manualArtist.trim() ? [manualArtist.trim()] : [],
      }),
    onSuccess: () => {
      notifyInfo('已保存识别结果', '后台会按新身份重新匹配歌词');
      onClose();
    },
    onError: (err) => notifyError('保存识别结果失败', err),
  });
  const select = useMutation({
    mutationFn: (candidate: LyricsCandidateView) =>
      api.selectLyricsCandidate(platform, id, candidate.provider, candidate.providerId),
    onSuccess: (data, candidate) => {
      void api
        .lyricsFeedback(platform, id, 'correct', candidate.provider, candidate.providerId)
        .catch(() => undefined);
      onSelected(data);
      notifyInfo('已切换歌词', '这份歌词已写入缓存，并保存为该曲目的手动匹配');
      onClose();
    },
    onError: (err) => notifyError('切换歌词失败', err),
  });

  const useWebCandidate = (candidate: LyricsWebSearchCandidate): void => {
    const artist = candidate.artists.join(' / ');
    setManualTitle(candidate.title);
    setManualArtist(artist);
    search.mutate({ title: candidate.title, artist });
  };

  const view = manualResult ?? candidates.data;
  const loading = !manualResult && candidates.isLoading;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      title="选择歌词候选"
      size="xl"
      centered
      scrollAreaComponent={ScrollArea.Autosize}
    >
      <Stack gap="sm">
        <Text size="sm" c="dimmed">
          长尾译名/翻唱可以手动搜索原曲，或先用网页搜索找到原曲名再搜歌词。手动搜索会跳过原曲身份识别，候选仍会做 LLM 排序。
        </Text>

        <Paper className="glass-panel" p="sm">
          <Stack gap="xs">
            <Text size="sm" fw={600}>
              手动搜索原曲
            </Text>
            <Group align="flex-end" gap="xs" wrap="wrap">
              <TextInput
                label="原曲名"
                value={manualTitle}
                onChange={(event) => setManualTitle(event.currentTarget.value)}
                style={{ flex: 1, minWidth: 220 }}
              />
              <TextInput
                label="艺人（可选）"
                value={manualArtist}
                onChange={(event) => setManualArtist(event.currentTarget.value)}
                style={{ flex: 1, minWidth: 160 }}
              />
              <Button
                size="xs"
                variant="light"
                loading={search.isPending}
                disabled={!manualTitle.trim()}
                onClick={() =>
                  search.mutate({ title: manualTitle.trim(), artist: manualArtist.trim() })
                }
              >
                搜索
              </Button>
              <Button
                size="xs"
                variant="subtle"
                loading={saveIdentity.isPending}
                disabled={!manualTitle.trim()}
                onClick={() => saveIdentity.mutate()}
              >
                保存识别结果
              </Button>
            </Group>
            <TextInput
              label="网页搜索关键词"
              value={webQuery}
              onChange={(event) => setWebQuery(event.currentTarget.value)}
              placeholder="可加 初音ミク / 歌ってみた / 原曲"
            />
            <Group gap="xs">
              <Button
                size="compact-sm"
                variant="light"
                loading={webSearch.isPending}
                disabled={!webQuery.trim() && !manualTitle.trim()}
                onClick={() => webSearch.mutate()}
              >
                网页搜索原曲
              </Button>
              <Text size="xs" c="dimmed">
                AI 会从网页结果中提取候选原曲名；不会自动触发歌词搜索。
              </Text>
            </Group>
            <Text size="xs" c="dimmed">
              保存识别结果会覆盖这首歌的自动身份并重新匹配；选中任意候选也会自动保存该候选身份。
            </Text>
          </Stack>
        </Paper>

        {search.isError && (
          <Alert color="red" title="手动搜索失败">
            {(search.error as Error).message}
          </Alert>
        )}
        {webSearch.isError && (
          <Alert color="red" title="网页搜索失败">
            {(webSearch.error as Error).message}
          </Alert>
        )}

        {webResult && (
          <Paper className="glass-panel" p="sm">
            <Stack gap="xs">
              <Text size="sm" fw={600}>
                网页搜索：{webResult.query}
              </Text>
              {webResult.candidates.length > 0 ? (
                webResult.candidates.map((candidate, index) => (
                  <WebCandidateRow
                    key={`${index}:${candidate.title}`}
                    candidate={candidate}
                    onUse={() => useWebCandidate(candidate)}
                  />
                ))
              ) : (
                <Alert color="gray">
                  没有从网页结果中提取到确定的原曲名，可查看下方原始结果或手动输入。
                </Alert>
              )}
              {webResult.results.length > 0 && (
                <Stack gap={6}>
                  <Text size="xs" c="dimmed" fw={600}>
                    网页原始结果
                  </Text>
                  {webResult.results.map((result) => (
                    <Stack key={result.url} gap={0}>
                      <Anchor href={result.url} target="_blank" rel="noreferrer" size="xs" lineClamp={1}>
                        {result.title || result.url}
                      </Anchor>
                      {result.snippet && (
                        <Text size="xs" c="dimmed" lineClamp={1}>
                          {result.snippet}
                        </Text>
                      )}
                    </Stack>
                  ))}
                </Stack>
              )}
            </Stack>
          </Paper>
        )}

        {loading && (
          <Group justify="center" py="xl">
            <Loader size="sm" />
            <Text size="sm" c="dimmed">
              正在多源搜索并交给 LLM 排序…
            </Text>
          </Group>
        )}
        {candidates.error && !manualResult && (
          <Alert color="red" title="候选搜索失败">
            {(candidates.error as Error).message}
          </Alert>
        )}
        {view?.identity && (
          <Text size="xs" c="dimmed">
            识别结果：{view.identity.titles.join(' / ') || '—'}
            {view.identity.artists.length > 0 ? ` · ${view.identity.artists.join(' / ')}` : ''}
            {` · ${view.identity.confidence}`}
          </Text>
        )}
        {view?.decision && (
          <Alert
            color={
              view.decision.status === 'llm'
                ? 'blue'
                : view.decision.status === 'direct'
                  ? 'teal'
                  : 'yellow'
            }
            title="LLM 候选排序"
          >
            {view.decision.status === 'llm'
              ? `推荐：${lyricsSourceLabel(view.decision.provider, pluginMeta)}${
                  view.decision.reason ? ` · ${view.decision.reason}` : ''
                }${view.decision.fromCache ? '（缓存）' : ''}`
              : view.decision.status === 'direct'
                ? '平台直取歌词，未进入跨源 LLM 排序。'
                : view.decision.status === 'veto'
                  ? 'LLM 判断没有匹配的歌词；候选仅供参考。'
                  : view.decision.status === 'uncertain'
                    ? 'LLM 不确定是否同一首歌；候选仅供参考，请手动选择。'
                    : view.decision.status === 'no-usable'
                      ? 'LLM 选中的候选没有可用歌词；候选仅供参考。'
                      : view.decision.status === 'empty'
                        ? '没有通过硬过滤的候选。'
                        : 'LLM 排序未完成，候选按规则分展示，请手动选择。'}
          </Alert>
        )}
        {view && view.candidates.length === 0 && !loading && !search.isPending && (
          <Alert color="gray">没有找到候选。可以换一个原曲名/艺人再搜，或检查歌词源设置。</Alert>
        )}
        {view?.candidates.map((candidate) => (
          <CandidateRow
            key={`${candidate.provider}:${candidate.providerId}`}
            candidate={candidate}
            pending={select.isPending && select.variables?.provider === candidate.provider && select.variables?.providerId === candidate.providerId}
            onSelect={() => select.mutate(candidate)}
          />
        ))}
      </Stack>
    </Modal>
  );
}
