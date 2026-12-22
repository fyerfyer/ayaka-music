/**
 * 工具注册表：组装 agent 的全部 ToolSpec。新增工具在此登记——各工具文件只导出工厂函数，
 * 本文件负责依赖注入与命名。写工具（歌单/队列/下载）只在注入 write 依赖时注册。
 */
import type { MusicItem, PageResult, Quality, SearchType } from '@ayaka-music-pipe/plugin-sdk';
import type { SearchAllResponse, SearchOptions } from '../../search/types.js';
import type { WebSearchProvider } from '../web-search/provider.js';
import type { AudioProfileService } from '../../audio/index.js';
import type {
  ExternalSearchRequest,
  ExternalSearchResponse,
} from '../knowledge/types.js';
import type { ListenbrainzSimilarResult } from '../knowledge/providers/listenbrainz.js';
import type { SubscriptionDiscoveryService } from '../../subscriptions/discovery/index.js';
import type { SubscriptionService } from '../../subscriptions/service.js';
import type { TasteService } from '../taste/index.js';
import type { SkillRegistry } from '../skills.js';
import type { SourcePolicy } from '../../plugin-host/source-policy.js';
import type { ToolSpec } from './spec.js';
import { createSearchMusicTools } from './search-music.js';
import { createSearchArtistsTool } from './search-artists.js';
import { createAnalyzeTrackTool } from './similar-tools.js';
import { createGetArtistWorksTool } from './artist-works.js';
import { createImportUrlTool } from './import-url.js';
import { createWebSearchTools } from './web-search.js';
import { createWebFetchTool } from './web-fetch.js';
import type { WebPageFetcher } from '../web-fetch/fetch.js';
import type { WebFetchProvider } from '../web-fetch/types.js';
import { createListenbrainzSimilarTool } from './listenbrainz-similar.js';
import { createExternalSearchTool } from './external-search.js';
import { createCollectTracksTool } from './collect-tracks.js';
import { createTasteProfileTool } from './taste-profile.js';
import { createFindPlayableAlternativeTool } from './find-playable-alternative.js';
import { createLibraryTool } from './library.js';
import type { LibrarySubscriptionStats, LibraryToolSource } from './library.js';
import { createCreatePlaylistTool } from './create-playlist.js';
import { createAddToPlaylistTool } from './add-to-playlist.js';
import { createEnqueueTool } from './enqueue.js';
import { createPlayNextTool } from './play-next.js';
import { createPlayNowTool } from './play-now.js';
import { createDownloadTracksTool } from './download-tracks.js';
import { createLoadSkillTool } from './load-skill.js';
import { createPresentRecommendationsTool } from './present-recommendations.js';
import { createRequestClarificationTool } from './request-clarification.js';
import { createDiscoverSubscriptionsTool } from './discover-subscriptions.js';
import { createSubscriptionsTool } from './subscriptions.js';
import { createManageSubscriptionTool } from './manage-subscription.js';
import { createPresentSubscriptionCandidatesTool } from './present-subscription-candidates.js';

/** 工具依赖的最小接口（单测注入替身；真实装配在 AgentService 里经 PluginManager/Library/Playback/Downloader 路由）。 */
export interface AgentToolDeps {
  searchAll(
    query: string,
    page: number,
    type: SearchType,
    platforms?: string[],
    options?: SearchOptions,
  ): Promise<SearchAllResponse>;
  getArtistWorks(
    artist: { platform: string; id: string; name: string },
    page: number,
  ): Promise<PageResult<MusicItem>>;
  importFromUrl(url: string): Promise<{ platform: string; items: MusicItem[] } | null>;
  webSearch: WebSearchProvider | null;
  /** 网页正文读取 provider；未传时使用 fetchPage/默认本地抓取器。 */
  webFetch?: WebFetchProvider | null;
  /** 测试可注入网页抓取器（保留兼容；provider 未传时生效）。 */
  fetchPage?: WebPageFetcher;
  /** 外部元数据/相似源；缺省时不注册 external_search / listenbrainz_similar。 */
  knowledge?: {
    externalSearch(input: ExternalSearchRequest): Promise<ExternalSearchResponse>;
    similarArtists?(artist: string, limit?: number): Promise<ListenbrainzSimilarResult>;
  };
  /** 订阅服务；缺省时不注册订阅工具。 */
  subscriptions?: {
    service: SubscriptionService;
    discovery: SubscriptionDiscoveryService;
  };
  /** 个人库只读查询；缺省时不注册 library。 */
  library?: {
    source: LibraryToolSource;
    subscriptionStats?: () => LibrarySubscriptionStats;
  };
  /** 手动品味档案 + 自动收听画像；缺省时不注册 taste_profile。 */
  taste?: TasteService;
  /** 术曲只听人声翻唱：find_playable_alternative 对 Vocaloid 自动 cover 模式。 */
  vocaloidCoverOnly?: boolean;
  /** analyze_track 的 seed 解析（recent-results / library）。 */
  resolveItem?(platform: string, id: string): MusicItem | null;
  /** 最近搜索结果快照；analyze_track 优先复用同曲可播版本。 */
  recentItems?: () => MusicItem[];
  /** 本地/已下载文件是否存在；不可播种子有本地文件时仍可直接分析。 */
  hasLocalAudio?: (platform: string, id: string) => boolean;
  /** 本地音频曲风画像（可选；缺省时工具降级为纯元数据）。 */
  audio?: AudioProfileService;
  /** 替代源角色/优先级（来自插件 manifest）；缺省按普通音乐源。 */
  sourcePolicy?: SourcePolicy;
  /** Markdown skills（缺省时不注册 load_skill）。 */
  skills?: SkillRegistry;
  /** 写工具依赖（缺省时只注册只读工具） */
  write?: {
    resolveItem(platform: string, id: string): MusicItem | null;
    createPlaylist(name: string, items: MusicItem[]): { playlistId: number; name: string; count: number };
    addToPlaylist(playlistId: number, items: MusicItem[]): { playlistId: number; name: string; count: number };
    enqueueItems(items: MusicItem[], mode: 'append' | 'next' | 'now'): { count: number; mode: string };
    downloadItems(items: MusicItem[], quality?: Quality): { count: number };
  };
}

