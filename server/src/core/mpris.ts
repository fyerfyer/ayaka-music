import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import Player, {
  type LoopStatus,
  type PlayBackStatus,
  type Position,
  type Track,
} from '@jellybrick/mpris-service';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../config/index.js';
import type { Library } from './library/index.js';
import { events } from './events.js';
import { getLogger } from './logging.js';
import type { PlaybackService, QueueSnapshot } from './playback/index.js';
import type { PlayerSnapshot, PlayerStateName } from './player/index.js';

const logger = getLogger('mpris');

const MPRIS_BUS_NAME = 'org.mpris.MediaPlayer2.ayaka';
const COVER_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const COVER_TIMEOUT_MS = 8_000;
const COVER_MAX_BYTES = 8 * 1024 * 1024;

/** MPRIS 的 PlaybackStatus 只有三态；loading 归入 Paused（此时还没有真正出声）。 */
export function toMprisPlaybackStatus(state: PlayerStateName): PlayBackStatus {
  if (state === 'playing') return 'Playing';
  if (state === 'paused' || state === 'loading') return 'Paused';
  return 'Stopped';
}

export interface MprisMetadataInput {
  snapshot: PlayerSnapshot;
  track?: MusicItem | null;
  /** MPRIS object path，由 Player#objectPath 生成。 */
  trackId: string;
  /** 已缓存的本地封面 URL；HTTP 封面不能直接交给 GNOME 42。 */
  artUrl?: string | null;
}

/** 纯函数：PlayerSnapshot + library track → MPRIS Metadata（时间统一为微秒）。 */
export function buildMprisMetadata(input: MprisMetadataInput): Track {
  const current = input.snapshot.track;
  if (!current) return {};

  const duration = input.snapshot.duration ?? current.duration ?? input.track?.duration;
  const metadata: Track = {
    'mpris:trackid': input.trackId,
    'xesam:title': current.title,
    'xesam:artist': current.artist ? [current.artist] : [],
  };

  const album = input.track?.album;
  if (album) metadata['xesam:album'] = album;
  if (typeof duration === 'number' && Number.isFinite(duration) && duration > 0) {
    metadata['mpris:length'] = Math.round(duration * 1_000_000);
  }
  if (input.artUrl) metadata['mpris:artUrl'] = input.artUrl;

  return metadata;
}

/** 封面缓存文件名只跟 (platform,id) 走；同一首歌重复播放不重复下载。 */
export function coverCachePath(dataDir: string, platform: string, id: string): string {
  const hash = createHash('sha1').update(`${platform}\0${id}`).digest('hex');
  return path.join(dataDir, 'cache', 'mpris', `${hash}.img`);
}

function clampVolume(volume: number): number {
  if (!Number.isFinite(volume)) return 1;
  return Math.min(1, Math.max(0, volume));
}

function trackKey(track: PlayerSnapshot['track']): string | null {
  return track ? `${track.platform}:${track.id}` : null;
}

export interface MprisBridgeOptions {
  /** 数据目录；默认 app.data_dir。 */
  dataDir?: string;
  /** 点击媒体卡/MPRIS Raise 时打开完整界面。 */
  openApp?: () => void;
}

/**
 * MPRIS 桌面集成：把 PlaybackService 的状态映射到标准 D-Bus 播放器接口。
 *
 * GNOME 42 只在 CanPlay=true 时显示媒体卡；封面必须使用 file://（实测 GFile
 * 不会直接取 http 封面）。D-Bus/库不可用时只降级，不影响服务端播放。
 */
export class MprisBridge {
  private player: Player | null = null;
  private snapshot: PlayerSnapshot | null = null;
  private queue: QueueSnapshot | null = null;
  private currentKey: string | null = null;
  private error: string | null = null;
  private readonly dataDir: string;
  private readonly openApp: () => void;

  constructor(
    private readonly playback: PlaybackService,
    private readonly library: Pick<Library, 'getTrack'>,
    options: MprisBridgeOptions = {},
  ) {
    this.dataDir = options.dataDir ?? getConfig().app.dataDir;
    this.openApp = options.openApp ?? (() => this.defaultOpenApp());
  }

