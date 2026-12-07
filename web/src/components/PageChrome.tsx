import { ActionIcon, Burger, Group, Text, Tooltip } from '@mantine/core';
import {
  IconArrowLeft,
  IconBroadcast,
  IconDownload,
  IconHistory,
  IconLibrary,
  IconPlayerPlay,
  IconPlaylist,
  IconRss,
  IconSearch,
  IconSettings,
  IconSparkles,
  type Icon as TablerIcon,
} from '@tabler/icons-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { usePlayerStore } from '../store/player';

const PAGE_META: Array<{ pattern: RegExp; title: string; icon: TablerIcon }> = [
  { pattern: /^\/search/, title: '发现音乐', icon: IconSearch },
  { pattern: /^\/subscriptions/, title: '播客', icon: IconRss },
  { pattern: /^\/agent/, title: 'Agent', icon: IconSparkles },
  { pattern: /^\/playlists\/\d+/, title: '歌单详情', icon: IconPlaylist },
  { pattern: /^\/playlists/, title: '歌单', icon: IconPlaylist },
  { pattern: /^\/history/, title: '播放历史', icon: IconHistory },
  { pattern: /^\/now/, title: '正在播放', icon: IconPlayerPlay },
  { pattern: /^\/library/, title: '音乐库', icon: IconLibrary },
  { pattern: /^\/downloads/, title: '下载', icon: IconDownload },
  { pattern: /^\/settings/, title: '设置', icon: IconSettings },
  { pattern: /^\/channels\//, title: '频道', icon: IconBroadcast },
];

function pageMeta(pathname: string): { title: string; icon: TablerIcon } {
  return (
    PAGE_META.find((entry) => entry.pattern.test(pathname)) ?? {
      title: 'ayaka',
      icon: IconSearch,
    }
  );
}

/** 内容区顶部的浮动页头：替代原先的全宽 52px 顶栏。 */
export function PageChrome({
  opened,
  onToggle,
}: {
  opened: boolean;
  onToggle: () => void;
}) {
  const location = useLocation();
  const navigate = useNavigate();
  const connected = usePlayerStore((s) => s.connected);
  const meta = pageMeta(location.pathname);
  const Icon = meta.icon;
  // React Router 会把历史栈下标写进 history.state.idx；直达/刷新时为 0。
  const historyIndex =
    (window.history.state as { idx?: number } | null)?.idx ?? 0;
  const canGoBack = historyIndex > 0;
  // 每个页面都显示返回；没有应用内上一页时回搜索首页，避免 navigate(-1) 退出应用。
  const showBack = canGoBack || location.pathname !== '/search';
  const goBack = () => {
    if (canGoBack) navigate(-1);
    else navigate('/search');
  };

  return (
    <div className="page-chrome">
      <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
        <Burger opened={opened} onClick={onToggle} hiddenFrom="sm" size="sm" />
        {showBack && (
          <Tooltip label="返回">
            <ActionIcon
              variant="subtle"
              radius="xl"
              aria-label="返回上一页"
              onClick={goBack}
              className="page-chrome-back"
            >
              <IconArrowLeft size={17} />
            </ActionIcon>
          </Tooltip>
        )}
        <span className="page-chrome-icon">
          <Icon size={15} stroke={1.9} />
        </span>
        <Text fw={700} size="sm" truncate className="page-chrome-title">
          {meta.title}
        </Text>
      </Group>
      <Group gap={8} wrap="nowrap">
        <span className="connection-dot" data-connected={connected || undefined} />
        <Text size="xs" c="dimmed" visibleFrom="xs">
          {connected ? '本地服务已连接' : '正在连接…'}
        </Text>
      </Group>
    </div>
  );
}
