import { AppShell, Center, Group, Loader, NavLink, Text, rem } from '@mantine/core';
import { useDisclosure, useMediaQuery } from '@mantine/hooks';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import {
  IconHistory,
  IconLibrary,
  IconPlayerPlay,
  IconPlaylist,
  IconRss,
  IconSearch,
  IconSettings,
  IconSparkles,
  IconWaveSine,
} from '@tabler/icons-react';
import { createBrowserRouter, Link, Navigate, Outlet, useLocation } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { PlayerBar } from './components/PlayerBar';
import { ThemeToggle } from './components/ThemeToggle';
import { EffectsToggle } from './components/EffectsToggle';
import { PageChrome } from './components/PageChrome';
import { AppBackdrop } from './components/AppBackdrop';
import { ChannelPreviewProvider } from './components/ChannelPreviewProvider';
import { ContextMenuProvider } from './components/ContextMenu';
import { PluginMetaProvider } from './components/PluginMetaProvider';
import { onSubscriptionEvent } from './store/player';
import { api } from './api';
import { SearchPage } from './pages/SearchPage';

/** Agent 与 AMLL/Pixi 体积大且非首屏必需，路由级懒加载，避免拖慢搜索/歌单首屏。 */
const SubscriptionsPage = lazy(() =>
  import('./pages/SubscriptionsPage').then((module) => ({ default: module.SubscriptionsPage })),
);
const AgentPage = lazy(() =>
  import('./pages/AgentPage').then((module) => ({ default: module.AgentPage })),
);
const NowPlayingPage = lazy(() =>
  import('./pages/NowPlayingPage').then((module) => ({ default: module.NowPlayingPage })),
);
const ChannelPage = lazy(() =>
  import('./pages/ChannelPage').then((module) => ({ default: module.ChannelPage })),
);
const LibraryPage = lazy(() =>
  import('./pages/LibraryPage').then((module) => ({ default: module.LibraryPage })),
);
const PlaylistsPage = lazy(() =>
  import('./pages/PlaylistsPage').then((module) => ({ default: module.PlaylistsPage })),
);
const PlaylistDetailPage = lazy(() =>
  import('./pages/PlaylistDetailPage').then((module) => ({ default: module.PlaylistDetailPage })),
);
const HistoryPage = lazy(() =>
  import('./pages/HistoryPage').then((module) => ({ default: module.HistoryPage })),
);
const SettingsPage = lazy(() =>
  import('./pages/SettingsPage').then((module) => ({ default: module.SettingsPage })),
);

function PageFallback() {
  return (
    <Center h="50vh">
      <Loader size="sm" />
    </Center>
  );
}

const SIDEBAR_DEFAULT = 232;
const SIDEBAR_MIN = 72;
const SIDEBAR_MAX = 340;
const SIDEBAR_COLLAPSE = 160;
const SIDEBAR_EXPAND = 200;
const SIDEBAR_STORAGE_KEY = 'ayaka-sidebar-width';

function clampSidebarWidth(width: number): number {
  return Math.min(SIDEBAR_MAX, Math.max(SIDEBAR_MIN, Math.round(width)));
}

function readSidebarWidth(): number {
  try {
    const stored = Number(localStorage.getItem(SIDEBAR_STORAGE_KEY));
    return Number.isFinite(stored) && stored > 0
      ? clampSidebarWidth(stored)
      : SIDEBAR_DEFAULT;
  } catch {
    return SIDEBAR_DEFAULT;
  }
}

function persistSidebarWidth(width: number): void {
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(width));
  } catch {
    // localStorage 不可用时静默降级
  }
}