  start(): void {
    if (this.player) return;
    try {
      const player = new Player({
        name: 'ayaka',
        identity: 'Ayaka Music Pipe',
        desktopEntry: 'ayaka-music',
        supportedUriSchemes: ['http', 'https', 'file'],
        supportedMimeTypes: ['audio/mpeg', 'audio/flac', 'audio/ogg', 'audio/mp4'],
        supportedInterfaces: ['player'],
      });

      player.canControl = true;
      player.canPlay = false;
      player.canPause = false;
      player.canSeek = false;
      player.canGoNext = false;
      player.canGoPrevious = false;
      player.volume = 1;
      player.playbackStatus = 'Stopped';
      player.loopStatus = 'None';
      player.shuffle = false;
      player.getPosition = () => Math.round((this.snapshot?.position ?? 0) * 1_000_000);

      player.on('playpause', () => this.run('playpause', () => this.playback.togglePause()));
      player.on('play', () => this.run('play', () => this.playback.resume()));
      player.on('pause', () => this.run('pause', () => this.playback.pause()));
      player.on('stop', () => this.run('stop', () => this.playback.stop()));
      player.on('next', () => this.run('next', () => this.playback.next()));
      player.on('previous', () => this.run('previous', () => this.playback.prev()));
      player.on('seek', (offset) => this.seekBy(offset));
      player.on('position', (position: Position) => this.seekTo(position.position));
      player.on('volume', (volume) => this.run('volume', () => this.playback.setVolume(clampVolume(volume) * 100)));
      player.on('loopStatus', (status) => this.setLoopStatus(status));
      player.on('shuffle', (shuffle) => this.setShuffle(shuffle));
      player.on('raise', () => this.run('raise', async () => this.openApp()));
      player.on('quit', () => this.run('quit', () => this.playback.stop()));
      player.on('error', (err) => {
        this.error = err instanceof Error ? err.message : String(err);
        logger.warn({ err }, 'MPRIS 播放器错误');
      });

      this.player = player;
      this.snapshot = this.playback.snapshot().player;
      this.queue = this.playback.snapshot().queue;
      this.error = null;
      events.on('player', this.onPlayer);
      events.on('queue', this.onQueue);
      this.apply();
      this.applyQueue();
      logger.info({ busName: player.serviceName }, 'MPRIS 已暴露');
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      logger.warn({ err }, 'MPRIS 初始化失败（不影响播放）');
    }
  }

  stop(): void {
    if (!this.player) return;
    events.off('player', this.onPlayer);
    events.off('queue', this.onQueue);
    this.player.removeAllListeners();
    this.player = null;
    this.snapshot = null;
    this.queue = null;
    this.currentKey = null;
  }

  status(): { enabled: boolean; busName: string; error: string | null } {
    return {
      enabled: this.player !== null,
      busName: this.player?.serviceName ?? MPRIS_BUS_NAME,
      error: this.error,
    };
  }

  private readonly onPlayer = (snapshot: PlayerSnapshot): void => {
    this.snapshot = snapshot;
    this.apply();
  };

  private readonly onQueue = (queue: QueueSnapshot): void => {
    this.queue = queue;
    this.applyQueue();
  };

  private apply(): void {
    const player = this.player;
    const snapshot = this.snapshot;
    if (!player || !snapshot) return;

    player.playbackStatus = toMprisPlaybackStatus(snapshot.state);
    player.canPlay = snapshot.track !== null;
    player.canPause = snapshot.track !== null && snapshot.state !== 'idle' && snapshot.state !== 'stopped';
    player.canSeek =
      snapshot.track !== null &&
      (snapshot.duration ?? snapshot.track.duration ?? 0) > 0;
    player.volume = clampVolume(snapshot.volume / 100);

    const key = trackKey(snapshot.track);
    if (key !== this.currentKey) {
      this.currentKey = key;
      this.applyMetadata();
    }
  }

  private applyQueue(): void {
    const player = this.player;
    if (!player) return;
    const queue = this.queue;
    const count = queue?.entries.length ?? 0;
    player.canGoNext = count > 0;
    player.canGoPrevious = count > 0;
    player.shuffle = queue?.mode === 'shuffle';
    // 循环-only 模型：列表循环与随机（无限轮换）都对外表现为 Playlist 循环
    player.loopStatus = !queue ? 'None' : queue.mode === 'repeat-one' ? 'Track' : 'Playlist';
  }

