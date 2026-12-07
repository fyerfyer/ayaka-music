import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { MusicItem, Quality } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import { errMessage } from '../errors.js';
import { emitEvent } from '../events.js';
import { getLogger } from '../logging.js';
import type { Library, DownloadRow } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import type { LyricService } from '../lyrics/service.js';
import type { TaskQueue, TaskQueueRegistry } from '../tasks/index.js';
import { assertPathInside, isPathInside } from '../fs/paths.js';
import { buildTargetPath, buildYtDlpArgs, parseYtDlpLine, sanitizeFormat, type DownloadOptions } from './runner.js';

const logger = getLogger('downloader');
const PROGRESS_THROTTLE_MS = 500;
const STDERR_TAIL_LINES = 10;
/** 封面只用于写 ID3，超过该体积视为异常/非图片内容。 */
const COVER_MAX_BYTES = 5 * 1024 * 1024;
const COVER_TIMEOUT_MS = 15_000;

interface DownloadJobData {
  taskId: string;
}

export type DownloadReuse = 'active' | 'done';

export interface DownloadEnqueueResult {
  task: DownloadRow;
  /** active=已有任务在跑；done=文件已存在直接复用；null=本次新任务。 */
  reused: DownloadReuse | null;
}

export interface DownloadBatchItemResult {
  platform: string;
  id: string;
  taskId?: string;
  reused?: DownloadReuse | null;
  error?: string;
}

export interface DownloadBatchResult {
  results: DownloadBatchItemResult[];
  added: number;
  reused: number;
  failed: number;
}

/**
 * 下载管理器：任务队列 + 并发控制（默认 2）。
 * 双策略：插件支持 getSourceUrl → yt-dlp 提取音频；
 * 否则回退 getMediaSource 直链 HTTP 下载。失败自动重试一次。
 * 任务状态落 downloads 表，进度/状态经事件总线广播。
 */
export class Downloader {
  private readonly running = new Map<string, ChildProcess>();
  /** 每个下载任务的取消控制器：直链 fetch/封面请求在 cancel 时立即中断。 */
  private readonly aborts = new Map<string, AbortController>();
  private readonly retried = new Set<string>();
  /** 用户已取消的任务：kill 导致的失败不得自动重试复活（实测取消后任务会重跑一遍） */
  private readonly canceled = new Set<string>();
  private readonly jobIds = new Map<string, string>();
  private queue: TaskQueue<DownloadJobData, void> | null = null;
  private disposed = false;

  constructor(
    readonly library: Library,
    private readonly manager: PluginManager,
    private readonly lyrics: LyricService,
    private readonly tasks: TaskQueueRegistry,
  ) {}

  /** 启动下载任务队列，并恢复上次进程遗留的 pending/downloading/postprocessing 行。 */
  async start(): Promise<void> {
    this.queue = await this.tasks.open<DownloadJobData, void>({
      name: 'ayaka-downloads',
      concurrency: this.concurrency(),
      // 队列 handler 的 signal 来自 cancel/关闭；直链下载必须把取消传导到 fetch。
      handler: (job, ctx) => this.run(job.taskId, ctx.signal),
    });
    logger.info({ mode: this.queue.mode, concurrency: this.concurrency() }, '下载队列已启动');
    this.recoverPending();
  }

  /** 读取 YAML downloads 段（设置页改完即时生效）。 */
  options(): DownloadOptions {
    const downloads = getConfig().downloads;
    return {
      dir: downloads.dir,
      template: downloads.template,
      format: sanitizeFormat(downloads.format),
      quality: downloads.quality,
    };
  }