const NAV_GROUPS = [
  {
    label: '发现',
    items: [
      { to: '/search', label: '搜索', icon: IconSearch },
      { to: '/subscriptions', label: '播客', icon: IconRss },
      { to: '/agent', label: 'Agent', icon: IconSparkles },
    ],
  },
  {
    label: '曲库',
    items: [
      { to: '/playlists', label: '歌单', icon: IconPlaylist },
      { to: '/history', label: '历史', icon: IconHistory },
      { to: '/now', label: '正在播放', icon: IconPlayerPlay },
      { to: '/library', label: '音乐库', icon: IconLibrary },
    ],
  },
  {
    label: '系统',
    items: [{ to: '/settings', label: '设置', icon: IconSettings }],
  },
];

function Layout() {
  const [opened, { toggle, close }] = useDisclosure(false);
  const location = useLocation();
  const qc = useQueryClient();
  const isMobile = useMediaQuery('(max-width: 767px)');
  const [sidebarWidth, setSidebarWidth] = useState(readSidebarWidth);
  const [resizing, setResizing] = useState(false);
  const dragRef = useRef({ startX: 0, startWidth: SIDEBAR_DEFAULT });
  const collapsed = !isMobile && sidebarWidth < SIDEBAR_COLLAPSE;
  const navWidth = isMobile ? 300 : sidebarWidth;

  const subscriptions = useQuery({
    queryKey: ['subscriptions'],
    queryFn: api.subscriptions,
    staleTime: 30_000,
  });
  const unread = subscriptions.data?.unreadTotal ?? 0;

  useEffect(() => {
    let timer: number | undefined;
    const unsubscribe = onSubscriptionEvent(() => {
      // 轮询一次可能连推多条来源更新；合并成 500ms 后一次失效，避免 N 次重复拉取。
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        void qc.invalidateQueries({ queryKey: ['subscriptions'] });
      }, 500);
    });
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [qc]);

  useEffect(() => {
    if (!resizing) return;
    document.body.classList.add('sidebar-resizing');
    const move = (event: PointerEvent) => {
      const next = clampSidebarWidth(
        dragRef.current.startWidth + event.clientX - dragRef.current.startX,
      );
      setSidebarWidth(next);
    };
    const end = () => {
      setResizing(false);
      setSidebarWidth((current) => {
        const next =
          current < SIDEBAR_COLLAPSE
            ? SIDEBAR_MIN
            : current < SIDEBAR_EXPAND
              ? SIDEBAR_DEFAULT
              : clampSidebarWidth(current);
        persistSidebarWidth(next);
        return next;
      });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    return () => {
      document.body.classList.remove('sidebar-resizing');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
    };
  }, [resizing]);

  const beginResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (isMobile) return;
    event.preventDefault();
    dragRef.current = { startX: event.clientX, startWidth: sidebarWidth };
    setResizing(true);
  };

  const resetSidebarWidth = () => {
    setSidebarWidth(SIDEBAR_DEFAULT);
    persistSidebarWidth(SIDEBAR_DEFAULT);
  };

  return (
    <ContextMenuProvider>
      <PluginMetaProvider>
        <ChannelPreviewProvider>
          <AppBackdrop />
          <AppShell
            navbar={{
              width: rem(navWidth),
              breakpoint: 'sm',
              collapsed: { mobile: !opened },
            }}
            footer={{ height: rem(104) }}
            padding="md"
          >
            <AppShell.Navbar className="app-sidebar" p={0}>
              <div className="sidebar-shell" data-resizing={resizing || undefined}>
                <div className="sidebar-inner" data-collapsed={collapsed || undefined}>
                  <Link
                    to="/search"
                    className="sidebar-brand"
                    onClick={close}
                    title={collapsed ? 'ayaka music pipe' : undefined}
                  >
                    <span className="brand-mark">
                      <IconWaveSine size={21} stroke={2.2} />
                    </span>
                    <span className="brand-copy">
                      <span className="brand-title">ayaka</span>
                      <span className="brand-sub">music pipe</span>
                    </span>
                  </Link>

                <div className="sidebar-nav">
                  {NAV_GROUPS.map((group) => (
                    <div key={group.label} className="sidebar-group">
                      <Text className="sidebar-group-label">{group.label}</Text>
                      {group.items.map((item) => {
                        const active = location.pathname.startsWith(item.to);
                        const badge =
                          item.to === '/subscriptions' && unread > 0 ? unread : 0;
                        return (
                          <NavLink
                            key={item.to}
                            component={Link}
                            to={item.to}
                            label={item.label}
                            aria-label={item.label}
                            title={collapsed ? item.label : undefined}
                            leftSection={<item.icon size={17} stroke={1.8} />}
                            active={active}
                            onClick={close}
                            py={9}
                            className="sidebar-nav-link"
                            rightSection={
                              !collapsed && (active || badge > 0) ? (
                                <Group gap={6} wrap="nowrap">
                                  {active && <span className="nav-active-dot" />}
                                  {badge > 0 && (
                                    <span className="nav-unread">{badge > 99 ? '99+' : badge}</span>
                                  )}
                                </Group>
                              ) : undefined
                            }
                          />
                        );
                      })}
                    </div>
                  ))}
                </div>

                  <div className="sidebar-footer">
                    <div className="sidebar-footer-toggles">
                      <ThemeToggle withLabel={!collapsed} />
                      <EffectsToggle />
                    </div>
                    {!collapsed && (
                      <Text size="10px" c="dimmed" ta="center" tt="uppercase" style={{ letterSpacing: '.16em' }}>
                        local music hub
                      </Text>
                    )}
                  </div>
                </div>
                {!isMobile && (
                  <div
                    className="sidebar-resize-handle"
                    role="separator"
                    aria-orientation="vertical"
                    title="拖动调整侧栏宽度，双击恢复默认"
                    onPointerDown={beginResize}
                    onDoubleClick={resetSidebarWidth}
                  />
                )}
              </div>
            </AppShell.Navbar>

            <AppShell.Main className="app-main">
              <PageChrome opened={opened} onToggle={toggle} />
              <Outlet />
            </AppShell.Main>

            <AppShell.Footer px="md" py={0} className="app-footer">
              <PlayerBar />
            </AppShell.Footer>
          </AppShell>
        </ChannelPreviewProvider>
      </PluginMetaProvider>
    </ContextMenuProvider>
  );
}

