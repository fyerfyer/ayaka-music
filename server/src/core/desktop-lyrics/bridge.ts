/**
 * 桌面歌词桥：订阅播放事件，曲目变化时取三轨歌词合并，位置推进到下一行时
 * 经 D-Bus 推给 Waylyrics（被动模式，auto-connect = false）。
 *
 * Waylyrics 可能晚于本服务启动、也可能中途重启：
 * - 只在 desktop_lyrics.enabled 时启动探测；name owner 不可用时低频回退；
 * - 不可用时不逐行重试，恢复可用时重推当前行；
 * - 歌词加载不阻塞播放事件链，切歌用 generation 丢弃旧结果；
 * - 所有标签推送经 promise chain 串行化，避免乱序。
 */
import { getConfig } from '../../config/index.js';
import type { PlayerSnapshot } from '../player/index.js';
import type { Library } from '../library/index.js';
import type { LyricService, LyricsData } from '../lyrics/service.js';
import { currentLineIndex, type MergedLine } from '../lyrics/lrc.js';
import { events } from '../events.js';
import { getLogger } from '../logging.js';
import { WaylyricsController, type WaylyricsAction } from './waylyrics.js';

const logger = getLogger('desktop-lyrics');

export type DesktopLyricsMode = 'bilingual' | 'original' | 'translation';

export interface PushedLines {
  above: string | null;
  below: string | null;
}

/**
 * 纯函数：由合并后的三轨行与当前行下标计算要推送的双行文本。
 * bilingual：上行原文、下行优先译文（无译文给罗马音）；original：仅上行原文；
 * translation：上行译文（缺失时回落原文），下行罗马音。
 */
export function linesToPush(
  lines: MergedLine[],
  index: number,
  mode: DesktopLyricsMode,
): PushedLines {
  const line = index >= 0 ? lines[index] : undefined;
  if (!line) return { above: null, below: null };
  if (mode === 'original') return { above: line.text, below: null };
  if (mode === 'translation') {
    const translated = line.translation && line.translation !== line.text ? line.translation : line.text;
    return { above: translated, below: line.roman ?? null };
  }
  // 英文行/已有中文行翻译后可能与原文相同：不要让 Waylyrics 上下两行一模一样。
  const translated = line.translation && line.translation !== line.text ? line.translation : null;
  return { above: line.text, below: translated ?? line.roman ?? null };
}

/** LyricsData -> 桌面桥使用的合并行（毫秒换秒）。 */
function toMergedLines(data: LyricsData | null): MergedLine[] {
  return data
    ? data.lines.map((line) => ({
        time: line.time / 1000,
        text: line.text,
        translation: line.translation,
        roman: line.roman,
      }))
    : [];
}

/**
 * 没有正文行可显示时的开头信息：优先词曲编 credits，其次歌名/歌手。
 * 有时间轴歌词但没有开头 credits 时，这段会一直显示到第一句正文。
 */
function toIntroLines(
  data: LyricsData | null,
  track: { title?: string; artist?: string } | null | undefined,
): MergedLine[] {
  const credits = data?.credits ?? [];
  if (credits.length > 0) {
    return credits.map((credit, index) => ({
      time: index * 1.5,
      text: `${credit.role} : ${credit.value}`,
      translation: null,
      roman: null,
    }));
  }
  if (!track?.title) return [];
  return [
    {
      time: 0,
      text: track.artist ? `${track.title} — ${track.artist}` : track.title,
      translation: null,
      roman: null,
    },
  ];
}

type Pusher = (label: 'above' | 'below', text: string) => Promise<boolean>;

/** 解析 wmctrl -x -l 输出，找 waylyrics 窗口 id；找不到返回 null（纯函数，供单测）。 */
export function parseWaylyricsWindowId(wmctrlOutput: string): string | null {
  for (const line of wmctrlOutput.split('\n')) {
    if (line.includes('io.github.waylyrics.Waylyrics')) {
      const id = line.trim().split(/\s+/, 1)[0];
      return id ?? null;
    }
  }
  return null;
}

