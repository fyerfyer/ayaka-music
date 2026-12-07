import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import { getConfig } from '../../config/index.js';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';

export interface ResolvedSource {
  source: 'local' | 'stream';
  url: string;
  headers?: Record<string, string>;
}

/**
 * 播放源解析与缓存：
 * - 已下载曲目优先本地文件；
 * - 在线流地址按 platform:id 缓存（重复播放与下一首预取共享）；
 * - 网易云 CDN 签名 URL 有时效，TTL 见 playback.cache_ttl_ms。
 */
export class SourceResolver {
  private readonly cache = new Map<string, { at: number; resolved: ResolvedSource }>();

  constructor(
    private readonly library: Library,
    private readonly manager: PluginManager,
  ) {}

  async resolve(item: MusicItem): Promise<ResolvedSource> {
    const localPath = this.library.findLocalPath(item.platform, item.id);
    if (localPath) {
      return { source: 'local', url: localPath };
    }
    // local 平台没有在线兜底：文件被移动/删除时直接失败，避免去请求不存在的插件并等超时。
    if (item.platform === 'local') {
      throw new Error('本地文件不存在，请重新扫描本地音乐目录');
    }
    const key = `${item.platform}:${item.id}`;
    const cached = this.cache.get(key);
    if (cached) {
      if (Date.now() - cached.at < getConfig().playback.cacheTtlMs) {
        return cached.resolved;
      }
      this.cache.delete(key);
    }
    return this.resolveRemote(item);
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  delete(key: string): void {
    this.cache.delete(key);
  }

  private async resolveRemote(item: MusicItem): Promise<ResolvedSource> {
    const media = await this.manager.getMediaSource(item);
    const resolved: ResolvedSource = { source: 'stream', url: media.url, headers: media.headers };
    if (getConfig().playback.cacheTtlMs > 0) {
      // 长跑防膨胀：超 500 条先清一遍过期的
      if (this.cache.size >= 500) this.sweep();
      this.cache.set(`${item.platform}:${item.id}`, { at: Date.now(), resolved });
    }
    return resolved;
  }

  private sweep(): void {
    const cutoff = Date.now() - getConfig().playback.cacheTtlMs;
    for (const [k, v] of this.cache) {
      if (v.at < cutoff) this.cache.delete(k);
    }
  }
}
