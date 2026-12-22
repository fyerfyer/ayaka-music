import type { SafeFetchUrlDeps } from './safety.js';

export interface WebPageFetcherOptions {
  maxChars?: number;
  timeoutMs?: number;
  maxBytes?: number;
  signal?: AbortSignal;
}

export interface WebPageContent {
  url: string;
  finalUrl: string;
  status: number;
  contentType: string;
  title?: string;
  content: string;
  totalChars: number;
  truncated: boolean;
}

export type WebPageFetcher = (
  url: string,
  options?: WebPageFetcherOptions,
) => Promise<WebPageContent>;

export interface WebPageFetcherDeps extends SafeFetchUrlDeps {
  fetchImpl?: typeof fetch;
}

export type WebFetchProviderId = 'local' | 'auto' | 'tinyfish';

export interface WebFetchProvider {
  readonly id: string;
  fetch(url: string, options?: WebPageFetcherOptions): Promise<WebPageContent>;
}
