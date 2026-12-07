import type { LlmMessage } from '../../llm/gateway.js';
import type { TranslateContext } from './types.js';

/** 翻译 prompt 语义版本：修改提示词/传输格式时递增，写入 translation_meta。 */
export const TRANSLATE_PROMPT_VERSION = 3;

/**
 * 纯文本逐行翻译：输出每行 `编号|译文`，比 JSON 数组少一层结构 token。
 * system 里不放歌名/艺人，保持跨歌曲稳定前缀（DeepSeek 上下文缓存命中）。
 */
const TRANSLATE_SYSTEM_PROMPT =
  '你是一位专业的歌词中文翻译。请把用户给出的歌词逐行翻译成自然、准确的简体中文。\n' +
  '翻译要求：\n' +
  '1. 先通读全部输入，理解叙事、人称、情绪和意象，再逐行翻译；保持用词、称呼、专有名词和重复句一致。\n' +
  '2. 以“听众能理解的自然中文”为目标，优先传达原意和语气，不要逐字硬译；可以调整语序，但不得增删原意或添加解释。\n' +
  '3. 原文的省略、倒装和跨行句要补足成中文里通顺的句子；相邻行语义相连时，中文也要保持连贯，不要为了逐行对齐把句子切成不自然的碎片。\n' +
  '4. 保留原文的重复、口号、拟声、语气词和标点风格；重复出现的句子用相同译法。\n' +
  '5. 英文人名/曲名/专有名词保留原文或使用通行的中文译名；不要翻译成拼音。\n' +
  '6. 已经是中文的行原样返回；空白、纯标点、乐器/音效标记原样返回。\n' +
  '7. 输入是带编号的纯文本，每行 `编号|原文`；输出必须是同样编号、同样行数的纯文本，每行 `编号|译文`。不要合并、拆分、重排行，不要输出解释或 Markdown 代码块。\n\n' +
  '只输出纯文本。';

/** AI 补翻的消息构造：歌曲上下文 + 编号逐行翻译（纯函数，供单测）。 */
export function buildTranslateMessages(
  lines: string[],
  context: TranslateContext = {},
): LlmMessage[] {
  const meta = [
    context.title ? `歌名：${context.title}` : '',
    context.artist ? `艺术家：${context.artist}` : '',
    context.album ? `专辑：${context.album}` : '',
  ].filter(Boolean);
  const numbered = lines.map((text, index) => `${index + 1}|${text}`).join('\n');
  return [
    { role: 'system', content: TRANSLATE_SYSTEM_PROMPT },
    {
      role: 'user',
      content: [meta.join('\n'), numbered].filter(Boolean).join('\n\n'),
    },
  ];
}