function runCapture(cmd: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    // 按需加载，避免把 child_process 的窗口探测逻辑耦合进主题/桥接模块。
    import('node:child_process').then(({ execFile }) => {
      execFile(cmd, args, { timeout: 3_000 }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
    }, reject);
  });
}

/** 让 waylyrics 窗口常驻置顶（EWMH _NET_WM_STATE_ABOVE，GNOME/X11 实测有效）；找不到窗口返回 false。 */
async function applyKeepAbove(): Promise<boolean> {
  try {
    const out = await runCapture('wmctrl', ['-x', '-l']);
    const winId = parseWaylyricsWindowId(out);
    if (!winId) return false;
    await runCapture('wmctrl', ['-i', '-r', winId, '-b', 'add,above']);
    return true;
  } catch {
    return false; // wmctrl 不可用或失败：下次重试
  }
}

interface LoadedTrack {
  platform: string;
  id: string;
  lines: MergedLine[];
  /** 正文前/无正文时的 credits 或歌名歌手占位行。 */
  introLines: MergedLine[];
}

interface LoadingTrack {
  key: string;
  generation: number;
  promise: Promise<void>;
}

export interface DesktopLyricsRuntimeConfig {
  enabled: boolean;
  mode: DesktopLyricsMode;
  baseTheme: string;
  fontSize: number;
  secondaryFontSize: number;
  heartbeatMs: number;
}

export interface DesktopLyricsBridgeOptions {
  /** Waylyrics 控制器（主题/GAction/生命周期）；单测可注入替身。 */
  controller?: WaylyricsController;
  /** D-Bus 标签推送（默认 controller.pusher；单测注入） */
  pusher?: Pusher;
  /** waylyrics 存活探测（默认 controller.probe；单测可注入） */
  probe?: () => Promise<boolean>;
  /** 窗口置顶（默认 wmctrl；单测可注入） */
  keepAbove?: () => Promise<boolean>;
  /** D-Bus name owner 回退探测间隔；0 关闭定时器（单测手动触发）。 */
  heartbeatMs?: number;
  /** 设置读取（单测可注入；默认读 ConfigStore） */
  getSetting?: (key: string) => string | null;
  /** 主题配置读取（单测可注入；默认读解析后的配置） */
  getDesktopConfig?: () => DesktopLyricsRuntimeConfig;
}

export class DesktopLyricsBridge {
  private loaded: LoadedTrack | null = null;
  private loading: LoadingTrack | null = null;
  /** 加载歌词期间到达的翻译/对齐更新，等加载完成后再应用。 */
  private pendingLyrics: { platform: string; id: string; data: LyricsData } | null = null;
  private lastDisplayKey: string | null = null;
  private lastError: string | null = null;
  private aboveApplied = false;
  private lastSnapshot: PlayerSnapshot | null = null;
  private waylyricsAvailable: boolean | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private probing = false;
  private generation = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly controller: WaylyricsController;
  private readonly pusher: Pusher;
  private readonly probe: () => Promise<boolean>;
  private readonly keepAbove: () => Promise<boolean>;
  private heartbeatMs: number;
  private readonly getSetting: (key: string) => string | null;
  private readonly getDesktopConfig: () => DesktopLyricsRuntimeConfig;

