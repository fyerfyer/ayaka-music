import path from 'node:path';
import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library, LyricRow } from '../../library/index.js';
import type { PluginManager } from '../../plugin-host/index.js';
import { getConfig } from '../../../config/index.js';
import { errMessage, statusError } from '../../errors.js';
import { emitEvent } from '../../events.js';
import { getLogger } from '../../logging.js';
import type { TaskQueue, TaskQueueRegistry } from '../../tasks/index.js';
import { ensureAudioFile } from '../../media/audio-cache.js';
import { applyAlignment, prepareAlignmentInput, type AlignmentQuality } from './mapping.js';
import { AlignWorkerManager, type AlignWorkerConfig } from './whisper.js';
import { parseLrc, parsePlainLyrics, synthesizePlainLrc } from '../lrc.js';

const logger = getLogger('lyrics');

export type AlignManagerLike = Partial<
  Pick<PluginManager, 'getMediaSource' | 'resolveSourceUrl'>
>;

export interface LyricsAlignServiceDeps<TView> {
  library: Library;
  /** 由 LyricService 注入，避免对齐模块反向依赖歌词服务。 */
  getLyrics: (item: MusicItem) => Promise<unknown>;
  manager: AlignManagerLike;
  tasks?: TaskQueueRegistry;
  alignManager: AlignWorkerManager;
  buildView: (row: LyricRow, item: MusicItem, fromCache: boolean) => TView;
  emitView: (item: MusicItem, data: TView) => void;
}

/**
 * 对齐状态只读快照。
 * available=null 表示「已启用但 worker 尚未启动」——设置页不应为了探测而拉起 Python。
 */
export interface AlignRuntimeStatus {
  available: boolean | null;
  enabled: boolean;
  running: boolean;
  model: string;
  device: string | null;
  computeType: string | null;
  cudaError: string | null;
  separateAvailable: boolean;
  error?: string;
}

/**
 * 歌词时间轴自动对齐编排：
 * - startAlign 入队/进程内单飞，Whisper 侧车转写后做锚点拟合；
 * - 产物写 lyric_alignments，时间轴归零并把三轨映射到新轴；
 * - 进度/完成/失败经 WS 'lyrics-align' 与 'lyrics' 回推。
 */
export class LyricsAlignService<TView> {
  /** 自动对齐任务单飞（同曲并发只入队一次） */
  private readonly inflight = new Set<string>();
  private queue: TaskQueue<{ platform: string; id: string }, void> | null = null;
  private queueStarting: Promise<void> | null = null;

  constructor(private readonly deps: LyricsAlignServiceDeps<TView>) {}

  /**
   * 任务队列改为首次对齐时懒打开：启动阶段不创建第三条 BullMQ 队列，
   * 对齐功能未使用时不产生额外 Redis 连接/Worker。
   */
  async start(): Promise<void> {
    // no-op：保留给组合根调用的生命周期钩子，实际队列见 ensureQueue()
  }

  private async ensureQueue(): Promise<void> {
    if (!this.deps.tasks || this.queue) return;
    if (!this.queueStarting) {
      this.queueStarting = this.deps.tasks
        .open<{ platform: string; id: string }, void>({
          name: 'ayaka-lyrics-align',
          concurrency: getConfig().tasks.queue.lyricsConcurrency,
          handler: (job) => this.runAlign(job),
        })
        .then((queue) => {
          this.queue = queue;
        })
        .finally(() => {
          this.queueStarting = null;
        });
    }
    await this.queueStarting;
  }

  /**
   * 启动歌词时间轴自动对齐：先过设置门（lyrics.align.enabled），
   * 参数错误同步抛出；任务后台单飞执行，进度/结果（或错误）经 WS 回推。
   */
  async startAlign(platform: string, id: string): Promise<{ started: boolean; message?: string }> {
    if (!this.alignEnabled()) {
      throw statusError(400, '自动对齐未启用：请先在设置页开启「歌词自动对齐」');
    }
    const item = this.deps.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失');
    const key = `${platform}:${id}`;
    if (this.inflight.has(key)) return { started: false, message: '对齐任务进行中' };
    this.inflight.add(key);
    const job = { platform, id };
    try {
      await this.ensureQueue();
    } catch (err) {
      logger.warn({ key, err: errMessage(err) }, '对齐队列启动失败，回退进程内执行');
    }
    if (this.queue) {
      void this.queue
        .add(job, { removeOnComplete: true, removeOnFail: true })
        .catch((err: unknown) => {
          this.inflight.delete(key);
          logger.warn({ key, err: errMessage(err) }, '歌词对齐入队失败');
          emitEvent('lyrics-align', {
            platform,
            id,
            stage: 'error',
            progress: 0,
            message: errMessage(err),
          });
        });
    } else {
      void this.runAlign(job);
    }
    return { started: true };
  }