  /**
   * 入队下载。默认幂等：同曲目已有活跃任务或已下载文件时直接复用，不产生重复行。
   * force=true 时删除已有产物/同名歌词后重新下载（覆盖确认由前端完成）。
   */
  enqueue(
    item: MusicItem,
    quality: Quality = 'standard',
    options: { force?: boolean } = {},
  ): DownloadEnqueueResult {
    this.library.upsertTrack(item);
    const target = buildTargetPath(item, this.options());
    const active = this.library.findDownloadByTrack(item.platform, item.id, [
      'pending',
      'downloading',
      'postprocessing',
    ]);
    if (active) return { task: active, reused: 'active' };
    const done = this.library.findDownloadByTrack(item.platform, item.id, ['done']);
    const donePath =
      done?.path && isPathInside(done.path, this.options().dir) ? done.path : null;
    const existingPath =
      donePath && fs.existsSync(donePath)
        ? donePath
        : fs.existsSync(target)
          ? target
          : null;

    if (!options.force && existingPath) {
      if (done) {
        if (done.path !== existingPath) {
          this.library.updateDownload(done.id, { status: 'done', path: existingPath, progress: 1 });
        }
        return { task: this.library.getDownload(done.id)!, reused: 'done' };
      }
      // 磁盘上已有目标文件但数据库没有记录：补一条 done 行，前端才能弹覆盖确认。
      const id = randomUUID();
      this.library.insertDownload({
        id,
        platform: item.platform,
        track_id: item.id,
        quality,
        status: 'done',
        path: existingPath,
        error: null,
        progress: 1,
      });
      return { task: this.library.getDownload(id)!, reused: 'done' };
    }

    if (options.force) {
      // 旧模板/旧格式的产物也要清掉，否则 run() 的“目标已存在”分支会直接返回。
      if (donePath) this.removeOutput(donePath);
      this.removeOutput(target);
    }

    const id = randomUUID();
    this.library.insertDownload({
      id,
      platform: item.platform,
      track_id: item.id,
      quality,
      status: 'pending',
      path: null,
      error: null,
      progress: 0,
    });
    this.schedule(id);
    this.emitOne(id);
    return { task: this.library.getDownload(id)!, reused: null };
  }

  /** 批量入队：逐条复用 enqueue，单条失败只记录错误，不中断整批。 */
  enqueueMany(
    items: MusicItem[],
    quality: Quality = 'standard',
    options: { force?: boolean } = {},
  ): DownloadBatchResult {
    const results: DownloadBatchItemResult[] = [];
    let added = 0;
    let reused = 0;
    let failed = 0;
    for (const item of items) {
      try {
        const result = this.enqueue(item, quality, options);
        results.push({
          platform: item.platform,
          id: item.id,
          taskId: result.task.id,
          reused: result.reused,
        });
        if (result.reused) reused += 1;
        else added += 1;
      } catch (err) {
        failed += 1;
        results.push({
          platform: item.platform,
          id: item.id,
          error: errMessage(err),
        });
      }
    }
    return { results, added, reused, failed };
  }

  /** 删除音频及同名歌词副产物；只处理下载目录内的路径（数据库里的历史路径也必须校验）。 */
  private removeOutput(filePath: string): void {
    const dir = this.options().dir;
    if (path.resolve(filePath) === path.resolve(dir) || !isPathInside(filePath, dir)) {
      logger.warn({ filePath }, '拒绝删除下载目录之外的产物');
      return;
    }
    fs.rmSync(filePath, { force: true });
    const base = filePath.replace(/\.[^./\\]+$/, '');
    fs.rmSync(`${base}.lrc`, { force: true });
    fs.rmSync(`${base}.translation.lrc`, { force: true });
  }

  list(): DownloadRow[] {
    return this.library.listDownloads();
  }

  retry(id: string): void {
    const task = this.library.getDownload(id);
    if (!task || task.status !== 'failed') return;
    this.retried.delete(id);
    this.canceled.delete(id);
    this.library.updateDownload(id, { status: 'pending', error: null, progress: 0 });
    this.schedule(id);
    this.emitOne(id);
  }

  cancel(id: string): boolean {
    const jobId = this.jobIds.get(id);
    if (jobId) {
      void this.queue?.cancel(jobId);
      this.jobIds.delete(id);
    }
    const abort = this.aborts.get(id);
    if (abort) {
      this.canceled.add(id);
      abort.abort(new Error('下载已取消'));
    }
    const proc = this.running.get(id);
    if (proc) {
      this.canceled.add(id);
      proc.kill('SIGTERM');
      return true;
    }
    if (abort) return true;
    const task = this.library.getDownload(id);
    if (task && (task.status === 'pending' || task.status === 'failed')) {
      this.canceled.add(id);
      this.library.updateDownload(id, { status: 'canceled' });
      this.emitOne(id);
      return true;
    }
    return false;
  }

  private concurrency(): number {
    return getConfig().downloads.concurrency;
  }

