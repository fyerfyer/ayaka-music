import fs from 'node:fs';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { PluginManager } from '../plugin-host/index.js';
import type { Library } from '../library/index.js';
import type { Player, ProgressInfo, TrackMeta } from '../player/index.js';
import { PlayQueue, type PlayMode, type QueueEntry } from '../queue.js';
import { emitEvent } from '../events.js';
import { getLogger } from '../logging.js';
import type { TrackMetadataService } from '../metadata.js';
import { statusError } from '../errors.js';
import { getConfig } from '../../config/index.js';
import { SourceResolver } from './source-cache.js';
import type { LoadedPlaybackState, PlaybackStateStore } from './state-store.js';
import type { PlaybackSnapshot, QueueItemView, QueueSnapshot } from './types.js';

const logger = getLogger('playback');

/** 自动连播连续失败上限：超过即停，防单首坏歌在 repeat-one 下死循环 */
const MAX_CONSECUTIVE_FAILURES = 3;
/** 距曲目结尾不足该秒数时触发下一首预解析 */
const PREFETCH_LEAD_SEC = 12;

/** 被更新一轮 playItem/advanceNext 取代的旧操作：丢弃即可，不能回滚队列或 abortTrack。 */
class PlaybackSupersededError extends Error {
  constructor() {
    super('播放操作已被更新的操作取代');
    this.name = 'PlaybackSupersededError';
  }
}

/**
 * 播放编排：持有 Player + PlayQueue + PluginManager + Library。
 * - 源解析策略：已下载曲目优先播本地文件，否则经插件解析在线流；
 * - 加载两段式：beginTrack 先广播"曲目信息 + loading"（源解析期间 UI 不闪现空闲），
 *   解析完成后 loadResolved 真正 loadfile；
 * - 临近结尾后台预解析下一首（peekNext 无损窥视，shuffle/repeat-one 不预取）；
 * - mpv end-file(eof) 自动按模式推进；播放失败自动重新解析重试一次，仍失败标记并跳下一首；
 * - 自动连播连续失败 ≥3 次熔断停止；
 * - 队列/模式/当前曲目/音量经 state-store 持久化，启动恢复为暂停（不恢复播放位置）。
 */
export class PlaybackService {
  private readonly queue = new PlayQueue();
  private readonly source: SourceResolver;
  private retrying = false;
  private consecutiveFailures = 0;
  /** 预解析进行中的 key（防 progress 节流重复触发） */
  private readonly prefetching = new Set<string>();
  /** 当前已成功加载的曲目，用于 play/complete/skip 事件。 */
  private currentTrack: { platform: string; id: string } | null = null;
  /**
   * 播放操作代际：每次 playItem/playCollection/playQueueUid/advanceNext 等会改变
   * “当前曲目”的操作递增。异步解析/loadfile 返回后先比对代际，旧操作必须在
   * loadResolved/abortTrack/queue.restore 之前丢弃，避免双击/EOF+手动切歌互相覆盖。
   */
  private generation = 0;

  constructor(
    private readonly player: Player,
    manager: PluginManager,
    private readonly library: Library,
    private readonly metadata?: Pick<TrackMetadataService, 'enrich'>,
    private readonly stateStore?: PlaybackStateStore,
  ) {
    this.source = new SourceResolver(library, manager);
    this.player.on('ended', () => {
      try {
        this.recordComplete();
      } catch (err) {
        logger.warn({ err }, '记录播放完成事件失败');
      }
      void this.advanceNext('auto').catch((err: unknown) => this.failAdvance(err));
    });
    this.player.on('playback-error', (err: Error) => {
      void this.handlePlaybackError(err).catch((nextErr: unknown) => this.failAdvance(nextErr));
    });
    this.player.on('progress', (info: ProgressInfo) => {
      this.maybePrefetch(info);
    });
  }

  snapshot(): PlaybackSnapshot {
    return {
      player: this.player.snapshot(),
      queue: this.queueSnapshot(),
    };
  }

