/**
 * Golden set：搜索、季番与 VIP 替代。
 *
 * 搜索 case 用 searchQuery 模拟 Agent 的检索词；不绑定具体曲目（曲库会变）。
 */
export type GoldenCategory =
  | 'lovelive'
  | 'anime-band'
  | 'vtuber'
  | 'utaite'
  | 'jpop'
  | 'vocaloid'
  | 'anime-season'
  | 'alternative';

export interface GoldenSeasonExpectation {
  year?: number;
  season?: 'winter' | 'spring' | 'summer' | 'fall';
  minAnime?: number;
  minThemes?: number;
}

export interface GoldenAlternativeExpectation {
  title: string;
  artist?: string;
  preference?: 'original' | 'cover' | 'any';
  expectPlatforms?: string[];
  minCandidates?: number;
}

export interface GoldenCase {
  id: string;
  category: GoldenCategory;
  query: string;
  /** 实际搜索用的 query；缺省用 query */
  searchQuery?: string;
  /** 至少加载其中一个平台才跑该 case；离线或未装对应插件时跳过而不是失败 */
  requiresPlatforms?: string[];
  /** 期望出现在 search_music 前 10 的标题/艺人（任一命中即 query hit） */
  expectTitles?: string[];
  expectArtists?: string[];
  searchType?: 'music' | 'podcast';
  season?: GoldenSeasonExpectation;
  alternative?: GoldenAlternativeExpectation;
}

export const GOLDEN_CASES: GoldenCase[] = [
  {
    id: 'lovelive-muse',
    category: 'lovelive',
    query: "μ's 的歌",
    searchQuery: "Snow halation μ's",
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['Snow halation', 'START:DASH!!', '僕らは今のなかで'],
  },
  {
    id: 'lovelive-aqours',
    category: 'lovelive',
    query: 'Aqours 的歌',
    searchQuery: 'Aqours 君のこころは輝いてるかい?',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['君のこころは輝いてるかい?', 'HAPPY PARTY TRAIN', '恋になりたいAQUARIUM'],
  },
  {
    id: 'lovelive-nijigasaki',
    category: 'lovelive',
    query: '虹咲 推荐',
    searchQuery: '虹咲 NEO SKY, NEO MAP!',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['NEO SKY, NEO MAP!', '虹色Passions!', 'Dream with You'],
  },
  {
    id: 'anime-band-kessoku',
    category: 'anime-band',
    query: '孤独摇滚 结束乐队',
    searchQuery: '結束バンド 青春コンプレックス',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['青春コンプレックス', '星座になれたら', 'ギターと孤独と蒼い惑星'],
  },
  {
    id: 'anime-band-togenashi',
    category: 'anime-band',
    query: 'ガールズバンドクライ トゲナシトゲアリ',
    searchQuery: 'トゲナシトゲアリ 名もなき何もかも',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['名もなき何もかも', '空の箱', '嘘じゃない'],
  },
  {
    id: 'vtuber-suisei',
    category: 'vtuber',
    query: '星街すいせい 推荐',
    searchQuery: '星街すいせい Stellar Stellar',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['Stellar Stellar', 'GHOST', 'ビビデバ'],
  },
  {
    id: 'utaite-kano',
    category: 'utaite',
    query: '鹿乃 的歌',
    searchQuery: '鹿乃 ハロ/ハワユ',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['ハロ/ハワユ', '小夜子'],
  },
  {
    id: 'jpop-yoasobi',
    category: 'jpop',
    query: 'YOASOBI 推荐',
    searchQuery: 'YOASOBI 夜に駆ける',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['夜に駆ける', '群青', 'アイドル'],
  },
  {
    id: 'jpop-ado',
    category: 'jpop',
    query: 'Ado 的歌',
    searchQuery: 'Ado うっせぇわ',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['うっせぇわ', '唱', '踊'],
  },
  {
    id: 'vocaloid-miku-senbonzakura',
    category: 'vocaloid',
    query: '初音ミク 千本桜 翻唱',
    searchQuery: '千本桜 歌ってみた',
    requiresPlatforms: ['netease-music', 'bilibili'],
    expectTitles: ['千本桜'],
  },
  {
    id: 'season-current',
    category: 'anime-season',
    query: '最近一季的动漫 OP',
    season: { minAnime: 5, minThemes: 5 },
  },
  {
    id: 'season-summer-2026',
    category: 'anime-season',
    query: '2026 夏季番 OP',
    season: { year: 2026, season: 'summer', minAnime: 10, minThemes: 10 },
  },
  {
    id: 'alternative-snow-halation',
    category: 'alternative',
    query: 'Snow halation VIP 替代',
    alternative: {
      title: 'Snow halation',
      artist: "μ's",
      preference: 'any',
      expectPlatforms: ['netease-podcast', 'bilibili'],
      minCandidates: 1,
    },
  },
  {
    id: 'alternative-ado-show',
    category: 'alternative',
    query: 'Ado 唱 VIP 替代',
    alternative: {
      title: '唱',
      artist: 'Ado',
      preference: 'any',
      expectPlatforms: ['netease-podcast', 'bilibili', 'netease-music'],
      minCandidates: 1,
    },
  },

];
