/** 清理 Readability/纯文本中泄漏的 CSS 规则块与零宽字符。 */
const CSS_AT_RULE =
  /^@(?:media|supports|keyframes|font-face|import|charset|namespace|layer|container|property|page|document|scope|viewport|counter-style|font-feature-values)\b/i;

const CSS_TAG_SELECTOR =
  /^(?:html|body|div|span|p|a|img|table|thead|tbody|tfoot|tr|td|th|ul|ol|li|h[1-6]|pre|code|blockquote|section|article|header|footer|nav|main|aside|form|label|input|button|select|textarea)$/i;

const CSS_SELECTOR_TOKEN =
  /^(?:\*|[a-z][a-z0-9-]*|[.#][A-Za-z_-][A-Za-z0-9_-]*)(?:[.#][A-Za-z_-][A-Za-z0-9_-]*|:(?:[a-z-]+(?:\([^)]*\))?)|\[[^\]]+\])*$/;

function braceDelta(line: string): number {
  let delta = 0;
  for (const char of line) {
    if (char === '{') delta += 1;
    else if (char === '}') delta -= 1;
  }
  return delta;
}

function isCssSelectorToken(token: string): boolean {
  return CSS_SELECTOR_TOKEN.test(token);
}

function isCssSelector(selector: string): boolean {
  const text = selector.trim();
  if (!text || text.length > 200 || /[{}\n]/.test(text)) return false;
  if (/^[A-Za-z][A-Za-z0-9-]*$/.test(text)) return CSS_TAG_SELECTOR.test(text);
  // 普通英文句子不含这些 CSS 特征，不应被当作选择器。
  if (!/[.#:[\]>*+~]/.test(text)) return false;
  const tokens = text
    .replace(/\s*[>+~,]\s*/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return false;
  return tokens.every(isCssSelectorToken);
}

function looksLikeOneLineCssRule(line: string): boolean {
  if (CSS_AT_RULE.test(line) && line.includes('{') && line.endsWith('}')) return true;
  const match = /^([^{}]+)\{([^{}]*)\}$/.exec(line);
  if (!match) return false;
  const selector = (match[1] ?? '').trim();
  const body = (match[2] ?? '').trim();
  return Boolean(selector && body && isCssSelector(selector) && body.includes(':'));
}

function looksLikeCssBlockLine(line: string): boolean {
  if (!line || line.includes('{') || line.includes('}')) return true;
  if (line.includes(';')) return true;
  if (/^(?:--[a-z0-9-]+|[a-z-]+)\s*:/.test(line)) return true;
  if (line.startsWith('@') || line.startsWith('/*') || line.startsWith('*')) return true;
  return false;
}

/** 逐行清理零宽字符/空白并剔除泄漏的 CSS 规则块；保留空行供上层折叠。 */
export function filterCssNoiseLines(raw: string): string[] {
  const output: string[] = [];
  let cssDepth = 0;
  let cssLines = 0;

  for (const originalLine of raw.replace(/\r\n?/g, '\n').split('\n')) {
    const line = originalLine
      .replace(/[\u200b-\u200d\ufeff]/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (cssDepth > 0) {
      // 未闭合的泄漏 CSS 不能吞掉后续正文：遇到不像 CSS 的行或超过块行数上限就提前退出 CSS 状态。
      if (looksLikeCssBlockLine(line) && cssLines < 120) {
        cssLines += 1;
        cssDepth = Math.max(0, cssDepth + braceDelta(line));
        if (cssDepth === 0) {
          output.push('');
          cssLines = 0;
        }
        continue;
      }
      cssDepth = 0;
      cssLines = 0;
    }
    if (!line) {
      output.push('');
      continue;
    }
    if (CSS_AT_RULE.test(line) && line.includes('{')) {
      cssDepth = Math.max(0, braceDelta(line));
      cssLines = cssDepth > 0 ? 1 : 0;
      if (cssDepth === 0) output.push('');
      continue;
    }
    if (line.endsWith('{') && isCssSelector(line.slice(0, -1))) {
      cssDepth = Math.max(0, braceDelta(line));
      cssLines = cssDepth > 0 ? 1 : 0;
      if (cssDepth === 0) output.push('');
      continue;
    }
    if (looksLikeOneLineCssRule(line)) {
      output.push('');
      continue;
    }
    output.push(line);
  }

  return output;
}
