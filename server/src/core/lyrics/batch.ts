/**
 * 批量歌词匹配：本地导入与已下载曲目共用。
 * 首版只负责“取歌词 + 写同名 .lrc”，不自动翻译/不自动 Whisper 对齐；
 * job 保存在进程内，刷新页面可继续查看进度，服务重启后需重新触发（已写入的歌词/侧车文件不会丢）。
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import type { Library } from '../library/index.js';
import { emitEvent } from '../events.js';
import { errMessage } from '../errors.js';
import { getLogger } from '../logging.js';
import type { LyricService } from './service.js';

const logger = getLogger('lyrics-batch');

export type LyricsBatchScope = 'local' | 'downloads' | 'all';
export type LyricsBatchStatus = 'running' | 'done' | 'canceled' | 'failed';

export interface LyricsBatchItem {
  key: string;
  platform: string;
  id: string;
  title: string;
  artist: string;
  path: string | null;
  status: 'pending' | 'running' | 'matched' | 'skipped' | 'failed';
  source?: string;
  error?: string;
}

export interface LyricsBatchJob {
  id: string;
  scope: LyricsBatchScope;
  status: LyricsBatchStatus;
  total: number;
  done: number;
  matched: number;
  skipped: number;
  failed: number;
  current?: string;
  error?: string;
  startedAt: number;
  finishedAt: number | null;
  items: LyricsBatchItem[];
}

export interface StartLyricsBatchInput {
  scope?: LyricsBatchScope;
  ids?: string[];
  onlyMissing?: boolean;
  refresh?: boolean;
  writeSidecar?: boolean;
}

interface BatchTarget {
  item: MusicItem;
  path: string | null;
}

function keyOf(item: MusicItem): string {
  return `${item.platform}:${item.id}`;
}

export class LyricsBatchService {
  private readonly jobs = new Map<string, LyricsBatchJob>();
  private active: LyricsBatchJob | null = null;
  private cancelRequested = false;

  constructor(
    private readonly library: Library,
    private readonly lyrics: LyricService,
  ) {}

  latest(): LyricsBatchJob | null {
    return this.active ?? [...this.jobs.values()].sort((a, b) => b.startedAt - a.startedAt)[0] ?? null;
  }

  get(id: string): LyricsBatchJob | null {
    return this.jobs.get(id) ?? null;
  }

  cancel(id: string): boolean {
    const job = this.jobs.get(id);
    if (!job || job.status !== 'running') return false;
    this.cancelRequested = true;
    return true;
  }

  start(input: StartLyricsBatchInput = {}): LyricsBatchJob {
    if (this.active?.status === 'running') return this.active;

    const scope = input.scope ?? 'all';
    const targets = this.collectTargets(scope, input.ids);
    const job: LyricsBatchJob = {
      id: randomUUID(),
      scope,
      status: 'running',
      total: targets.length,
      done: 0,
      matched: 0,
      skipped: 0,
      failed: 0,
      startedAt: Date.now(),
      finishedAt: null,
      items: targets.map((target) => ({
        key: keyOf(target.item),
        platform: target.item.platform,
        id: target.item.id,
        title: target.item.title,
        artist: target.item.artist,
        path: target.path,
        status: 'pending',
      })),
    };
    this.jobs.set(job.id, job);
    this.active = job;
    this.cancelRequested = false;
    this.prune();
    this.emit(job);
    void this.run(job, targets, {
      onlyMissing: input.onlyMissing ?? true,
      refresh: input.refresh ?? false,
      writeSidecar: input.writeSidecar ?? true,
    }).catch((err: unknown) => {
      job.status = 'failed';
      job.error = errMessage(err);
      job.finishedAt = Date.now();
      this.emit(job);
      logger.warn({ jobId: job.id, err }, '批量歌词任务失败');
    });
    return job;
  }

  private prune(): void {
    const finished = [...this.jobs.values()]
      .filter((job) => job.status !== 'running')
      .sort((a, b) => b.startedAt - a.startedAt);
    for (const job of finished.slice(10)) this.jobs.delete(job.id);
  }

  private collectTargets(scope: LyricsBatchScope, ids?: string[]): BatchTarget[] {
    const wanted = ids && ids.length > 0 ? new Set(ids) : null;
    const out = new Map<string, BatchTarget>();

    if (scope === 'local' || scope === 'all') {
      const local = this.library.listLocalTracks({ includeMissing: false, limit: 5000 });
      for (const view of local.items) {
        const key = keyOf(view.item);
        if (wanted && !wanted.has(key)) continue;
        out.set(key, { item: view.item, path: view.path });
      }
    }

    if (scope === 'downloads' || scope === 'all') {
      for (const row of this.library.listDownloads(500)) {
        if (row.status !== 'done' || !row.path) continue;
        const item = this.library.getTrack(row.platform, row.track_id);
        if (!item) continue;
        const key = keyOf(item);
        if (wanted && !wanted.has(key)) continue;
        // 同一曲目可能有多条 done 行，优先保留存在的文件
        const existing = out.get(key);
        if (!existing || !fs.existsSync(existing.path ?? '')) {
          out.set(key, { item, path: fs.existsSync(row.path) ? row.path : null });
        }
      }
    }
    return [...out.values()];
  }

  private async run(
    job: LyricsBatchJob,
    targets: BatchTarget[],
    options: { onlyMissing: boolean; refresh: boolean; writeSidecar: boolean },
  ): Promise<void> {
    // 批量任务默认不跑跨源搜词（大量请求会触发平台风控）；显式开启后强制串行。
    // LrcApi/LRCLIB 先探测一次，不可达的源直接跳过，避免每首都在 6-10s 超时上浪费时间。
    const crossSource = getConfig().local.lyricsBatchCrossSource;
    const skipSources = new Set<string>(crossSource ? [] : ['cross-source']);
    try {
      const statuses = await this.lyrics.sourceStatuses();
      for (const status of statuses) {
        if (status.enabled && !status.available) skipSources.add(status.id);
      }
    } catch (err) {
      logger.debug({ err: errMessage(err) }, '批量歌词源探测失败，按配置继续');
    }

    const concurrency = Math.max(
      1,
      Math.min(getConfig().local.lyricsBatchConcurrency, crossSource ? 1 : 99),
    );
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, async () => {
      for (;;) {
        if (this.cancelRequested) return;
        const index = cursor;
        cursor += 1;
        const target = targets[index];
        if (!target) return;
        const view = job.items[index]!;
        view.status = 'running';
        job.current = `${view.title} — ${view.artist}`;
        this.emit(job);
        try {
          if (!target.path || !fs.existsSync(target.path)) {
            view.status = 'failed';
            view.error = '文件不存在';
            job.failed += 1;
            continue;
          }
          const existing = this.library.getLyric(target.item.platform, target.item.id);
          const sidecarPath = target.path.replace(/\.[^./\\]+$/, '.lrc');
          const sidecarReady = !options.writeSidecar || fs.existsSync(sidecarPath);
          if (options.onlyMissing && !options.refresh && existing?.lrc && sidecarReady) {
            view.status = 'skipped';
            view.source = existing.source ?? undefined;
            job.skipped += 1;
            continue;
          }
          const data = await this.lyrics.getLyrics(target.item, {
            refresh: options.refresh,
            ...(skipSources.size > 0 ? { skipSources: [...skipSources] } : {}),
          });
          if (!data.lrc) {
            view.status = 'failed';
            view.error = '未匹配到歌词';
            job.failed += 1;
            continue;
          }
          if (options.writeSidecar) {
            await this.lyrics.writeSidecarLrc(target.item, target.path);
          }
          view.status = 'matched';
          view.source = data.source;
          job.matched += 1;
          emitEvent('lyrics', { platform: target.item.platform, id: target.item.id, data });
        } catch (err) {
          view.status = 'failed';
          view.error = errMessage(err);
          job.failed += 1;
          emitEvent('lyrics', {
            platform: view.platform,
            id: view.id,
            error: errMessage(err),
          });
        } finally {
          job.done += 1;
          this.emit(job);
        }
      }
    });
    await Promise.all(workers);
    job.status = this.cancelRequested ? 'canceled' : 'done';
    job.finishedAt = Date.now();
    job.current = undefined;
    this.emit(job);
    if (this.active === job) this.active = null;
    logger.info(
      {
        jobId: job.id,
        scope: job.scope,
        total: job.total,
        matched: job.matched,
        skipped: job.skipped,
        failed: job.failed,
        status: job.status,
      },
      '批量歌词任务完成',
    );
  }

  private emit(job: LyricsBatchJob): void {
    emitEvent('lyrics-batch', {
      jobId: job.id,
      scope: job.scope,
      status: job.status,
      total: job.total,
      done: job.done,
      matched: job.matched,
      skipped: job.skipped,
      failed: job.failed,
      ...(job.current ? { current: job.current } : {}),
      ...(job.error ? { error: job.error } : {}),
    });
  }
}
