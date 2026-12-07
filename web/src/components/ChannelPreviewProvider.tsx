import { ActionIcon, Center, Drawer, Group, Loader, Stack, Text, Tooltip } from '@mantine/core';
import { IconCheck, IconExternalLink, IconLink, IconMaximize } from '@tabler/icons-react';
import { lazy, Suspense, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import {
  ChannelPreviewContext,
  channelUrl,
  type ChannelPreviewApi,
  type ChannelTarget,
} from './channel-preview';

/** 频道作品列表体积较大，预览抽屉首次打开时才加载（完整频道页另有懒加载路由）。 */
const ChannelView = lazy(() =>
  import('./ChannelView').then((module) => ({ default: module.ChannelView })),
);

const PREVIEW_ITEM_LIMIT = 60;

/**
 * 频道预览：左键打开右侧抽屉，主页面（搜索结果 / Agent 会话）保持挂载。
 * 抽屉内仍可跳完整页面或浏览器新标签；Ctrl/Cmd/中键由链接自身交给浏览器处理。
 */
export function ChannelPreviewProvider({ children }: { children: ReactNode }) {
  const [target, setTarget] = useState<ChannelTarget | null>(null);
  const [copied, setCopied] = useState(false);
  const navigate = useNavigate();
  const value = useMemo<ChannelPreviewApi>(
    () => ({
      open: (next) => {
        setCopied(false);
        setTarget(next);
      },
    }),
    [],
  );

  const close = () => {
    setTarget(null);
    setCopied(false);
  };
  const openExternal = () => {
    if (!target) return;
    window.open(channelUrl(target), '_blank', 'noopener,noreferrer');
  };
  const openFull = () => {
    if (!target) return;
    const url = channelUrl(target);
    close();
    navigate(url);
  };
  const copy = () => {
    if (!target) return;
    const url = new URL(channelUrl(target), window.location.origin).href;
    void navigator.clipboard
      .writeText(url)
      .then(() => {
        setCopied(true);
        notifications.show({ color: 'teal', message: '频道链接已复制' });
      })
      .catch(() => notifications.show({ color: 'red', message: '复制链接失败' }));
  };

  return (
    <ChannelPreviewContext.Provider value={value}>
      {children}
      <Drawer
        opened={target !== null}
        onClose={close}
        position="right"
        size={620}
        padding="md"
        title={
          <Stack gap={0}>
            <Text fw={700}>频道预览</Text>
            <Text size="xs" c="dimmed" lineClamp={1}>
              {target?.name ?? ''}
            </Text>
          </Stack>
        }
        keepMounted={false}
        classNames={{ content: 'channel-preview-drawer' }}
      >
        {target && (
          <Stack gap="sm">
            <Group gap={6} justify="flex-end">
              <Tooltip label="在浏览器新标签打开">
                <ActionIcon variant="subtle" radius="xl" aria-label="在浏览器新标签打开" onClick={openExternal}>
                  <IconExternalLink size={16} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label={copied ? '已复制' : '复制频道链接'}>
                <ActionIcon variant="subtle" radius="xl" aria-label="复制频道链接" onClick={copy}>
                  {copied ? <IconCheck size={16} /> : <IconLink size={16} />}
                </ActionIcon>
              </Tooltip>
              <Tooltip label="打开完整页面">
                <ActionIcon variant="subtle" radius="xl" aria-label="打开完整页面" onClick={openFull}>
                  <IconMaximize size={16} />
                </ActionIcon>
              </Tooltip>
            </Group>
            <Suspense
              fallback={
                <Center py="xl">
                  <Loader size="sm" />
                </Center>
              }
            >
              <ChannelView
                artist={target}
                showBackToSubscriptions={false}
                previewLimit={PREVIEW_ITEM_LIMIT}
                onOpenFull={openFull}
              />
            </Suspense>
          </Stack>
        )}
      </Drawer>
    </ChannelPreviewContext.Provider>
  );
}