  private schedule(taskId: string): void {
    if (!this.queue) {
      this.fail(taskId, new Error('下载队列尚未启动'));
      return;
    }
    const attempt = this.retried.has(taskId) ? 2 : 1;
    const jobId = `${taskId}-${attempt}`;
    this.jobIds.set(taskId, jobId);
    logger.debug({ taskId, jobId }, '下载任务入队');
    void this.queue
      .add({ taskId }, { jobId, removeOnComplete: true, removeOnFail: true })
      .then((id) => logger.debug({ taskId, jobId: id }, '下载任务已入队'))
      .catch((err: unknown) => {
        logger.warn({ taskId, jobId, err: errMessage(err) }, '下载任务入队失败');
        this.fail(taskId, err);
      });
  }

  private recoverPending(): void {
    const seen = new Set<string>();
    for (const task of this.library.listDownloads()) {
      if (!['pending', 'downloading', 'postprocessing'].includes(task.status)) continue;
      const key = `${task.platform}:${task.track_id}`;
      if (seen.has(key)) {
        // 历史重复任务只保留最新一条，避免重启后同一曲目并发写同一个目标文件。
        this.library.updateDownload(task.id, { status: 'canceled', error: '重复下载任务已取消' });
        this.emitOne(task.id);
        continue;
      }
      seen.add(key);
      if (task.status !== 'pending') {
        this.library.updateDownload(task.id, { status: 'pending', progress: 0 });
      }
      this.retried.delete(task.id);
      this.canceled.delete(task.id);
      this.schedule(task.id);
    }
  }

  /** 任务入口：为本次执行注册取消控制器，并把队列 handler 的 signal 转发进来。 */
  private async run(taskId: string, queueSignal?: AbortSignal): Promise<void> {
    if (this.disposed) return;
    const controller = new AbortController();
    const forward = (): void => controller.abort(queueSignal?.reason);
    if (queueSignal?.aborted) controller.abort(queueSignal.reason);
    else queueSignal?.addEventListener('abort', forward, { once: true });
    this.aborts.set(taskId, controller);
    try {
      await this.runTask(taskId, controller.signal);
    } finally {
      queueSignal?.removeEventListener('abort', forward);
      if (this.aborts.get(taskId) === controller) this.aborts.delete(taskId);
    }
  }

  private async runTask(taskId: string, signal: AbortSignal): Promise<void> {
    const task = this.library.getDownload(taskId);
    logger.debug({ taskId, status: task?.status }, '下载任务开始');
    if (!task || task.status !== 'pending') return;
    const item = this.library.getTrack(task.platform, task.track_id);
    if (!item) {
      this.fail(taskId, new Error('曲目索引缺失'));
      return;
    }
    const opts = this.options();
    const target = buildTargetPath(item, opts);
    if (fs.existsSync(target)) {
      this.library.updateDownload(taskId, { status: 'done', path: target, progress: 1 });
      this.jobIds.delete(taskId);
      this.emitOne(taskId);
      return;
    }

    const workDir = path.join(getConfig().app.dataDir, 'dl-tmp', taskId);
    fs.rmSync(workDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });

