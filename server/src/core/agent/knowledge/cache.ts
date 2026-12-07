/**
 * 外部 provider 缓存：内存 TTL + dataDir 磁盘 JSON（跨重启）。
 *
 * 只缓存成功结果与空结果；provider 错误由调用方决定是否重试，不在这里写负缓存。
 * 磁盘文件按 key 的 sha1 命名，内容带 expiresAt，读取时校验。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { getLogger } from '../../logging.js';

const log = getLogger('knowledge-cache');

interface CacheEnvelope {
  key: string;
  expiresAt: number;
  value: unknown;
}

interface MemoryEntry {
  expiresAt: number;
  value: unknown;
}

export class KnowledgeCache {
  private readonly memory = new Map<string, MemoryEntry>();

  constructor(
    private readonly dir: string | null,
    private readonly defaultTtlMs: number,
  ) {}

  private fileFor(key: string): string {
    const hash = crypto.createHash('sha1').update(key).digest('hex');
    return path.join(this.dir!, `${hash}.json`);
  }

  get<T>(key: string): T | null {
    const now = Date.now();
    const memory = this.memory.get(key);
    if (memory) {
      if (memory.expiresAt > now) return memory.value as T;
      this.memory.delete(key);
    }
    if (!this.dir) return null;
    const file = this.fileFor(key);
    try {
      const envelope = JSON.parse(fs.readFileSync(file, 'utf8')) as CacheEnvelope;
      if (envelope.key !== key || typeof envelope.expiresAt !== 'number') return null;
      if (envelope.expiresAt <= now) {
        fs.rmSync(file, { force: true });
        return null;
      }
      this.memory.set(key, { expiresAt: envelope.expiresAt, value: envelope.value });
      return envelope.value as T;
    } catch {
      return null;
    }
  }

  set<T>(key: string, value: T, ttlMs = this.defaultTtlMs): void {
    const expiresAt = Date.now() + Math.max(1_000, ttlMs);
    this.memory.set(key, { expiresAt, value });
    if (!this.dir) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true });
      const file = this.fileFor(key);
      const tmp = `${file}.tmp-${process.pid}-${Date.now()}`;
      const envelope: CacheEnvelope = { key, expiresAt, value };
      fs.writeFileSync(tmp, JSON.stringify(envelope), 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      log.warn({ err, key }, '知识库缓存写入失败（不影响本次查询）');
    }
  }

  delete(key: string): void {
    this.memory.delete(key);
    if (!this.dir) return;
    try {
      fs.rmSync(this.fileFor(key), { force: true });
    } catch {
      // ignore
    }
  }
}
