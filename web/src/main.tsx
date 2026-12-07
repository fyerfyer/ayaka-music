import React from 'react';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createTheme, MantineProvider } from '@mantine/core';
import { Notifications } from '@mantine/notifications';
import { RouterProvider } from 'react-router-dom';
import '@mantine/core/styles.css';
import '@mantine/notifications/styles.css';
import '@applemusic-like-lyrics/core/style.css';
import './global.css';
import { router } from './App';
import { ConfirmProvider } from './components/ConfirmProvider';
import { connectPlayerWs } from './store/player';
import { initUiEffects } from './lib/uiEffects';

// 低功耗/高画质模式必须在首屏渲染前落到 <html data-effects>，避免玻璃模糊先绘制一帧。
initUiEffects();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { retry: 1, refetchOnWindowFocus: false, staleTime: 5_000 },
  },
});

const theme = createTheme({
  primaryColor: 'grape',
  primaryShade: { light: 6, dark: 8 },
  defaultGradient: { from: 'pink', to: 'grape', deg: 135 },
  defaultRadius: 'md',
  fontFamily:
    "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', 'PingFang SC', 'Hiragino Sans GB', 'Noto Sans SC', 'Microsoft YaHei', sans-serif",
  headings: { fontWeight: '700' },
});

connectPlayerWs();

// 页面不可见/滚动时暂停背景光斑动画：模糊层每帧都在动会让玻璃面板反复重采样。
const syncHiddenClass = (): void => {
  document.body.classList.toggle('app-hidden', document.hidden);
};
document.addEventListener('visibilitychange', syncHiddenClass);
syncHiddenClass();

// 窗口失焦时也暂停背景光斑动画（与页面不可见/滚动暂停共用 app-unfocused 类）。
const syncFocusClass = (): void => {
  document.body.classList.toggle('app-unfocused', !document.hasFocus());
};
window.addEventListener('focus', syncFocusClass);
window.addEventListener('blur', syncFocusClass);
syncFocusClass();

let scrollIdleTimer: number | undefined;
window.addEventListener(
  'scroll',
  () => {
    document.body.classList.add('app-scrolling');
    window.clearTimeout(scrollIdleTimer);
    scrollIdleTimer = window.setTimeout(() => {
      document.body.classList.remove('app-scrolling');
    }, 160);
  },
  { passive: true },
);

// 页面滚动统一由 useScrollRestoration 按路由保存/恢复，避免浏览器在 SPA 返回时抢先滚动到错误位置。
if ('scrollRestoration' in history) history.scrollRestoration = 'manual';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <QueryClientProvider client={queryClient}>
      <MantineProvider theme={theme} defaultColorScheme="auto">
        <Notifications position="top-right" />
        <ConfirmProvider>
          <RouterProvider router={router} />
        </ConfirmProvider>
      </MantineProvider>
    </QueryClientProvider>
  </React.StrictMode>,
);
