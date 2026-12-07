/**
 * Radio Browser API client.
 *
 * Public, key-less API: https://api.radio-browser.info
 * The project asks clients to send a meaningful User-Agent and to avoid
 * hammering a single mirror; `de1` is a stable default.
 */
import type { PluginConfig } from '@ayaka-music-pipe/plugin-sdk';

export const DEFAULT_BASE_URL = 'https://de1.api.radio-browser.info';
export const DEFAULT_TIMEOUT_MS = 10_000;
export const SEARCH_PAGE_SIZE = 30;

export interface RadioBrowserConfig {
  baseUrl: string;
  timeoutMs: number;
}

const DEFAULT_CONFIG: RadioBrowserConfig = {
  baseUrl: DEFAULT_BASE_URL,
  timeoutMs: DEFAULT_TIMEOUT_MS,
};

let current: RadioBrowserConfig = DEFAULT_CONFIG;

function normalizeBaseUrl(value: unknown): string {
  if (value === undefined || value === null || value === '') return DEFAULT_BASE_URL;
  if (typeof value !== 'string') {
    throw new Error('sources.radio-browser.base_url must be an http(s) URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error('sources.radio-browser.base_url must be an http(s) URL');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('sources.radio-browser.base_url must be an http(s) URL');
  }
  return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`;
}

function normalizeTimeout(value: unknown): number {
  if (value === undefined || value === null || value === '') return DEFAULT_TIMEOUT_MS;
  const parsed = typeof value === 'number' ? value : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1_000 || parsed > 60_000) {
    throw new Error('sources.radio-browser.timeout_ms must be an integer between 1000 and 60000');
  }
  return parsed;
}

/** Pure parser used by tests and `configure()`. */
export function parseRadioBrowserConfig(raw: PluginConfig): RadioBrowserConfig {
  return {
    baseUrl: normalizeBaseUrl(raw.base_url),
    timeoutMs: normalizeTimeout(raw.timeout_ms),
  };
}

/** Called by the host before registration with YAML `sources.radio-browser`. */
export function configureRadioBrowser(raw: PluginConfig): void {
  current = parseRadioBrowserConfig(raw);
}

export function radioBrowserConfig(): RadioBrowserConfig {
  return current;
}

export class RadioBrowserError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'RadioBrowserError';
  }
}

function userAgent(): string {
  return 'ayaka-music-pipe-plugin-radio-browser/0.1.0 (+https://github.com/fyerfyer/ayaka-music)';
}

/** Build a deterministic search URL so page/offset handling stays pure. */
export function buildSearchUrl(
  baseUrl: string,
  query: string,
  page: number,
  pageSize = SEARCH_PAGE_SIZE,
): string {
  const url = new URL(`${baseUrl.replace(/\/+$/, '')}/json/stations/search`);
  url.searchParams.set('name', query.trim());
  url.searchParams.set('limit', String(pageSize));
  url.searchParams.set('offset', String(Math.max(0, page - 1) * pageSize));
  url.searchParams.set('hidebroken', 'true');
  url.searchParams.set('order', 'clickcount');
  url.searchParams.set('reverse', 'true');
  return url.toString();
}

function buildStationUrl(baseUrl: string, id: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/json/stations/byuuid/${encodeURIComponent(id)}`;
}

function buildStatsUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/json/stats`;
}

async function getJson(
  url: string,
  options: { timeoutMs: number; signal?: AbortSignal },
): Promise<unknown> {
  const timeout = AbortSignal.timeout(options.timeoutMs);
  const signal = options.signal
    ? AbortSignal.any([options.signal, timeout])
    : timeout;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        accept: 'application/json',
        'user-agent': userAgent(),
      },
      signal,
    });
  } catch (error) {
    if (options.signal?.aborted) throw error;
    if (timeout.aborted) {
      throw new RadioBrowserError(`Radio Browser timed out after ${options.timeoutMs}ms`, {
        cause: error,
      });
    }
    throw new RadioBrowserError('Radio Browser request failed', { cause: error });
  }

  if (!response.ok) {
    const body = await response.text().catch(() => '');
    const detail = body.trim().slice(0, 200);
    throw new RadioBrowserError(
      `Radio Browser HTTP ${response.status}${detail ? `: ${detail}` : ''}`,
    );
  }

  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch (error) {
    throw new RadioBrowserError('Radio Browser returned invalid JSON', { cause: error });
  }
}

export async function searchStations(options: {
  baseUrl: string;
  query: string;
  page: number;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<unknown[]> {
  const url = buildSearchUrl(options.baseUrl, options.query, options.page);
  const payload = await getJson(url, {
    timeoutMs: options.timeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (!Array.isArray(payload)) {
    throw new RadioBrowserError('Radio Browser search returned a non-array payload');
  }
  return payload;
}

export async function fetchStation(options: {
  baseUrl: string;
  id: string;
  timeoutMs: number;
}): Promise<unknown> {
  const payload = await getJson(buildStationUrl(options.baseUrl, options.id), {
    timeoutMs: options.timeoutMs,
  });
  if (Array.isArray(payload)) return payload[0] ?? null;
  return payload;
}

export async function fetchStats(options: {
  baseUrl: string;
  timeoutMs: number;
  signal?: AbortSignal;
}): Promise<Record<string, unknown>> {
  const payload = await getJson(buildStatsUrl(options.baseUrl), {
    timeoutMs: options.timeoutMs,
    ...(options.signal ? { signal: options.signal } : {}),
  });
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    throw new RadioBrowserError('Radio Browser stats returned an unexpected payload');
  }
  return payload as Record<string, unknown>;
}
