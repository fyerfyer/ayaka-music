/**
 * 本地音频画像：Essentia MIR 特征 + Discogs-EffNet 风格标签/embedding。
 * 这是 `analyze_track` 的可选增强；依赖缺失时整条链路降级，
 * 不影响元数据优先的原有行为。
 */

export interface AudioGenre {
  label: string;
  probability: number;
}

export interface AudioProfile {
  version: number;
  modelVersion: string;
  clipSeconds: number;
  bpm: number;
  bpmConfidence: number;
  danceability: number;
  loudness: number;
  dynamicComplexity: number;
  onsetRate: number;
  key: string;
  scale: string;
  keyStrength: number;
  genres: AudioGenre[];
  styleTags: string[];
  moods: string[];
  elapsedMs: number;
  /** 1280 维 Discogs-EffNet embedding；不返回给前端/模型文本，只用于候选重排 */
  embedding?: Float32Array;
}

export interface AudioProfileRecord {
  platform: string;
  id: string;
  profile: AudioProfile;
  audioHash: string | null;
  modelVersion: string;
  clipSeconds: number | null;
  analyzedAt: string;
}

/** 0–1 的节奏感分数：BPM / danceability / onset rate 的透明线性组合。 */
export function rhythmScore(profile: Pick<AudioProfile, 'bpm' | 'danceability' | 'onsetRate'>): number {
  const clamp = (value: number): number => Math.max(0, Math.min(1, value));
  const bpmNorm = clamp((profile.bpm - 60) / 120);
  const danceNorm = clamp(profile.danceability / 1.2);
  const onsetNorm = clamp(profile.onsetRate / 8);
  return 0.45 * bpmNorm + 0.35 * danceNorm + 0.2 * onsetNorm;
}

/** 给模型/前端看的精简画像（不含 1280 维 embedding）。 */
export interface AudioProfileSummary {
  bpm: number;
  bpmConfidence: number;
  danceability: number;
  rhythmScore: number;
  energy: number;
  key: string;
  scale: string;
  styleTags: string[];
  moods: string[];
  genres: Array<{ label: string; probability: number }>;
  modelVersion: string;
}

export function summarizeAudioProfile(profile: AudioProfile): AudioProfileSummary {
  return {
    bpm: profile.bpm,
    bpmConfidence: profile.bpmConfidence,
    danceability: profile.danceability,
    rhythmScore: Math.round(rhythmScore(profile) * 1000) / 1000,
    energy: Math.round(Math.max(0, Math.min(1, profile.danceability / 1.2)) * 1000) / 1000,
    key: profile.key,
    scale: profile.scale,
    styleTags: profile.styleTags,
    moods: profile.moods,
    genres: profile.genres.slice(0, 8),
    modelVersion: profile.modelVersion,
  };
}

/** embedding 的余弦相似度（已归一化的向量直接点积；这里仍做归一化兜底）。 */
export function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  const length = Math.min(a.length, b.length);
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < length; i += 1) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  if (na === 0 || nb === 0) return 0;
  return dot / Math.sqrt(na * nb);
}
