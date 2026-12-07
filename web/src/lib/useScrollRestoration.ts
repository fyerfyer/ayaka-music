import { useEffect, useRef } from 'react';

const STORAGE_PREFIX = 'ayaka-scroll:';

function storageKey(key: string): string {
  return `${STORAGE_PREFIX}${key}`;
}

function currentKey(): string {
  return window.location.pathname + window.location.search;
}

function readStored(key: string): number {
  // history.state 跟随具体历史条目，浏览器返回时最可靠；sessionStorage 作为刷新/直达兜底。
  try {
    const state = window.history.state as { ayakaScroll?: { key?: string; y?: number } } | null;
    const fromHistory = state?.ayakaScroll;
    if (fromHistory?.key === key && typeof fromHistory.y === 'number' && fromHistory.y > 0) {
      return fromHistory.y;
    }
  } catch {
    // 忽略异常，继续读 sessionStorage
  }
  try {
    const value = Number(sessionStorage.getItem(storageKey(key)) ?? 0);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function writeStored(key: string, value: number): void {
  // 路由已经切走时旧 hook 的延迟写入不能再覆盖新页面的记录。
  if (currentKey() !== key) return;
  const y = Math.max(0, Math.round(value));
  try {
    sessionStorage.setItem(storageKey(key), String(y));
  } catch {
    // sessionStorage 不可用时静默降级
  }
  try {
    const state = window.history.state as Record<string, unknown> | null;
    // 不覆盖 React Router 尚未初始化/已丢失的历史 state；sessionStorage 仍可兜底。
    if (state) window.history.replaceState({ ...state, ayakaScroll: { key, y } }, '');
  } catch {
    // replaceState 在某些隐私模式下可能抛错
  }
}

/**
 * 页面级滚动位置恢复：按路由 URL 存取 window.scrollY。
 * 写入同时落到 history.state（随历史条目返回）和 sessionStorage（刷新兜底）。
 * `ready` 为 false 时先不恢复（避免异步列表还没撑开高度就滚到错误位置）。
 */
export function useScrollRestoration(key: string | null | undefined, ready = true): void {
  const lastY = useRef(0);
  const idleTimer = useRef<number | undefined>(undefined);

  useEffect(() => {
    if (!key) return;
    lastY.current = window.scrollY;

    const saveNow = () => {
      lastY.current = window.scrollY;
      writeStored(key, lastY.current);
    };
    const onScroll = () => {
      lastY.current = window.scrollY;
      // 不逐帧写 sessionStorage/history.state：滚动路径只记最后位置，
      // 停下来后再落盘；点击/返回/beforeunload 仍会立即保存。
      window.clearTimeout(idleTimer.current);
      idleTimer.current = window.setTimeout(saveNow, 160);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    // 路由跳转前（点击链接/抽屉里的「打开完整页面」/浏览器后退）先落盘；
    // 不能放在 effect cleanup 里：cleanup 时 URL 已经切换，会被 writeStored 的 key 校验拦掉。
    document.addEventListener('click', saveNow, true);
    window.addEventListener('popstate', saveNow);
    window.addEventListener('beforeunload', saveNow);
    return () => {
      window.removeEventListener('scroll', onScroll);
      document.removeEventListener('click', saveNow, true);
      window.removeEventListener('popstate', saveNow);
      window.removeEventListener('beforeunload', saveNow);
      window.clearTimeout(idleTimer.current);
    };
  }, [key]);

  // 新页面没有历史滚动记录时回到顶部；有记录时交给下面的恢复逻辑。
  useEffect(() => {
    if (!key) return;
    if (readStored(key) <= 0) window.scrollTo({ top: 0, behavior: 'auto' });
  }, [key]);

  useEffect(() => {
    if (!key || !ready) return;
    const target = readStored(key);
    if (target <= 0) return;
    let cancelled = false;
    let attempts = 0;
    const tick = () => {
      if (cancelled) return;
      const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
      if (max >= target - 2 || attempts >= 30) {
        window.scrollTo({ top: Math.min(target, max), behavior: 'auto' });
        return;
      }
      attempts += 1;
      window.requestAnimationFrame(tick);
    };
    window.requestAnimationFrame(tick);
    return () => {
      cancelled = true;
    };
  }, [key, ready]);
}
