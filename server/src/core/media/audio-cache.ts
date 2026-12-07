/**
 * 音频文件缓存：歌词对齐与音频曲风画像共用。
 *
 * 优先已下载产物；否则直链下载到 dataDir/cache/audio/<namespace>/<platform>-<id>/（24h 复用）；
 * 直链失败回退 yt-dlp 解析源页面（B 站 dash 直链被 CDN 掐流时可靠）。
 * 返回的 path 可直接交给 ffmpeg / faster-whisper / Essentia。
 *
 * 并发保护：同一 (platform, id, namespace) 的 align/analyze 共享一个下载任务，
 * 避免两个进程同时写同一个临时文件；最后一个等待者取消时才中止共享任务。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import { getConfig } from '../../config/index.js';
import { errMessage, statusError } from '../errors.js';
import { getLogger } from '../logging.js';

const logger = getLogger('audio-cache');

/** 单条缓存音频上限：防止异常响应把磁盘写满。 */
const MAX_AUDIO_BYTES = 512 * 1024 * 1024;

export interface AudioFile {
  path: string;
  source: 'local' | 'cache' | 'stream' | 'yt-dlp';
  temp: boolean;
}

export interface AudioCacheOptions {
  /** 缓存有效期，默认 24h */
  ttlMs?: number;
  /** 去掉文件名前缀，便于多个消费者共享同一目录 */
  namespace?: string;
  /** 深度相似模式的单候选预算：中止后不再重试/回退 yt-dlp */
  signal?: AbortSignal;
  /** 缓存根目录覆盖（测试/自定义数据目录用）；默认 dataDir/cache/audio。 */
  cacheRoot?: string;
}

type ManagerLike = Partial<Pick<PluginManager, 'getMediaSource' | 'resolveSourceUrl'>>;

const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;

function findCachedAudio(dir: string): string | null {
  try {
    const files = fs
      .readdirSync(dir)
      .filter((name) => !name.endsWith('.part') && name !== '.gitkeep')
      .map((name) => path.join(dir, name))
      .filter((file) => fs.statSync(file).isFile() && fs.statSync(file).size > 0);
    if (files.length === 0) return null;
    files.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    return files[0] ?? null;
  } catch {
    return null;
  }
}

/** yt-dlp 源页面参数：`--` 之后才允许出现位置参数，且拒绝看起来像 option 的值。 */
export function buildAudioYtDlpArgs(sourcePage: string, dir: string): string[] {
  if (!sourcePage.trim() || sourcePage.startsWith('-')) {
    throw new Error('非法的音频源页面地址');
  }
  return [
    '-f',
    'ba',
    '--no-playlist',
    '--force-overwrites',
    '-o',
    path.join(dir, 'ytdlp.%(ext)s'),
    '--',
    sourcePage,
  ];
}

async function fetchViaYtDlp(sourcePage: string, dir: string, signal?: AbortSignal): Promise<void> {
  const args = buildAudioYtDlpArgs(sourcePage, dir);
  return new Promise((resolve, reject) => {
    const proc = spawn(getConfig().tools.ytDlp, args, {
      stdio: ['ignore', 'ignore', 'pipe'],
      ...(signal ? { signal } : {}),
    });
    const stderrTail: string[] = [];
    proc.stderr.on('data', (chunk: Buffer) => {
      stderrTail.push(chunk.toString());
      if (stderrTail.length > 20) stderrTail.shift();
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      const found = findCachedAudio(dir);
      if (code === 0 && found) return resolve();
      reject(new Error(`yt-dlp 失败（退出码 ${code}）: ${stderrTail.join(' | ').slice(-400)}`));
    });
  });
}

function cacheDirFor(item: MusicItem, options: AudioCacheOptions): string {
  const safe = `${item.platform}-${item.id}`.replace(/[^A-Za-z0-9_-]/g, '_');
  const root = options.cacheRoot ?? path.join(getConfig().app.dataDir, 'cache', 'audio');
  return path.join(root, options.namespace ?? 'shared', safe);
}

/** 流式下载到 .part，限制体积并原子 rename；失败时清掉半成品。 */
async function downloadToFile(
  url: string,
  headers: Record<string, string> | undefined,
  target: string,
  signal: AbortSignal,
): Promise<number> {
  const res = await fetch(url, {
    ...(headers ? { headers } : {}),
    signal,
  });
  if (!res.ok) throw statusError(502, `音频下载失败: HTTP ${res.status}`);
  if (!res.body) throw statusError(502, '音频下载失败: 响应为空');
  const declared = Number(res.headers.get('content-length') ?? 0);
  if (declared > MAX_AUDIO_BYTES) throw statusError(502, '音频文件超过缓存上限');

  const tmp = `${target}.part`;
  fs.rmSync(tmp, { force: true });
  let received = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      received += chunk.length;
      if (received > MAX_AUDIO_BYTES) {
        callback(new Error('音频文件超过缓存上限'));
        return;
      }
      callback(null, chunk);
    },
  });
  try {
    await pipeline(
      Readable.from(res.body as unknown as AsyncIterable<Uint8Array>),
      limiter,
      fs.createWriteStream(tmp),
      { signal },
    );
    fs.renameSync(tmp, target);
    return received;
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    throw err;
  }
}

