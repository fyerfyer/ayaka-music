/**
 * 搜索时效意图：识别用户口中的「最新/最近/今年/2026/热门」，转成
 * SearchSort + 发布时间窗。纯函数，Agent 工具与 Web 搜索共用。
 *
 * 只做保守识别：不把裸「最近听过」当发布时间（那可能是历史记录查询），
 * 明确出现「最近/最新/新曲/今年/本月/上个月」等词才触发。
 */
import type { SearchSort } from '@ayaka-music-pipe/plugin-sdk';

export type RecencyTimeRange = 'week' | 'month' | 'year';

export interface SearchIntent {
  sort?: SearchSort;
  timeRange?: RecencyTimeRange;
  /** Unix 秒 */
  publishedAfter?: number;
  publishedBefore?: number;
}

const LATEST_RE =
  /最新|最近|近期|新曲|新歌|新作|新谱|今月|本月|这个月|今年|今年度|近一年|近半年|近三个月|latest|newest|recent|this\s+(?:week|month|year)|this\s+year/i;
const POPULAR_RE = /热门|流行|人气|最火|火爆|爆红|trending|popular|hit\s*song|top\s*(?:songs|tracks|hits)/i;
const YEAR_RE = /(20\d{2})\s*年?/;

function startOfYear(year: number): number {
  return Math.floor(Date.UTC(year, 0, 1) / 1000);
}

function startOfNextYear(year: number): number {
  return Math.floor(Date.UTC(year + 1, 0, 1) / 1000);
}

export function publishedAfterForRange(
  range: RecencyTimeRange,
  now: number = Date.now(),
): number {
  const days = range === 'week' ? 7 : range === 'month' ? 30 : 365;
  return Math.floor((now - days * 86_400_000) / 1000);
}

/** 识别搜索意图；显式年份优先于相对时间窗。 */
export function detectSearchIntent(query: string, now: number = Date.now()): SearchIntent {
  const text = query.normalize('NFKC');
  const latest = LATEST_RE.test(text);
  const popular = POPULAR_RE.test(text);
  const yearMatch = text.match(YEAR_RE);
  if (!latest && !popular && !yearMatch) return {};

  const sort: SearchSort = latest || yearMatch ? 'latest' : 'popular';
  if (sort === 'popular') return { sort };

  const year = yearMatch ? Number(yearMatch[1]) : null;
  if (year && year >= 1990 && year <= 2200) {
    return {
      sort: 'latest',
      timeRange: 'year',
      publishedAfter: startOfYear(year),
      publishedBefore: startOfNextYear(year),
    };
  }
  return {
    sort: 'latest',
    timeRange: 'year',
    publishedAfter: publishedAfterForRange('year', now),
  };
}

/** 把工具参数里的 timeRange 转成 Unix 秒窗口；all 不设下限。 */
export function resolveTimeRange(
  range: RecencyTimeRange | 'all' | undefined,
  now: number = Date.now(),
): { publishedAfter?: number } {
  if (!range || range === 'all') return {};
  return { publishedAfter: publishedAfterForRange(range, now) };
}
