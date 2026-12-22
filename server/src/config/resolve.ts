import path from 'node:path';
import {
  type LogLevel,
  type ParsedConfig,
  ALIGN_COMPUTE_TYPES,
  ALIGN_DEVICES,
  ALIGN_LANGUAGES,
  ALIGN_MODELS,
  ALIGN_SEPARATE_MODES,
  DESKTOP_LYRICS_MODES,
  JUDGE_MODES,
  LYRICS_IDENTITY_MODES,
  WEBFETCH_PROVIDERS,
  WEBSEARCH_PROVIDERS,
} from './schema.js';
import { resolveCommand, resolvePath } from './paths.js';

export type JudgeMode = (typeof JUDGE_MODES)[number];
export type DesktopLyricsMode = (typeof DESKTOP_LYRICS_MODES)[number];
export type AlignModel = (typeof ALIGN_MODELS)[number];
export type AlignDevice = (typeof ALIGN_DEVICES)[number];
export type AlignComputeType = (typeof ALIGN_COMPUTE_TYPES)[number];
export type AlignLanguage = (typeof ALIGN_LANGUAGES)[number];
export type AlignSeparateMode = (typeof ALIGN_SEPARATE_MODES)[number];
export type WebSearchProviderId = (typeof WEBSEARCH_PROVIDERS)[number];
export type WebFetchProviderId = (typeof WEBFETCH_PROVIDERS)[number];
export type LyricsIdentityMode = (typeof LYRICS_IDENTITY_MODES)[number];

export interface AyakaConfig {
  app: {
    host: string;
    port: number;
    logLevel: LogLevel;
    dataDir: string;
    configDir: string;
  };
  redis: {
    url: string;
  };
  tasks: {
    queue: {
      enabled: boolean;
      prefix: string;
      startTimeoutMs: number;
      searchConcurrency: number;
      lyricsConcurrency: number;
    };
  };
  plugins: {
    dir: string;
    packages: string[];
    timeoutMs: number;
    searchCacheTtlMs: number;
  };
  search: {
    deadlineMs: number;
    maxShare: number;
    defaultLimit: number;
    filterVersions: boolean;
    resultCacheTtlMs: number;
    judge: {
      mode: JudgeMode;
      maxItems: number;
      budgetMs: number;
      webBudgetMs: number;
      podcast: boolean;
      apiKey: string;
      baseUrl: string;
      model: string;
      timeoutMs: number;
    };
    versionFilter: {
      mode: JudgeMode;
      maxItems: number;
      budgetMs: number;
      webBudgetMs: number;
    };
  };
  subscriptions: {
    enabled: boolean;
    pollIntervalMin: number;
    bootstrapLimit: number;
    fetchLimit: number;
    retentionDays: number;
    requestGapMs: number;
    discovery: {
      maxQueries: number;
      maxAliases: number;
      maxKeywords: number;
      maxTags: number;
      maxPreviews: number;
      requestGapMs: number;
      deadlineMs: number;
      aliasLookup: boolean;
      aliasLookupTimeoutMs: number;
      maxProviderAliases: number;
      maxEpisodeSearches: number;
      episodeLimit: number;
      llm: {
        enabled: boolean;
        baseUrl: string;
        apiKey: string;
        model: string;
        plannerTimeoutMs: number;
        rankerTimeoutMs: number;
        maxCandidates: number;
        cacheTtlMs: number;
      };
    };
  };
  agent: {
    maxSteps: number;
    requireApproval: boolean;
    context: {
      budgetTokens: number;
      windowTokens: number;
    };
    skills: {
      dirs: string[];
    };
    preferences: {
      vocaloidCoverOnly: boolean;
    };
    knowledge: {
      external: boolean;
      timeoutMs: number;
      cacheTtlHours: number;
    };
    taste: {
      dirs: string[];
      explorationRatio: number;
      maxPerArtist: number;
      feedbackEnabled: boolean;
    };
    websearch: {
      provider: WebSearchProviderId;
      apiKey: string;
    };
    webfetch: {
      provider: WebFetchProviderId;
      apiKey: string;
    };
  };
  ai: {
    baseUrl: string;
    apiKey: string;
    model: string;
  };
  downloads: {
    dir: string;
    template: string;
    concurrency: number;
    format: string;
    quality: string;
  };
  local: {
    dirs: string[];
    lyricsBatchConcurrency: number;
    lyricsBatchCrossSource: boolean;
  };
  desktopLyrics: {
    enabled: boolean;
    mode: DesktopLyricsMode;
    baseTheme: string;
    fontSize: number;
    secondaryFontSize: number;
    heartbeatMs: number;
  };
  lyrics: {
    match: {
      identity: LyricsIdentityMode;
      llmTimeoutMs: number;
      negativeTtlHours: number;
      maxCandidates: number;
      budgetMs: number;
      llmRankBudgetMs: number;
    };
    translate: {
      mode: 'fast' | 'quality';
      model: string;
      temperature: number;
      maxLinesPerRequest: number;
      concurrency: number;
    };
    align: {
      enabled: boolean;
      model: AlignModel;
      device: AlignDevice;
      computeType: AlignComputeType;
      language: AlignLanguage;
      beamSize: number;
      separate: AlignSeparateMode;
      demucsModel: string;
      vad: boolean;
      python: string;
    };
    lrcapi: {
      enabled: boolean;
      baseUrl: string;
      auth: string;
      timeoutMs: number;
    };
    lrclib: {
      enabled: boolean;
      baseUrl: string;
      timeoutMs: number;
    };
    crossSource: {
      enabled: boolean;
    };
    cover: {
      enrich: boolean;
    };
  };
  audio: {
    analysis: {
      enabled: boolean;
      python: string;
      modelDir: string;
    };
  };
  playback: {
    prefetchNext: boolean;
    cacheTtlMs: number;
    mpvPath: string;
    mpvAo: string | null;
    mpvSocket: string;
  };
  tools: {
    ytDlp: string;
    ffmpeg: string;
  };
  sources: Record<string, Record<string, unknown>>;
  paths: {
    dbPath: string;
    logsDir: string;
  };
}