export function createAgentToolSpecs(deps: AgentToolDeps): ToolSpec[] {
  const searchMusicTools = createSearchMusicTools(deps);
  const webSearchTools = createWebSearchTools(deps);
  const readOnly: ToolSpec[] = [
    searchMusicTools.single,
    searchMusicTools.batch,
    createSearchArtistsTool(deps),
    createGetArtistWorksTool(deps),
    createAnalyzeTrackTool({
      searchAll: deps.searchAll,
      ...(deps.resolveItem ? { resolveItem: deps.resolveItem } : {}),
      ...(deps.recentItems ? { recentItems: deps.recentItems } : {}),
      ...(deps.hasLocalAudio ? { hasLocalAudio: deps.hasLocalAudio } : {}),
      ...(deps.audio ? { audio: deps.audio } : {}),
    }),
    createImportUrlTool(deps),
    webSearchTools.single,
    webSearchTools.batch,
    createWebFetchTool(
      deps.webFetch !== undefined
        ? { provider: deps.webFetch }
        : deps.fetchPage
          ? { fetchPage: deps.fetchPage }
          : {},
    ),
    ...(deps.knowledge?.similarArtists
      ? [
          createListenbrainzSimilarTool({
            knowledge: {
              similarArtists: deps.knowledge.similarArtists,
            },
          }),
        ]
      : []),
    createFindPlayableAlternativeTool({
      searchAll: deps.searchAll,
      ...(deps.vocaloidCoverOnly !== undefined ? { vocaloidCoverOnly: deps.vocaloidCoverOnly } : {}),
      ...(deps.sourcePolicy ? { sourcePolicy: deps.sourcePolicy } : {}),
    }),
    createCollectTracksTool({
      searchAll: deps.searchAll,
      ...(deps.resolveItem ? { resolveItem: deps.resolveItem } : {}),
    }),
    ...(deps.taste ? [createTasteProfileTool({ taste: deps.taste })] : []),
    ...(deps.library
      ? [
          createLibraryTool({
            library: deps.library.source,
            ...(deps.library.subscriptionStats
              ? { subscriptionStats: deps.library.subscriptionStats }
              : {}),
          }),
        ]
      : []),
    createPresentRecommendationsTool(
      deps.resolveItem ? { resolveItem: deps.resolveItem } : {},
    ),
    createRequestClarificationTool(),
    ...(deps.subscriptions
      ? [
          createDiscoverSubscriptionsTool({ discovery: deps.subscriptions.discovery }),
          createSubscriptionsTool({ service: deps.subscriptions.service }),
          createManageSubscriptionTool({ service: deps.subscriptions.service }),
          createPresentSubscriptionCandidatesTool(),
        ]
      : []),
    ...(deps.knowledge
      ? [createExternalSearchTool({ knowledge: deps.knowledge })]
      : []),
    ...(deps.skills && deps.skills.list().length > 0
      ? [createLoadSkillTool({ skills: deps.skills })]
      : []),
  ];
  if (!deps.write) return readOnly;
  const write = deps.write;
  return [
    ...readOnly,
    createCreatePlaylistTool({ ...write }),
    createAddToPlaylistTool({ ...write }),
    createEnqueueTool({ ...write }),
    createPlayNextTool({ ...write }),
    createPlayNowTool({ ...write }),
    createDownloadTracksTool({ ...write }),
  ];
}

/** 兼容旧名：返回按 id 索引的 ToolSpec 映射。 */
export function createAgentTools(deps: AgentToolDeps): Record<string, ToolSpec> {
  return Object.fromEntries(createAgentToolSpecs(deps).map((spec) => [spec.id, spec]));
}

export type AgentTools = Record<string, ToolSpec>;