  /**
   * 启动恢复：队列/模式/随机状态/当前曲目/音量。
   * 当前曲目只恢复元信息与暂停态，首次播放再解析音频（不持久化播放位置，始终从 0:00 开始）。
   */
  async restore(): Promise<void> {
    if (!this.stateStore) return;
    let saved: LoadedPlaybackState | null;
    try {
      saved = this.stateStore.load();
    } catch (err) {
      logger.warn({ err }, '播放状态读取失败，按空状态启动');
      return;
    }
    if (!saved) return;

    const current = saved.current;
    if (saved.queue) {
      // 当前曲目与队列游标必须一致：缺失/为空时清游标，避免“底栏空但队列高亮”
      if (!current || saved.queue.entries.length === 0) {
        saved.queue.cursor = -1;
      } else {
        const idx = saved.queue.entries.findIndex(
          (entry) => entry.platform === current.platform && entry.id === current.id,
        );
        saved.queue.cursor = idx >= 0 ? idx : -1;
      }
      this.queue.restore(saved.queue);
    }

    if (current && this.queue.current()) {
      const item = this.library.getTrack(current.platform, current.id);
      if (item) {
        this.player.restoreTrack(this.trackMeta(item));
      } else {
        // 上次曲目索引已缺失：保留队列，但清掉游标避免不一致
        logger.warn({ current }, '上次播放曲目索引缺失，恢复为空');
        const state = this.queue.snapshot();
        this.queue.restore({ ...state, cursor: -1 });
      }
    }

    try {
      await this.player.setVolume(saved.volume);
    } catch (err) {
      logger.debug({ err }, '恢复音量失败（mpv 未就绪时忽略）');
    }
    this.emitQueue();
    // 当前曲目缺失/显式停止时把持久化的 current 清掉，避免下次重启重复尝试失效曲目
    this.persistPlayer(saved.volume);
  }

  /** 退出前落盘；必须在 player.dispose / db.close 之前调用。 */
  flush(): void {
    this.persistQueue();
    this.persistPlayer();
  }

  queueSnapshot(): QueueSnapshot {
    const list = this.queue.list();
    const tracks = this.library.getTracks(list);
    return {
      mode: this.queue.getMode(),
      currentUid: this.queue.current()?.uid ?? null,
      entries: list.map((entry, index) => ({
        ...entry,
        track: tracks[index] ?? null,
      })),
    };
  }

  // ---- 播放控制 ----

  /** 立即播放指定曲目：点播即入队（插到当前曲目之后，已在队列则复用）并成为当前游标，
   *  队列是"当前曲目"的唯一事实源；常用于搜索结果直接试听。
   *  加载失败时回滚队列游标（mpv 里旧流未被替换仍在播，游标必须回到原曲目，否则队列高亮与在播分裂）。 */
  async playItem(item: MusicItem): Promise<void> {
    const generation = this.beginGeneration();
    this.recordSkipIfEarly();
    this.library.upsertTrack(item);
    this.consecutiveFailures = 0;
    const previous = this.queue.snapshot();
    this.queue.playNow(item);
    this.emitQueue();
    try {
      await this.loadAndPlay(item, { resume: true, generation });
    } catch (err) {
      if (err instanceof PlaybackSupersededError) return;
      this.queue.restore(previous);
      this.emitQueue();
      throw err;
    }
    if (!this.isCurrentGeneration(generation)) return;
    this.library.addHistory(item.platform, item.id);
  }

