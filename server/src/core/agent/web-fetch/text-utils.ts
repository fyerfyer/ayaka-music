import { sliceTextSafe } from '@ayaka-music-pipe/agent-kit';
import { filterCssNoiseLines } from './css-noise.js';

export const DEFAULT_FETCH_MAX_CHARS = 4000;
export const MAX_FETCH_MAX_CHARS = 6000;
export const MAX_FETCH_SOURCE_CHARS = 12000;
const MIN_FETCH_MAX_CHARS = 500;
const MAX_TITLE_CHARS = 300;

export interface ExtractOptions {
  maxChars?: number;
}

export interface ExtractedContent {
  title?: string;
  content: string;
  totalChars: number;
  truncated: boolean;
}

export function resolveMaxChars(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_FETCH_MAX_CHARS;
  return Math.min(MAX_FETCH_SOURCE_CHARS, Math.max(MIN_FETCH_MAX_CHARS, Math.floor(value)));
}

export function truncateNormalized(text: string, maxChars: number): ExtractedContent {
  const content = sliceTextSafe(text, maxChars);
  return {
    content,
    totalChars: text.length,
    truncated: content.length < text.length,
  };
}

export function cleanInlineText(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .replace(/[\u200b-\u200d\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function cleanTitle(value: string | null | undefined): string | undefined {
  const cleaned = cleanInlineText(value);
  if (!cleaned) return undefined;
  if (cleaned.length <= MAX_TITLE_CHARS) return cleaned;
  return sliceTextSafe(cleaned, MAX_TITLE_CHARS);
}

export function normalizeText(raw: string): string {
  return filterCssNoiseLines(raw)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
