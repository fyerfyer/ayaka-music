import Fastify, { type FastifyBaseLogger } from 'fastify';
import fastifyStatic from '@fastify/static';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  configStore,
  ensureDirs,
  getConfig,
  getDbPath,
  loadConfig,
} from './config/index.js';
import { PluginManager } from './core/plugin-host/index.js';
import { JudgeTitleCache, judgeNoise } from './core/search/judges/noise.js';
import type { NoiseJudge, SongVersionJudge } from './core/search/judges/types.js';
import { SongVersionJudgeCache, judgeSongVersions } from './core/search/judges/song-version.js';
import { QueueSourceExecutor, SearchService } from './core/search/sources/service.js';
import type { SearchJobData } from './core/search/sources/job.js';
import { TaskQueueRegistry } from './core/tasks/index.js';
import type { ArtistItem, SearchPageResult, SubscriptionTargetDetail } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginCallResult } from './core/plugin-host/index.js';
import { createJevClient, resolveJevConfig } from './core/llm/jev.js';
import { openStore, tolerateEmptyJsonBody } from './core/store.js';
import { Library } from './core/library/index.js';
import { Player } from './core/player/index.js';
import { PlaybackService, PlaybackStateStore } from './core/playback/index.js';
import { Downloader } from './core/downloader/index.js';
import { CacheMaintenanceService } from './core/maintenance/index.js';
import { LyricService } from './core/lyrics/service.js';
import { LyricsBatchService } from './core/lyrics/batch.js';
import { LocalLibraryService } from './core/local/service.js';
import { MprisBridge } from './core/mpris.js';
import { TrackMetadataService } from './core/metadata.js';
import { AudioProfileService } from './core/audio/index.js';
import { LlmGateway } from './core/llm/gateway.js';
import { getLogger } from './core/logging.js';
import { DesktopLyricsBridge } from './core/desktop-lyrics/index.js';
import { AgentService } from './core/agent/service.js';
import { RunStore } from './core/agent/run/store.js';
import { ThreadStore } from './core/agent/threads.js';
import { createTasteService } from './core/agent/taste/index.js';
import { createKnowledgeService } from './core/agent/knowledge/index.js';
import { resolveWebSearchProvider } from './core/agent/web-search/provider.js';
import {
  SubscriptionBrowseService,
  SubscriptionDiscoveryService,
  SubscriptionPoller,
  SubscriptionService,
  SubscriptionStore,
} from './core/subscriptions/index.js';
import {
  BrowseExpandCache,
  BROWSE_EXPAND_TIMEOUT_MS,
  expandBrowseQueries,
} from './core/subscriptions/browse-expand.js';
import {
  DiscoveryPlanCache,
  planDiscovery,
} from './core/subscriptions/discovery/llm-plan.js';
import {
  DiscoveryRankCache,
  rankCandidates,
} from './core/subscriptions/discovery/llm-rank.js';
import { registerErrorHandler } from './api/error-handler.js';
import { registerRoutes } from './api/routes/index.js';
import { registerWs } from './api/ws.js';

interface ImportableSubscriptions {
  importable(platform: string): Promise<SubscriptionTargetDetail[]>;
}

/**
 * 账号订阅导入：遍历所有声明了订阅能力且实现 listSubscriptionTargets 的插件。
 * 单个平台失败（未登录/风控/网络）只跳过该平台，不影响其余来源。
 */
async function collectAccountSubscriptionTargets(
  manager: PluginManager,
  subscriptions: ImportableSubscriptions,
): Promise<SubscriptionTargetDetail[]> {
  const platforms = manager
    .list()
    .plugins.filter(
      (plugin) =>
        plugin.enabled &&
        plugin.subscriptionTarget &&
        (plugin.capabilities as readonly string[]).includes('listSubscriptionTargets'),
    )
    .map((plugin) => plugin.platform);
  const results = await Promise.allSettled(
    platforms.map((platform) => subscriptions.importable(platform)),
  );
  return results.flatMap((result) => (result.status === 'fulfilled' ? result.value : []));
}