  constructor(
    private readonly library: Library,
    private readonly lyrics: LyricService,
    pusher?: Pusher,
    options: DesktopLyricsBridgeOptions = {},
  ) {
    this.controller = options.controller ?? new WaylyricsController();
    this.pusher = pusher ?? options.pusher ?? this.controller.pusher;
    this.probe = options.probe ?? this.controller.probe;
    this.keepAbove = options.keepAbove ?? applyKeepAbove;
    this.heartbeatMs = options.heartbeatMs ?? getConfig().desktopLyrics.heartbeatMs;
    this.getSetting =
      options.getSetting ??
      ((key) => {
        const config = getConfig().desktopLyrics;
        switch (key) {
          case 'desktop_lyrics.enabled':
            return config.enabled ? 'true' : 'false';
          case 'desktop_lyrics.mode':
            return config.mode;
          case 'desktop_lyrics.heartbeat_ms':
            return String(config.heartbeatMs);
          default:
            return null;
        }
      });
    this.getDesktopConfig =
      options.getDesktopConfig ??
      (() => {
        const config = getConfig().desktopLyrics;
        return {
          enabled: config.enabled,
          mode: config.mode,
          baseTheme: config.baseTheme,
          fontSize: config.fontSize,
          secondaryFontSize: config.secondaryFontSize,
          heartbeatMs: config.heartbeatMs,
        };
      });
  }

  start(): void {
    events.on('player', this.onPlayer);
    events.on('lyrics', this.onLyrics);
    this.refresh();
  }

  stop(): void {
    events.off('player', this.onPlayer);
    events.off('lyrics', this.onLyrics);
    this.stopHeartbeat();
    this.controller.close();
  }

