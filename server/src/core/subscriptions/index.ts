export { SubscriptionStore } from './store.js';
export { SubscriptionService, type SubscriptionServiceDeps } from './service.js';
export {
  SubscriptionPoller,
  targetOf,
  type PollResult,
  type SubscriptionPollerDeps,
} from './poller.js';
export {
  SubscriptionBrowseService,
  type SubscriptionBrowseDeps,
  type SubscriptionBrowseInput,
  type SubscriptionBrowseResult,
} from './browse.js';
export {
  SubscriptionDiscoveryService,
  type DiscoveryDeps,
  type DiscoveryInput,
} from './discovery/index.js';
export { classifySubscriptionItem, findDuplicate, musicRatio } from './dedupe.js';
export type {
  AddSubscriptionInput,
  DiscoveredChannel,
  DiscoveryDiagnostics,
  DiscoveryResult,
  SubscriptionDiscoveryConfig,
  SubscriptionGroupRow,
  SubscriptionGroupView,
  SubscriptionOverview,
  SubscriptionRow,
  SubscriptionServiceConfig,
  SubscriptionUpdateKind,
  SubscriptionUpdateRow,
  SubscriptionUpdateView,
  SubscriptionView,
} from './types.js';
