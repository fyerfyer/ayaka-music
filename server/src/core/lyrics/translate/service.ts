import type { MusicItem } from '@ayaka-music-pipe/plugin-sdk';
import type { Library, LyricRow } from '../../library/index.js';
import type { LlmChat, LlmUsage } from '../../llm/gateway.js';
import { getConfig } from '../../../config/index.js';
import { errMessage, statusError } from '../../errors.js';
import { getLogger } from '../../logging.js';
import { isNonLyricLine, parseLrc, toLrc } from '../lrc.js';
import { buildTranslateMessages, TRANSLATE_PROMPT_VERSION } from './prompt.js';
import { alignTranslatedLines, parseTranslatedText, translatedLinesSchema } from './parse.js';
import { chunkPending, mapLimit } from './chunk.js';
import { mapTranslationToAlignment } from './align.js';
import type {
  LyricsTranslationMeta,
  TranslateChunkResult,
  TranslateContext,
  TranslateMode,
} from './types.js';

const logger = getLogger('lyrics');

export type LyricsTranslationLibrary = Pick<
  Library,
  'getLyric' | 'getAlignment' | 'updateLyricTranslation' | 'updateAlignmentTranslation'
>;

export interface LyricsTranslatorDeps<TView> {
  library: LyricsTranslationLibrary;
  llm: LlmChat;
  /** 由 LyricService 注入，避免翻译模块反向依赖歌词服务。 */
  buildView: (row: LyricRow, item: MusicItem, fromCache: boolean) => TView;
  emitView: (item: MusicItem, data: TView) => void;
}

/**
 * 歌词 AI 补翻：
 * - 同一首歌并发调用单飞，共享一轮 LLM 调用；
 * - 默认 fast 关闭 thinking，按纯文本 `编号|译文` 逐行翻译；
 * - 纯文本解析失败才降级结构化 tool calling 一次；
 * - 产物写 tlyric + translation_meta，并按已有对齐锚点同步对齐译文轨。
 */
export class LyricsTranslator<TView> {
  private readonly inflight = new Map<string, Promise<TView>>();

  constructor(private readonly deps: LyricsTranslatorDeps<TView>) {}