  /** 用一组曲目替换当前队列，并从 startIndex 开始播放。 */
  async playCollection(items: MusicItem[], startIndex = 0): Promise<void> {
    if (items.length === 0) throw statusError(400, '播放列表不能为空');
    if (!Number.isInteger(startIndex) || startIndex < 0 || startIndex >= items.length) {
      throw statusError(400, `播放位置越界: ${startIndex}`);
    }
    const generation = this.beginGeneration();
    this.recordSkipIfEarly();
    this.library.upsertTracks(items);
    this.consecutiveFailures = 0;
    const previous = this.queue.snapshot();
    const entry = this.queue.replace(items, startIndex);
    if (!entry) throw statusError(400, '播放列表不能为空');
    this.emitQueue();
    try {
      await this.loadAndPlay(items[startIndex]!, { resume: true, generation });
    } catch (err) {
      if (err instanceof PlaybackSupersededError) return;
      this.queue.restore(previous);
      this.emitQueue();
      throw err;
    }
    if (!this.isCurrentGeneration(generation)) return;
    this.library.addHistory(entry.platform, entry.id);
  }

  /** 播放队列中指定条目，并将其设为当前游标。 */
  async playQueueUid(uid: string): Promise<void> {
    const generation = this.beginGeneration();
    this.recordSkipIfEarly();
    const previous = this.queue.snapshot();
    const entry = this.queue.jumpTo(uid);
    if (!entry) throw statusError(404, `队列中不存在该条目: ${uid}`);
    this.emitQueue();
    const item = this.library.getTrack(entry.platform, entry.id);
    if (!item) {
      this.queue.restore(previous);
      this.emitQueue();
      throw statusError(404, '曲目索引缺失');
    }
    this.consecutiveFailures = 0;
    try {
      await this.loadAndPlay(item, { resume: true, generation });
    } catch (err) {
      if (err instanceof PlaybackSupersededError) return;
      this.queue.restore(previous);
      this.emitQueue();
      throw err;
    }
    if (!this.isCurrentGeneration(generation)) return;
    this.library.addHistory(entry.platform, entry.id);
  }

  async pause(): Promise<void> {
    if (this.player.isRestored()) return;
    await this.player.pause();
  }

  async resume(): Promise<void> {
    if (this.player.isRestored()) {
      await this.reloadRestored();
      return;
    }
    await this.player.resume();
  }

  async togglePause(): Promise<void> {
    if (this.player.isRestored()) {
      await this.reloadRestored();
      return;
    }
    await this.player.togglePause();
  }

  seek(position: number): Promise<void> {
    return this.player.seek(position);
  }

  async setVolume(volume: number): Promise<void> {
    await this.player.setVolume(volume);
    this.persistPlayer(volume);
  }

  async stop(): Promise<void> {
    this.beginGeneration();
    await this.player.stop();
    this.persistPlayer();
  }

  async next(): Promise<void> {
    this.recordSkipIfEarly();
    this.consecutiveFailures = 0;
    await this.advanceNext('manual');
  }

  async prev(): Promise<void> {
    const generation = this.beginGeneration();
    this.recordSkipIfEarly();
    const before = this.queue.current();
    const entry = this.queue.prevManual();
    if (!entry) return;
    const item = this.library.getTrack(entry.platform, entry.id);
    this.consecutiveFailures = 0;
    if (item) {
      try {
        await this.loadAndPlay(item, { resume: true, generation });
      } catch (err) {
        if (err instanceof PlaybackSupersededError) return;
        // 与 playQueueUid 同理：游标已前移，失败则跳回原曲目
        if (before) this.queue.jumpTo(before.uid);
        this.emitQueue();
        throw err;
      }
      if (!this.isCurrentGeneration(generation)) return;
      this.library.addHistory(entry.platform, entry.id);
    }
    this.emitQueue();
  }

  // ---- 队列操作 ----

  addToQueue(items: MusicItem[], playNext = false): QueueEntry[] {
    this.library.upsertTracks(items);
    const entries = playNext ? this.queue.insertNext(items) : this.queue.append(items);
    this.emitQueue();
    return entries;
  }

