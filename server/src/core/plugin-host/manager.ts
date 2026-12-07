import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { configStore, getConfig } from '../../config/index.js';
import { errMessage, statusError } from '../errors.js';
import {
  callPluginWithTimeout,
  type PluginCallResult,
} from './call.js';
import {
  DEFAULT_SOURCE_POLICY,
  type SourcePolicy,
} from './source-policy.js';
import {
  PLUGIN_CAPABILITIES,
  validatePlugin,
  type AlternativeSourceMeta,
  type LyricsSourceMeta,
  type ArtistItem,
  type LyricResult,
  type MediaSource,
  type MusicItem,
  type MusicSourcePlugin,
  type PageResult,
  type PluginCapability,
  type PluginConfigField,
  type PluginHealth,
  type Quality,
  type SearchPageResult,
  type SearchSort,
  type SearchType,
  type SubscriptionTarget,
  type SubscriptionTargetDetail,
  type SubscriptionTargetKind,
} from '@ayaka-music-pipe/plugin-sdk';

type PluginSource = 'builtin' | 'package' | 'user';

interface PluginEntry {
  plugin: MusicSourcePlugin;
  source: PluginSource;
  enabled: boolean;
  lastError: string | null;
}

type HealthCapablePlugin = MusicSourcePlugin & {
  health?: () => Promise<PluginHealth>;
};

export interface PluginRuntimeHealth {
  platform: string;
  displayName?: string;
  status: 'ok' | 'degraded' | 'unavailable';
  lastError?: string;
  health?: PluginHealth;
}

export interface PluginManagerOptions {
  /** 测试注入：替代动态 import。 */
  importModule?: (specifier: string) => Promise<unknown>;
  /** 测试注入：替代 config/ayaka.yaml 的 plugins 段。 */
  pluginConfig?: () => { dir: string; packages: string[] };
}

export interface PluginInfo {
  platform: string;
  version: string;
  apiVersion: string;
  displayName?: string;
  author?: string;
  description?: string;
  supportedSearchType?: SearchType[];
  alternativeSource?: AlternativeSourceMeta;
  lyricsSource?: LyricsSourceMeta;
  subscriptionTarget?: { kind: SubscriptionTargetKind; label?: string };
  configSchema?: PluginConfigField[];
  capabilities: PluginCapability[];
  source: PluginSource;
  enabled: boolean;
  lastError: string | null;
}

export interface PluginList {
  plugins: PluginInfo[];
  loadErrors: Array<{ file: string; message: string }>;
}

function looksLikePlugin(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as { manifest?: unknown }).manifest === 'object'
  );
}

/**
 * 模块导出解析：接受 ESM `export default`、命名插件导出，以及 CJS `module.exports`
 * （Node 动态 import 会把它放在 default 上）。
 */
export function resolvePluginModule(mod: unknown): MusicSourcePlugin {
  if (looksLikePlugin(mod)) return validatePlugin(mod);
  if (typeof mod !== 'object' || mod === null) {
    throw new Error('插件模块必须导出插件对象（export default / 命名导出 / module.exports）');
  }
  const record = mod as Record<string, unknown>;
  const preferred = ['default', 'plugin', 'musicSourcePlugin', 'source'];
  let firstError: unknown;
  for (const key of preferred) {
    const value = record[key];
    if (!looksLikePlugin(value)) continue;
    try {
      return validatePlugin(value);
    } catch (err) {
      firstError ??= err;
    }
  }
  for (const [key, value] of Object.entries(record)) {
    if (preferred.includes(key) || !looksLikePlugin(value)) continue;
    try {
      return validatePlugin(value);
    } catch (err) {
      firstError ??= err;
    }
  }
  if (firstError) throw firstError;
  throw new Error('插件模块必须导出插件对象（export default / 命名导出 / module.exports）');
}

export interface SearchSourceContext {
  /** 请求级取消信号（客户端断开/总 deadline）。 */
  signal?: AbortSignal;
  /** 总 deadline 的绝对时间戳；用于把单源超时压到剩余预算内。 */
  deadlineAt?: number;
  /** 平台搜索排序（插件可忽略）。 */
  sort?: SearchSort;
  /** 发布时间窗（Unix 秒，插件可忽略）。 */
  publishedAfter?: number;
  publishedBefore?: number;
  /** 只要单集，不要频道/补搜等额外请求（订阅发现单集证据）。 */
  episodesOnly?: boolean;
}

