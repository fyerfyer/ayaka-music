/**
 * 音频画像 Python 侧车编排：Essentia MIR + Discogs-EffNet ONNX。
 *
 * 依赖与模型都是可选的：
 * - `essentia`（约 14MB）+ 已存在的 `onnxruntime`；
 * - `effnet.onnx`（约 18MB）+ genre labels，首次从 hf-mirror 下载到 dataDir/models。
 * 任一缺失时状态接口返回 available=false，工具层降级为元数据画像。
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from '../../config/index.js';
import type { AudioGenre, AudioProfile } from './types.js';

const AUDIO_SCRIPT = fileURLToPath(
  new URL('../../../../assets/skills/discovery/scripts/analyze_track.py', import.meta.url),
);
const MODEL_FILES = [
  {
    name: 'effnet.onnx',
    url: 'https://hf-mirror.com/Heyian/discogs-effnet-onnx/resolve/main/discogs-effnet-bsdynamic-1.onnx',
    minBytes: 1_000_000,
  },
  {
    name: 'genre.json',
    url: 'https://hf-mirror.com/Heyian/discogs-effnet-onnx/resolve/main/genre_discogs400-discogs-effnet-1.json',
    minBytes: 1_000,
  },
] as const;

export class AudioAnalysisUnavailableError extends Error {}

export function defaultAudioModelDir(): string {
  return path.join(getConfig().app.dataDir, 'models', 'discogs-effnet');
}

const PYTHON_PROBE_TTL_MS = 5 * 60 * 1000;
let pythonCache: { at: number; value: string } | null = null;
let pythonErrorCache: { at: number; message: string } | null = null;

export async function resolveAudioPython(override = '', options: { force?: boolean } = {}): Promise<string> {
  const configured = override.trim();
  if (configured) return configured;
  const now = Date.now();
  if (!options.force) {
    if (pythonCache && now - pythonCache.at < PYTHON_PROBE_TTL_MS) return pythonCache.value;
    if (pythonErrorCache && now - pythonErrorCache.at < PYTHON_PROBE_TTL_MS) {
      throw new AudioAnalysisUnavailableError(pythonErrorCache.message);
    }
  }
  const ok = await new Promise<boolean>((resolve) => {
    execFile(
      'python3',
      ['-c', 'import essentia.standard, onnxruntime'],
      { timeout: 20_000 },
      (err) => resolve(!err),
    );
  });
  if (ok) {
    pythonCache = { at: now, value: 'python3' };
    pythonErrorCache = null;
    return 'python3';
  }
  const message =
    '未找到音频分析环境：pip install essentia onnxruntime，或在 config/ayaka.yaml 的 audio.analysis.python 指定解释器';
  pythonErrorCache = { at: now, message };
  throw new AudioAnalysisUnavailableError(message);
}

export interface AudioAnalysisStatus {
  /** null = 未探测（设置页不应为了状态展示而 import Essentia） */
  available: boolean | null;
  enabled: boolean;
  python: string | null;
  modelDir: string;
  modelReady: boolean;
  error?: string;
}

export function audioModelReady(modelDir = defaultAudioModelDir()): boolean {
  return MODEL_FILES.every((file) => {
    try {
      const target = path.join(modelDir, file.name);
      return fs.statSync(target).isFile() && fs.statSync(target).size >= file.minBytes;
    } catch {
      return false;
    }
  });
}

async function downloadFile(url: string, target: string): Promise<void> {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const buffer = Buffer.from(await response.arrayBuffer());
  const tmp = `${target}.part`;
  fs.writeFileSync(tmp, buffer);
  fs.renameSync(tmp, target);
}

