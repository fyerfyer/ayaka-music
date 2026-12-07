/**
 * 与平台无关的音乐文本信号：术曲/ボカロ 识别、声线粗判等。
 *
 * 这类信号属于“歌曲语义”，不是某个音源的私有规则；放在 core/search 供
 * alternatives、discovery、knowledge 的偏好判断共用，避免多处正则漂移。
 */
export const VOCALOID_RE =
  /术力口|术曲|ボカロ|vocaloid|ボーカロイド|初音ミク|初音未来|鏡音|镜音|巡音|重音テト|可不|星界|flower/i;

export function isVocaloidText(text: string): boolean {
  return VOCALOID_RE.test(text);
}

/** 合成音原曲声线（VOCALOID/UTAU/CeVIO/VoiSona 等）；AI 翻唱单独识别，不在这里硬过滤。 */
export const SYNTHETIC_VOICE_RE =
  /初音ミク|初音未来|ミク|鏡音リン|鏡音レン|巡音ルカ|重音テト|音街ウナ|洛天依|言和|乐正绫|可不|ずんだもん|翻调|调教|ust\+ustx|\b(?:MEIKO|KAITO|GUMI|IA|flower|VoiSona|CeVIO|Synthesizer\s*V|SynthV|UTAU)\b/i;

/** AI 翻唱/人工智能翻唱；用户接受时按翻唱处理，不当作合成音原曲。 */
export const AI_COVER_RE =
  /AI\s*(?:cover|カバー|翻唱)|AI(?:が|で)?歌ってみた|AI\s*(?:歌唱|ボーカル|ボイス)|人工智能翻唱/i;

export function isAiCover(text: string): boolean {
  return AI_COVER_RE.test(text);
}

/**
 * 内置声线线索默认为空：个人向名单只来自品味档案（config/taste/voices.md），
 * core 不硬编码任何歌手名。调用方通过 VoiceHints 传入档案里的名字。
 */
export const DEFAULT_FEMALE_VOICE_HINTS: readonly string[] = [];
export const DEFAULT_MALE_VOICE_HINTS: readonly string[] = [];

export interface VoiceHints {
  female?: readonly string[];
  male?: readonly string[];
  group?: readonly string[];
}

function normalized(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
}

function wordsOf(text: string): Set<string> {
  return new Set(
    text
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean),
  );
}

function matchesHint(hint: string, value: string, words: Set<string>): boolean {
  const normalizedHint = normalized(hint);
  if (!normalizedHint) return false;
  // 拉丁短名按整词匹配，避免 en. 命中 English、IA 命中 piano。
  if (/^[a-z0-9.&' -]+$/i.test(normalizedHint)) {
    // 中文/日文名和拉丁名直接连着写（桃李mafumafu）时没有词边界；
    // 足够长的拉丁名（>=6）再做一次子串兜底。
    if (normalizedHint.length >= 6 && value.includes(normalizedHint)) return true;
    return hint
      .normalize('NFKC')
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .every((token) => words.has(token));
  }
  return value.includes(normalizedHint);
}

function mergedHints(base: readonly string[], extra?: readonly string[]): string[] {
  return [...new Set([...base, ...(extra ?? [])].map((hint) => hint.trim()).filter(Boolean))];
}

/** 文本里是否出现已知男声名字（用于女声意图的合唱/对唱过滤）。 */
export function hasMaleVoiceHint(text: string, hints?: VoiceHints): boolean {
  const value = normalized(text);
  if (!value) return false;
  const words = wordsOf(text);
  return mergedHints(DEFAULT_MALE_VOICE_HINTS, hints?.male).some((hint) =>
    matchesHint(hint, value, words),
  );
}

/** 从标题/艺人文本估计声线；unknown 表示没有足够证据，不要硬判。 */
export function detectVocalGender(
  text: string,
  hints?: VoiceHints,
): 'female' | 'male' | 'unknown' {
  const value = normalized(text);
  if (!value) return 'unknown';
  const words = wordsOf(text);
  const hasHint = (hint: string): boolean => matchesHint(hint, value, words);
  const female = mergedHints(DEFAULT_FEMALE_VOICE_HINTS, hints?.female).some(hasHint);
  const male = mergedHints(DEFAULT_MALE_VOICE_HINTS, hints?.male).some(hasHint);
  if (female && !male) return 'female';
  if (male && !female) return 'male';
  if (/女声|女性|girl|female|少女|おんなのこ/i.test(text)) return 'female';
  if (/男声|男性|male|boy|少年|おとこのこ/i.test(text)) return 'male';
  return 'unknown';
}