  /**
   * 删除队列条目。删除当前项时按模式自动播放下一首/回卷；只有队列空了才停止。
   * 下一首加载失败会恢复删除前的队列，避免当前项已经被删掉却无法继续播放。
   */
  async removeFromQueue(uid: string): Promise<boolean> {
    const previous = this.queue.snapshot();
    const wasCurrent = this.queue.current()?.uid === uid;
    // 删除非当前项不影响正在解析的曲目；只有删除当前项才会触发新的加载代际。
    const generation = wasCurrent ? this.beginGeneration() : this.generation;
    if (wasCurrent) this.recordSkipIfEarly();
    const result = this.queue.removeAndNext(uid);
    if (!result.removed) return false;
    this.emitQueue();
    if (!result.wasCurrent) return true;
    if (!result.next) {
      this.consecutiveFailures = 0;
      await this.player.stop();
      this.emitQueue();
      this.persistPlayer();
      return true;
    }
    const item = this.library.getTrack(result.next.platform, result.next.id);
    if (!item) {
      this.queue.restore(previous);
      this.emitQueue();
      throw statusError(404, '队列中的下一首曲目索引缺失');
    }
    this.consecutiveFailures = 0;
    try {
      await this.loadAndPlay(item, { resume: true, generation });
    } catch (err) {
      if (err instanceof PlaybackSupersededError) return true;
      this.queue.restore(previous);
      this.emitQueue();
      throw err;
    }
    if (!this.isCurrentGeneration(generation)) return true;
    this.library.addHistory(result.next.platform, result.next.id);
    return true;
  }

  moveInQueue(from: number, to: number): boolean {
    const moved = this.queue.move(from, to);
    if (moved) this.emitQueue();
    return moved;
  }

  setMode(mode: PlayMode): void {
    this.queue.setMode(mode);
    this.emitQueue();
  }

  /** 停止播放并清空队列；队列是当前曲目的唯一事实源，不能只清队列留下 mpv 继续播。 */
  async clearQueue(): Promise<void> {
    this.beginGeneration();
    this.recordSkipIfEarly();
    await this.player.stop();
    this.queue.clear();
    this.emitQueue();
    this.persistPlayer();
  }

  // ---- 内部 ----

  /** 恢复态首次播放：解析当前曲目源地址并加载；位置固定从 0 开始（不持久化进度）。 */
  private async reloadRestored(): Promise<void> {
    const entry = this.queue.current();
    if (!entry) return;
    const item = this.library.getTrack(entry.platform, entry.id);
    if (!item) throw statusError(404, '恢复的曲目索引缺失');
    const generation = this.beginGeneration();
    this.consecutiveFailures = 0;
    try {
      await this.loadAndPlay(item, { resume: true, generation });
    } catch (err) {
      if (err instanceof PlaybackSupersededError) return;
      throw err;
    }
    if (!this.isCurrentGeneration(generation)) return;
    this.library.addHistory(entry.platform, entry.id);
  }

  private beginGeneration(): number {
    this.generation += 1;
    return this.generation;
  }

  private isCurrentGeneration(generation: number): boolean {
    return generation === this.generation;
  }

  private ensureCurrentGeneration(generation: number): void {
    if (!this.isCurrentGeneration(generation)) throw new PlaybackSupersededError();
  }

  /** MusicItem → Player 两段加载所需元信息。 */
  private trackMeta(item: MusicItem): TrackMeta {
    return {
      platform: item.platform,
      id: item.id,
      title: item.title,
      artist: item.artist,
      cover: item.cover,
      duration: item.duration,
      type: item.type,
      extra: item.extra,
      source: this.library.findLocalPath(item.platform, item.id) ? 'local' : 'stream',
    };
  }

  private persistQueue(): void {
    if (!this.stateStore) return;
    try {
      this.stateStore.saveQueue(this.queue.snapshot());
    } catch (err) {
      logger.warn({ err }, '播放队列持久化失败');
    }
  }