/** 首次使用下载模型；失败抛错，由状态接口/工具层降级。 */
export async function ensureAudioModel(modelDir = defaultAudioModelDir()): Promise<string> {
  fs.mkdirSync(modelDir, { recursive: true });
  for (const file of MODEL_FILES) {
    const target = path.join(modelDir, file.name);
    if (fs.existsSync(target) && fs.statSync(target).size >= file.minBytes) continue;
    try {
      await downloadFile(file.url, target);
    } catch (err) {
      throw new AudioAnalysisUnavailableError(
        `Discogs-EffNet 模型下载失败（${file.name}）：${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  const license = path.join(modelDir, 'MODEL_LICENSE.txt');
  if (!fs.existsSync(license)) {
    fs.writeFileSync(
      license,
      [
        'Discogs-EffNet (discogs-effnet-bsdynamic-1)',
        'Copyright (c) Universitat Pompeu Fabra (MTG).',
        'Licensed under CC BY-NC-SA 4.0 — non-commercial use only.',
        'Source: https://essentia.upf.edu/models.html',
        'Mirror: https://hf-mirror.com/Heyian/discogs-effnet-onnx',
        'The model is not bundled; users are responsible for complying with its license.',
      ].join('\n'),
    );
  }
  return modelDir;
}

export async function audioStatus(
  pythonOverride = '',
  modelDir = defaultAudioModelDir(),
  options: { force?: boolean } = {},
): Promise<AudioAnalysisStatus> {
  try {
    const python = await resolveAudioPython(pythonOverride, options);
    const ready = audioModelReady(modelDir);
    return { available: true, enabled: true, python, modelDir, modelReady: ready };
  } catch (err) {
    return {
      available: false,
      enabled: true,
      python: null,
      modelDir,
      modelReady: audioModelReady(modelDir),
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

interface RawAudioProfile {
  version?: number;
  modelVersion?: string;
  clipSeconds?: number;
  bpm?: number;
  bpmConfidence?: number;
  danceability?: number;
  loudness?: number;
  dynamicComplexity?: number;
  onsetRate?: number;
  key?: string;
  scale?: string;
  keyStrength?: number;
  genres?: AudioGenre[];
  styleTags?: string[];
  moods?: string[];
  elapsedMs?: number;
  embedding?: string;
}

function decodeEmbedding(base64: string | undefined): Float32Array | undefined {
  if (!base64) return undefined;
  const buffer = Buffer.from(base64, 'base64');
  if (buffer.byteLength < 4 || buffer.byteLength % 4 !== 0) return undefined;
  const copy = new ArrayBuffer(buffer.byteLength);
  new Uint8Array(copy).set(buffer);
  return new Float32Array(copy);
}

export interface AnalyzeAudioOptions {
  python: string;
  modelDir?: string;
  clipSeconds?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** 分析一个本地音频文件；失败抛错，调用方保留元数据画像。 */
export function analyzeAudioFile(audioPath: string, options: AnalyzeAudioOptions): Promise<AudioProfile> {
  const modelDir = options.modelDir ?? defaultAudioModelDir();
  const args = [
    AUDIO_SCRIPT,
    audioPath,
    '--model-dir', modelDir,
    ...(options.clipSeconds && options.clipSeconds > 0 ? ['--clip-seconds', String(options.clipSeconds)] : []),
  ];
  return new Promise((resolve, reject) => {
    execFile(
      options.python,
      args,
      {
        timeout: options.timeoutMs ?? 180_000,
        maxBuffer: 8 * 1024 * 1024,
        ...(options.signal ? { signal: options.signal } : {}),
      },
      (err, stdout, stderr) => {
        if (err) {
          const detail = stderr.trim().slice(-600) || err.message;
          reject(new AudioAnalysisUnavailableError(`音频分析失败: ${detail}`));
          return;
        }
        let raw: RawAudioProfile;
        try {
          raw = JSON.parse(stdout) as RawAudioProfile;
        } catch {
          reject(new AudioAnalysisUnavailableError('音频分析响应解析失败'));
          return;
        }
        const embedding = decodeEmbedding(raw.embedding);
        resolve({
          version: raw.version ?? 1,
          modelVersion: raw.modelVersion ?? 'discogs-effnet-bsdynamic-1',
          clipSeconds: raw.clipSeconds ?? 0,
          bpm: Number(raw.bpm ?? 0),
          bpmConfidence: Number(raw.bpmConfidence ?? 0),
          danceability: Number(raw.danceability ?? 0),
          loudness: Number(raw.loudness ?? 0),
          dynamicComplexity: Number(raw.dynamicComplexity ?? 0),
          onsetRate: Number(raw.onsetRate ?? 0),
          key: raw.key ?? '',
          scale: raw.scale ?? '',
          keyStrength: Number(raw.keyStrength ?? 0),
          genres: Array.isArray(raw.genres) ? raw.genres : [],
          styleTags: Array.isArray(raw.styleTags) ? raw.styleTags : [],
          moods: Array.isArray(raw.moods) ? raw.moods : [],
          elapsedMs: Number(raw.elapsedMs ?? 0),
          ...(embedding ? { embedding } : {}),
        });
      },
    );
  });
}
