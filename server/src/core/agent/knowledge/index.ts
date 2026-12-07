/**
 * knowledge 模块公共入口：只做 re-export。
 * 实现分别在 service / factory / mapping / season-service / providers。
 */
export { KnowledgeService, type KnowledgeServiceOptions } from './service.js';
export { createKnowledgeService } from './factory.js';
export {
  createKnowledgeProviders,
  type KnowledgeProviders,
} from './providers/index.js';
export type {
  ListenbrainzSimilarArtist,
  ListenbrainzSimilarResult,
} from './providers/listenbrainz.js';
