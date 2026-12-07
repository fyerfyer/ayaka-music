/**
 * 外部 provider 的文本归一化：NFKC + 小写 + 片假名→平假名 + μ→mu + 去标点。
 * 只用于缓存 key / 标题匹配，不用于展示。
 */
export function normalizeKbText(input: string): string {
  let text = input.normalize('NFKC').toLowerCase();
  text = text.replace(/[μµ]/g, 'mu');
  // 片假名 → 平假名（排除 ヵ/ヶ：虹ヶ咲 的 ヶ 不能变成 ゖ）
  text = text.replace(/[\u30a1-\u30f4\u30f7-\u30fa]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0x60),
  );
  return text.replace(/[\s\p{P}\p{S}]+/gu, '');
}
