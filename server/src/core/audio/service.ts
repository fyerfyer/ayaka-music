/**
 * 音频画像服务：缓存读写 + 单飞分析 + 可选降级。
 *
 * 与歌词对齐共用 core/media/audio-cache，避免同一首歌为“对齐”和“曲风分析”
 * 各下载一次；分析结果按 (platform,id) 缓存，embedding 单独 BLOB。
 */
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library } from '../library/index.js';
import type { PluginManager } from '../plugin-host/index.js';
import { getConfig } from '../../config/index.js';
import { getLogger } from '../logging.js';
import { ensureAudioFile } from '../media/audio-cache.js';
import {
  analyzeAudioFile,
  audioModelReady,
  audioStatus,
  defaultAudioModelDir,
  ensureAudioModel,
  resolveAudioPython,
  type AudioAnalysisStatus,
} from './runner.js';
import type { AudioProfile, AudioProfileRecord } from './types.js';

const logger = getLogger('audio-profile');

type ManagerLike = Partial<Pick<PluginManager, 'getMediaSource' | 'resolveSourceUrl'>>;

function decodeEmbedding(buffer: Buffer | null): Float32Array | undefined {
  if (!buffer) return undefined;
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  return new Float32Array(copy);
}

function parseRow(row: {
  platform: string;
  id: string;
  profile_json: string;
  embedding: Buffer | null;
  audio_hash: string | null;
  model_version: string;
  clip_seconds: number | null;
  analyzed_at: string;
}): AudioProfileRecord {
  const profile = JSON.parse(row.profile_json) as AudioProfile;
  const embedding = decodeEmbedding(row.embedding);
  return {
    platform: row.platform,
    id: row.id,
    profile: { ...profile, ...(embedding ? { embedding } : {}) },
    audioHash: row.audio_hash,
    modelVersion: row.model_version,
    clipSeconds: row.clip_seconds,
    analyzedAt: row.analyzed_at,
  };
}

export interface AnalyzeOptions {
  force?: boolean;
  /** 0=整首；候选预览传 60 */
  clipSeconds?: number;
  /** deep 模式的单候选预算：中止下载/推理 */
  signal?: AbortSignal;
}

export class AudioProfileService {
  private readonly inflight = new Map<string, Promise<AudioProfileRecord>>();
  /** 最近一次显式探测/分析的结果；状态查询只读，不主动 spawn Python。 */
  private lastStatus: AudioAnalysisStatus | null = null;

  constructor(
    private readonly library: Library,
    private readonly manager: ManagerLike,
  ) {}

  enabled(): boolean {
    return getConfig().audio.analysis.enabled;
  }

  modelDir(): string {
    const configured = getConfig().audio.analysis.modelDir.trim();
    return configured ? configured : defaultAudioModelDir();
  }

  private python(): string {
    return getConfig().audio.analysis.python;
  }

  get(platform: string, id: string): AudioProfileRecord | null {
    const row = this.library.getAudioProfile(platform, id);
    return row ? parseRow(row) : null;
  }

  async status(): Promise<AudioAnalysisStatus> {
    if (!this.enabled()) {
      return {
        available: false,
        enabled: false,
        python: null,
        modelDir: this.modelDir(),
        modelReady: this.modelReady(),
        error: '音频曲风分析未启用',
      };
    }
    if (this.lastStatus) return { ...this.lastStatus, enabled: true };
    return {
      available: null,
      enabled: true,
      python: null,
      modelDir: this.modelDir(),
      modelReady: this.modelReady(),
    };
  }

  /** 显式环境探测：用户点击「检测环境」时才启动 Python import。 */
  async probeStatus(): Promise<AudioAnalysisStatus> {
    if (!this.enabled()) return this.status();
    const status = await audioStatus(this.python(), this.modelDir(), { force: true });
    this.lastStatus = status;
    return status;
  }

  /** REST/按主键入口：先从 library 取完整 MusicItem（B 站 extra.bvid 等取流需要）。 */
  async ensureByKey(platform: string, id: string, options: AnalyzeOptions = {}): Promise<AudioProfileRecord> {
    const item = this.library.getTrack(platform, id);
    if (!item) throw new Error('曲目索引缺失，请先播放或入库该曲目');
    return this.ensure(item, options);
  }

  delete(platform: string, id: string): boolean {
    return this.library.deleteAudioProfile(platform, id);
  }

  /**
   * 取缓存或分析。同一曲目并发请求单飞；音频/模型缺失时抛错，调用方降级。
   */
  async ensure(item: MusicItem, options: AnalyzeOptions = {}): Promise<AudioProfileRecord> {
    if (!this.enabled()) throw new Error('音频曲风分析未启用（audio.analysis.enabled）');
    const cached = this.get(item.platform, item.id);
    if (cached && !options.force) return cached;
    const key = `${item.platform}:${item.id}`;
    const pending = this.inflight.get(key);
    if (pending) return pending;
    const job = this.analyze(item, options).finally(() => this.inflight.delete(key));
    this.inflight.set(key, job);
    return job;
  }

  private async analyze(item: MusicItem, options: AnalyzeOptions): Promise<AudioProfileRecord> {
    const started = Date.now();
    const audio = await ensureAudioFile(item, this.library, this.manager, {
      namespace: 'shared',
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const modelDir = await ensureAudioModel(this.modelDir());
    const python = await resolveAudioPython(this.python());
    const stat = fs.statSync(audio.path);
    const audioHash = createHash('sha256')
      .update(`${audio.path}:${stat.size}:${stat.mtimeMs}`)
      .digest('hex');
    const profile = await analyzeAudioFile(audio.path, {
      python,
      modelDir,
      ...(options.clipSeconds !== undefined ? { clipSeconds: options.clipSeconds } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
    });
    const { embedding, ...withoutEmbedding } = profile;
    this.library.upsertAudioProfile({
      platform: item.platform,
      id: item.id,
      profile_json: JSON.stringify(withoutEmbedding),
      embedding: embedding
        ? Buffer.from(embedding.buffer, embedding.byteOffset, embedding.byteLength)
        : null,
      audio_hash: audioHash,
      model_version: profile.modelVersion,
      clip_seconds: profile.clipSeconds,
    });
    logger.info(
      {
        key: `${item.platform}:${item.id}`,
        source: audio.source,
        bpm: profile.bpm,
        styleTags: profile.styleTags.slice(0, 5),
        elapsedMs: profile.elapsedMs,
        totalMs: Date.now() - started,
      },
      '音频画像完成',
    );
    const record = this.get(item.platform, item.id);
    if (!record) throw new Error('音频画像写入失败');
    return record;
  }

  /** 模型是否已下载（不触发下载）。 */
  modelReady(): boolean {
    return audioModelReady(this.modelDir());
  }
}