async function loadAudioFile(
  item: MusicItem,
  library: Library,
  manager: ManagerLike,
  options: AudioCacheOptions,
  signal: AbortSignal,
): Promise<AudioFile> {
  const local = library.findLocalPath(item.platform, item.id);
  if (local && fs.existsSync(local)) return { path: local, source: 'local', temp: false };
  if (!manager.getMediaSource) {
    throw statusError(502, '当前环境不支持解析音频流（可先下载该曲目再试）');
  }
  const ttl = options.ttlMs ?? DEFAULT_TTL_MS;
  const dir = cacheDirFor(item, options);
  fs.mkdirSync(dir, { recursive: true });
  const cached = findCachedAudio(dir);
  if (cached) {
    const age = Date.now() - fs.statSync(cached).mtimeMs;
    if (age < ttl) return { path: cached, source: 'cache', temp: false };
    fs.rmSync(cached, { force: true });
  }

  let lastErr: unknown = null;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (signal.aborted) throw new Error('音频获取已取消');
    try {
      const source = await manager.getMediaSource(item).catch(() => null);
      if (!source) throw statusError(502, '解析音频流失败');
      const timeoutSignal = AbortSignal.timeout(90_000); // 掐流的 CDN 会挂起连接（实测 127s 才断）
      const target = path.join(dir, 'source.bin');
      const bytes = await downloadToFile(
        source.url,
        source.headers,
        target,
        AbortSignal.any([signal, timeoutSignal]),
      );
      logger.info({ key: `${item.platform}:${item.id}`, bytes }, '音频已缓存');
      return { path: target, source: 'stream', temp: false };
    } catch (err) {
      lastErr = err;
      if (signal.aborted) throw err;
      await new Promise((resolve) => setTimeout(resolve, 1500));
    }
  }
  try {
    if (signal.aborted) throw new Error('音频获取已取消');
    const sourcePage = await manager.resolveSourceUrl?.(item).catch(() => null);
    if (sourcePage) {
      await fetchViaYtDlp(sourcePage, dir, signal);
      const downloaded = findCachedAudio(dir);
      if (downloaded) return { path: downloaded, source: 'yt-dlp', temp: false };
    }
  } catch (err) {
    lastErr = err;
  }
  throw statusError(502, `音频下载失败: ${errMessage(lastErr)}（可先下载该曲目再试）`);
}

interface AudioFlight {
  promise: Promise<AudioFile>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}

const flights = new Map<string, AudioFlight>();

function waitForFlight(flight: AudioFlight, signal?: AbortSignal): Promise<AudioFile> {
  if (!signal) return flight.promise;
  const reason = (): Error =>
    signal.reason instanceof Error ? signal.reason : new Error('音频获取已取消');
  if (signal.aborted) return Promise.reject(reason());
  return new Promise((resolve, reject) => {
    const cleanup = (): void => signal.removeEventListener('abort', onAbort);
    const onAbort = (): void => {
      cleanup();
      reject(reason());
    };
    signal.addEventListener('abort', onAbort, { once: true });
    flight.promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (err: unknown) => {
        cleanup();
        reject(err);
      },
    );
  });
}

/**
 * 确保有一条本地可读音频。已下载文件优先；缓存命中不重复下载。
 * 同一 (platform, id, namespace) 的并发请求共享同一个下载任务。
 * 失败抛 502，调用方决定回退/降级。
 */
export function ensureAudioFile(
  item: MusicItem,
  library: Library,
  manager: ManagerLike,
  options: AudioCacheOptions = {},
): Promise<AudioFile> {
  if (options.signal?.aborted) return Promise.reject(new Error('音频获取已取消'));
  const key = `${options.cacheRoot ?? ''}:${options.namespace ?? 'shared'}:${item.platform}:${item.id}`;
  let flight = flights.get(key);
  if (flight?.controller.signal.aborted) {
    // 上一个共享任务已无人等待/被取消：新调用者必须重新开始，不能挂到必失败的任务上。
    flights.delete(key);
    flight = undefined;
  }
  if (!flight) {
    const controller = new AbortController();
    const entry: AudioFlight = {
      promise: Promise.resolve({ path: '', source: 'cache', temp: false }),
      controller,
      waiters: 0,
      settled: false,
    };
    entry.promise = loadAudioFile(item, library, manager, options, controller.signal).finally(() => {
      entry.settled = true;
      if (flights.get(key) === entry) flights.delete(key);
    });
    // 等待者可能已全部取消；不要留下 unhandled rejection。
    entry.promise.catch(() => undefined);
    flights.set(key, entry);
    flight = entry;
  }

  flight.waiters += 1;
  const active = flight;
  return waitForFlight(active, options.signal).finally(() => {
    active.waiters -= 1;
    if (active.waiters <= 0 && !active.settled) {
      active.controller.abort(new Error('没有等待者'));
    }
  });
}
