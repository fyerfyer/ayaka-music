/**
 * 本地音乐库：原地索引配置目录（不复制/移动），维护 local_files 与平台 local 的 tracks。
 * 扫描是手动触发的；下载目录命中 downloads.path 的文件会跳过，避免同一首歌两条记录。
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import type { Library, LocalTrackView } from '../library/index.js';
import { getLogger } from '../logging.js';
import { emitEvent } from '../events.js';
import { statusError } from '../errors.js';
import { MATCHER_VERSION } from '../lyrics/match/index.js';
import { isSyncedLrc } from '../lyrics/lrc.js';
import { readLocalMetadata, type LocalCover } from './metadata.js';
import { AUDIO_EXTENSIONS, isPathInside, walkAudioFiles } from './scanner.js';

const logger = getLogger('local-library');

export interface LocalScanState {
  scanId: string;
  status: 'walking' | 'parsing' | 'done' | 'error' | 'canceled';
  total: number;
  processed: number;
  added: number;
  updated: number;
  skipped: number;
  missing: number;
  errors: string[];
  startedAt: number;
  finishedAt: number | null;
}

function newScanId(): string {
  return `scan-${Date.now().toString(36)}`;
}

function coverExtension(mime: string): string {
  if (mime.includes('png')) return 'png';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('gif')) return 'gif';
  return 'jpg';
}

function hashPath(filePath: string): string {
  return createHash('sha1').update(filePath).digest('hex');
}

function readSidecar(base: string, suffix: string): string | null {
  try {
    const value = fs.readFileSync(`${base}${suffix}`, 'utf8').replace(/^\uFEFF/, '').trim();
    return value || null;
  } catch {
    return null;
  }
}

function localPathRoots(): string[] {
  return getConfig().local.dirs;
}

export class LocalLibraryService {
  private scanState: LocalScanState | null = null;
  private cancelRequested = false;

  constructor(
    private readonly library: Library,
    private readonly dataDir: string = getConfig().app.dataDir,
  ) {}

  status(): LocalScanState | null {
    return this.scanState;
  }

  roots(): Array<{ path: string; exists: boolean }> {
    return localPathRoots().map((root) => ({ path: root, exists: fs.existsSync(root) }));
  }

  list(options: Parameters<Library['listLocalTracks']>[0] = {}): {
    items: LocalTrackView[];
    total: number;
  } {
    return this.library.listLocalTracks(options);
  }

  getFile(id: string): ReturnType<Library['getLocalFile']> {
    return this.library.getLocalFile(id);
  }

  stats(): ReturnType<Library['localStats']> {
    return this.library.localStats();
  }

  cancel(): boolean {
    if (!this.scanState || !['walking', 'parsing'].includes(this.scanState.status)) return false;
    this.cancelRequested = true;
    return true;
  }

  coverPath(id: string): string | null {
    const file = this.library.getLocalFile(id);
    if (!file?.cover_path) return null;
    return fs.existsSync(file.cover_path) ? file.cover_path : null;
  }

  /** 手动扫描全部配置目录；同一时间只允许一个扫描。 */
  async scan(): Promise<{ scanId: string }> {
    if (this.scanState && ['walking', 'parsing'].includes(this.scanState.status)) {
      return { scanId: this.scanState.scanId };
    }
    const roots = localPathRoots();
    if (roots.length === 0) throw statusError(400, '还没有配置本地音乐目录，请先在设置页添加');

    const state: LocalScanState = {
      scanId: newScanId(),
      status: 'walking',
      total: 0,
      processed: 0,
      added: 0,
      updated: 0,
      skipped: 0,
      missing: 0,
      errors: [],
      startedAt: Date.now(),
      finishedAt: null,
    };
    this.scanState = state;
    this.cancelRequested = false;
    this.emit();

    void this.runScan(state, roots).catch((err: unknown) => {
      state.status = 'error';
      state.errors.push(err instanceof Error ? err.message : String(err));
      state.finishedAt = Date.now();
      this.emit();
      logger.warn({ err }, '本地音乐扫描失败');
    });
    return { scanId: state.scanId };
  }

  async remove(id: string, options: { deleteFile?: boolean } = {}): Promise<{ deleted: boolean }> {
    const file = this.library.getLocalFile(id);
    if (!file) throw statusError(404, '本地曲目不存在');
    const roots = localPathRoots();
    const root = roots.find((entry) => isPathInside(file.path, entry));
    const downloadsDir = getConfig().downloads.dir;
    if (!root && !isPathInside(file.path, downloadsDir)) {
      throw statusError(400, '文件不在已配置的本地目录内，拒绝操作');
    }

    let deleted = false;
    if (options.deleteFile) {
      await fsp.rm(file.path, { force: true });
      const base = file.path.replace(/\.[^./\\]+$/, '');
      await Promise.all([
        fsp.rm(`${base}.lrc`, { force: true }),
        fsp.rm(`${base}.translation.lrc`, { force: true }),
      ]);
      deleted = true;
    }

    this.library.deleteLocalFileRow(id);
    const item = this.library.getTrack('local', file.track_id);
    if (item) {
      this.library.replaceTrackMetadata({
        ...item,
        playable: false,
        extra: { ...(item.extra ?? {}), localMissing: true },
      });
    }
    this.emit();
    return { deleted };
  }

  private async runScan(state: LocalScanState, roots: string[]): Promise<void> {
    const { files, errors } = await walkAudioFiles(roots);
    state.errors.push(...errors);
    state.total = files.length;
    state.status = 'parsing';
    this.emit();

    const seenIds: string[] = [];
    const concurrency = 4;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(concurrency, Math.max(1, files.length)) }, async () => {
      while (!this.cancelRequested) {
        const index = cursor;
        cursor += 1;
        const filePath = files[index];
        if (!filePath) return;
        try {
          const result = await this.indexFile(filePath, seenIds);
          if (result === 'skipped') state.skipped += 1;
          else if (result === 'added') state.added += 1;
          else state.updated += 1;
        } catch (err) {
          state.errors.push(`${filePath}: ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          state.processed += 1;
          if (state.processed % 25 === 0 || state.processed === state.total) this.emit();
        }
      }
    });
    await Promise.all(workers);

    if (this.cancelRequested) {
      state.status = 'canceled';
    } else {
      state.missing = this.library.markLocalFilesMissingExcept(seenIds);
      state.status = 'done';
    }
    state.finishedAt = Date.now();
    this.emit();
    logger.info(
      {
        scanId: state.scanId,
        total: state.total,
        added: state.added,
        updated: state.updated,
        skipped: state.skipped,
        missing: state.missing,
      },
      '本地音乐扫描完成',
    );
  }

  private async indexFile(
    filePath: string,
    seenIds: string[],
  ): Promise<'added' | 'updated' | 'skipped'> {
    if (this.library.isDownloadPath(filePath)) return 'skipped';
    const stat = await fsp.stat(filePath);
    const existing = this.library.getLocalFileByPath(filePath);
    // 旧索引没有内嵌元数据标记：第一次扫描补读 comments/163 key，之后按 size/mtime 跳过。
    if (
      existing &&
      existing.missing === 0 &&
      existing.size === stat.size &&
      existing.mtime_ms === Math.round(stat.mtimeMs) &&
      existing.metadata_scanned === 1
    ) {
      seenIds.push(existing.id);
      return 'skipped';
    }

    const id = existing?.id ?? hashPath(filePath);
    const metadata = await readLocalMetadata(filePath);
    const base = filePath.replace(/\.[^./\\]+$/, '');
    const sidecarLrc = readSidecar(base, '.lrc');
    const sidecarTranslation = readSidecar(base, '.translation.lrc');
    const coverPath = metadata.cover
      ? await this.writeCover(id, metadata.cover)
      : existing?.cover_path ?? null;
    const coverUrl = coverPath ? `/api/local/covers/${encodeURIComponent(id)}` : undefined;
    const item: MusicItem = {
      platform: 'local',
      id,
      title: metadata.title,
      artist: metadata.artist,
      ...(metadata.album ? { album: metadata.album } : {}),
      ...(coverUrl ? { cover: coverUrl } : {}),
      ...(metadata.duration !== undefined ? { duration: metadata.duration } : {}),
      type: 'music',
      playable: true,
      // 内嵌描述/原名只进 local_files.embedded_json，不放进 tracks.extra（避免 API/WS payload 膨胀）。
      extra: { local: true },
    };
    this.library.upsertTrack(item);
    this.library.replaceTrackMetadata(item);
    this.library.upsertLocalFile({
      id,
      path: filePath,
      trackId: id,
      size: stat.size,
      mtimeMs: Math.round(stat.mtimeMs),
      coverPath,
      lyricsPath: sidecarLrc ? `${base}.lrc` : null,
      embeddedJson: metadata.embedded ? JSON.stringify(metadata.embedded) : null,
      metadataScanned: true,
    });

    const lrc = sidecarLrc ?? metadata.lyrics?.lrc ?? null;
    if (lrc) {
      this.library.upsertLyric({
        platform: 'local',
        id,
        lrc,
        tlyric: sidecarTranslation,
        romalrc: null,
        source: sidecarLrc ? 'sidecar' : 'embedded',
        synced: isSyncedLrc(lrc) ? 1 : 0,
        matchVersion: MATCHER_VERSION,
      });
    }
    seenIds.push(id);
    return existing ? 'updated' : 'added';
  }

  private async writeCover(id: string, cover: LocalCover): Promise<string> {
    const dir = path.join(this.dataDir, 'cache', 'local-covers');
    const ext = coverExtension(cover.mime);
    const target = path.join(dir, `${id}.${ext}`);
    await fsp.mkdir(dir, { recursive: true });
    await fsp.writeFile(target, cover.data);
    return target;
  }

  private emit(): void {
    if (!this.scanState) return;
    emitEvent('local-scan', { ...this.scanState });
  }
}

export const LOCAL_AUDIO_EXTENSIONS = AUDIO_EXTENSIONS;
