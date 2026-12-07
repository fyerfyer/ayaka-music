import { useSyncExternalStore } from 'react';

/**
 * 外观性能模式：低功耗（默认）关闭大面积模糊与背景光斑动画，高画质保留玻璃模糊。
 *
 * 模式写在 <html data-effects="..."> 上供 global.css 使用；模块加载时同步应用，
 * 避免首屏先按高画质渲染一帧。
 */
export type UiEffectsMode = 'low' | 'high';

const STORAGE_KEY = 'ayaka-ui-effects';
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

const canUseDom = typeof window !== 'undefined' && typeof document !== 'undefined';
const reducedMotionQuery =
  canUseDom && typeof window.matchMedia === 'function'
    ? window.matchMedia(REDUCED_MOTION_QUERY)
    : null;

function readPreference(): UiEffectsMode {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === 'high' ? 'high' : 'low';
  } catch {
    return 'low';
  }
}

let preference: UiEffectsMode = canUseDom ? readPreference() : 'low';
let reducedMotion = reducedMotionQuery?.matches ?? false;
let effective: UiEffectsMode = resolveMode();
const listeners = new Set<() => void>();
let initialized = false;

function resolveMode(): UiEffectsMode {
  return preference === 'high' && !reducedMotion ? 'high' : 'low';
}

function applyMode(): void {
  if (!canUseDom) return;
  document.documentElement.dataset.effects = effective;
}

function emit(): void {
  for (const listener of listeners) listener();
}

function refresh(): void {
  const next = resolveMode();
  if (next === effective) return;
  effective = next;
  applyMode();
  emit();
}

function handleStorage(event: StorageEvent): void {
  if (event.key !== STORAGE_KEY && event.key !== null) return;
  preference = readPreference();
  refresh();
}

/** 应用当前模式并注册系统减少动态效果/跨标签页同步监听（可重复调用）。 */
export function initUiEffects(): void {
  if (!canUseDom) return;
  applyMode();
  if (initialized) return;
  initialized = true;
  reducedMotionQuery?.addEventListener('change', (event) => {
    reducedMotion = event.matches;
    refresh();
  });
  window.addEventListener('storage', handleStorage);
}

/** 当前实际生效的模式（系统开启减少动态效果时恒为 low）。 */
export function getUiEffects(): UiEffectsMode {
  return effective;
}

/** 用户选择的外观模式；减少动态效果只影响实际生效值，不改写持久化偏好。 */
export function setUiEffects(mode: UiEffectsMode): void {
  if (preference === mode) return;
  preference = mode;
  try {
    window.localStorage.setItem(STORAGE_KEY, mode);
  } catch {
    // localStorage 不可用时仅本次会话生效
  }
  refresh();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useUiEffects(): UiEffectsMode {
  return useSyncExternalStore(subscribe, getUiEffects, () => 'low' as const);
}

initUiEffects();
