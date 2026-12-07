/**
 * 歌词对齐侧车编排：spawn `server/whisper/align_worker.py`（常驻 JSON-lines worker）。
 *
 * 为什么常驻：
 * - faster-whisper medium 每次加载模型约 5-10s，重复对齐/换歌词会把这段时间重复付掉；
 * - worker 空闲 10 分钟由 Node 杀掉，显存不会长期占用；
 * - 段落缓存在 Python 侧命中时不加载模型，重对齐通常 1-2s。
 *
 * 解释器解析顺序：lyrics.align.python > 可 import lyric_align + faster_whisper 的 python3。
 * 侧车缺失抛 WhisperUnavailableError，任务层转成引导文案。
 */
import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const WORKER_SCRIPT = fileURLToPath(new URL('../../../../whisper/align_worker.py', import.meta.url));
const DEFAULT_JOB_TIMEOUT_MS = 15 * 60 * 1000;
const DEFAULT_IDLE_TIMEOUT_MS = 5 * 60 * 1000;

export class WhisperUnavailableError extends Error {}

export interface AlignLineResult {
  text: string;
  start: number | null;
  end: number | null;
  matched: boolean;
  score: number;
}

export interface AlignProgress {
  stage: 'separate' | 'transcribe' | 'align' | 'cache' | string;
  progress: number;
  message?: string;
}

export interface AlignSegmentInfo {
  start: number;
  end: number;
  text: string;
}

export interface AlignResult {
  version: number;
  model: string;
  device: string;
  computeType: string;
  language: string | null;
  separate: boolean;
  pairing: number;
  threshold: number;
  /** 段数 */
  segmentCount: number;
  /** ASR 段边界与文本，未匹配行回填用 */
  segments: AlignSegmentInfo[];
  cacheHit: boolean;
  matched: number;
  total: number;
  elapsedMs: number;
  lines: AlignLineResult[];
}

export interface AlignWorkerConfig {
  python: string;
  model: string;
  device: 'auto' | 'cpu' | 'cuda';
  computeType: string;
  language: string;
  separate: 'off' | 'auto' | 'always';
  demucsModel?: string;
  cacheDir: string;
  beamSize: number;
  vad: boolean;
}

export interface AlignJob {
  audio: string;
  lyrics: string[];
  language?: string;
  beamSize?: number;
  separate?: 'off' | 'auto' | 'always';
  vad?: boolean;
}

export interface AlignWorkerHello {
  type: 'hello';
  version: number;
  model: string;
  device: string;
  computeType: string;
  cudaError: string | null;
  separateAvailable: boolean;
  cacheDir: string;
}

interface PendingJob {
  resolve: (result: AlignResult) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: AlignProgress) => void;
  timer: NodeJS.Timeout;
}

function configKey(config: AlignWorkerConfig): string {
  return JSON.stringify({
    python: config.python,
    model: config.model,
    device: config.device,
    computeType: config.computeType,
    language: config.language,
    separate: config.separate,
    demucsModel: config.demucsModel ?? 'htdemucs',
    cacheDir: config.cacheDir,
    beamSize: config.beamSize,
    vad: config.vad,
  });
}

/**
 * pip 版 NVIDIA CUDA 运行库（nvidia-cublas-cu12 / nvidia-cudnn-cu12 / nvidia-cuda-nvrtc-cu12）
 * 的 lib 目录。ctranslate2 不会自动发现这些 pip 安装的库（实测缺 libcublas.so.12 报错），
 * 需显式注入 LD_LIBRARY_PATH；用户级/venv site-packages 都探测，结果 memoize。
 */
let nvidiaLibDirs: { key: string; value: string } | null = null;
function resolveNvidiaLibDirs(override = ''): string {
  const cacheKey = override;
  if (nvidiaLibDirs?.key === cacheKey) return nvidiaLibDirs.value;
  const interpreters = [...new Set([override, 'python3'].filter((p): p is string => Boolean(p)))];
  const dirs = new Set<string>();
  for (const py of interpreters) {
    try {
      const raw = execFileSync(
        py,
        [
          '-c',
          'import json,site;print(json.dumps({"user":site.getusersitepackages(),"system":site.getsitepackages()}))',
        ],
        { timeout: 5000 },
      )
        .toString()
        .trim();
      const parsed = JSON.parse(raw) as { user?: string; system?: string[] };
      const roots = [parsed.user, ...(parsed.system ?? [])].filter(
        (value): value is string => Boolean(value),
      );
      for (const root of roots) {
        for (const sub of ['nvidia/cublas/lib', 'nvidia/cudnn/lib', 'nvidia/cuda_nvrtc/lib']) {
          const dir = path.join(root, sub);
          if (fs.existsSync(dir)) dirs.add(dir);
        }
      }
    } catch {
      // 解释器不可用则跳过
    }
  }
  const value = [...dirs].join(':');
  nvidiaLibDirs = { key: cacheKey, value };
  return value;
}

