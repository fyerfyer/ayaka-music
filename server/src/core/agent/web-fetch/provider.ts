import { UnsafeUrlError, assertSafeFetchUrlShape } from './safety.js';
import { createWebPageFetcher } from './fetch.js';
import { createTinyFishWebFetchProvider } from './tinyfish.js';
import type { WebFetchProvider, WebPageFetcher } from './types.js';

export interface ResolveWebFetchProviderDeps {
  /** 测试注入本地抓取器（默认真实 createWebPageFetcher()）。 */
  localFetch?: WebPageFetcher;
  /** 测试注入 TinyFish HTTP fetch。 */
  tinyfishFetchImpl?: typeof fetch;
  /** 测试注入静态 URL 安全校验（默认 assertSafeFetchUrlShape）。 */
  assertSafeUrl?: (url: string) => Promise<unknown> | unknown;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function createLocalProvider(fetchPage: WebPageFetcher): WebFetchProvider {
  return {
    id: 'local',
    fetch: (url, options) => fetchPage(url, options),
  };
}

function createAutoProvider(
  local: WebFetchProvider,
  remote: WebFetchProvider | null,
  assertSafeUrl: (url: string) => Promise<unknown> | unknown,
): WebFetchProvider {
  return {
    id: 'auto',
    async fetch(url, options) {
      // 静态安全校验失败（本机/私网/凭证/非法 URL）绝不 fallback 到第三方远端。
      await assertSafeUrl(url);
      let localError: unknown;
      try {
        const page = await local.fetch(url, options);
        if (page.content.trim().length > 0 || !remote) return page;
        localError = new Error('本地抓取结果为空');
      } catch (err) {
        if (err instanceof UnsafeUrlError) throw err;
        if (options?.signal?.aborted || !remote) throw err;
        localError = err;
      }
      try {
        return await remote.fetch(url, options);
      } catch (err) {
        if (options?.signal?.aborted) throw err;
        throw new Error(
          `网页抓取失败：本地 ${errorMessage(localError)}；TinyFish ${errorMessage(err)}`,
        );
      }
    },
  };
}

/**
 * 按 settings（agent.webfetch.provider / agent.webfetch.api_key）解析网页读取 provider。
 * - local：本地安全校验 + linkedom/Readability 提取；
 * - tinyfish：需 API Key，否则返回 null；
 * - auto：先本地，失败/空正文且配置了 key 时回退 TinyFish；无 key 等同 local；
 * - 未知 provider 抛错。
 */
export function resolveWebFetchProvider(
  getSetting: (key: string) => string | null,
  deps: ResolveWebFetchProviderDeps = {},
): WebFetchProvider | null {
  const providerId = getSetting('agent.webfetch.provider') ?? 'local';
  const apiKey = getSetting('agent.webfetch.api_key') ?? '';
  const localFetch = deps.localFetch ?? createWebPageFetcher();
  const local = createLocalProvider(localFetch);
  const makeRemote = (): WebFetchProvider | null =>
    apiKey
      ? createTinyFishWebFetchProvider({
          apiKey,
          ...(deps.tinyfishFetchImpl ? { fetchImpl: deps.tinyfishFetchImpl } : {}),
        })
      : null;

  if (providerId === 'local') return local;
  if (providerId === 'tinyfish') return makeRemote();
  if (providerId === 'auto') {
    return createAutoProvider(local, makeRemote(), deps.assertSafeUrl ?? assertSafeFetchUrlShape);
  }
  throw new Error(`未知 agent.webfetch.provider: ${providerId}`);
}
