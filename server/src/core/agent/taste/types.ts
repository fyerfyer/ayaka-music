/** 品味档案：手动 Markdown + 自动收听画像。 */

export interface TasteManualDocs {
  profile: string;
  artists: string;
  scenes: string;
  /** 声线备注（voices.md）；可选，用户目录同名覆盖。 */
  voices: string;
  files: string[];
}

export interface TasteExclusions {
  synthetic: boolean;
  instrumental: boolean;
  clip: boolean;
  live: boolean;
  /** 只在明确写「不要男声/排除男声」时为 true；「女声为主但不排斥某某」不算。 */
  male: boolean;
  slowBallad: boolean;
}

export interface TasteAutoArtist {
  name: string;
  count: number;
  /** 时间衰减后的亲和度，归一化 0–1 */
  score: number;
}

export interface TasteAutoTrack {
  platform: string;
  id: string;
  title: string;
  artist: string;
  /** 最近播放时间（ISO/SQLite 文本）；点赞/踩条目没有 */
  playedAt?: string;
  /** 本地音频画像的 top style tags；没有分析时缺省 */
  styles?: string[];
  bpm?: number;
}

export interface TasteAutoProfile {
  topArtists: TasteAutoArtist[];
  recentTracks: TasteAutoTrack[];
  liked: TasteAutoTrack[];
  disliked: TasteAutoTrack[];
  audio: {
    bpmMedian?: number;
    styles: string[];
    moods: string[];
    analyzed: number;
    /** 点赞曲自己的风格标签，作为发现时的风格锚点 */
    likedStyles: string[];
  };
}

export interface TasteProfile {
  manual: TasteManualDocs;
  /** artists.md 的 `## 名字`，按出现顺序。 */
  favoriteArtists: string[];
  /** artists.md 的 `- 别名：A、B`；用于发现时补充关联搜索。 */
  artistAliases: Record<string, string[]>;
  /** voices.md + 内置声线名单，用于女声意图的已知男声过滤。 */
  voiceHints: {
    female: string[];
    male: string[];
    group: string[];
    /** 女声意图下仍保留的男声（优先级高于 male）。 */
    exceptions: string[];
  };
  /** 手动档案里的男声例外（如男声例外）。 */
  maleExceptions: string[];
  exclusions: TasteExclusions;
  explorationRatio: number;
  maxPerArtist: number;
  coreSummary: string;
  auto: TasteAutoProfile;
}

export interface TasteLoadOptions {
  dirs: string[];
  /** 用户配置里的默认探索比例/单艺人上限；文档未写时使用。 */
  explorationRatio?: number;
  maxPerArtist?: number;
}