/** 子进程环境：httpx 只认 socks5h://，把 socks:// 代理改写（与侧车脚本同款，双保险）。 */
function childEnv(python: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  for (const key of ['all_proxy', 'ALL_PROXY']) {
    const value = env[key];
    if (value && value.startsWith('socks://')) {
      env[key] = `socks5h://${value.slice('socks://'.length)}`;
    }
  }
  const nvidia = resolveNvidiaLibDirs(python);
  if (nvidia) {
    env.LD_LIBRARY_PATH = nvidia + (env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : '');
  }
  return env;
}

function importCheck(python: string): Promise<boolean> {
  return new Promise((resolve) => {
    execFile(
      python,
      ['-c', 'import lyric_align, faster_whisper'],
      { timeout: 10_000 },
      (err) => resolve(!err),
    );
  });
}

let pythonCache: { key: string; value: string } | null = null;
/**
 * 解析可用解释器。配置 lyrics.align.python 显式指定（不校验，由调用方容错）；
 * 留空则探测 python3 可导入 lyric_align + faster_whisper；都不可用抛 WhisperUnavailableError。
 */
export async function resolveWhisperPython(override = ''): Promise<string> {
  const configured = override.trim();
  if (configured) return configured;
  if (pythonCache?.key === 'python3') return pythonCache.value;
  if (await importCheck('python3')) {
    pythonCache = { key: 'python3', value: 'python3' };
    return 'python3';
  }
  throw new WhisperUnavailableError(
    '未找到可用的歌词对齐环境：pip install "lyric-align[asr]"，或在 config/ayaka.yaml 的 lyrics.align.python 指定解释器',
  );
}

class AlignWorker {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private starting: Promise<AlignWorkerHello> | null = null;
  private hello: AlignWorkerHello | null = null;
  private readonly pending = new Map<string, PendingJob>();
  private stdoutBuffer = '';
  private idleTimer: NodeJS.Timeout | null = null;
  private closed = false;

  constructor(
    private readonly config: AlignWorkerConfig,
    private readonly python: string,
    private readonly jobTimeoutMs = DEFAULT_JOB_TIMEOUT_MS,
    private readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  ) {}

  status(): AlignWorkerHello | null {
    return this.hello;
  }

  isClosed(): boolean {
    return this.closed;
  }