  /**
   * 设置保存后调用：启停探测、重新生成主题、运行中则重载/reload。
   * 返回主题应用结果，供路由/设置页提示。
   */
  async applySettings(updated: string[]): Promise<{
    themeApplied?: boolean;
    restartRequired?: boolean;
    customTheme?: boolean;
    error?: string;
  }> {
    if (!updated.some((key) => key.startsWith('desktop_lyrics.'))) return {};
    const config = this.getDesktopConfig();
    const result = await this.controller.applyTheme({
      baseTheme: config.baseTheme,
      fontSize: config.fontSize,
      secondaryFontSize: config.secondaryFontSize,
    });
    if (this.heartbeatMs !== config.heartbeatMs) {
      this.heartbeatMs = config.heartbeatMs;
      this.stopHeartbeat();
    }
    this.refresh();
    if (config.enabled) {
      if (result.restartRequired) {
        const restarted = await this.controller.restartService();
        this.lastError = restarted.ok ? null : restarted.message ?? null;
        // systemd 返回时 Waylyrics 往往还没注册 D-Bus name，短暂等一下再探测。
        const deadline = Date.now() + 3_000;
        while (Date.now() < deadline) {
          if (await this.probe()) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        this.updateAvailability(await this.probe());
      } else {
        await this.checkAvailability();
      }
      // 字号/主题只改 CSS，当前 label 已经按新主题重绘；只有启用/模式变化需要重新推当前行。
      if (updated.some((key) => key === 'desktop_lyrics.enabled' || key === 'desktop_lyrics.mode')) {
        await this.syncNow();
      }
    } else {
      await this.enqueue(() => this.clearLabels());
    }
    return {
      themeApplied: result.themeWritten,
      restartRequired: result.restartRequired,
      customTheme: result.customTheme,
      ...(result.error ? { error: result.error } : {}),
    };
  }

  /** 设置切换/手动重推：重置行状态并按当前播放位置重新推送。 */
  async syncNow(): Promise<void> {
    await this.enqueue(() => this.syncNowInternal());
  }

  /** 播放事件入口（public 便于单测；内部串行化）。 */
  async handleSnapshot(snapshot: PlayerSnapshot): Promise<void> {
    this.lastSnapshot = snapshot;
    await this.enqueue(() => this.handle(snapshot));
  }

  async status(): Promise<{
    enabled: boolean;
    mode: DesktopLyricsMode;
    waylyricsRunning: boolean;
    lastError: string | null;
    theme: ReturnType<WaylyricsController['themeStatus']>;
  }> {
    const running = await this.probe();
    this.updateAvailability(running);
    return {
      enabled: this.enabled(),
      mode: this.mode(),
      waylyricsRunning: running,
      lastError: this.lastError,
      theme: this.controller.themeStatus(),
    };
  }

  /** 显式动作：只允许桌面歌词相关 GAction。 */
  action(action: WaylyricsAction): Promise<boolean> {
    return this.controller.action(action);
  }

  startService(): Promise<{ ok: boolean; message?: string }> {
    return this.controller.startService();
  }

  restartService(): Promise<{ ok: boolean; message?: string }> {
    return this.controller.restartService();
  }

  stopService(): Promise<{ ok: boolean; message?: string }> {
    return this.controller.stopService();
  }

  /** 心跳/手动检查：只在启用时探测；不可用→可用时重推当前行。 */
  async checkAvailability(): Promise<void> {
    if (!this.enabled() || this.probing) return;
    this.probing = true;
    try {
      const available = await this.probe();
      const previous = this.waylyricsAvailable;
      this.updateAvailability(available);
      if (previous === false && available) {
        await this.enqueue(() => this.syncNowInternal());
      }
    } finally {
      this.probing = false;
    }
  }

  private enabled(): boolean {
    return this.getSetting('desktop_lyrics.enabled') === 'true';
  }

  private mode(): DesktopLyricsMode {
    const value = this.getSetting('desktop_lyrics.mode');
    return value === 'original' || value === 'translation' ? value : 'bilingual';
  }

  private updateAvailability(available: boolean): void {
    this.waylyricsAvailable = available;
    if (!available) {
      this.aboveApplied = false;
      this.lastError = 'waylyrics 不可达（未运行或 passive 模式未开启）';
    } else {
      this.lastError = null;
    }
  }

  private refresh(): void {
    if (!this.enabled()) {
      this.stopHeartbeat();
      return;
    }
    if (this.heartbeatMs > 0 && !this.heartbeatTimer) {
      this.heartbeatTimer = setInterval(() => {
        void this.checkAvailability();
      }, this.heartbeatMs);
      this.heartbeatTimer.unref?.();
    }
    void this.checkAvailability();
  }

  private stopHeartbeat(): void {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    this.chain = this.chain.then(task, task).catch(() => undefined);
    return this.chain;
  }

  private readonly onPlayer = (snapshot: PlayerSnapshot): void => {
    void this.handleSnapshot(snapshot);
  };

  /**
   * 翻译/对齐/重新取词完成后服务端会广播 lyrics 事件；桌面桥必须重新合并三轨，
   * 否则 Waylyrics 会一直停留在切歌时加载的旧译文（AI 补翻后不显示中文的根因）。
   */
  private readonly onLyrics = (payload: unknown): void => {
    const event = payload as { platform?: unknown; id?: unknown; data?: unknown };
    if (typeof event.platform !== 'string' || typeof event.id !== 'string' || !event.data) return;
    const data = event.data as LyricsData;
    const track = this.lastSnapshot?.track;
    if (!track || track.platform !== event.platform || track.id !== event.id) return;
    if (this.loading?.key === `${event.platform}:${event.id}`) {
      this.pendingLyrics = { platform: event.platform, id: event.id, data };
      return;
    }
    this.loaded = {
      platform: event.platform,
      id: event.id,
      lines: toMergedLines(data),
      introLines: toIntroLines(data, this.lastSnapshot?.track),
    };
    this.lastDisplayKey = null;
    void this.enqueue(() => {
      if (this.lastSnapshot) return this.handle(this.lastSnapshot);
      return Promise.resolve();
    });
  };

  private async syncNowInternal(): Promise<void> {
    if (!this.lastSnapshot) return;
    this.generation += 1;
    this.loaded = null;
    this.loading = null;
    this.pendingLyrics = null;
    this.lastDisplayKey = null;
    await this.handle(this.lastSnapshot);
    // 取词是异步的：手动重推/心跳恢复时要等这次加载完成，避免测试和 UI 看到半成品。
    const loading = this.loading as LoadingTrack | null;
    if (loading) await loading.promise;
    if (this.lastSnapshot) await this.handle(this.lastSnapshot);
  }

  private async handle(snapshot: PlayerSnapshot): Promise<void> {
    const track = snapshot.track;
    if (!this.enabled() || !track) {
      if (this.loaded !== null || this.loading !== null || this.lastDisplayKey !== null) {
        this.reset();
        await this.clearLabels();
      }
      return;
    }
    const key = `${track.platform}:${track.id}`;
    if (this.loaded?.platform !== track.platform || this.loaded.id !== track.id) {
      if (this.loading?.key !== key) void this.beginLoad(track, key);
      return;
    }
    const lineIndex = currentLineIndex(this.loaded.lines, snapshot.position);
    const introIndex =
      lineIndex < 0 ? currentLineIndex(this.loaded.introLines, snapshot.position) : -1;
    const displayKey =
      lineIndex >= 0 ? `line:${lineIndex}` : introIndex >= 0 ? `intro:${introIndex}` : 'none';
    if (displayKey === this.lastDisplayKey) return;
    this.lastDisplayKey = displayKey;
    if (lineIndex >= 0) {
      const { above, below } = linesToPush(this.loaded.lines, lineIndex, this.mode());
      await this.pushBoth(above, below);
      return;
    }
    if (introIndex >= 0) {
      const { above, below } = linesToPush(this.loaded.introLines, introIndex, this.mode());
      await this.pushBoth(above, below);
      return;
    }
    await this.pushBoth(null, null);
  }

  private beginLoad(track: NonNullable<PlayerSnapshot['track']>, key: string): Promise<void> {
    const generation = ++this.generation;
    this.loaded = null;
    this.lastDisplayKey = null;
    const item = this.library.getTrack(track.platform, track.id);
    if (!item) {
      this.loading = null;
      return this.enqueue(() => this.clearLabels());
    }
    const promise = this.lyrics
      .getLyrics(item)
      .then((data) => {
        if (this.generation !== generation) return;
        const pending =
          this.pendingLyrics?.platform === track.platform && this.pendingLyrics.id === track.id
            ? this.pendingLyrics.data
            : null;
        this.pendingLyrics = null;
        const resolved = pending ?? data;
        this.loaded = {
          platform: track.platform,
          id: track.id,
          lines: toMergedLines(resolved),
          introLines: toIntroLines(resolved, track),
        };
        this.loading = null;
        this.lastDisplayKey = null;
        // 不在这里 await enqueue：调用方可能正处于同一条 chain 中（手动重推），
        // 等待会自锁。普通播放事件由这里异步补推；syncNow 会在外层再 await 一次。
        void this.enqueue(() => {
          if (this.generation === generation && this.lastSnapshot) return this.handle(this.lastSnapshot);
          return Promise.resolve();
        });
      })
      .catch((err: unknown) => {
        if (this.generation !== generation) return;
        this.loading = null;
        this.lastError = err instanceof Error ? err.message : String(err);
        logger.debug({ key, err: this.lastError }, '桌面歌词取词失败');
        void this.enqueue(() => this.clearLabels());
      });
    this.loading = { key, generation, promise };
    return promise;
  }

  private async pushBoth(above: string | null, below: string | null): Promise<void> {
    if (this.enabled() && this.waylyricsAvailable === false) return;
    const results = await Promise.all([
      above === null ? this.pusher('above', '') : this.pusher('above', above),
      below === null ? this.pusher('below', '') : this.pusher('below', below),
    ]);
    if (results.some((ok) => !ok)) {
      this.lastError = 'waylyrics 不可达（未运行或 passive 模式未开启）';
      this.waylyricsAvailable = false;
      this.aboveApplied = false;
    } else {
      this.lastError = null;
      this.waylyricsAvailable = true;
      // 推送成功说明窗口在跑：顺手保证常驻置顶（首次/重启后各一次）
      if (!this.aboveApplied) {
        this.aboveApplied = await this.keepAbove();
      }
    }
  }

  private async clearLabels(): Promise<void> {
    await this.pushBoth(null, null);
  }

  private reset(): void {
    this.generation += 1;
    this.loaded = null;
    this.loading = null;
    this.pendingLyrics = null;
    this.lastDisplayKey = null;
  }
}
