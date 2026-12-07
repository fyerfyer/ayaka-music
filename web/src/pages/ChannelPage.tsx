import { Paper, Stack } from '@mantine/core';
import { useCallback, useEffect, useMemo } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { ChannelView } from '../components/ChannelView';

function decodeParam(value: string | null): string | undefined {
  if (!value) return undefined;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 频道/播客页：发现结果和 Agent 候选卡点进来，展示该频道的最新节目/视频。
 * 元数据通过 query 参数从候选卡带过来；直接刷新也能显示 name/avatar（缺失时回退 id）。
 * 普通左键从搜索结果/Agent 进入时优先走 ChannelPreviewProvider 的右侧预览抽屉。
 */
export function ChannelPage() {
  const { platform = '', id = '' } = useParams<{ platform: string; id: string }>();
  const [searchParams, setSearchParams] = useSearchParams();
  const page = Math.max(1, Number(searchParams.get('page') ?? '1') || 1);
  const searchQuery = searchParams.get('q') ?? '';
  const searchPage = Math.max(1, Number(searchParams.get('spage') ?? '1') || 1);
  const setPage = useCallback(
    (next: number) => {
      const params = new URLSearchParams(searchParams);
      if (next <= 1) params.delete('page');
      else params.set('page', String(next));
      setSearchParams(params);
    },
    [searchParams, setSearchParams],
  );
  const setSearchQuery = useCallback(
    (next: string) => {
      const params = new URLSearchParams(searchParams);
      if (next.trim()) params.set('q', next);
      else params.delete('q');
      params.delete('spage');
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );
  const setSearchPage = useCallback(
    (next: number) => {
      const params = new URLSearchParams(searchParams);
      if (next <= 1) params.delete('spage');
      else params.set('spage', String(next));
      setSearchParams(params);
    },
    [searchParams, setSearchParams],
  );
  const name = decodeParam(searchParams.get('name')) ?? id;
  const avatar = decodeParam(searchParams.get('avatar'));
  const description = decodeParam(searchParams.get('description'));
  const fans = Number(searchParams.get('fans') ?? '') || undefined;
  const worksCount = Number(searchParams.get('works') ?? '') || undefined;
  const kindParam = searchParams.get('kind');
  const kind =
    kindParam === 'podcast_channel' ||
    kindParam === 'artist' ||
    kindParam === 'up' ||
    kindParam === 'rss'
      ? kindParam
      : undefined;

  const artist = useMemo<ArtistItem>(
    () => ({
      platform,
      id,
      name,
      ...(avatar ? { avatar } : {}),
      ...(description ? { description } : {}),
      ...(fans !== undefined ? { fans } : {}),
      ...(worksCount !== undefined ? { worksCount } : {}),
      ...(kind ? { kind } : {}),
    }),
    [platform, id, name, avatar, description, fans, worksCount, kind],
  );

  // 频道页以显式分页为主：打开/翻页都回到顶部，不再恢复上次滚到页码条的底部位置。
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, [platform, id, page]);

  return (
    <Stack gap="md" className="app-page">
      <Paper className="glass-panel" p="md">
        <ChannelView
          artist={artist}
          page={page}
          onPageChange={setPage}
          search={searchQuery}
          onSearchChange={setSearchQuery}
          searchPage={searchPage}
          onSearchPageChange={setSearchPage}
        />
      </Paper>
    </Stack>
  );
}
