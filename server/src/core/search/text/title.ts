/** 标题文本工具：与平台无关的归一化/核心标题提取。 */

/** 归一化为带空格的检索文本（保留 CJK/拉丁词边界，去掉标点与符号）。 */
export function normalizeSpaced(value: string): string {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, ' ')
    .trim();
}

/** 去掉括号包裹的装饰与常见版本词，得到用于匹配的核心标题。 */
export function coreTitle(title: string): string {
  return normalizeSpaced(
    title
      .replace(/【[^】]*】/g, ' ')
      .replace(/\[[^\]]*\]/g, ' ')
      .replace(/（[^）]*）/g, ' ')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/《([^》]*)》/g, '$1'),
  );
}