/**
 * 插件运行时：只负责加载/配置、能力路由与单次调用隔离。
 * 搜索 fan-out、缓存、排序、裁判都属于 core/search，不在这里。
 */
export class PluginManager {
  private readonly entries = new Map<string, PluginEntry>();
  private readonly loadErrors: Array<{ file: string; message: string }> = [];

  constructor(private readonly options: PluginManagerOptions = {}) {}

  private pluginSettings(): { dir: string; packages: string[] } {
    if (this.options.pluginConfig) return this.options.pluginConfig();
    const plugins = getConfig().plugins;
    return { dir: plugins.dir, packages: plugins.packages };
  }

  private importModule(specifier: string): Promise<unknown> {
    return this.options.importModule?.(specifier) ?? import(specifier);
  }

  /** 从 npm 包/文件 URL 加载；ESM 与 CJS（module.exports）都接受。 */
  private async importPluginFile(file: string): Promise<unknown> {
    const url = pathToFileURL(file).href;
    try {
      return await this.importModule(url);
    } catch (err) {
      // 兼容 config/plugins/*.js 写在 type=commonjs 目录下的旧用法；.mjs/.cjs 不再探测。
      if (path.extname(file) !== '.js' || this.options.importModule) throw err;
      const require = createRequire(import.meta.url);
      return require(file);
    }
  }

  /** 加载内置插件并扫描配置里的包与用户插件目录；单个插件失败不影响其余。 */
  async load(builtinPlugins: MusicSourcePlugin[] = []): Promise<void> {
    for (const plugin of builtinPlugins) {
      try {
        this.register(plugin, 'builtin');
      } catch (err) {
        this.loadErrors.push({ file: plugin.manifest.platform, message: errMessage(err) });
      }
    }

    const { dir: pluginDir, packages } = this.pluginSettings();
    for (const specifier of packages) {
      try {
        this.register(resolvePluginModule(await this.importModule(specifier)), 'package');
      } catch (err) {
        this.loadErrors.push({ file: specifier, message: errMessage(err) });
      }
    }

    fs.mkdirSync(pluginDir, { recursive: true });
    const files = fs
      .readdirSync(pluginDir)
      .filter((name) => /\.(?:js|mjs|cjs)$/.test(name))
      .sort();
    for (const file of files) {
      try {
        this.register(resolvePluginModule(await this.importPluginFile(path.join(pluginDir, file))), 'user');
      } catch (err) {
        this.loadErrors.push({ file, message: errMessage(err) });
      }
    }
  }

  private register(plugin: MusicSourcePlugin, source: PluginSource): void {
    const platform = plugin.manifest.platform;
    // 先注入配置再登记：配置写错的用户插件不会覆盖掉已正常加载的同名内置插件
    plugin.configure?.(configStore.getSourceConfig(platform) ?? {});
    if (this.entries.has(platform)) {
      // 同名插件：后加载的覆盖先加载的（配置包/用户插件可覆盖内置插件）
      this.entries.delete(platform);
    }
    this.entries.set(platform, { plugin, source, enabled: true, lastError: null });
  }

  list(): PluginList {
    const plugins: PluginInfo[] = [...this.entries.values()].map((entry) => ({
      platform: entry.plugin.manifest.platform,
      version: entry.plugin.manifest.version,
      apiVersion: entry.plugin.manifest.apiVersion ?? '1',
      displayName: entry.plugin.manifest.displayName,
      author: entry.plugin.manifest.author,
      description: entry.plugin.manifest.description,
      supportedSearchType: entry.plugin.manifest.supportedSearchType,
      alternativeSource: entry.plugin.manifest.alternativeSource,
      lyricsSource: entry.plugin.manifest.lyricsSource,
      subscriptionTarget: entry.plugin.manifest.subscriptionTarget,
      configSchema: entry.plugin.manifest.configSchema,
      capabilities: PLUGIN_CAPABILITIES.filter(
        (cap) => typeof entry.plugin[cap] === 'function',
      ),
      source: entry.source,
      enabled: entry.enabled,
      lastError: entry.lastError,
    }));
    return { plugins, loadErrors: this.loadErrors };
  }

