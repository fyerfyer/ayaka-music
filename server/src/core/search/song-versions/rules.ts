/**
 * 歌曲版本词表：伴奏/纯音乐/器乐改编/卡拉OK/教学/切片等。
 * 只做标题/艺术家文本判断，不认识具体平台，也不做音频分析。
 */
export type VersionFlag =
  | 'instrumental'
  | 'karaoke'
  | 'arrangement'
  | 'tutorial'
  | 'cover'
  | 'live'
  | 'remix'
  | 'short'
  | 'clip'
  | 'acoustic'
  | 'spedup'
  | 'slowed';

export const HARD_VERSION_FLAGS: readonly VersionFlag[] = [
  'instrumental',
  'karaoke',
  'arrangement',
  'tutorial',
  'clip',
];

export interface VersionRule {
  flag: VersionFlag;
  re: RegExp;
}

/**
 * 顺序有意义：karaoke/tutorial 先于 instrumental/arrangement，
 * 避免「卡拉OK伴奏」「鼓谱教学」只命中后一个标签。
 */
export const VERSION_RULES: VersionRule[] = [
  {
    flag: 'karaoke',
    re: /\bkaraoke\b|卡拉\s*ok|カラオケ|伴唱|跟唱/i,
  },
  {
    flag: 'tutorial',
    re: /教程|教学|教學|学唱|教唱|鼓谱|鼓譜|总谱|總譜|乐谱|樂譜|曲谱|曲譜|\btab\b|lesson|how\s*to|reaction|解析|扒带|扒帶|drum\s*(?:score|sheet)|谱面|舞台背景|背景自用/i,
  },
  {
    flag: 'instrumental',
    re: /\binstrumental\b|off\s*vocal|\binst\.?(?:\s|$)|(?<![无無])伴奏|纯音乐|純音樂|无人声|無人聲|无主旋律|消音|インスト/i,
  },
  {
    flag: 'arrangement',
    re: /钢琴\s*(?:版|改编|改編|编曲|編曲|曲|演奏|cover)|鋼琴\s*(?:版|改編|编曲|編曲|曲|演奏|cover)|piano\s*(?:ver|version|cover|arrangement|instrumental)|synthesia|吉他\s*(?:版|改编|cover|演奏)|guitar\s*(?:ver|version|cover|arrangement)|口琴\s*(?:版|cover|演奏)|harmonica\s*(?:ver|cover)|八音盒|音樂盒|音乐盒|オルゴール|music\s*box|双排键|雙排鍵|electone|打击乐|打楽器|percussion|马林巴|馬林巴|marimba|演奏版|器乐版|器樂版|純器樂|纯器乐|[【\[（(]\s*(?:钢琴|鋼琴|piano|吉他|guitar|口琴|harmonica|八音盒|音乐盒|オルゴール|music\s*box|小提琴|violin|二胡|萨克斯|saxophone|长笛|長笛|flute|小号|小號|trumpet|鼓|drum)\s*[】\]）)]/i,
  },
  {
    flag: 'cover',
    re: /翻唱|翻自|翻唱版|\bcover\b|covered\s*by|歌ってみた|歌ver|歌版|self\s*cover|試唱|试唱|中文填词|中文填詞|粤语版|粵語版|英文版|multilingual|multi-language/i,
  },
  {
    flag: 'live',
    re: /\blive\b|现场|現場|演唱会|演唱會|生演奏|直播|歌回|歌枠|歌切|concert|tour/i,
  },
  {
    flag: 'remix',
    re: /\bremix\b|\bbootleg\b|mashup|nightcore|rework|\bdj\b|dj\s*版|flip/i,
  },
  {
    flag: 'short',
    re: /\btv\s*size\b|tv\s*サイズ|tv\s*版|\bshort\s*(?:ver|version)?\b|一分钟|1\s*分钟|15\s*秒|30\s*秒/i,
  },
  {
    // 「电台」单独出现不是切片信号（播客频道名/节目标题常见）；裸「talk」也不是
    //（歌曲名 Talk that Talk 会被误杀），只认明确的节目/切片词。
    flag: 'clip',
    re: /切片|片段|杂谈|雜談|访谈|訪談|talk\s*show|脱口秀|radio\s*(?:edit|ver|version)|电台版|電台版|preview|试听|試聽|mv\s*公开|mv\s*公開|告知|teaser|trailer/i,
  },
  {
    flag: 'acoustic',
    re: /acoustic|不插电|不插電|unplugged/i,
  },
  {
    flag: 'spedup',
    re: /sped\s*up|speed\s*up|加速版/i,
  },
  {
    flag: 'slowed',
    re: /slowed|慢速版|reverb/i,
  },
];

export interface VersionInfo {
  flags: VersionFlag[];
  /** 该条目是否属于默认隐藏的硬过滤类别 */
  hard: boolean;
}