  /** 删除当前对齐产物，恢复原始三轨。 */
  async revertAlign(platform: string, id: string): Promise<TView> {
    const item = this.deps.library.getTrack(platform, id);
    if (!item) throw statusError(404, '曲目索引缺失');
    this.deps.library.deleteAlignment(platform, id);
    const row = this.deps.library.getLyric(platform, id);
    if (!row) throw statusError(404, '该曲目没有歌词缓存');
    return this.deps.buildView(row, item, false);
  }

  /** 是否已启用自动对齐（设置页开关，即时生效）。 */
  alignEnabled(): boolean {
    return getConfig().lyrics.align.enabled;
  }

  /**
   * 只读状态：绝不为了探测而启动 worker。设置页/状态轮询走这里。
   * available=null 表示已启用但 worker 尚未启动（首次真正对齐时才拉起）。
   */
  alignStatus(): AlignRuntimeStatus {
    const config = this.alignConfig();
    const enabled = this.alignEnabled();
    const hello = this.deps.alignManager.status();
    if (!enabled) {
      return {
        available: false,
        enabled: false,
        running: false,
        model: config.model,
        device: null,
        computeType: null,
        cudaError: null,
        separateAvailable: false,
        error: '自动对齐未启用',
      };
    }
    return {
      available: hello ? true : null,
      enabled: true,
      running: hello !== null,
      model: hello?.model ?? config.model,
      device: hello?.device ?? null,
      computeType: hello?.computeType ?? null,
      cudaError: hello?.cudaError ?? null,
      separateAvailable: hello?.separateAvailable ?? false,
    };
  }

  /**
   * 显式环境探测：只在用户点击「检测环境」时调用。
   * 会启动 worker 但不加载 Whisper 模型；完成后按空闲策略卸载。
   */
  async probeAlignStatus(): Promise<AlignRuntimeStatus> {
    const config = this.alignConfig();
    try {
      const worker = await this.deps.alignManager.get(config);
      const hello = await worker.ensureStarted();
      return {
        available: true,
        enabled: this.alignEnabled(),
        running: true,
        model: config.model,
        device: hello.device,
        computeType: hello.computeType,
        cudaError: hello.cudaError,
        separateAvailable: hello.separateAvailable,
      };
    } catch (err) {
      return {
        available: false,
        enabled: this.alignEnabled(),
        running: false,
        model: config.model,
        device: null,
        computeType: null,
        cudaError: null,
        separateAvailable: false,
        error: errMessage(err),
      };
    }
  }

  private alignConfig(): AlignWorkerConfig {
    const config = getConfig();
    const align = config.lyrics.align;
    return {
      python: align.python,
      model: align.model,
      device: align.device,
      computeType: align.computeType,
      language: align.language,
      separate: align.separate,
      demucsModel: align.demucsModel,
      cacheDir: path.join(config.app.dataDir, 'cache', 'lyrics-align'),
      beamSize:
        Number.isFinite(align.beamSize) && align.beamSize >= 1 ? Math.round(align.beamSize) : 1,
      vad: align.vad,
    };
  }