export const router = createBrowserRouter([
  {
    element: <Layout />,
    children: [
      { path: '/', element: <Navigate to="/search" replace /> },
      { path: '/search', element: <SearchPage /> },
      {
        path: '/subscriptions',
        element: (
          <Suspense fallback={<PageFallback />}>
            <SubscriptionsPage />
          </Suspense>
        ),
      },
      {
        path: '/agent',
        element: (
          <Suspense fallback={<PageFallback />}>
            <AgentPage />
          </Suspense>
        ),
      },
      {
        path: '/channels/:platform/:id',
        element: (
          <Suspense fallback={<PageFallback />}>
            <ChannelPage />
          </Suspense>
        ),
      },
      {
        path: '/playlists',
        element: (
          <Suspense fallback={<PageFallback />}>
            <PlaylistsPage />
          </Suspense>
        ),
      },
      {
        path: '/playlists/:id',
        element: (
          <Suspense fallback={<PageFallback />}>
            <PlaylistDetailPage />
          </Suspense>
        ),
      },
      {
        path: '/history',
        element: (
          <Suspense fallback={<PageFallback />}>
            <HistoryPage />
          </Suspense>
        ),
      },
      {
        path: '/now',
        element: (
          <Suspense fallback={<PageFallback />}>
            <NowPlayingPage />
          </Suspense>
        ),
      },
      {
        path: '/library',
        element: (
          <Suspense fallback={<PageFallback />}>
            <LibraryPage />
          </Suspense>
        ),
      },
      { path: '/downloads', element: <Navigate to="/library?tab=tasks" replace /> },
      {
        path: '/settings',
        element: (
          <Suspense fallback={<PageFallback />}>
            <SettingsPage />
          </Suspense>
        ),
      },
    ],
  },
]);
