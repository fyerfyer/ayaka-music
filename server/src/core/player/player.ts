import { spawn, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { getConfig, getMpvSocketPath } from '../../config/index.js';
import { emitEvent } from '../events.js';
import { getLogger } from '../logging.js';
import { MpvIpc } from './mpv-ipc.js';
import { buildHttpHeaderFields, parseMpvVersion } from './helpers.js';
import type {
  CurrentTrack,
  PlayerSnapshot,
  PlayerStateName,
  ProgressInfo,
  TrackMeta,
} from './types.js';

const logger = getLogger('player');

const PROGRESS_BROADCAST_INTERVAL_MS = 500;

/**
 * mpv 播放引擎：子进程生命周期 + 状态机（idle/loading/playing/paused/stopped/error）。
 * 队列在 Node 侧维护（core/queue.ts），mpv 永远只加载单文件；
 * 加载分两段：beginTrack（源解析前，UI 即时进入 loading）→ loadResolved（拿到地址后真正 loadfile）；
 * 状态变化经事件总线广播，进度（time-pos）500ms 节流。
 */
export class Player extends EventEmitter {
  private proc: ChildProcess | null = null;
  private readonly ipc = new MpvIpc();
  private state: PlayerStateName = 'idle';
  private current: CurrentTrack | null = null;
  private position = 0;
  private duration: number | null = null;
  private volume = 100;
  private error: string | null = null;
  private version: [number, number] = [0, 0];
  /** 主动切换/停止期间到达的 end-file 事件不视为播放失败 */
  private intentionalChange = false;
  /** beginTrack 时 mpv 里是否有旧文件：无旧文件时新文件的 end-file(error) 不能吞掉（否则空闲点播坏链永远卡 loading） */
  private beginHadFile = false;
  /** beginTrack 覆盖状态前的现场：新曲目加载失败时回滚（mpv 里旧流还在跑） */
  private previous: {
    current: CurrentTrack | null;
    position: number;
    duration: number | null;
    state: PlayerStateName;
    restored: boolean;
  } | null = null;
  /** 重启恢复的当前曲目：只有元信息，mpv 尚未加载文件；首次播放时由 PlaybackService 重新解析 */
  private restored = false;
  /** 最近一次 loadfile 得到的 mpv playlist entry id：用于丢弃旧文件延迟送达的 end-file */
  private activeEntryId: number | null = null;
  private lastProgressBroadcast = 0;
  private stderrTail = '';

  async start(): Promise<void> {
    const socketPath = getMpvSocketPath();
    const playback = getConfig().playback;
    fs.rmSync(socketPath, { force: true });
    const args = [
      '--idle=yes',
      '--no-video',
      `--input-ipc-server=${socketPath}`,
      // 网络流卡死时 15s 内报错（默认 60s），让"重解析重试一次→跳下一首"尽快接管
      '--network-timeout=15',
    ];
    if (playback.mpvAo) args.push(`--ao=${playback.mpvAo}`);
    this.proc = spawn(playback.mpvPath, args, { stdio: ['ignore', 'ignore', 'pipe'] });
    this.proc.stderr?.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString()).split('\n').slice(-20).join('\n');
    });
    this.proc.on('exit', (code) => {
      if (this.state !== 'idle') this.setState('error', `mpv 进程退出（code=${code}）`);
    });

    await this.ipc.connect(socketPath);
    this.version = parseMpvVersion(String(await this.ipc.command('get_property', 'mpv-version')));
    for (const p of ['pause', 'time-pos', 'duration', 'volume']) {
      await this.ipc.observeProperty(p);
    }
    this.ipc.on('property-change', (name: string, data: unknown) => this.onProperty(name, data));
    this.ipc.on('start-file', (msg: Record<string, unknown>) => {
      if (typeof msg.playlist_entry_id === 'number') this.activeEntryId = msg.playlist_entry_id;
    });
    this.ipc.on('end-file', (msg: Record<string, unknown>) => this.onEndFile(msg));
    this.ipc.on('file-loaded', () => this.onFileLoaded());
  }

  getMpvVersion(): [number, number] {
    return this.version;
  }

  /**
   * 第一段加载：源地址解析前先更新当前曲目与 loading 态并广播。
   * UI 即时显示"下一首信息 + 加载中"，避免解析期间闪现空闲/未在播放。
   * 保存现场供 abortTrack 回滚（新曲目解析/加载失败时恢复原本在播的曲目）。
   */
  beginTrack(meta: TrackMeta): void {
    this.previous = {
      current: this.current,
      position: this.position,
      duration: this.duration,
      state: this.state,
      restored: this.restored,
    };
    this.intentionalChange = true;
    // 恢复态只有元信息、mpv 里没有旧文件：新文件报错必须按失败处理，不能吞
    this.beginHadFile = this.current !== null && !this.restored;
    this.restored = false;
    this.current = { ...meta, url: '', headers: undefined };
    this.position = 0;
    this.duration = meta.duration ?? null;
    this.setState('loading');
  }

  /**
   * 重启恢复：只设置当前曲目与暂停态，不加载 mpv。
   * 首次播放由 PlaybackService 重新解析源地址后走 beginTrack/loadResolved。
   */
  restoreTrack(meta: TrackMeta): void {
    this.previous = null;
    this.intentionalChange = false;
    this.beginHadFile = false;
    this.current = { ...meta, url: '', headers: undefined };
    this.position = 0;
    this.duration = meta.duration ?? null;
    this.restored = true;
    this.setState('paused');
  }

  /** 当前曲目是否来自重启恢复、mpv 尚未加载文件。 */
  isRestored(): boolean {
    return this.restored;
  }

  /** 后台补全元数据（封面/专辑等）后更新当前曲目并广播；只更新允许的展示字段。 */
  updateTrackMeta(meta: Partial<Pick<TrackMeta, 'title' | 'artist' | 'cover' | 'duration' | 'type' | 'extra'>>): void {
    if (!this.current) return;
    this.current = { ...this.current, ...meta };
    if (meta.duration !== undefined) this.duration = meta.duration;
    this.broadcast(true);
  }

  /**
   * 新曲目加载失败时回滚到 beginTrack 之前的现场（mpv 中的旧流从未被替换，仍在播放/暂停）。
   * 之前没有可恢复的曲目（空闲/上一首也停在 loading）则回到空闲态，不留"死歌"。
   */
  abortTrack(): void {
    const prev = this.previous;
    this.previous = null;
    // 加载失败回滚后不再处于切换中，否则回滚曲目的 eof 会被当成旧文件事件忽略
    this.intentionalChange = false;
    this.beginHadFile = false;
    if (!prev || !prev.current || prev.state === 'loading') {
      this.restored = false;
      this.current = null;
      this.position = 0;
      this.duration = null;
      this.setState('idle');
      return;
    }
    this.current = prev.current;
    this.position = prev.position;
    this.duration = prev.duration;
    this.restored = prev.restored;
    this.setState(prev.state);
  }

  /** 第二段加载：源地址已解析，设置请求头并真正 loadfile（mpv 打开新流时读取请求头）。 */
  async loadResolved(url: string, headers?: Record<string, string>): Promise<void> {
    if (!this.current) throw new Error('beginTrack 未调用');
    this.current = { ...this.current, url, headers };
    // 先设置请求头属性（含清空上一曲的残留头），再加载
    await this.ipc.command('set_property', 'http-header-fields', buildHttpHeaderFields(headers));
    // loadfile 的 reply 在新文件的 end-file/start-file 事件之前送达（mpv IPC 保证命令
    // reply 先于命令执行期间产生的排队事件），先记下新 entry id，旧文件延迟送达的
    // end-file 才能按 id 识别为过期事件。
    const reply = (await this.ipc.command('loadfile', url, 'replace')) as
      | { playlist_entry_id?: unknown }
      | undefined;
    if (typeof reply?.playlist_entry_id === 'number') this.activeEntryId = reply.playlist_entry_id;
    this.restored = false;
    this.previous = null;
    this.emit('loaded', this.current);
  }

  async pause(): Promise<void> {
    await this.ipc.command('set_property', 'pause', true);
  }

  async resume(): Promise<void> {
    await this.ipc.command('set_property', 'pause', false);
  }

  async togglePause(): Promise<void> {
    const paused = Boolean(await this.ipc.command('get_property', 'pause'));
    await this.ipc.command('set_property', 'pause', !paused);
  }

  async seek(position: number): Promise<void> {
    // 恢复态没有加载文件，忽略 seek（不持久化播放位置，首次播放从 0 开始）；
    // 若只改展示位置，用户会以为播放会从该位置开始。
    if (this.restored) return;
    this.position = Math.max(0, position);
    await this.ipc.command('seek', this.position, 'absolute');
    this.broadcast(true);
  }

  async setVolume(volume: number): Promise<void> {
    const v = Math.min(150, Math.max(0, Math.round(volume)));
    // 乐观更新：音量属性事件到达前，快照/持久化也拿到用户刚设置的值
    this.volume = v;
    this.broadcast(true);
    await this.ipc.command('set_property', 'volume', v);
  }

  async stop(): Promise<void> {
    this.intentionalChange = true;
    this.previous = null;
    this.restored = false;
    await this.ipc.command('stop');
    this.current = null;
    this.position = 0;
    this.duration = null;
    this.setState('stopped');
  }

  snapshot(): PlayerSnapshot {
    return {
      state: this.state,
      track: this.current
        ? {
            platform: this.current.platform,
            id: this.current.id,
            title: this.current.title,
            artist: this.current.artist,
            cover: this.current.cover,
            duration: this.current.duration,
            source: this.current.source,
            type: this.current.type,
            extra: this.current.extra,
          }
        : null,
      position: this.position,
      duration: this.duration,
      volume: this.volume,
      error: this.error,
    };
  }

  getCurrentTrack(): CurrentTrack | null {
    return this.current;
  }

  getStderrTail(): string {
    return this.stderrTail;
  }

  private async onFileLoaded(): Promise<void> {
    this.intentionalChange = false;
    const duration = (await this.ipc.command('get_property', 'duration').catch(() => null)) as number | null;
    this.duration = typeof duration === 'number' && Number.isFinite(duration) ? duration : this.duration;
    // 缓冲期间用户可能已暂停：以 mpv 实际 pause 属性为准，无条件 setState('playing') 会卡错态
    const paused = Boolean(await this.ipc.command('get_property', 'pause').catch(() => false));
    this.setState(paused ? 'paused' : 'playing');
  }

  private onProperty(name: string, data: unknown): void {
    switch (name) {
      case 'pause':
        // loading（初始缓冲）与 playing 下到达的 pause 事件都要生效，否则状态机会与 mpv 脱同步
        if (data === true && (this.state === 'playing' || this.state === 'loading')) {
          this.setState('paused');
        } else if (data === false && this.state === 'paused') {
          this.setState('playing');
        }
        break;
      case 'time-pos':
        if (typeof data === 'number') {
          // mpv 初始缓冲期回报负数（time-pos 以首开帧为 0 前允许为负），钳到 0 展示
          this.position = Math.max(0, data);
          if (this.broadcast()) this.emit('progress', { position: this.position, duration: this.duration });
        }
        break;
      case 'duration':
        if (typeof data === 'number' && Number.isFinite(data)) {
          this.duration = data;
          this.broadcast(true);
        }
        break;
      case 'volume':
        if (typeof data === 'number') {
          this.volume = data;
          this.broadcast(true);
        }
        break;
    }
  }

  private onEndFile(msg: Record<string, unknown>): void {
    const reason = String(msg.reason ?? '');
    const entryId = typeof msg.playlist_entry_id === 'number' ? msg.playlist_entry_id : null;
    // 网络流被 loadfile 替换后，旧流的卸载可能阻塞到 network-timeout 才完成，
    // end-file 会晚于新文件 file-loaded 才送达。此时当前曲目已经是新文件，
    // 旧事件若按 stop 清空 current，会出现"底栏未在播放但音频还在响"。
    // 用 playlist_entry_id 识别过期事件，直接丢弃。
    if (entryId !== null && this.activeEntryId !== null && entryId !== this.activeEntryId) {
      // 旧文件的收尾事件已送达：切换不再需要按 intentionalChange 吞后续事件，
      // 否则新文件真正加载失败（error）会被当成旧文件错误吞掉，UI 永远停在 loading。
      this.intentionalChange = false;
      logger.debug({ reason, entryId, activeEntryId: this.activeEntryId }, '忽略非当前条目的 end-file');
      return;
    }
    if (reason === 'eof') {
      // 切换期间（新曲目还在解析/加载）到达的 eof 属于旧文件，不能触发连播推进
      if (this.intentionalChange) {
        this.intentionalChange = false;
        logger.debug({ entryId }, '忽略切换期间旧文件的 eof');
        return;
      }
      this.emit('ended', msg);
      // 不清空 current：由 PlaybackService 决定下一首；队列确实没有可播条目时
      // 会显式调 stop()。这里清空会让 UI 在连播间隙闪"未在播放"。
      return;
    }
    if (reason === 'error') {
      // 切换期间旧文件的报错要吞掉，但吞完必须清标志——否则新文件的真正加载失败
      // 也被吞（实测：空闲点播坏链永远卡 loading，不触发重试/跳下一首）。
      // beginTrack 时 mpv 里没有旧文件，则该 error 必然属于新文件，直接按失败处理。
      if (this.intentionalChange && this.beginHadFile) {
        this.intentionalChange = false;
        return;
      }
      this.intentionalChange = false;
      this.emit('playback-error', new Error(`mpv 播放失败: ${reason}`));
      this.setState('error', '播放失败（流地址可能已过期）');
      return;
    }
    if (reason === 'stop') {
      // stop 只应来自我们的 stop() 命令（该方法已主动清空 current/位置）。
      // 非主动 stop 不清空 current：它可能属于被替换的旧文件，mpv 里当前曲目仍在播。
      if (this.intentionalChange) {
        this.intentionalChange = false;
        return;
      }
      logger.debug({ entryId }, '忽略非主动 stop 事件');
    }
  }

  private setState(state: PlayerStateName, error: string | null = null): void {
    this.state = state;
    this.error = error;
    logger.debug({ state, track: this.current ? `${this.current.platform}:${this.current.id}` : null, error }, 'player 状态变更');
    this.broadcast(true);
  }

  /** 广播快照；返回本次是否真正发送（500ms 节流闸门）。 */
  private broadcast(force = false): boolean {
    const now = Date.now();
    if (!force && now - this.lastProgressBroadcast < PROGRESS_BROADCAST_INTERVAL_MS) return false;
    this.lastProgressBroadcast = now;
    emitEvent('player', this.snapshot());
    return true;
  }

  async dispose(): Promise<void> {
    if (this.proc) {
      await this.ipc.command('quit').catch(() => undefined);
      this.ipc.dispose();
      if (this.proc.exitCode === null) {
        this.proc.kill('SIGKILL');
      }
      this.proc = null;
    } else {
      this.ipc.dispose();
    }
    fs.rmSync(getMpvSocketPath(), { force: true });
  }
}