async function main(): Promise<void> {
  // 配置先于 logger：dataDir / log_level / 端口都来自 YAML；失败直接退出，避免用默认值静默启动。
  loadConfig();
  ensureDirs();

  // pino.Logger 结构兼容 FastifyBaseLogger；cast 让 app 保持默认 FastifyInstance 泛型，路由注册处无需改动
  const app = Fastify({ loggerInstance: getLogger('http') as FastifyBaseLogger });
  registerErrorHandler(app);
  tolerateEmptyJsonBody(app);
  app.log.info({ configPath: configStore.getPath() }, '配置已加载');

  // 存储与媒体库
  const db = openStore(getDbPath());
  const library = new Library(db);

  // 音源插件管理器：注入可选的 Jev 语义噪音裁判（config search.judge.*）。
  // Jev 默认关闭；未配置 key/base_url 时即使 mode 打开也自动 off。
  const setting = (key: string): string | null => configStore.getFlat(key);
  const judgeCache = new JudgeTitleCache();
  const songVersionJudgeCache = new SongVersionJudgeCache();
  const judgeMode = (): 'off' | 'budget' | 'sync' => {
    if (!resolveJevConfig(getConfig().search.judge)) return 'off';
    return getConfig().search.judge.mode;
  };
  const songVersionJudgeMode = (): 'off' | 'budget' | 'sync' => {
    if (!resolveJevConfig(getConfig().search.judge)) return 'off';
    return getConfig().search.versionFilter.mode;
  };
  const noiseJudge: NoiseJudge = {
    mode: judgeMode,
    maxItems: () => getConfig().search.judge.maxItems,
    budgetMs: () => getConfig().search.judge.budgetMs,
    judge: (titles, query, options) => {
      const jev = createJevClient(getConfig().search.judge);
      if (!jev) return Promise.resolve({ dropped: [], timedOut: false });
      return judgeNoise(titles, query, jev, 0.5, {
        maxItems: getConfig().search.judge.maxItems,
        budgetMs: options.budgetMs,
        cache: judgeCache,
      }).then(({ dropped, timedOut }) => ({ dropped, timedOut }));
    },
  };
  const songVersionJudge: SongVersionJudge = {
    mode: songVersionJudgeMode,
    maxItems: () => getConfig().search.versionFilter.maxItems,
    budgetMs: () => getConfig().search.versionFilter.budgetMs,
    judge: (items, query, options) => {
      const jev = createJevClient(getConfig().search.judge);
      if (!jev) return Promise.resolve({ dropped: [], timedOut: false });
      return judgeSongVersions(items, query, jev, {
        maxItems: getConfig().search.versionFilter.maxItems,
        budgetMs: options.budgetMs,
        cache: songVersionJudgeCache,
      }).then(({ dropped, timedOut, judged }) => ({ dropped, timedOut, judged }));
    },
  };

  // 音源插件全部来自配置：plugins.packages 的 npm 包 + config/plugins/*.js|mjs|cjs 用户插件。
  const manager = new PluginManager();
  await manager.load();
  const pluginList = manager.list();
  if (pluginList.loadErrors.length > 0) {
    app.log.error({ pluginErrors: pluginList.loadErrors }, '部分音源插件加载/配置失败，相关源不可用');
  }
  app.log.info(
    { platforms: pluginList.plugins.map((plugin) => plugin.platform) },
    '音源插件已加载',
  );

  // 公共任务队列：搜索/歌词对齐/下载共用 Redis 配置；Redis 不可用时首个队列失败后全部走内联。
  const tasks = new TaskQueueRegistry({
    enabled: getConfig().tasks.queue.enabled,
    redisUrl: getConfig().redis.url,
    prefix: getConfig().tasks.queue.prefix,
    startTimeoutMs: getConfig().tasks.queue.startTimeoutMs,
  });
  const searchQueue = await tasks.open<SearchJobData, PluginCallResult<SearchPageResult>>({
    name: 'ayaka-search',
    concurrency: getConfig().tasks.queue.searchConcurrency,
    handler: (job, context) =>
      manager.searchSource(job.platform, job.query, job.page, job.type, {
        deadlineAt: job.deadlineAt,
        signal: context.signal,
        ...(job.sort ? { sort: job.sort } : {}),
        ...(job.publishedAfter !== undefined ? { publishedAfter: job.publishedAfter } : {}),
        ...(job.publishedBefore !== undefined ? { publishedBefore: job.publishedBefore } : {}),
        ...(job.episodesOnly ? { episodesOnly: true } : {}),
      }),
  });
  if (searchQueue.mode === 'queue') {
    app.log.info({ redis: getConfig().redis.url }, '任务队列已连接 Redis');
  } else {
    app.log.warn('任务队列使用进程内实现（Redis 不可用）');
  }
  const search = new SearchService(manager, new QueueSourceExecutor(searchQueue), {
    deadlineMs: () => getConfig().search.deadlineMs,
    maxShare: getConfig().search.maxShare,
    defaultLimit: getConfig().search.defaultLimit,
    resultCacheTtlMs: () => getConfig().search.resultCacheTtlMs,
    noiseJudge,
    songVersionJudge,
  });

  // 播放引擎（mpv 缺失/启动失败不拖垮其余能力）
  const player = new Player();
  try {
    await player.start();
    app.log.info({ version: player.getMpvVersion() }, 'mpv 播放引擎已就绪');
  } catch (err) {
    app.log.warn({ err }, 'mpv 启动失败，播放功能不可用（搜索/歌单/下载不受影响）');
  }
  const metadata = new TrackMetadataService(library, manager, () => getConfig().lyrics.cover.enrich);
  const playbackState = new PlaybackStateStore(db);
  const playback = new PlaybackService(player, manager, library, metadata, playbackState);
  await playback.restore();
  // MPRIS 桌面集成：GNOME 媒体卡/媒体键/锁屏；D-Bus 不可用时只降级，不影响播放。
  const mpris = new MprisBridge(playback, library);
  mpris.start();

  // LLM 网关（设置页改了 ai.* 无需重启即生效）+ 下载管理器 + 歌词服务
  const llm = new LlmGateway(setting);
  // 订阅发现可单独指向本机 llama.cpp 等 OpenAI 兼容端点；空值回退 ai.*。
  const discoveryLlm = new LlmGateway((key) => {
    const cfg = getConfig().subscriptions.discovery.llm;
    if (key === 'ai.base_url') return cfg.baseUrl.trim() || setting('ai.base_url');
    if (key === 'ai.api_key') return cfg.apiKey.trim() || setting('ai.api_key');
    if (key === 'ai.model') return cfg.model.trim() || setting('ai.model');
    return setting(key);
  });
  const lyrics = new LyricService(library, manager, search, llm, {
    tasks,
    metadata,
    webSearch: () => resolveWebSearchProvider(setting),
  });
  await lyrics.start();
  const local = new LocalLibraryService(library, getConfig().app.dataDir);
  const lyricsBatch = new LyricsBatchService(library, lyrics);
  const audioProfiles = new AudioProfileService(library, manager);
  const downloader = new Downloader(library, manager, lyrics, tasks);
  await downloader.start();
  const maintenance = new CacheMaintenanceService(library);

  // 桌面歌词桥（waylyrics 被动模式，进程内 D-Bus 推送；设置开关即时生效）
  const desktopLyrics = new DesktopLyricsBridge(library, lyrics);
  desktopLyrics.start();

  // 订阅：插件声明的频道/歌手/UP 主/feed；人物组 + 轮询更新流。
  // 品味档案由推荐/发现/Agent 共用：voices.md 的男声名单与纠错候选必须读同一份。
  const taste = createTasteService(getConfig(), library);
  // 订阅发现与 Agent 共用 MusicBrainz/UtaiteDB 客户端与磁盘缓存（7 天）。
  const knowledge = createKnowledgeService(getConfig());
  const subscriptionStore = new SubscriptionStore(db);
  const subscriptionPoller = new SubscriptionPoller({
    store: subscriptionStore,
    manager,
    library,
  });
  const discoveryPlanCache = new DiscoveryPlanCache(
    getConfig().subscriptions.discovery.llm.cacheTtlMs,
  );
  const discoveryRankCache = new DiscoveryRankCache(
    getConfig().subscriptions.discovery.llm.cacheTtlMs,
  );
  const subscriptions = new SubscriptionService({
    store: subscriptionStore,
    manager,
    library,
    poller: subscriptionPoller,
  });
  const subscriptionDiscovery = new SubscriptionDiscoveryService({
    searchAll: (query, page, type, platforms, options) =>
      search.search({
        query,
        page,
        type,
        ...(platforms ? { platforms } : {}),
        ...(options ?? {}),
      }),
    manager,
    store: subscriptionStore,
    taste,
    config: () => getConfig().subscriptions.discovery,
    lookupArtistAliases: async (query) => {
      const result = await knowledge.externalSearch({
        mode: 'search',
        query,
        kind: 'artist',
        sources: ['musicbrainz', 'utaitedb'],
        limit: 3,
      });
      return (result.matches ?? [])
        .filter((match) => match.type === 'artist')
        .map((match) => ({
          name: match.name,
          aliases: match.aliases,
          source: match.source,
        }));
    },
    planWithLlm: (input) => {
      const cfg = getConfig().subscriptions.discovery.llm;
      if (!cfg.enabled) return Promise.resolve(null);
      return planDiscovery(
        {
          llm: discoveryLlm,
          timeoutMs: cfg.plannerTimeoutMs,
          ...(cfg.model ? { model: cfg.model } : {}),
          cache: discoveryPlanCache,
        },
        input,
      );
    },
    rankWithLlm: (input) => {
      const cfg = getConfig().subscriptions.discovery.llm;
      if (!cfg.enabled) return Promise.resolve(null);
      return rankCandidates(
        {
          llm: discoveryLlm,
          timeoutMs: cfg.rankerTimeoutMs,
          ...(cfg.model ? { model: cfg.model } : {}),
          cache: discoveryRankCache,
        },
        input,
      );
    },
  });
  subscriptionPoller.start();

  const browseExpandCache = new BrowseExpandCache();
  // 播客浏览只查声明为播客频道的来源；歌手/UP 搜索仍留在搜索页。
  const podcastChannelPlatforms = manager
    .subscriptionPlatforms()
    .filter(
      (platform) =>
        manager.subscriptionTargetKind(platform) === 'podcast_channel' &&
        manager.searchPlatforms('artist').includes(platform),
    );
  const subscriptionBrowse = new SubscriptionBrowseService({
    searchAll: (query, page, type, platforms, options) =>
      search.search({
        query,
        page,
        type,
        ...(platforms ? { platforms } : {}),
        ...(options ?? {}),
      }),
    channelPlatforms: podcastChannelPlatforms,
    listKnownChannels: async () => {
      const known = new Map<string, ArtistItem>();
      const add = (channel: ArtistItem): void => {
        if (channel.kind !== 'podcast_channel') return;
        const key = `${channel.platform}:${channel.id}`;
        if (!known.has(key)) known.set(key, channel);
      };
      // 账号已订阅频道优先（带完整 metadata）；插件未登录/不支持时静默跳过。
      for (const target of await collectAccountSubscriptionTargets(manager, subscriptions)) {
        add({
          platform: target.platform,
          id: target.id,
          name: target.name,
          kind: 'podcast_channel',
          ...(target.cover ? { avatar: target.cover } : {}),
          ...(target.description ? { description: target.description } : {}),
          ...(target.author ? { ownerName: target.author } : {}),
          ...(target.fans !== undefined ? { fans: target.fans } : {}),
          ...(target.worksCount !== undefined ? { worksCount: target.worksCount } : {}),
          ...(target.categories ? { categories: target.categories } : {}),
        });
      }
      const overview = subscriptions.overview();
      for (const source of [
        ...overview.standalone,
        ...overview.groups.flatMap((group) => group.targets),
      ]) {
        add({
          platform: source.platform,
          id: source.target_id,
          name: source.name,
          kind: source.kind,
          ...(source.cover ? { avatar: source.cover } : {}),
          ...(source.description ? { description: source.description } : {}),
          ...(source.author ? { ownerName: source.author } : {}),
          ...(source.last_published_at ? { lastPublishedAt: source.last_published_at } : {}),
        });
      }
      return [...known.values()];
    },
    expandQuery: (query) => {
      const cfg = getConfig().subscriptions.discovery.llm;
      if (!cfg.enabled) return Promise.resolve([]);
      return expandBrowseQueries(
        {
          llm: discoveryLlm,
          timeoutMs: BROWSE_EXPAND_TIMEOUT_MS,
          ...(cfg.model ? { model: cfg.model } : {}),
          cache: browseExpandCache,
        },
        query,
      );
    },
  });

  // Agent（AI SDK 7 ToolLoopAgent + 服务端最终消息落库 + 原生 toolApproval）
  const threadStore = new ThreadStore(db);
  const runStore = new RunStore(db);
  const staleRuns = runStore.abortStaleRuns();
  if (staleRuns > 0) {
    getLogger('agent').info({ count: staleRuns }, '清理上次进程残留的 running run');
  }
  const agentService = new AgentService(llm, manager, search, threadStore, setting, {
    library,
    playback,
    downloader,
    runStore,
    audio: audioProfiles,
    taste,
    knowledge,
    subscriptions: { service: subscriptions, discovery: subscriptionDiscovery },
  });

  registerRoutes(app, {
    manager,
    search,
    subscriptions: {
      service: subscriptions,
      discovery: subscriptionDiscovery,
      browse: subscriptionBrowse,
    },
    playback,
    library,
    local,
    downloader,
    configStore,
    llm,
    lyrics,
    lyricsBatch,
    audio: audioProfiles,
    desktopLyrics,
    maintenance,
    mpris,
    agent: { service: agentService, threads: threadStore, runStore, llm },
    queueStatus: async () => ({
      mode: searchQueue.mode,
      ready: await searchQueue.ping(),
    }),
  });
  await registerWs(app, playback);

  // 生产形态：托管 web/dist 构建产物（SPA fallback；API/WS 保持 JSON 404）
  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  if (fs.existsSync(webDist)) {
    await app.register(async (scope) => {
      // wildcard:false 不注册静态路由，只提供 reply.sendFile（避免与下方 SPA 通配路由冲突）
      await scope.register(fastifyStatic, { root: webDist, wildcard: false });
      scope.get('/*', (req, reply) => {
        const url = req.url.split('?')[0]!;
        if (url.startsWith('/api') || url.startsWith('/ws')) {
          reply.code(404).send({ error: { code: 'NOT_FOUND', message: `路由不存在: ${req.method} ${req.url}` } });
          return;
        }
        const target = url === '/' ? 'index.html' : decodeURIComponent(url.slice(1));
        const filePath = path.join(webDist, target);
        if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
          void reply.sendFile(target);
        } else {
          void reply.sendFile('index.html'); // SPA 前端路由回退
        }
      });
    });
    app.log.info({ webDist }, '已托管 web 构建产物');
  }

  const { app: appCfg } = getConfig();
  await app.listen({ host: appCfg.host, port: appCfg.port });
  app.log.info(`ayaka-music-pipe 已启动: http://${appCfg.host}:${appCfg.port}`);
  maintenance.start();

  // 插件健康探测不阻断启动：不可用时只记录，具体原因由 /api/health 展示。
  void manager.health().then((health) => {
    for (const plugin of health) {
      if (plugin.status === 'unavailable') {
        app.log.warn(
          { platform: plugin.platform, message: plugin.health?.message },
          `音源插件不可用：${plugin.platform}`,
        );
      }
    }
  });

  let shuttingDown = false;
  const shutdown = (signal: string): void => {
    if (shuttingDown) return;
    shuttingDown = true;
    const log = getLogger('shutdown');
    log.info({ signal }, '收到退出信号，正在关闭');
    void (async () => {
      // 先停止接新请求（HTTP/WS），再做有依赖顺序的清理；DB 必须最后关。
      const appClosing = app.close().catch((err: unknown) => {
        log.warn({ err }, '关闭 HTTP/WS 服务失败');
      });
      const abortedRuns = await agentService.abortAllAndWait(5_000);
      if (abortedRuns > 0) log.info({ count: abortedRuns }, '已中止活跃 Agent run');
      subscriptionPoller.stop();
      maintenance.stop();
      desktopLyrics.stop();
      mpris.stop();
      playback.flush();
      downloader.dispose();
      await lyrics.close();
      await tasks.closeAll(true);
      await player.dispose();
      await appClosing;
      db.close();
      process.exit(0);
    })().catch((err: unknown) => {
      log.error({ err }, '退出清理失败');
      try {
        db.close();
      } catch {
        // 已关闭
      }
      process.exit(1);
    });
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (reason) => {
    getLogger('process').error({ err: reason }, '未处理的 Promise rejection');
  });
  process.on('uncaughtException', (err) => {
    getLogger('process').fatal({ err }, '未捕获异常，准备退出');
    shutdown('uncaughtException');
  });
}

main().catch((err) => {
  process.stderr.write(`[ayaka-music-pipe] 启动失败: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(1);
});