  private persistPlayer(volumeOverride?: number): void {
    if (!this.stateStore) return;
    const track = this.player.getCurrentTrack();
    const volume = volumeOverride ?? this.player.snapshot().volume;
    try {
      this.stateStore.savePlayer({
        currentPlatform: track?.platform ?? null,
        currentId: track?.id ?? null,
        volume,
      });
    } catch (err) {
      logger.warn({ err }, '播放器状态持久化失败');
    }
  }

  /**
   * 自动/手动推进。auto 用于自然播完（单曲循环重播当前），manual 用于用户点下一首
   * （忽略单曲循环的重播语义，按模式前进并回卷；随机仍随机）。
   * 队列非空时总能给出条目；只有队列空才停止。失效曲目跳过并提示，
   * 跳过预算为队列长度，避免全失效时无限循环。
   */
  private async advanceNext(
    source: 'auto' | 'manual',
    attemptsLeft = this.queue.length(),
    skipped: string[] = [],
  ): Promise<void> {
    const generation = this.beginGeneration();
    const entry = source === 'manual' ? this.queue.nextManual() : this.queue.nextAuto();
    if (!entry) {
      if (skipped.length > 0) this.emitPlayerError(new Error(`已跳过 ${skipped.length} 首失效曲目`));
      // 队列为空时必须显式停止：Player 不再在 eof 时替服务清空当前曲目
      await this.player.stop();
      this.emitQueue();
      this.persistPlayer();
      return;
    }
    const item = this.library.getTrack(entry.platform, entry.id);
    if (!item) {
      if (attemptsLeft <= 1) {
        this.emitPlayerError(new Error('队列中没有可播放的曲目，已停止'));
        await this.player.stop();
        this.emitQueue();
        this.persistPlayer();
        return;
      }
      skipped.push(`${entry.platform}:${entry.id}`);
      await this.advanceNext(source, attemptsLeft - 1, skipped);
      return;
    }
    if (skipped.length > 0) {
      this.emitPlayerError(new Error(`已跳过 ${skipped.length} 首失效曲目`));
    }
    try {
      await this.loadAndPlay(item, { resume: source === 'manual', generation });
    } catch (err) {
      // 旧推进被新的点播/切歌取代：丢弃，不报错、不回滚、也不再前进。
      if (err instanceof PlaybackSupersededError) return;
      // 只有用户手动切歌失败时，mpv 旧流才可能仍在播（abortTrack 恢复的就是它）：
      // 报错但不推进、不停止，并把游标重同步回实际在播的曲目。
      // auto 由 eof/playback-error 触发，旧文件已经结束，abortTrack 恢复的
      // "playing" 只是现场快照——据此返回会留下永远卡在结尾的假播放，必须继续走
      // 计失败/跳下一首/熔断停止。
      const snap = this.player.snapshot();
      if (
        source === 'manual' &&
        snap.track &&
        (snap.state === 'playing' || snap.state === 'paused')
      ) {
        this.consecutiveFailures = 0;
        this.resyncCursorToPlaying();
        this.emitPlayerError(err);
        return;
      }
      this.consecutiveFailures++;
      if (this.consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        this.consecutiveFailures = 0;
        logger.warn({ err, entry }, '自动连播连续失败，已熔断停止');
        this.emitPlayerError(new Error(`连续 ${MAX_CONSECUTIVE_FAILURES} 首播放失败，已停止（${err instanceof Error ? err.message : String(err)}）`));
        await this.player.stop();
        this.emitQueue();
        this.persistPlayer();
        return;
      }
      this.emitPlayerError(err);
      await this.advanceNext(source);
      return;
    }
    if (!this.isCurrentGeneration(generation)) return;
    try {
      this.library.addHistory(entry.platform, entry.id);
    } catch (err) {
      // 历史写入失败不能把已经成功播放的曲目当成加载失败（否则会被误停/回滚）
      logger.warn({ err }, '播放历史写入失败');
    }
    this.emitQueue();
  }

