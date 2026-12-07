import type { ConfigStore } from '../../config/index.js';
import type { AudioProfileService } from '../../core/audio/index.js';
import type { AgentService } from '../../core/agent/service.js';
import type { RunStore } from '../../core/agent/run/store.js';
import type { ThreadStore } from '../../core/agent/threads.js';
import type { DesktopLyricsBridge } from '../../core/desktop-lyrics/index.js';
import type { Downloader } from '../../core/downloader/index.js';
import type { Library } from '../../core/library/index.js';
import type { LocalLibraryService } from '../../core/local/service.js';
import type { CacheMaintenanceService } from '../../core/maintenance/index.js';
import type { LyricsBatchService } from '../../core/lyrics/batch.js';
import type { LlmChat } from '../../core/llm/gateway.js';
import type { LyricService } from '../../core/lyrics/service.js';
import type { MprisBridge } from '../../core/mpris.js';
import type { PlaybackService } from '../../core/playback/index.js';
import type { PluginManager } from '../../core/plugin-host/index.js';
import type { SearchService } from '../../core/search/sources/service.js';
import type { SubscriptionBrowseService } from '../../core/subscriptions/browse.js';
import type { SubscriptionDiscoveryService } from '../../core/subscriptions/discovery/index.js';
import type { SubscriptionService } from '../../core/subscriptions/service.js';
import type { TaskQueueMode } from '../../core/tasks/index.js';

export interface RouteDeps {
  manager: PluginManager;
  search: SearchService;
  subscriptions: {
    service: SubscriptionService;
    discovery: SubscriptionDiscoveryService;
    browse: SubscriptionBrowseService;
  };
  playback: PlaybackService;
  library: Library;
  local: LocalLibraryService;
  downloader: Downloader;
  configStore: ConfigStore;
  llm: LlmChat;
  lyrics: LyricService;
  lyricsBatch: LyricsBatchService;
  audio: AudioProfileService;
  desktopLyrics: DesktopLyricsBridge;
  maintenance: Pick<CacheMaintenanceService, 'run' | 'snapshot'>;
  mpris: Pick<MprisBridge, 'status'>;
  agent: {
    service: AgentService;
    threads: ThreadStore;
    runStore: RunStore;
    llm: LlmChat;
  };
  /** 队列模式与真实 Redis 探活（health 展示用） */
  queueStatus: () => Promise<{ mode: TaskQueueMode; ready: boolean }>;
}