  private async runAlign(job: { platform: string; id: string }): Promise<void> {
    const { platform, id } = job;
    const key = `${platform}:${id}`;
    try {
      const item = this.deps.library.getTrack(platform, id);
      if (!item) throw statusError(404, '曲目索引缺失');
      await this.deps.getLyrics(item);
      const base = this.deps.library.getLyric(platform, id);
      if (!base?.lrc) throw statusError(400, '无原文歌词，无法对齐');
      let alignLrc = base.lrc;
      let baseLines = parseLrc(alignLrc, { duration: item.duration ?? undefined });
      if (baseLines.length === 0) {
        // 纯文本歌词：均匀合成时间轴只作为 ASR 匹配的时间先验，展示仍走 plainLines
        const plain = parsePlainLyrics(base.lrc);
        if (plain.length === 0) throw statusError(400, '原文歌词无有效行');
        alignLrc = synthesizePlainLrc(plain, item.duration ?? undefined);
        baseLines = parseLrc(alignLrc, { duration: item.duration ?? undefined });
      }
      const inputs = prepareAlignmentInput(baseLines);
      if (inputs.length === 0) throw statusError(400, '原文歌词无有效行');

      emitEvent('lyrics-align', {
        platform,
        id,
        stage: 'audio',
        progress: 0.01,
        message: '准备音频',
      });
      const audio = await this.ensureAlignAudio(item);
      const config = this.alignConfig();
      const worker = await this.deps.alignManager.get(config);
      const result = await worker.run(
        {
          audio: audio.path,
          lyrics: inputs.map((input) => input.text),
          language: config.language,
          beamSize: config.beamSize,
          separate: config.separate,
          vad: config.vad,
        },
        {
          onProgress: (progress) => {
            emitEvent('lyrics-align', {
              platform,
              id,
              stage: progress.stage,
              progress: 0.03 + progress.progress * 0.94,
              ...(progress.message ? { message: progress.message } : {}),
            });
          },
        },
      );

      const applied = applyAlignment(
        alignLrc,
        baseLines.length > 0 && parseLrc(base.lrc).length > 0 ? base.tlyric : null,
        baseLines.length > 0 && parseLrc(base.lrc).length > 0 ? base.romalrc : null,
        result.lines,
        {
          duration: item.duration ?? undefined,
          segments: result.segments,
        },
      );
      if (!applied.accepted) {
        throw statusError(502, `对齐质量不足：${applied.quality.reason ?? '未知原因'}（已保留原始歌词）`);
      }
      const quality: AlignmentQuality = applied.quality;
      this.deps.library.upsertAlignment({
        platform,
        id,
        lrc: applied.lrc,
        tlyric: applied.tlyric,
        romalrc: applied.romalrc,
        model: result.model,
        device: result.device,
        compute_type: result.computeType,
        language: result.language,
        separate: result.separate ? 1 : 0,
        matched: result.matched,
        total: result.total,
        anchors_json: JSON.stringify(applied.anchors),
        line_times_json: JSON.stringify(applied.lineTimes),
        slope: quality.slope,
        intercept: quality.intercept,
        audio_source: audio.source,
        elapsed_ms: result.elapsedMs,
        algorithm_version: result.version,
      });
      // 对齐产物是绝对时间轴；旧的手动偏移是针对旧轴的，必须归零
      this.deps.library.setLyricOffset(platform, id, 0);
      const row = this.deps.library.getLyric(platform, id)!;
      const data = this.deps.buildView(row, item, false);
      emitEvent('lyrics-align', { platform, id, stage: 'done', progress: 1 });
      this.deps.emitView(item, data);
      logger.info(
        {
          key,
          model: result.model,
          lines: result.total,
          matched: result.matched,
          slope: quality.slope,
          intercept: quality.intercept,
          inliers: quality.inliers,
          outliers: quality.outliers,
          device: result.device,
          computeType: result.computeType,
          cacheHit: result.cacheHit,
          elapsedMs: result.elapsedMs,
        },
        '歌词对齐完成',
      );
    } catch (err) {
      logger.warn({ key, err: errMessage(err) }, '歌词对齐失败');
      emitEvent('lyrics-align', {
        platform,
        id,
        stage: 'error',
        progress: 0,
        message: errMessage(err),
      });
    } finally {
      this.inflight.delete(key);
    }
  }

  /** 对齐用音频：与音频画像共用 core/media/audio-cache。 */
  private async ensureAlignAudio(item: MusicItem) {
    return ensureAudioFile(item, this.deps.library, this.deps.manager, { namespace: 'shared' });
  }

  /** 进程退出时关闭常驻 worker。 */
  async close(): Promise<void> {
    await this.deps.alignManager.close();
  }
}