  private async handlePlaybackError(err: Error): Promise<void> {
    if (this.retrying) {
      // 重试一次后仍失败：标记并跳下一首
      this.retrying = false;
      this.emitPlayerError(err);
      await this.advanceNext('auto');
      return;
    }
    const current = this.queue.current();
    const track = current ? this.library.getTrack(current.platform, current.id) : this.player.getCurrentTrack();
    if (!track) {
      this.emitPlayerError(err);
      return;
    }
    const generation = this.beginGeneration();
    this.retrying = true;
    // 重试前丢弃缓存地址：刚失败的 URL 大概率已过期，重试必须重新解析（否则死链重试必败）
    this.source.delete(`${track.platform}:${track.id}`);
    try {
      await this.loadAndPlay(track, { generation });
      this.retrying = false;
    } catch (retryErr) {
      this.retrying = false;
      // 新一轮操作已经接管播放：旧 retry 丢弃，不能再推进队列。
      if (retryErr instanceof PlaybackSupersededError) return;
      this.emitPlayerError(retryErr);
      await this.advanceNext('auto');
    }
  }

  private async loadAndPlay(
    item: MusicItem,
    options: { resume?: boolean; generation: number },
  ): Promise<void> {
    const { generation } = options;
    this.ensureCurrentGeneration(generation);
    // 上一个操作还停在 beginTrack/loading：先把现场恢复到它开始前的稳定状态，
    // 这样本次 beginTrack 保存的是“真正在播的旧曲目”，失败回滚不会恢复到另一首的 loading。
    if (this.player.snapshot().state === 'loading') {
      this.player.abortTrack();
    }
    // 先广播"曲目信息 + loading"，再解析源地址：解析期间 UI 不闪现空闲/未在播放；
    // 解析或加载失败时回滚到原本在播的曲目（mpv 旧流未受影响），错误继续上抛给调用方
    this.player.beginTrack(this.trackMeta(item));
    if (this.metadata && !item.cover) void this.enrichCurrent(item, generation);
    const startedAt = performance.now();
    try {
      const resolved = await this.source.resolve(item);
      // 解析期间可能有新的点播/切歌：旧操作必须在 loadResolved 之前丢弃，
      // 不能把过期地址/请求头应用到新的当前曲目。
      this.ensureCurrentGeneration(generation);
      logger.debug(
        { key: `${item.platform}:${item.id}`, source: resolved.source, durationMs: Math.round(performance.now() - startedAt) },
        '播放源解析完成',
      );
      await this.player.loadResolved(resolved.url, resolved.headers);
      // loadfile 期间也可能被更新操作取代；此时不再 resume/记录，交给新操作接管。
      this.ensureCurrentGeneration(generation);
      // 用户显式点歌/切歌时恢复播放：mpv 的 pause 属性会跨 loadfile 保留，
      // 不主动解除会出现"歌单全部播放/点新歌后仍是暂停"。
      if (options.resume) await this.player.resume();
    } catch (err) {
      // 被新操作取代的旧操作不得 abortTrack：那会回滚掉新操作刚刚建立的现场。
      if (!(err instanceof PlaybackSupersededError)) this.player.abortTrack();
      throw err;
    }
    this.consecutiveFailures = 0;
    this.currentTrack = { platform: item.platform, id: item.id };
    this.recordInteraction(item.platform, item.id, 'play');
    this.persistPlayer();
  }

  private recordInteraction(
    platform: string,
    trackId: string,
    event: 'play' | 'complete' | 'skip',
    value?: number,
    context?: Record<string, unknown>,
  ): void {
    if (!getConfig().agent.taste.feedbackEnabled) return;
    this.library.recordInteraction({
      platform,
      trackId,
      event,
      ...(value !== undefined ? { value } : {}),
      ...(context ? { context } : {}),
    });
  }

