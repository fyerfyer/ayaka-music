import { useWindowVirtualizer, type VirtualItem } from '@tanstack/react-virtual';
import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react';

export interface VirtualTrackListProps<T> {
  items: readonly T[];
  getKey: (item: T, index: number) => string | number;
  /** 估算行高；真实高度由 ResizeObserver 测量（动态行高/移动端换行都能适配）。 */
  estimateSize: (item: T, index: number) => number;
  renderItem: (item: T, index: number) => ReactNode;
  overscan?: number;
  className?: string;
  style?: CSSProperties;
}

/**
 * 页面级长列表窗口化：滚动仍由 window 承担，保持 useScrollRestoration / 页面布局不变。
 *
 * `scrollMargin` 是列表顶部到文档顶部的距离；页头上方出现批量操作条时列表会下移，
 * 这里用 body ResizeObserver 重新测量，避免虚拟窗口整体偏移。
 */
export function VirtualTrackList<T>({
  items,
  getKey,
  estimateSize,
  renderItem,
  overscan = 4,
  className,
  style,
}: VirtualTrackListProps<T>) {
  const listRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  const getItemKey = useCallback(
    (index: number) => getKey(items[index]!, index),
    [getKey, items],
  );
  const estimate = useCallback(
    (index: number) => estimateSize(items[index]!, index),
    [estimateSize, items],
  );

  const virtualizer = useWindowVirtualizer({
    count: items.length,
    estimateSize: estimate,
    overscan,
    getItemKey,
    scrollMargin,
  });

  useLayoutEffect(() => {
    const element = listRef.current;
    if (!element) return;
    let frame: number | undefined;
    const update = (): void => {
      frame = undefined;
      const next = Math.round(element.getBoundingClientRect().top + window.scrollY);
      setScrollMargin((previous) => (previous === next ? previous : next));
    };
    const schedule = (): void => {
      if (frame !== undefined) return;
      frame = window.requestAnimationFrame(update);
    };
    update();
    const observer = new ResizeObserver(schedule);
    observer.observe(document.body);
    window.addEventListener('resize', schedule);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', schedule);
      if (frame !== undefined) window.cancelAnimationFrame(frame);
    };
  }, []);

  useLayoutEffect(() => {
    virtualizer.measure();
  }, [items.length, virtualizer]);

  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();
  // 滚动事件会每帧触发一次 virtualizer 重渲染，但只有“可见区间”变化才需要重建行元素；
  // 区间不变时复用上一帧的 React 元素，避免 30 行 Mantine 组件每帧重新 reconcile。
  const rangeKey = virtualRows.length
    ? `${virtualRows[0]!.index}:${virtualRows[virtualRows.length - 1]!.index}:${virtualRows.length}:${Math.round(totalSize)}:${scrollMargin}`
    : `empty:${Math.round(totalSize)}:${scrollMargin}`;
  const rowsRef = useRef<{ key: string; rows: VirtualItem[] }>({ key: '', rows: [] });
  if (rowsRef.current.key !== rangeKey) {
    rowsRef.current = { key: rangeKey, rows: virtualRows };
  }
  const stableRows = rowsRef.current.rows;
  const rowElements = useMemo(
    () =>
      stableRows.map((virtualRow) => {
        const item = items[virtualRow.index]!;
        return (
          <div
            key={virtualRow.key}
            data-index={virtualRow.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: virtualRow.start - scrollMargin,
              left: 0,
              width: '100%',
              contain: 'layout paint style',
            }}
          >
            {renderItem(item, virtualRow.index)}
          </div>
        );
      }),
    // rangeKey 变化时 stableRows 才更新；renderItem/items/scrollMargin 变化时也必须重建。
    [items, rangeKey, renderItem, scrollMargin, virtualizer],
  );

  return (
    <div
      ref={listRef}
      className={className}
      style={{
        position: 'relative',
        width: '100%',
        height: totalSize,
        ...style,
      }}
    >
      {rowElements}
    </div>
  );
}