  private applyMetadata(): void {
    const player = this.player;
    const snapshot = this.snapshot;
    if (!player || !snapshot) return;

    const current = snapshot.track;
    if (!current) {
      player.metadata = {};
      return;
    }

    const track = this.library.getTrack(current.platform, current.id);
    const trackId = player.objectPath(
      `track/${createHash('sha1').update(`${current.platform}\0${current.id}`).digest('hex').slice(0, 16)}`,
    );
    const base = buildMprisMetadata({ snapshot, track, trackId });
    player.metadata = base;

    const cover = track?.cover ?? current.cover;
    if (!cover) return;
    const key = `${current.platform}:${current.id}`;
    void this.resolveCover(cover, current.platform, current.id)
      .then((artUrl) => {
        if (!artUrl || this.player !== player || this.currentKey !== key) return;
        player.metadata = { ...base, 'mpris:artUrl': artUrl };
      })
      .catch((err) => logger.debug({ err, cover }, 'MPRIS 封面缓存失败'));
  }

  private async resolveCover(cover: string, platform: string, id: string): Promise<string | null> {
    if (cover.startsWith('file://')) return cover;
    // 本地曲目的 cover 是 `/api/local/covers/<id>` 相对地址（Web 直接可用）；
    // MPRIS/GNOME 只接受 http(s)/file，这里按服务自身端口补成绝对 URL 再缓存。
    const absolute = cover.startsWith('/')
      ? `http://127.0.0.1:${getConfig().app.port}${cover}`
      : cover;
    if (!/^https?:\/\//i.test(absolute)) return null;
    cover = absolute;

    const target = coverCachePath(this.dataDir, platform, id);
    let cached: string | null = null;
    try {
      const stat = await fsp.stat(target);
      if (stat.isFile() && stat.size > 0) {
        cached = pathToFileURL(target).href;
        if (Date.now() - stat.mtimeMs < COVER_CACHE_TTL_MS) return cached;
      }
    } catch {
      // 未缓存
    }

    try {
      const response = await fetch(cover, {
        signal: AbortSignal.timeout(COVER_TIMEOUT_MS),
        redirect: 'follow',
      });
      if (!response.ok) throw new Error(`封面 HTTP ${response.status}`);
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length === 0) throw new Error('封面为空');
      if (buffer.length > COVER_MAX_BYTES) throw new Error(`封面过大: ${buffer.length}`);

      await fsp.mkdir(path.dirname(target), { recursive: true });
      const temp = `${target}.${process.pid}.tmp`;
      await fsp.writeFile(temp, buffer);
      await fsp.rename(temp, target);
      return pathToFileURL(target).href;
    } catch (err) {
      // 网络失败时继续用过期缓存，避免已有封面突然消失
      if (cached) return cached;
      throw err;
    }
  }

  private seekBy(offsetMicros: number): void {
    const current = this.snapshot?.position ?? 0;
    const target = Math.max(0, current + offsetMicros / 1_000_000);
    this.run('seek', () => this.playback.seek(target));
  }

  private seekTo(positionMicros: number): void {
    if (!Number.isFinite(positionMicros)) return;
    this.run('set-position', () => this.playback.seek(Math.max(0, positionMicros / 1_000_000)));
  }

  private setLoopStatus(status: LoopStatus): void {
    if (status === 'Track') this.playback.setMode('repeat-one');
    else if (status === 'Playlist') this.playback.setMode('repeat-all');
    // None：循环-only 模型没有“不循环”，忽略以免把用户切到意外模式
  }

  private setShuffle(shuffle: boolean): void {
    if (shuffle) {
      this.playback.setMode('shuffle');
    } else if (this.queue?.mode === 'shuffle') {
      this.playback.setMode('repeat-all');
    }
  }

  private run(label: string, action: () => void | Promise<void>): void {
    void Promise.resolve()
      .then(action)
      .catch((err) => logger.warn({ err, action: label }, 'MPRIS 控制失败'));
  }

  private defaultOpenApp(): void {
    const child = execFile('ayaka-music', ['open'], { timeout: 20_000 }, (err) => {
      if (err) logger.warn({ err }, 'MPRIS Raise 打开界面失败（可检查 ayaka-music 是否在 PATH）');
    });
    child.unref();
  }
}

/** 供 API 健康检查使用的轻量状态。 */
export type MprisStatus = ReturnType<MprisBridge['status']>;