  /** 自然播完：记录 complete（position 以 player 快照为准）。 */
  private recordComplete(): void {
    if (!this.currentTrack) return;
    const snapshot = this.player.snapshot();
    const duration = snapshot.duration ?? 0;
    this.recordInteraction(
      this.currentTrack.platform,
      this.currentTrack.id,
      'complete',
      duration > 0 ? 1 : undefined,
      { position: snapshot.position, duration },
    );
    this.currentTrack = null;
  }

  /** 30 秒内切走且播放比例低，记 skip；正常切歌不记负反馈。 */
  private recordSkipIfEarly(): void {
    if (!this.currentTrack) return;
    const snapshot = this.player.snapshot();
    const position = snapshot.position ?? 0;
    const duration = snapshot.duration ?? 0;
    const ratio = duration > 0 ? position / duration : 0;
    if (position < 30 || (duration > 0 && ratio < 0.3)) {
      this.recordInteraction(this.currentTrack.platform, this.currentTrack.id, 'skip', ratio, {
        position,
        duration,
      });
    }
    this.currentTrack = null;
  }

  /** 后台补封面：不阻塞播放，完成后更新当前曲目广播与队列快照。 */
  private async enrichCurrent(item: MusicItem, generation: number): Promise<void> {
    const updated = await this.metadata?.enrich(item).catch(() => null);
    if (!updated?.cover) return;
    // 补封面期间可能已经切歌；旧结果不能覆盖新的当前曲目。
    if (!this.isCurrentGeneration(generation)) return;
    const current = this.player.getCurrentTrack();
    if (!current || current.platform !== item.platform || current.id !== item.id) return;
    this.player.updateTrackMeta({
      title: updated.title,
      artist: updated.artist,
      cover: updated.cover,
      duration: updated.duration,
      type: updated.type,
      extra: updated.extra,
    });
    this.emitQueue();
  }

  /** 临近结尾时后台预解析下一首（不 await；失败静默，仅 debug 日志）。 */
  private maybePrefetch(info: ProgressInfo): void {
    if (!getConfig().playback.prefetchNext || !info.duration) return;
    if (info.duration - info.position > PREFETCH_LEAD_SEC) return;
    const entry = this.queue.peekNext();
    if (!entry) return;
    const key = `${entry.platform}:${entry.id}`;
    if (this.source.has(key) || this.prefetching.has(key)) return;
    const item = this.library.getTrack(entry.platform, entry.id);
    if (!item) return;
    // 本地文件无需解析
    const localPath = this.library.findLocalPath(entry.platform, entry.id);
    if (localPath && fs.existsSync(localPath)) return;
    this.prefetching.add(key);
    this.source
      .resolve(item)
      .then(() => {
        this.prefetching.delete(key);
        logger.debug({ key }, '下一首预解析完成');
      })
      .catch((err: unknown) => {
        this.prefetching.delete(key);
        logger.debug({ key, err: err instanceof Error ? err.message : String(err) }, '下一首预解析失败（播放时回退实时解析）');
      });
  }

  private emitQueue(): void {
    emitEvent('queue', this.queueSnapshot());
    this.persistQueue();
  }

  /** 加载失败但 mpv 仍在播原曲时，把队列游标重同步回在播曲目（静默，不污染随机历史）。 */
  private resyncCursorToPlaying(): void {
    const track = this.player.getCurrentTrack();
    if (track && this.queue.setCurrentByTrack(track.platform, track.id)) this.emitQueue();
  }

  private emitPlayerError(err: unknown): void {
    logger.warn({ err: err instanceof Error ? err.message : String(err) }, '播放失败');
    emitEvent('player', { ...this.player.snapshot(), error: err instanceof Error ? err.message : String(err) });
  }

  /** 自动推进自身异常（数据库/队列错误）：上屏并停止，不能把 Player 留在假播放态。 */
  private failAdvance(err: unknown): void {
    this.emitPlayerError(err);
    void this.player
      .stop()
      .then(() => {
        this.emitQueue();
        this.persistPlayer();
      })
      .catch(() => undefined);
  }
}