  translate(item: MusicItem, force = false): Promise<TView> {
    const key = `${item.platform}:${item.id}`;
    const running = this.inflight.get(key);
    if (running) return running;
    const task = this.run(item, force).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, task);
    return task;
  }

  private async run(item: MusicItem, force: boolean): Promise<TView> {
    const startedAt = performance.now();
    const { library } = this.deps;
    const row = library.getLyric(item.platform, item.id);
    if (!row || !row.lrc) throw statusError(400, '无原文歌词，无法翻译');
    if (row.tlyric && !force) {
      return this.deps.buildView(row, item, true);
    }

    const ai = this.deps.llm.config();
    if (!ai) {
      throw statusError(400, '未配置 AI：请设置 ai.base_url / ai.api_key / ai.model');
    }
    const lines = parseLrc(row.lrc, { duration: item.duration ?? undefined });
    if (lines.length === 0) throw statusError(400, '原文歌词无有效行');
    const translateConfig = getConfig().lyrics.translate;
    const mode = translateConfig.mode;
    const model = translateConfig.model.trim() || ai.model;
    const context: TranslateContext = {
      title: item.title,
      artist: item.artist,
      ...(item.album ? { album: item.album } : {}),
    };

    // 制作名单/纯标点/空行不送去翻译：保留原文既省 token 又避免模型把 credits 当歌词。
    const pending = lines
      .map((line, index) => ({ index, text: line.text }))
      .filter((entry) => entry.text.trim().length > 0 && !isNonLyricLine(entry.text));
    if (pending.length === 0) throw statusError(400, '歌词没有可翻译正文');

    const chunks = chunkPending(pending, translateConfig.maxLinesPerRequest);
    let translatedByIndex = new Map<number, string>();
    const usage: LlmUsage[] = [];
    let lastErr: unknown = null;
    try {
      const results = await mapLimit(chunks, translateConfig.concurrency, (chunk) =>
        this.translateChunk(
          chunk.map((entry) => entry.text),
          context,
          model,
          translateConfig.temperature,
          mode,
        ),
      );
      results.forEach((result, chunkIndex) => {
        usage.push(...result.usage);
        chunks[chunkIndex]!.forEach((entry, index) => {
          translatedByIndex.set(entry.index, result.lines[index]!);
        });
      });
    } catch (err) {
      lastErr = err;
      translatedByIndex = new Map();
    }
    if (translatedByIndex.size !== pending.length) {
      throw statusError(502, `AI 翻译失败: ${errMessage(lastErr ?? new Error('译文行数不匹配'))}`);
    }

    const tlyric = toLrc(
      lines.map((line, index) => ({
        time: line.time,
        text: translatedByIndex.get(index) ?? line.text,
      })),
    );
    const elapsedMs = Math.round(performance.now() - startedAt);
    const translationMeta: LyricsTranslationMeta = {
      model,
      promptVersion: TRANSLATE_PROMPT_VERSION,
      createdAt: new Date().toISOString(),
      mode,
      elapsedMs,
    };
    library.updateLyricTranslation(item.platform, item.id, tlyric, { ...translationMeta });

    const alignment = library.getAlignment(item.platform, item.id);
    if (alignment) {
      const mapped = mapTranslationToAlignment(
        tlyric,
        alignment,
        item.duration ?? undefined,
      );
      library.updateAlignmentTranslation(item.platform, item.id, mapped);
    }

    logger.info(
      {
        platform: item.platform,
        id: item.id,
        lines: pending.length,
        chunks: chunks.length,
        model,
        mode,
        elapsedMs,
        inputTokens: usage.reduce((sum, entry) => sum + (entry.inputTokens ?? 0), 0),
        outputTokens: usage.reduce((sum, entry) => sum + (entry.outputTokens ?? 0), 0),
        reasoningTokens: usage.reduce((sum, entry) => sum + (entry.reasoningTokens ?? 0), 0),
      },
      '歌词翻译完成',
    );

    const updated = library.getLyric(item.platform, item.id)!;
    const data = this.deps.buildView(updated, item, false);
    this.deps.emitView(item, data);
    return data;
  }

  /**
   * 单块翻译：先用普通 chat 输出 `编号|译文`（比 JSON/tool calling 快），
   * 解析失败再用结构化输出兜底一次；两次都拿不到可对齐的编号才报错。
   */
  private async translateChunk(
    texts: string[],
    context: TranslateContext,
    model: string,
    temperature: number,
    mode: TranslateMode,
  ): Promise<TranslateChunkResult> {
    const startedAt = performance.now();
    const usage: LlmUsage[] = [];
    const onUsage = (entry: LlmUsage) => usage.push(entry);
    const timeoutMs = mode === 'quality' ? 120_000 : 60_000;
    let lastErr: unknown = null;
    const messages = buildTranslateMessages(texts, context);

    try {
      const raw = await this.deps.llm.chat(messages, {
        temperature,
        model,
        timeoutMs,
        thinking: mode === 'quality' ? 'enabled' : 'disabled',
        onUsage,
      });
      const aligned = parseTranslatedText(raw, texts.length);
      if (aligned) {
        logger.debug(
          {
            lines: texts.length,
            model,
            mode,
            elapsedMs: Math.round(performance.now() - startedAt),
            via: 'chat',
          },
          '歌词翻译完成',
        );
        return { lines: aligned, usage };
      }
      lastErr = new Error(`翻译结果行数/编号不匹配（期望 ${texts.length}）`);
      logger.warn(
        { lines: texts.length, model, mode },
        '歌词翻译纯文本解析失败，降级结构化输出',
      );
    } catch (err) {
      lastErr = err;
    }

    const repairMessages = buildTranslateMessages(texts, context);
    repairMessages.push({
      role: 'user',
      content:
        `上一次输出无法按编号对齐（期望 ${texts.length} 行）。` +
        '请只返回 JSON 数组，每项 {i,text}，i 从 1 到 ' +
        `${texts.length}，不要遗漏、重复或合并行。`,
    });
    try {
      const raw = await this.deps.llm.complete(translatedLinesSchema, repairMessages, {
        temperature,
        model,
        timeoutMs,
        onUsage,
      });
      const aligned = alignTranslatedLines(raw, texts.length);
      if (aligned) {
        logger.debug(
          {
            lines: texts.length,
            model,
            mode,
            elapsedMs: Math.round(performance.now() - startedAt),
            via: 'tool',
          },
          '歌词翻译完成（结构化兜底）',
        );
        return { lines: aligned, usage };
      }
      lastErr = new Error(`翻译结果行数/编号不匹配（期望 ${texts.length}）`);
    } catch (err) {
      lastErr = err;
    }
    throw lastErr instanceof Error ? lastErr : new Error('AI 翻译失败');
  }
}
