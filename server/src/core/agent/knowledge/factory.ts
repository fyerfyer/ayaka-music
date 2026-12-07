/**
 * KnowledgeService 装配：缓存 + 外部 provider 客户端。
 * 配置读取只在这里发生，service 本身可注入替身做单测。
 */
import path from 'node:path';
import type { AyakaConfig } from '../../../config/resolve.js';
import { KnowledgeCache } from './cache.js';
import { createKnowledgeProviders } from './providers/index.js';
import { KnowledgeService } from './service.js';
import type { FetchLike } from './http.js';

export function createKnowledgeService(
  config: AyakaConfig,
  options: { fetchImpl?: FetchLike } = {},
): KnowledgeService {
  const cache = new KnowledgeCache(
    path.join(config.app.dataDir, 'cache', 'knowledge'),
    config.agent.knowledge.cacheTtlHours * 60 * 60 * 1000,
  );
  // provider 客户端构造无网络副作用；始终创建，设置页关闭外部查询时由
  // KnowledgeService.externalEnabled 门控，重新开启无需重启。
  const providers = createKnowledgeProviders(
    cache,
    config.agent.knowledge.timeoutMs,
    options.fetchImpl,
    config.agent.knowledge.cacheTtlHours * 60 * 60 * 1000,
  );
  return new KnowledgeService({
    external: config.agent.knowledge.external,
    providers,
  });
}
