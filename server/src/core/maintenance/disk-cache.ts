/**
 * 磁盘缓存清理：音频缓存、歌词对齐 stems/segments、MPRIS 封面、知识库 JSON、
 * 本地封面与已废弃的 mastra.libsql。
 *
 * 纯文件系统操作，不读写 SQLite；本地封面引用集合由调用方传入（Set 或回调），
 * 便于单测。未接进启动流程，由调用方决定调度方式。
 */
import fs from 'node:fs';
import path from 'node:path';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MB = 1024 * 1024;

export interface DiskCacheStats {
  removedFiles: number;
  removedBytes: number;
  keptBytes: number;
}

export interface DiskCachePruneResult {
  audio: DiskCacheStats;
  alignStems: DiskCacheStats;
  alignSegments: DiskCacheStats;
  mpris: DiskCacheStats;
  knowledge: DiskCacheStats;
  localCovers: DiskCacheStats;
  legacy: DiskCacheStats;
}

export interface DiskCachePruneOptions {
  dataDir: string;
  /** 测试可注入固定时刻；默认 Date.now() */
  now?: number;
  audioMaxAgeMs?: number;
  audioMaxBytes?: number;
  alignStemsMaxAgeMs?: number;
  alignStemsMaxBytes?: number;
  alignSegmentsMaxAgeMs?: number;
  mprisMaxAgeMs?: number;
  mprisMaxBytes?: number;
  /**
   * 仍被 DB 引用的本地封面：绝对路径、文件名或去扩展名的文件名均可
   * （tracks.cover 存 `/api/local/covers/:id`，按 id 匹配文件名的 stem）。
   * 不传则跳过 local-covers（避免误删全部封面）。
   */
  referencedLocalCovers?:
    | ReadonlySet<string>
    | (() => ReadonlySet<string> | Promise<ReadonlySet<string>>);
}

interface FileEntry {
  filePath: string;
  size: number;
  mtimeMs: number;
}

function emptyStats(): DiskCacheStats {
  return { removedFiles: 0, removedBytes: 0, keptBytes: 0 };
}

function listFiles(dir: string): FileEntry[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: FileEntry[] = [];
  for (const entry of entries) {
    const filePath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFiles(filePath));
      continue;
    }
    if (!entry.isFile()) continue;
    try {
      const stat = fs.statSync(filePath);
      files.push({ filePath, size: stat.size, mtimeMs: stat.mtimeMs });
    } catch {
      // 读取中被删除/权限异常：跳过
    }
  }
  return files;
}

function removeFile(entry: FileEntry): boolean {
  try {
    fs.rmSync(entry.filePath, { force: true });
    return true;
  } catch {
    return false;
  }
}

function isExpired(entry: FileEntry, now: number, maxAgeMs: number): boolean {
  return now - entry.mtimeMs > maxAgeMs;
}

/**
 * 先按年龄删除，再按总大小做 mtime-LRU 淘汰；返回删除/保留统计。
 * 已删除的文件会计入 removedFiles/removedBytes，未删除的计入 keptBytes。
 */
function pruneEntries(
  entries: FileEntry[],
  now: number,
  maxAgeMs: number,
  maxBytes?: number,
): DiskCacheStats {
  const stats = emptyStats();
  const kept: FileEntry[] = [];
  for (const entry of entries) {
    if (isExpired(entry, now, maxAgeMs)) {
      if (removeFile(entry)) {
        stats.removedFiles += 1;
        stats.removedBytes += entry.size;
        continue;
      }
    }
    kept.push(entry);
  }

  let keptBytes = kept.reduce((sum, entry) => sum + entry.size, 0);
  if (maxBytes !== undefined && keptBytes > maxBytes) {
    const byAge = [...kept].sort((a, b) => a.mtimeMs - b.mtimeMs);
    for (const entry of byAge) {
      if (keptBytes <= maxBytes) break;
      if (!removeFile(entry)) continue;
      stats.removedFiles += 1;
      stats.removedBytes += entry.size;
      keptBytes -= entry.size;
    }
  }
  stats.keptBytes = keptBytes;
  return stats;
}

/** 删除空目录（自底向上），避免每首歌留下一个空缓存目录。 */
function removeEmptyDirectories(dir: string, isRoot = true): void {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) removeEmptyDirectories(path.join(dir, entry.name), false);
  }
  if (isRoot) return;
  try {
    if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir);
  } catch {
    // 非空/权限异常：忽略
  }
}

export function pruneAudioCache(
  dataDir: string,
  options: { now?: number; maxAgeMs?: number; maxBytes?: number } = {},
): DiskCacheStats {
  const now = options.now ?? Date.now();
  const dir = path.join(dataDir, 'cache', 'audio');
  const stats = pruneEntries(
    listFiles(dir),
    now,
    options.maxAgeMs ?? DAY_MS,
    options.maxBytes ?? 256 * MB,
  );
  removeEmptyDirectories(dir);
  return stats;
}

export function pruneAlignStems(
  dataDir: string,
  options: { now?: number; maxAgeMs?: number; maxBytes?: number } = {},
): DiskCacheStats {
  const now = options.now ?? Date.now();
  const dir = path.join(dataDir, 'cache', 'lyrics-align', 'stems');
  return pruneEntries(
    listFiles(dir),
    now,
    options.maxAgeMs ?? 7 * DAY_MS,
    options.maxBytes ?? 256 * MB,
  );
}