  /** 插件健康：声明 health() 的插件做主动探测，其余按最近一次调用错误降级。 */
  async health(): Promise<PluginRuntimeHealth[]> {
    const out: PluginRuntimeHealth[] = [];
    for (const entry of this.entries.values()) {
      const manifest = entry.plugin.manifest;
      const base = {
        platform: manifest.platform,
        ...(manifest.displayName ? { displayName: manifest.displayName } : {}),
        ...(entry.lastError ? { lastError: entry.lastError } : {}),
      };
      const plugin = entry.plugin as HealthCapablePlugin;
      if (typeof plugin.health !== 'function') {
        out.push({ ...base, status: entry.lastError ? 'degraded' : 'ok' });
        continue;
      }
      const startedAt = Date.now();
      const result = await callPluginWithTimeout(() => plugin.health!(), {
        platform: manifest.platform,
        timeoutMs: 3_000,
      });
      if (result.status === 'ok' && result.result) {
        out.push({
          ...base,
          status: result.result.ok ? 'ok' : 'degraded',
          health: {
            ...result.result,
            latencyMs: result.result.latencyMs ?? Date.now() - startedAt,
          },
        });
      } else {
        out.push({
          ...base,
          status: 'unavailable',
          health: {
            ok: false,
            message: result.status === 'ok' ? '健康检查没有返回值' : result.error,
            latencyMs: Date.now() - startedAt,
          },
        });
      }
    }
    return out;
  }

  /** 替代源策略：来自插件 manifest，core 不写平台特判。 */
  sourcePolicy(): SourcePolicy {
    const policy: SourcePolicy = {};
    for (const entry of this.entries.values()) {
      const manifest = entry.plugin.manifest;
      const meta = manifest.alternativeSource ?? DEFAULT_SOURCE_POLICY;
      policy[manifest.platform] = {
        ...meta,
        ...(manifest.displayName ? { displayName: manifest.displayName } : {}),
      };
    }
    return policy;
  }