  async ensureStarted(): Promise<AlignWorkerHello> {
    if (this.closed) throw new WhisperUnavailableError('歌词对齐 worker 已关闭');
    if (this.hello) return this.hello;
    if (this.starting) return this.starting;
    this.starting = this.start();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private start(): Promise<AlignWorkerHello> {
    return new Promise((resolve, reject) => {
      const args = [
        WORKER_SCRIPT,
        '--model', this.config.model,
        '--device', this.config.device,
        '--compute-type', this.config.computeType,
        '--language', this.config.language,
        '--separate', this.config.separate,
        '--demucs-model', this.config.demucsModel ?? 'htdemucs',
        '--beam-size', String(this.config.beamSize),
        '--cache-dir', this.config.cacheDir,
      ];
      if (this.config.vad) args.push('--vad');
      let settled = false;
      const proc = spawn(this.python, args, {
        cwd: path.dirname(WORKER_SCRIPT),
        env: childEnv(this.python),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      this.proc = proc;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.kill('SIGKILL');
        reject(new WhisperUnavailableError('歌词对齐 worker 启动超时（10s）'));
      }, 10_000);

      const failStart = (error: Error): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.kill('SIGKILL');
        reject(error);
      };

      proc.on('error', (error) => failStart(new WhisperUnavailableError(error.message)));
      proc.stderr.on('data', () => {
        // 人类可读日志已由 Python 写 stderr；这里只在启动失败时使用
      });
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data', (chunk: string) => {
        this.stdoutBuffer += chunk;
        let index = this.stdoutBuffer.indexOf('\n');
        while (index !== -1) {
          const line = this.stdoutBuffer.slice(0, index).trim();
          this.stdoutBuffer = this.stdoutBuffer.slice(index + 1);
          index = this.stdoutBuffer.indexOf('\n');
          if (!line) continue;
          let message: Record<string, unknown>;
          try {
            message = JSON.parse(line) as Record<string, unknown>;
          } catch {
            continue;
          }
          if (!this.hello && message.type === 'hello') {
            this.hello = message as unknown as AlignWorkerHello;
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(this.hello);
              // 状态探测启动的 worker 没有任务时也要按空闲策略退出
              this.scheduleIdle();
            }
            continue;
          }
          this.dispatch(message);
        }
      });
      proc.on('close', (code, signal) => {
        const wasStarting = !this.hello && !settled;
        if (this.proc === proc) {
          this.proc = null;
          this.hello = null;
        }
        if (wasStarting) {
          failStart(
            new WhisperUnavailableError(
              `歌词对齐 worker 启动失败（code=${code ?? 'null'} signal=${signal ?? 'null'}）`,
            ),
          );
        }
        if (this.proc !== null) return; // 旧进程退出，新进程已接管
        const error = new Error(
          `歌词对齐 worker 退出（code=${code ?? 'null'} signal=${signal ?? 'null'}）`,
        );
        for (const job of this.pending.values()) {
          clearTimeout(job.timer);
          job.reject(error);
        }
        this.pending.clear();
      });
    });
  }

  private dispatch(message: Record<string, unknown>): void {
    const id = typeof message.id === 'string' ? message.id : '';
    if (!id) return;
    const job = this.pending.get(id);
    if (!job) return;
    if (message.type === 'progress') {
      job.onProgress?.({
        stage: typeof message.stage === 'string' ? message.stage : 'transcribe',
        progress: typeof message.progress === 'number' ? message.progress : 0,
        ...(typeof message.message === 'string' ? { message: message.message } : {}),
      });
      return;
    }
    if (message.type === 'error') {
      clearTimeout(job.timer);
      this.pending.delete(id);
      job.reject(new Error(typeof message.message === 'string' ? message.message : '歌词对齐失败'));
      this.scheduleIdle();
      return;
    }
    if (message.type === 'result') {
      clearTimeout(job.timer);
      this.pending.delete(id);
      job.resolve(message as unknown as AlignResult);
      this.scheduleIdle();
    }
  }

  async run(job: AlignJob, options: { signal?: AbortSignal; onProgress?: (p: AlignProgress) => void } = {}): Promise<AlignResult> {
    await this.ensureStarted();
    if (!this.proc) throw new WhisperUnavailableError('歌词对齐 worker 未运行');
    if (options.signal?.aborted) throw new Error('歌词对齐已取消');
    const id = randomUUID();
    const payload = {
      id,
      audio: job.audio,
      lyrics: job.lyrics,
      ...(job.language !== undefined ? { language: job.language } : {}),
      ...(job.beamSize !== undefined ? { beamSize: job.beamSize } : {}),
      ...(job.separate !== undefined ? { separate: job.separate } : {}),
      ...(job.vad !== undefined ? { vad: job.vad } : {}),
    };
    return new Promise<AlignResult>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        this.kill('SIGKILL');
        reject(new Error(`歌词对齐超时（${Math.round(this.jobTimeoutMs / 60_000)} 分钟）`));
      }, this.jobTimeoutMs);
      const onAbort = (): void => {
        clearTimeout(timer);
        this.pending.delete(id);
        this.kill('SIGTERM');
        reject(new Error('歌词对齐已取消'));
      };
      options.signal?.addEventListener('abort', onAbort, { once: true });
      this.pending.set(id, {
        resolve: (result) => {
          options.signal?.removeEventListener('abort', onAbort);
          resolve(result);
        },
        reject: (error) => {
          options.signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
        ...(options.onProgress ? { onProgress: options.onProgress } : {}),
        timer,
      });
      this.clearIdle();
      try {
        this.proc!.stdin.write(`${JSON.stringify(payload)}\n`);
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }

  private scheduleIdle(): void {
    if (this.closed || this.pending.size > 0) return;
    this.clearIdle();
    this.idleTimer = setTimeout(() => this.close('空闲卸载'), this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  private clearIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
  }

  private kill(signal: NodeJS.Signals = 'SIGTERM'): void {
    if (this.proc) {
      this.proc.kill(signal);
    }
  }

  async close(reason = '关闭'): Promise<void> {
    this.closed = true;
    this.clearIdle();
    if (!this.proc) return;
    const proc = this.proc;
    const error = new Error(`歌词对齐 worker ${reason}`);
    for (const job of this.pending.values()) {
      clearTimeout(job.timer);
      job.reject(error);
    }
    this.pending.clear();
    proc.kill('SIGTERM');
  }
}

/** 按配置复用 worker；模型/设备/分离设置变化时重建。 */
export class AlignWorkerManager {
  private current: { key: string; worker: AlignWorker } | null = null;

  constructor(
    private readonly jobTimeoutMs = DEFAULT_JOB_TIMEOUT_MS,
    private readonly idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
  ) {}

  async get(config: AlignWorkerConfig): Promise<AlignWorker> {
    const key = configKey(config);
    if (this.current?.key === key && !this.current.worker.isClosed()) return this.current.worker;
    if (this.current) await this.current.worker.close('配置变更');
    const python = await resolveWhisperPython(config.python);
    const worker = new AlignWorker(config, python, this.jobTimeoutMs, this.idleTimeoutMs);
    this.current = { key, worker };
    return worker;
  }

  status(): AlignWorkerHello | null {
    return this.current?.worker.status() ?? null;
  }

  async close(): Promise<void> {
    if (this.current) {
      await this.current.worker.close();
      this.current = null;
    }
  }
}