export function pruneAlignSegments(
  dataDir: string,
  options: { now?: number; maxAgeMs?: number } = {},
): DiskCacheStats {
  const now = options.now ?? Date.now();
  const dir = path.join(dataDir, 'cache', 'lyrics-align', 'segments');
  return pruneEntries(listFiles(dir), now, options.maxAgeMs ?? 30 * DAY_MS);
}

export function pruneMprisCovers(
  dataDir: string,
  options: { now?: number; maxAgeMs?: number; maxBytes?: number } = {},
): DiskCacheStats {
  const now = options.now ?? Date.now();
  const dir = path.join(dataDir, 'cache', 'mpris');
  return pruneEntries(
    listFiles(dir),
    now,
    options.maxAgeMs ?? 30 * DAY_MS,
    options.maxBytes ?? 64 * MB,
  );
}

/** 知识库缓存文件按内容里的 expiresAt 判断过期（不是 mtime）。 */
export function pruneKnowledgeCache(
  dataDir: string,
  options: { now?: number } = {},
): DiskCacheStats {
  const now = options.now ?? Date.now();
  const dir = path.join(dataDir, 'cache', 'knowledge');
  const stats = emptyStats();
  for (const entry of listFiles(dir)) {
    if (!entry.filePath.endsWith('.json')) {
      stats.keptBytes += entry.size;
      continue;
    }
    let expired = false;
    try {
      const envelope = JSON.parse(fs.readFileSync(entry.filePath, 'utf8')) as {
        expiresAt?: unknown;
      };
      expired = typeof envelope.expiresAt === 'number' && envelope.expiresAt <= now;
    } catch {
      // 损坏/读取失败：保守保留，交给缓存 get 的容错路径
    }
    if (expired && removeFile(entry)) {
      stats.removedFiles += 1;
      stats.removedBytes += entry.size;
    } else {
      stats.keptBytes += entry.size;
    }
  }
  return stats;
}

/** 删除不再被 local_files.cover / tracks.cover 引用的封面文件。 */
export function pruneLocalCovers(
  dataDir: string,
  referenced: ReadonlySet<string>,
): DiskCacheStats {
  const dir = path.join(dataDir, 'cache', 'local-covers');
  const stats = emptyStats();
  for (const entry of listFiles(dir)) {
    const base = path.basename(entry.filePath);
    const stem = base.slice(0, base.length - path.extname(base).length);
    const isReferenced =
      referenced.has(entry.filePath) || referenced.has(base) || referenced.has(stem);
    if (isReferenced) {
      stats.keptBytes += entry.size;
      continue;
    }
    if (removeFile(entry)) {
      stats.removedFiles += 1;
      stats.removedBytes += entry.size;
    } else {
      stats.keptBytes += entry.size;
    }
  }
  return stats;
}

/** 删除 mastra 遗留数据库（LiteLLM/Mastra 已移除，文件不再使用）。 */
export function pruneLegacyFiles(dataDir: string): DiskCacheStats {
  const stats = emptyStats();
  const legacy = path.join(dataDir, 'mastra.libsql');
  try {
    const stat = fs.statSync(legacy);
    if (removeFile({ filePath: legacy, size: stat.size, mtimeMs: stat.mtimeMs })) {
      stats.removedFiles = 1;
      stats.removedBytes = stat.size;
    } else {
      stats.keptBytes = stat.size;
    }
  } catch {
    // 不存在
  }
  return stats;
}

/**
 * 执行全部清理，返回每个分类的统计。
 * 建议调用签名：`pruneDiskCaches({ dataDir: getConfig().app.dataDir, referencedLocalCovers })`，
 * 由调用方从 `local_files.cover_path` 与 `tracks.cover`（platform='local'）收集引用后传入。
 */
export async function pruneDiskCaches(
  options: DiskCachePruneOptions,
): Promise<DiskCachePruneResult> {
  const now = options.now ?? Date.now();
  let referenced: ReadonlySet<string> | null = null;
  if (typeof options.referencedLocalCovers === 'function') {
    referenced = await options.referencedLocalCovers();
  } else if (options.referencedLocalCovers) {
    referenced = options.referencedLocalCovers;
  }

  return {
    audio: pruneAudioCache(options.dataDir, {
      now,
      ...(options.audioMaxAgeMs !== undefined ? { maxAgeMs: options.audioMaxAgeMs } : {}),
      ...(options.audioMaxBytes !== undefined ? { maxBytes: options.audioMaxBytes } : {}),
    }),
    alignStems: pruneAlignStems(options.dataDir, {
      now,
      ...(options.alignStemsMaxAgeMs !== undefined ? { maxAgeMs: options.alignStemsMaxAgeMs } : {}),
      ...(options.alignStemsMaxBytes !== undefined ? { maxBytes: options.alignStemsMaxBytes } : {}),
    }),
    alignSegments: pruneAlignSegments(options.dataDir, {
      now,
      ...(options.alignSegmentsMaxAgeMs !== undefined
        ? { maxAgeMs: options.alignSegmentsMaxAgeMs }
        : {}),
    }),
    mpris: pruneMprisCovers(options.dataDir, {
      now,
      ...(options.mprisMaxAgeMs !== undefined ? { maxAgeMs: options.mprisMaxAgeMs } : {}),
      ...(options.mprisMaxBytes !== undefined ? { maxBytes: options.mprisMaxBytes } : {}),
    }),
    knowledge: pruneKnowledgeCache(options.dataDir, { now }),
    localCovers: referenced ? pruneLocalCovers(options.dataDir, referenced) : emptyStats(),
    legacy: pruneLegacyFiles(options.dataDir),
  };
}
