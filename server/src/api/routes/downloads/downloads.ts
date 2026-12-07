import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import fs from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { musicItemSchema, qualitySchema } from '@ayaka-music-pipe/plugin-sdk';
import type { Downloader } from '../../../core/downloader/index.js';
import { statusError } from '../../../core/errors.js';
import { isPathInside } from '../../../core/fs/paths.js';

const enqueueBodySchema = z.object({
  item: musicItemSchema,
  quality: qualitySchema.optional(),
  /** 文件已存在时由前端二次确认后传 true，删除旧产物并重新下载。 */
  force: z.boolean().optional(),
});

const batchBodySchema = z.object({
  items: z.array(musicItemSchema).min(1).max(500),
  quality: qualitySchema.optional(),
  force: z.boolean().optional(),
});

export function registerDownloadRoutes(app: FastifyInstance, downloader: Downloader): void {
  app.get('/api/downloads', async () => ({
    tasks: downloader.list().map((task) => ({
      ...task,
      track: downloader.library.getTrack(task.platform, task.track_id),
      fileExists: task.path ? fs.existsSync(task.path) : false,
    })),
  }));

  app.post('/api/downloads', async (req) => {
    const { item, quality, force } = enqueueBodySchema.parse(req.body);
    const result = downloader.enqueue(item, quality, { force: force === true });
    return { ...result.task, reused: result.reused };
  });

  app.post('/api/downloads/batch', async (req) => {
    const { items, quality, force } = batchBodySchema.parse(req.body);
    return downloader.enqueueMany(items, quality, { force: force === true });
  });

  app.post('/api/downloads/:id/retry', async (req) => {
    const { id } = req.params as { id: string };
    const task = downloader.list().find((t) => t.id === id);
    if (!task) throw statusError(404, `下载任务不存在: ${id}`);
    downloader.retry(id);
    return downloader.list().find((t) => t.id === id);
  });

  // 打开下载产物所在目录（仅允许下载根目录内的路径）
  app.post('/api/downloads/:id/reveal', async (req) => {
    const { id } = req.params as { id: string };
    const task = downloader.list().find((t) => t.id === id);
    if (!task?.path) throw statusError(404, `下载任务不存在或无产物: ${id}`);
    const root = downloader.options().dir;
    const target = path.resolve(task.path);
    if (!isPathInside(target, root)) {
      throw statusError(400, '产物路径不在下载目录内，拒绝打开');
    }
    const child = spawn('xdg-open', [path.dirname(target)], { detached: true, stdio: 'ignore' });
    child.on('error', () => undefined);
    child.unref();
    return { ok: true };
  });

  // 删除已完成下载的磁盘文件 + 歌词副产物 + 下载行；曲目索引保留，历史/歌单不丢
  app.delete('/api/downloads/:id/file', async (req) => {
    const { id } = req.params as { id: string };
    const task = downloader.list().find((entry) => entry.id === id);
    if (!task || task.status !== 'done' || !task.path) {
      throw statusError(404, `已完成下载任务不存在: ${id}`);
    }
    const root = downloader.options().dir;
    const target = path.resolve(task.path);
    if (target === path.resolve(root) || !isPathInside(target, root)) {
      throw statusError(400, '产物路径不在下载目录内，拒绝删除');
    }
    fs.rmSync(target, { force: true });
    const base = target.replace(/\.[^./\\]+$/, '');
    fs.rmSync(`${base}.lrc`, { force: true });
    fs.rmSync(`${base}.translation.lrc`, { force: true });
    // 同一曲目可能有多条 done 行；按产物路径把重复行一起清掉，避免刷新后又出现。
    downloader.library.deleteDownloadsForPath(task.platform, task.track_id, task.path);
    return { ok: true };
  });

  app.delete('/api/downloads/:id', async (req) => {
    const { id } = req.params as { id: string };
    if (!downloader.cancel(id)) throw statusError(404, `下载任务不存在或已完成: ${id}`);
    return { ok: true };
  });
}
