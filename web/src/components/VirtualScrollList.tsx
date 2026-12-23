import { useVirtualizer } from '@tanstack/react-virtual';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from 'react';

export interface VirtualScrollListProps<T> {
  items: readonly T[];
  getKey: (item: T, index: number) => string | number;
  /** 估算行高；真实高度由 ResizeObserver 测量。 */
  estimateSize: (item: T, index: number) => number;
  renderItem: (item: T, index: number) => ReactNode;
  /** 挂载后首次滚动到的条目（队列抽屉定位到当前曲目）；后续数据变化不再跟随。 */
  initialIndex?: number;
  overscan?: number;
  className?: string;
  style?: CSSProperties;
  /** 滚动容器 ref（队列抽屉拖拽排序需要读取容器位置与滚动）。 */
  scrollRef?: RefObject<HTMLDivElement>;
}

/**
 * 容器内滚动虚拟列表：抽屉等固定高度容器使用，不依赖 window 滚动。
 * 与 VirtualTrackList 共用相同的动态行高测量方式，渲染窗口只保留可见行。
 */
export function VirtualScrollList<T>({
  items,
  getKey,
  estimateSize,
  renderItem,
  initialIndex,
  overscan = 6,
  className,
  style,
  scrollRef,
}: VirtualScrollListProps<T>) {
  const ownRef = useRef<HTMLDivElement>(null);
  const listRef = scrollRef ?? ownRef;
  const didInitialScroll = useRef(false);
  const getItemKey = useCallback(
    (index: number) => getKey(items[index]!, index),
    [getKey, items],
  );
  const estimate = useCallback(
    (index: number) => estimateSize(items[index]!, index),
    [estimateSize, items],
  );
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => listRef.current,
    estimateSize: estimate,
    overscan,
    getItemKey,
  });

  useEffect(() => {
    if (didInitialScroll.current) return;
    if (initialIndex === undefined || initialIndex < 0 || initialIndex >= items.length) return;
    // 抽屉打开动画/首帧布局完成后再滚，scroll 容器高度为 0 时 scrollToIndex 无效。
    // 标记放在 rAF 里：StrictMode 会 effect→cleanup→effect，提前置位会让第二次 effect 不再滚动。
    const raf = requestAnimationFrame(() => {
      didInitialScroll.current = true;
      virtualizer.scrollToIndex(initialIndex, { align: 'center' });
    });
    return () => cancelAnimationFrame(raf);
  }, [initialIndex, items.length, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  const rows = useMemo(
    () =>
      virtualRows.map((virtualRow) => {
        const item = items[virtualRow.index]!;
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              transform: `translateY(${virtualRow.start}px)`,
              contain: 'layout paint style',
            }}
          >
            {renderItem(item, virtualRow.index)}
          </div>
        );
      }),
    [items, renderItem, virtualRows, virtualizer],
  );

  return (
    <div
      ref={listRef}
      className={className}
      style={{
        position: 'relative',
        overflowY: 'auto',
        overscrollBehavior: 'contain',
        ...style,
      }}
    >
      <div style={{ position: 'relative', width: '100%', height: totalSize }}>
        {rows}
      </div>
    </div>
  );
}
