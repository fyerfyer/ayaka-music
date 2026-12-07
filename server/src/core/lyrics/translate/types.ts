import type { LlmUsage } from '../../llm/gateway.js';

export type TranslateMode = 'fast' | 'quality';

export interface TranslateContext {
  title?: string;
  artist?: string;
  album?: string;
}

export interface LyricsTranslationMeta {
  model: string;
  promptVersion: number;
  createdAt: string;
  mode?: TranslateMode;
  elapsedMs?: number;
}

export interface TranslateChunkResult {
  lines: string[];
  usage: LlmUsage[];
}

export function parseTranslationMeta(raw: string | null): LyricsTranslationMeta | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Partial<LyricsTranslationMeta>;
    if (typeof value.model !== 'string' || typeof value.promptVersion !== 'number') return null;
    return {
      model: value.model,
      promptVersion: value.promptVersion,
      createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
      ...(value.mode === 'fast' || value.mode === 'quality' ? { mode: value.mode } : {}),
      ...(typeof value.elapsedMs === 'number' ? { elapsedMs: value.elapsedMs } : {}),
    };
  } catch {
    return null;
  }
}
