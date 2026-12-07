import type { SearchSort, SearchType } from '@ayaka-music-pipe/plugin-sdk';

/** 搜索任务 job：只包含可序列化的查询参数与绝对 deadline。 */
export interface SearchJobData {
  platform: string;
  query: string;
  page: number;
  type: SearchType;
  deadlineAt: number;
  sort?: SearchSort;
  publishedAfter?: number;
  publishedBefore?: number;
  episodesOnly?: boolean;
}