  /** 歌词跨源搜词的候选源（manifest 声明，priority 降序）。 */
  lyricsPlatforms(): string[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          entry.enabled &&
          entry.plugin.manifest.lyricsSource &&
          typeof entry.plugin.getLyric === 'function',
      )
      .sort(
        (a, b) =>
          (b.plugin.manifest.lyricsSource?.priority ?? 0) -
          (a.plugin.manifest.lyricsSource?.priority ?? 0),
      )
      .map((entry) => entry.plugin.manifest.platform);
  }

  /** 本次搜索实际要扇出的平台（启用 + 有 search 能力 + 声明支持该类型）。 */
  searchPlatforms(type: SearchType, platforms?: string[]): string[] {
    return this.candidates('search', platforms)
      .filter((entry) => {
        const supported = entry.plugin.manifest.supportedSearchType;
        return !supported || supported.includes(type);
      })
      .map((entry) => entry.plugin.manifest.platform);
  }

  private entry(platform: string): PluginEntry {
    const entry = this.entries.get(platform);
    if (!entry) throw statusError(404, `未知音源插件: ${platform}`);
    return entry;
  }

  private async call<T>(
    platform: string,
    fn: (signal: AbortSignal) => Promise<T>,
    options: { timeoutMs?: number; signal?: AbortSignal; deadlineAt?: number } = {},
  ): Promise<PluginCallResult<T>> {
    const entry = this.entry(platform);
    const configuredTimeout = options.timeoutMs ?? getConfig().plugins.timeoutMs;
    const remaining =
      options.deadlineAt === undefined
        ? Number.POSITIVE_INFINITY
        : Math.max(1, options.deadlineAt - Date.now());
    const timeoutMs = Math.max(1, Math.min(configuredTimeout, remaining));
    const result = await callPluginWithTimeout(fn, {
      platform,
      timeoutMs,
      ...(options.signal ? { signal: options.signal } : {}),
    });
    entry.lastError = result.status === 'ok' ? null : `[${result.status}] ${result.error}`;
    return result;
  }

  private candidates(capability: PluginCapability, platforms?: string[]): PluginEntry[] {
    return [...this.entries.values()].filter((entry) => {
      if (!entry.enabled) return false;
      if (typeof entry.plugin[capability] !== 'function') return false;
      if (platforms && !platforms.includes(entry.plugin.manifest.platform)) return false;
      return true;
    });
  }

  /** 单源搜索；超时/取消/异常都归一为 PluginCallResult，不向 fan-out 抛错。 */
  async searchSource(
    platform: string,
    query: string,
    page: number,
    type: SearchType,
    context: SearchSourceContext = {},
  ): Promise<PluginCallResult<SearchPageResult>> {
    const entry = this.entry(platform);
    if (typeof entry.plugin.search !== 'function') {
      return { status: 'error', error: `插件 ${platform} 不支持 search`, ms: 0 };
    }
    return this.call(
      platform,
      (signal) =>
        entry.plugin.search!(query, page, type, {
          signal,
          ...(context.sort ? { sort: context.sort } : {}),
          ...(context.publishedAfter !== undefined ? { publishedAfter: context.publishedAfter } : {}),
          ...(context.publishedBefore !== undefined ? { publishedBefore: context.publishedBefore } : {}),
          ...(context.episodesOnly ? { episodesOnly: true } : {}),
        }),
      {
        ...(context.signal ? { signal: context.signal } : {}),
        ...(context.deadlineAt !== undefined ? { deadlineAt: context.deadlineAt } : {}),
      },
    );
  }

  /** 解析播放地址；插件调用失败按 502 上抛（message 含上游错误）。 */
  async getMediaSource(item: MusicItem, quality?: Quality): Promise<MediaSource> {
    const entry = this.entry(item.platform);
    if (typeof entry.plugin.getMediaSource !== 'function') {
      throw statusError(404, `插件 ${item.platform} 不支持 getMediaSource`);
    }
    const result = await this.call(item.platform, () =>
      entry.plugin.getMediaSource!(item, quality ?? 'standard'),
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    if (!result.result) throw statusError(502, `插件 ${item.platform} 未返回可播放地址`);
    return result.result;
  }

  /** 三轨歌词（原文/译文/罗马音）；错误语义对齐 getMediaSource。 */
  async getLyric(
    item: MusicItem,
    context: { signal?: AbortSignal } = {},
  ): Promise<LyricResult> {
    const entry = this.entry(item.platform);
    if (typeof entry.plugin.getLyric !== 'function') {
      throw statusError(404, `插件 ${item.platform} 不支持 getLyric`);
    }
    const result = await this.call(item.platform, () => entry.plugin.getLyric!(item), {
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (result.status !== 'ok') throw statusError(502, result.error);
    if (!result.result) throw statusError(502, `插件 ${item.platform} 未返回歌词`);
    return result.result;
  }

  /** 精确曲目元数据（封面/专辑/时长补全）；插件未实现时返回 null，不视为错误。 */
  async getTrackDetail(item: MusicItem): Promise<MusicItem | null> {
    const entry = this.entry(item.platform);
    if (typeof entry.plugin.getTrackDetail !== 'function') return null;
    const result = await this.call(item.platform, () => entry.plugin.getTrackDetail!(item));
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result ?? null;
  }

  /** 解析条目源页面 URL（下载管理器用）；错误语义对齐 getMediaSource。 */
  async resolveSourceUrl(item: MusicItem): Promise<string> {
    const entry = this.entry(item.platform);
    if (typeof entry.plugin.getSourceUrl !== 'function') {
      throw statusError(404, `插件 ${item.platform} 不支持 getSourceUrl`);
    }
    const result = await this.call(item.platform, () =>
      Promise.resolve(entry.plugin.getSourceUrl!(item)),
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    if (!result.result) throw statusError(502, `插件 ${item.platform} 未返回源页面地址`);
    return result.result;
  }

  async getArtistWorks(artist: ArtistItem, page: number): Promise<PageResult<MusicItem>> {
    const entry = this.entry(artist.platform);
    if (typeof entry.plugin.getArtistWorks !== 'function') {
      throw statusError(404, `插件 ${artist.platform} 不支持 getArtistWorks`);
    }
    const result = await this.call(artist.platform, () =>
      entry.plugin.getArtistWorks!(artist, page),
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 频道全部作品（「播放全部」）；插件不支持时返回 404。 */
  async getAllWorks(artist: ArtistItem): Promise<MusicItem[]> {
    const entry = this.entry(artist.platform);
    if (typeof entry.plugin.getAllWorks !== 'function') {
      throw statusError(404, `插件 ${artist.platform} 不支持 getAllWorks`);
    }
    // 全量分页 + 串行限流可能超过普通插件调用的 15s 预算，单独放宽
    const result = await this.call(
      artist.platform,
      () => entry.plugin.getAllWorks!(artist),
      { timeoutMs: 30_000 },
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 频道/歌手作品内搜索；插件不支持时返回 404，前端据此不显示搜索框。 */
  async searchArtistWorks(
    artist: ArtistItem,
    query: string,
    page: number,
    options: { signal?: AbortSignal; deadlineAt?: number } = {},
  ): Promise<PageResult<MusicItem>> {
    const entry = this.entry(artist.platform);
    if (typeof entry.plugin.searchArtistWorks !== 'function') {
      throw statusError(404, `插件 ${artist.platform} 不支持频道内搜索`);
    }
    const result = await this.call(
      artist.platform,
      (signal) => entry.plugin.searchArtistWorks!(artist, query, page, { signal }),
      options,
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 支持订阅的平台（enabled + manifest.subscriptionTarget + getLatestItems）。 */
  subscriptionPlatforms(): string[] {
    return [...this.entries.values()]
      .filter(
        (entry) =>
          entry.enabled &&
          entry.plugin.manifest.subscriptionTarget &&
          typeof entry.plugin.getLatestItems === 'function',
      )
      .map((entry) => entry.plugin.manifest.platform);
  }

  /** 平台默认订阅目标类型（manifest 声明）；未声明表示不支持订阅。 */
  subscriptionTargetKind(platform: string): SubscriptionTargetKind | null {
    const entry = this.entries.get(platform);
    return entry?.plugin.manifest.subscriptionTarget?.kind ?? null;
  }

  /** 订阅轮询：拉某目标的最新条目；失败语义对齐 getMediaSource。 */
  async getLatestItems(
    target: SubscriptionTarget,
    limit: number,
    context: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<PageResult<MusicItem>> {
    const entry = this.entry(target.platform);
    if (typeof entry.plugin.getLatestItems !== 'function') {
      throw statusError(404, `插件 ${target.platform} 不支持 getLatestItems`);
    }
    const result = await this.call(
      target.platform,
      (signal) => entry.plugin.getLatestItems!(target, limit, { signal }),
      {
        ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      },
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 当前账号已订阅的频道列表（插件实现登录态接口）。 */
  async listSubscriptionTargets(
    platform: string,
    context: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<SubscriptionTargetDetail[]> {
    const entry = this.entry(platform);
    if (typeof entry.plugin.listSubscriptionTargets !== 'function') {
      throw statusError(404, `插件 ${platform} 不支持 listSubscriptionTargets`);
    }
    const result = await this.call(platform, () => entry.plugin.listSubscriptionTargets!(), {
      ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
      ...(context.signal ? { signal: context.signal } : {}),
    });
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 按频道链接/ID 解析订阅目标（手动添加兜底）。 */
  async resolveSubscriptionTarget(
    platform: string,
    urlOrId: string,
    context: { timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<SubscriptionTargetDetail | null> {
    const entry = this.entry(platform);
    if (typeof entry.plugin.resolveSubscriptionTarget !== 'function') {
      throw statusError(404, `插件 ${platform} 不支持 resolveSubscriptionTarget`);
    }
    const result = await this.call(
      platform,
      () => entry.plugin.resolveSubscriptionTarget!(urlOrId),
      {
        ...(context.timeoutMs !== undefined ? { timeoutMs: context.timeoutMs } : {}),
        ...(context.signal ? { signal: context.signal } : {}),
      },
    );
    if (result.status !== 'ok') throw statusError(502, result.error);
    return result.result;
  }

  /** 粘贴链接导入：先逐个插件尝试 resolveUrl，再尝试 importPlaylist，首个非空结果胜出。 */
  async importFromUrl(url: string): Promise<{ platform: string; items: MusicItem[] } | null> {
    for (const entry of this.candidates('resolveUrl')) {
      const platform = entry.plugin.manifest.platform;
      const result = await this.call(platform, () => entry.plugin.resolveUrl!(url));
      if (result.status === 'ok' && result.result && result.result.length > 0) {
        return { platform, items: result.result };
      }
    }
    for (const entry of this.candidates('importPlaylist')) {
      const platform = entry.plugin.manifest.platform;
      const result = await this.call(platform, () => entry.plugin.importPlaylist!(url));
      if (result.status === 'ok' && result.result && result.result.length > 0) {
        return { platform, items: result.result };
      }
    }
    return null;
  }
}

export type { PluginCallResult } from './call.js';
export { PluginCallTimeoutError } from './call.js';