export interface ResolveContext {
  /** 配置文件所在目录：相对路径按它解析 */
  baseDir: string;
  /** 仓库根目录：内置 assets/skills 默认位置 */
  repoRoot: string;
}

export function resolveConfig(parsed: ParsedConfig, context: ResolveContext): AyakaConfig {
  const { baseDir, repoRoot } = context;
  const dataDir = resolvePath(parsed.app.data_dir, baseDir);
  const configDir = resolvePath(parsed.app.config_dir, baseDir);
  const pluginDir = parsed.plugins.dir
    ? resolvePath(parsed.plugins.dir, baseDir)
    : path.join(configDir, 'plugins');
  const skillsDirs = parsed.agent.skills.dirs
    ? parsed.agent.skills.dirs.map((dir) => resolvePath(dir, baseDir))
    : [path.join(repoRoot, 'assets', 'skills'), path.join(configDir, 'skills')];
  const tasteDirs = parsed.agent.taste.dirs
    ? parsed.agent.taste.dirs.map((dir) => resolvePath(dir, baseDir))
    : [path.join(repoRoot, 'assets', 'taste'), path.join(configDir, 'taste')];
  const mpvSocket = parsed.playback.mpv_socket
    ? resolvePath(parsed.playback.mpv_socket, baseDir)
    : path.join(dataDir, 'mpv.sock');

  return {
    app: {
      host: parsed.app.host,
      port: parsed.app.port,
      logLevel: parsed.app.log_level,
      dataDir,
      configDir,
    },
    plugins: {
      dir: pluginDir,
      packages: parsed.plugins.packages,
      timeoutMs: parsed.plugins.timeout_ms,
      searchCacheTtlMs: parsed.plugins.search_cache_ttl_ms,
    },
    redis: {
      url: parsed.redis.url,
    },
    tasks: {
      queue: {
        enabled: parsed.tasks.queue.enabled,
        prefix: parsed.tasks.queue.prefix,
        startTimeoutMs: parsed.tasks.queue.start_timeout_ms,
        searchConcurrency: parsed.tasks.queue.search_concurrency,
        lyricsConcurrency: parsed.tasks.queue.lyrics_concurrency,
      },
    },
    search: {
      deadlineMs: parsed.search.deadline_ms,
      maxShare: parsed.search.max_share,
      defaultLimit: parsed.search.default_limit,
      filterVersions: parsed.search.filter_versions,
      resultCacheTtlMs: parsed.search.result_cache_ttl_ms,
      judge: {
        mode: parsed.search.judge.mode,
        maxItems: parsed.search.judge.max_items,
        budgetMs: parsed.search.judge.budget_ms,
        webBudgetMs: parsed.search.judge.web_budget_ms,
        podcast: parsed.search.judge.podcast,
        apiKey: parsed.search.judge.api_key,
        baseUrl: parsed.search.judge.base_url,
        model: parsed.search.judge.model,
        timeoutMs: parsed.search.judge.timeout_ms,
      },
      versionFilter: {
        mode: parsed.search.version_filter.mode,
        maxItems: parsed.search.version_filter.max_items,
        budgetMs: parsed.search.version_filter.budget_ms,
        webBudgetMs: parsed.search.version_filter.web_budget_ms,
      },
    },
    subscriptions: {
      enabled: parsed.subscriptions.enabled,
      pollIntervalMin: parsed.subscriptions.poll_interval_min,
      bootstrapLimit: parsed.subscriptions.bootstrap_limit,
      fetchLimit: parsed.subscriptions.fetch_limit,
      retentionDays: parsed.subscriptions.retention_days,
      requestGapMs: parsed.subscriptions.request_gap_ms,
      discovery: {
        maxQueries: parsed.subscriptions.discovery.max_queries,
        maxAliases: parsed.subscriptions.discovery.max_aliases,
        maxKeywords: parsed.subscriptions.discovery.max_keywords,
        maxTags: parsed.subscriptions.discovery.max_tags,
        maxPreviews: parsed.subscriptions.discovery.max_previews,
        requestGapMs: parsed.subscriptions.discovery.request_gap_ms,
        deadlineMs: parsed.subscriptions.discovery.deadline_ms,
        aliasLookup: parsed.subscriptions.discovery.alias_lookup,
        aliasLookupTimeoutMs: parsed.subscriptions.discovery.alias_lookup_timeout_ms,
        maxProviderAliases: parsed.subscriptions.discovery.max_provider_aliases,
        maxEpisodeSearches: parsed.subscriptions.discovery.max_episode_searches,
        episodeLimit: parsed.subscriptions.discovery.episode_limit,
        llm: {
          enabled: parsed.subscriptions.discovery.llm.enabled,
          baseUrl: parsed.subscriptions.discovery.llm.base_url,
          apiKey: parsed.subscriptions.discovery.llm.api_key,
          model: parsed.subscriptions.discovery.llm.model,
          plannerTimeoutMs: parsed.subscriptions.discovery.llm.planner_timeout_ms,
          rankerTimeoutMs: parsed.subscriptions.discovery.llm.ranker_timeout_ms,
          maxCandidates: parsed.subscriptions.discovery.llm.max_candidates,
          cacheTtlMs: parsed.subscriptions.discovery.llm.cache_ttl_ms,
        },
      },
    },
    agent: {
      maxSteps: parsed.agent.max_steps,
      requireApproval: parsed.agent.require_approval,
      context: {
        budgetTokens: parsed.agent.context.budget_tokens,
        windowTokens: parsed.agent.context.window_tokens,
      },
      skills: {
        dirs: skillsDirs,
      },
      preferences: {
        vocaloidCoverOnly: parsed.agent.preferences.vocaloid_cover_only,
      },
      knowledge: {
        external: parsed.agent.knowledge.external,
        timeoutMs: parsed.agent.knowledge.timeout_ms,
        cacheTtlHours: parsed.agent.knowledge.cache_ttl_hours,
      },
      taste: {
        dirs: tasteDirs,
        explorationRatio: parsed.agent.taste.exploration_ratio,
        maxPerArtist: parsed.agent.taste.max_per_artist,
        feedbackEnabled: parsed.agent.taste.feedback_enabled,
      },
      websearch: {
        provider: parsed.agent.websearch.provider,
        apiKey: parsed.agent.websearch.api_key,
      },
      webfetch: {
        provider: parsed.agent.webfetch.provider,
        apiKey: parsed.agent.webfetch.api_key,
      },
    },
    ai: {
      baseUrl: parsed.ai.base_url,
      apiKey: parsed.ai.api_key,
      model: parsed.ai.model,
    },
    downloads: {
      dir: resolvePath(parsed.downloads.dir, baseDir),
      template: parsed.downloads.template,
      concurrency: parsed.downloads.concurrency,
      format: parsed.downloads.format,
      quality: parsed.downloads.quality,
    },
    local: {
      dirs: parsed.local.dirs.map((dir) => resolvePath(dir, baseDir)),
      lyricsBatchConcurrency: parsed.local.lyrics_batch.concurrency,
      lyricsBatchCrossSource: parsed.local.lyrics_batch.cross_source,
    },
    desktopLyrics: {
      enabled: parsed.desktop_lyrics.enabled,
      mode: parsed.desktop_lyrics.mode,
      baseTheme: parsed.desktop_lyrics.base_theme,
      fontSize: parsed.desktop_lyrics.font_size,
      secondaryFontSize: parsed.desktop_lyrics.secondary_font_size,
      heartbeatMs: parsed.desktop_lyrics.heartbeat_ms,
    },
    lyrics: {
      match: {
        identity: parsed.lyrics.match.identity,
        llmTimeoutMs: parsed.lyrics.match.llm_timeout_ms,
        negativeTtlHours: parsed.lyrics.match.negative_ttl_hours,
        maxCandidates: parsed.lyrics.match.max_candidates,
        budgetMs: parsed.lyrics.match.budget_ms,
        llmRankBudgetMs: parsed.lyrics.match.llm_rank_budget_ms,
      },
      translate: {
        mode: parsed.lyrics.translate.mode,
        model: parsed.lyrics.translate.model,
        temperature: parsed.lyrics.translate.temperature,
        maxLinesPerRequest: parsed.lyrics.translate.max_lines_per_request,
        concurrency: parsed.lyrics.translate.concurrency,
      },
      align: {
        enabled: parsed.lyrics.align.enabled,
        model: parsed.lyrics.align.model,
        device: parsed.lyrics.align.device,
        computeType: parsed.lyrics.align.compute_type,
        language: parsed.lyrics.align.language,
        beamSize: parsed.lyrics.align.beam_size,
        separate: parsed.lyrics.align.separate,
        demucsModel: parsed.lyrics.align.demucs_model,
        vad: parsed.lyrics.align.vad,
        python: resolveCommand(parsed.lyrics.align.python),
      },
      lrcapi: {
        enabled: parsed.lyrics.lrcapi.enabled,
        baseUrl: parsed.lyrics.lrcapi.base_url.replace(/\/+$/, ''),
        auth: parsed.lyrics.lrcapi.auth,
        timeoutMs: parsed.lyrics.lrcapi.timeout_ms,
      },
      lrclib: {
        enabled: parsed.lyrics.lrclib.enabled,
        baseUrl: parsed.lyrics.lrclib.base_url.replace(/\/+$/, ''),
        timeoutMs: parsed.lyrics.lrclib.timeout_ms,
      },
      crossSource: {
        enabled: parsed.lyrics.cross_source.enabled,
      },
      cover: {
        enrich: parsed.lyrics.cover.enrich,
      },
    },
    audio: {
      analysis: {
        enabled: parsed.audio.analysis.enabled,
        python: resolveCommand(parsed.audio.analysis.python),
        modelDir: parsed.audio.analysis.model_dir,
      },
    },
    playback: {
      prefetchNext: parsed.playback.prefetch_next,
      cacheTtlMs: parsed.playback.cache_ttl_ms,
      mpvPath: resolveCommand(parsed.playback.mpv_path),
      mpvAo: parsed.playback.mpv_ao,
      mpvSocket,
    },
    tools: {
      ytDlp: resolveCommand(parsed.tools.yt_dlp),
      ffmpeg: resolveCommand(parsed.tools.ffmpeg),
    },
    sources: parsed.sources,
    paths: {
      dbPath: path.join(dataDir, 'ayaka.db'),
      logsDir: path.join(dataDir, 'logs'),
    },
  };
}
