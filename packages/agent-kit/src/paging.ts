/**
 * 工具层分页公共件：页切片。纯逻辑，不认识具体工具/平台。
 */

export interface PageSlice<T> {
  items: T[];
  page: number;
  pageSize: number;
  hasMore: boolean;
  nextPage?: number;
  total: number;
}

export function slicePage<T>(items: readonly T[], page: number, pageSize: number): PageSlice<T> {
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  const safePageSize = Number.isFinite(pageSize) && pageSize >= 1 ? Math.floor(pageSize) : 1;
  const total = items.length;
  const start = (safePage - 1) * safePageSize;
  const slice = items.slice(start, start + safePageSize);
  const hasMore = start + slice.length < total;
  return {
    items: slice,
    page: safePage,
    pageSize: safePageSize,
    hasMore,
    ...(hasMore ? { nextPage: safePage + 1 } : {}),
    total,
  };
}