    try {
      let sourceUrl: string | null = null;
      try {
        sourceUrl = await this.manager.resolveSourceUrl(item);
      } catch {
        sourceUrl = null; // 无 getSourceUrl 能力的插件走直链
      }
      if (signal.aborted) throw new Error('下载已取消');

      let audioPath: string;
      if (sourceUrl) {
        this.setStatus(taskId, 'downloading');
        audioPath = await this.runYtDlp(taskId, sourceUrl, workDir, opts, signal);
      } else {
        this.setStatus(taskId, 'downloading');
        audioPath = await this.runDirect(taskId, item, workDir, opts, signal);
      }

      if (signal.aborted) throw new Error('下载已取消');
      this.setStatus(taskId, 'postprocessing');
      const finalPath = await this.postprocess(taskId, audioPath, target, item, workDir, signal);
      if (signal.aborted) throw new Error('下载已取消');
      fs.rmSync(workDir, { recursive: true, force: true });
      this.library.updateDownload(taskId, { status: 'done', path: finalPath, progress: 1 });
      this.jobIds.delete(taskId);
      this.emitOne(taskId);
      // 同名 .lrc 副产物：失败容忍，不阻断任务
      void this.lyrics
        .writeSidecarLrc(item, finalPath)
        .then((written) => {
          if (written.length > 0) this.emitOne(taskId);
        })
        .catch(() => undefined);
    } catch (err) {
      logger.debug({ taskId, err: errMessage(err) }, '下载任务失败');
      fs.rmSync(workDir, { recursive: true, force: true });
      if (this.canceled.has(taskId)) {
        this.library.updateDownload(taskId, { status: 'canceled', error: null });
        this.jobIds.delete(taskId);
        this.emitOne(taskId);
        return;
      }
      logger.debug({ taskId, retried: this.retried.has(taskId), canceled: this.canceled.has(taskId) }, '下载失败分支');
      if (!this.retried.has(taskId)) {
        this.retried.add(taskId);
        this.library.updateDownload(taskId, { status: 'pending', error: '首次失败，自动重试一次', progress: 0 });
        this.emitOne(taskId);
        this.schedule(taskId);
        return;
      }
      logger.debug({ taskId }, '下载最终失败');
      this.fail(taskId, err);
    }
  }

  /** yt-dlp 策略：解析源页面 URL，提取音频转目标格式到 workDir。 */
  private runYtDlp(
    taskId: string,
    sourceUrl: string,
    workDir: string,
    opts: DownloadOptions,
    signal: AbortSignal,
  ): Promise<string> {
    const targetNoExt = path.join(workDir, 'audio');
    const args = buildYtDlpArgs(sourceUrl, targetNoExt, opts);
    return new Promise((resolve, reject) => {
      const proc = spawn(getConfig().tools.ytDlp, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        signal,
      });
      this.running.set(taskId, proc);
      let stderrTail: string[] = [];
      let lastEmit = 0;

      proc.stdout!.on('data', (chunk: Buffer) => {
        for (const line of chunk.toString().split('\n')) {
          const progress = parseYtDlpLine(line);
          if (!progress) continue;
          const now = Date.now();
          if (progress.status === 'downloading' && now - lastEmit > PROGRESS_THROTTLE_MS) {
            lastEmit = now;
            this.library.updateDownload(taskId, { progress: progress.percent ?? 0 });
            this.emitOne(taskId);
          }
        }
      });
      proc.stderr!.on('data', (chunk: Buffer) => {
        stderrTail = [...stderrTail, ...chunk.toString().split('\n')].slice(-STDERR_TAIL_LINES);
      });
      proc.on('error', (err) => {
        this.running.delete(taskId);
        reject(err);
      });
      proc.on('close', (code) => {
        this.running.delete(taskId);
        if (code !== 0) {
          reject(new Error(`yt-dlp 退出码 ${code}: ${stderrTail.join(' | ')}`));
          return;
        }
        const produced = [opts.format, 'm4a', 'webm', 'mp4', 'opus', 'ogg', 'mkv']
          .map((ext) => `${targetNoExt}.${ext}`)
          .find((p) => fs.existsSync(p));
        if (!produced) {
          reject(new Error(`yt-dlp 未产出音频文件: ${stderrTail.join(' | ')}`));
          return;
        }
        resolve(produced);
      });
    });
  }

  /** 直链策略：经插件解析流地址，fetch 流式写盘（断点续传留待后续）。掐流 CDN 会挂起连接，加整体超时 + 任务取消信号。 */
  private async runDirect(
    taskId: string,
    item: MusicItem,
    workDir: string,
    opts: DownloadOptions,
    signal: AbortSignal,
  ): Promise<string> {
    const media = await this.manager.getMediaSource(item);
    const res = await fetch(media.url, {
      headers: media.headers,
      signal: AbortSignal.any([signal, AbortSignal.timeout(300_000)]),
    });
    if (!res.ok || !res.body) throw new Error(`直链下载失败: HTTP ${res.status}`);
    const out = path.join(workDir, `audio.${opts.format}`);
    const total = Number(res.headers.get('content-length') ?? 0);
    let received = 0;
    let lastEmit = 0;
    const library = this.library;
    const emitOne = (): void => this.emitOne(taskId);
    await pipeline(
      res.body as unknown as AsyncIterable<Buffer>,
      async function* (source: AsyncIterable<Buffer>) {
        for await (const chunk of source) {
          received += chunk.length;
          const now = Date.now();
          if (total > 0 && now - lastEmit > PROGRESS_THROTTLE_MS) {
            lastEmit = now;
            library.updateDownload(taskId, { progress: received / total });
            emitOne();
          }
          yield chunk;
        }
      },
      fs.createWriteStream(out),
    );
    return out;
  }

  /** 后处理：ffmpeg 写 ID3/Vorbis 元数据 + 封面，移入最终路径。 */
  private async postprocess(
    taskId: string,
    audioPath: string,
    target: string,
    item: MusicItem,
    workDir: string,
    signal: AbortSignal,
  ): Promise<string> {
    // target 由 buildTargetPath 校验过；这里再守一道，防配置/历史数据在运行中被改成越界路径。
    assertPathInside(target, this.options().dir, '下载目标超出下载目录');
    const coverPath = await this.fetchCover(item, workDir, signal).catch(() => null);
    if (signal.aborted) throw new Error('下载已取消');
    // 中间产物放 workDir（与源音频同目录），最终目录在 ffmpeg 运行前创建
    const out = path.join(path.dirname(audioPath), `tagged.${path.extname(target)}`);
    const args = ['-y', '-i', audioPath];
    if (coverPath) args.push('-i', coverPath, '-map', '0:a', '-map', '1:v');
    args.push('-c', 'copy', '-id3v2_version', '3', '-metadata', `title=${item.title}`, '-metadata', `artist=${item.artist}`);
    if (item.album) args.push('-metadata', `album=${item.album}`);
    if (coverPath) {
      args.push('-metadata:s:v', 'title=Album cover', '-metadata:s:v', 'comment=Cover (front)');
    }
    args.push(out);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    await this.spawnLogged(getConfig().tools.ffmpeg, args, taskId, signal);
    if (!fs.existsSync(out)) throw new Error('ffmpeg 未产出文件');
    fs.rmSync(target, { force: true });
    fs.renameSync(out, target);
    if (coverPath) fs.rmSync(coverPath, { force: true });
    return target;
  }

  /** 封面只用于写标签：限制超时/体积/内容类型，避免把任意 URL 的响应整个读进内存。 */
  private async fetchCover(item: MusicItem, workDir: string, signal: AbortSignal): Promise<string | null> {
    if (!item.cover) return null;
    const res = await fetch(item.cover, {
      signal: AbortSignal.any([signal, AbortSignal.timeout(COVER_TIMEOUT_MS)]),
    });
    if (!res.ok) return null;
    const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
    if (contentType && !contentType.startsWith('image/')) {
      logger.debug({ cover: item.cover, contentType }, '封面响应不是图片，跳过');
      return null;
    }
    const declared = Number(res.headers.get('content-length') ?? 0);
    if (declared > COVER_MAX_BYTES) {
      logger.debug({ cover: item.cover, declared }, '封面超过体积上限，跳过');
      return null;
    }
    if (!res.body) return null;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
      total += chunk.length;
      if (total > COVER_MAX_BYTES) throw new Error('封面超过体积上限');
      chunks.push(Buffer.from(chunk));
    }
    const rawExt = path.extname(new URL(item.cover).pathname).toLowerCase();
    const ext = ['.jpg', '.jpeg', '.png', '.webp', '.gif'].includes(rawExt) ? rawExt : '.jpg';
    const coverPath = path.join(workDir, `cover${ext}`);
    fs.writeFileSync(coverPath, Buffer.concat(chunks));
    return coverPath;
  }

  private spawnLogged(cmd: string, args: string[], taskId: string, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
      const proc = spawn(cmd, args, {
        stdio: ['ignore', 'ignore', 'pipe'],
        ...(signal ? { signal } : {}),
      });
      this.running.set(taskId, proc);
      let stderrTail: string[] = [];
      proc.stderr!.on('data', (chunk: Buffer) => {
        stderrTail = [...stderrTail, ...chunk.toString().split('\n')].slice(-STDERR_TAIL_LINES);
      });
      proc.on('error', (err) => {
        this.running.delete(taskId);
        reject(err);
      });
      proc.on('close', (code) => {
        this.running.delete(taskId);
        if (code === 0) resolve();
        else reject(new Error(`${cmd} 退出码 ${code}: ${stderrTail.join(' | ')}`));
      });
    });
  }

  private setStatus(taskId: string, status: DownloadRow['status']): void {
    this.library.updateDownload(taskId, { status });
    this.emitOne(taskId);
  }

  private fail(taskId: string, err: unknown): void {
    this.jobIds.delete(taskId);
    this.library.updateDownload(taskId, {
      status: 'failed',
      error: err instanceof Error ? err.message : String(err),
    });
    this.emitOne(taskId);
  }

  private emitOne(id: string): void {
    const task = this.library.getDownload(id);
    if (task) emitEvent('download', task);
  }

  dispose(): void {
    this.disposed = true;
    for (const proc of this.running.values()) proc.kill('SIGTERM');
    for (const controller of this.aborts.values()) controller.abort(new Error('下载器已关闭'));
    this.aborts.clear();
    this.running.clear();
    this.jobIds.clear();
  }
}
