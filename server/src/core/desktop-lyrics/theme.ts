/**
 * Waylyrics 字号覆盖：保留用户选择的基础主题（颜色/背景/间距），
 * 只在文件末尾追加 label 的 font-size，避免重做一套玻璃外观。
 */
export interface DesktopLyricsFontInput {
  fontSize: number;
  secondaryFontSize: number;
}

export interface ResolvedFontSizes {
  fontSize: number;
  secondaryFontSize: number;
}

export function resolveFontSizes(input: DesktopLyricsFontInput): ResolvedFontSizes {
  const fontSize = Math.min(72, Math.max(18, Math.round(input.fontSize)));
  const secondary =
    input.secondaryFontSize > 0
      ? Math.min(72, Math.max(12, Math.round(input.secondaryFontSize)))
      : Math.max(12, Math.round(fontSize * 0.7));
  return { fontSize, secondaryFontSize: secondary };
}

/** 只产生字号覆盖；调用方负责放在基础主题 CSS 之后。 */
export function renderFontOverrideCss(input: DesktopLyricsFontInput): string {
  const { fontSize, secondaryFontSize } = resolveFontSizes(input);
  return `/* ayaka-music-pipe 字号覆盖：不改变基础主题的其他样式。 */
label#above {
  font-size: ${fontSize}px;
}

label#below {
  font-size: ${secondaryFontSize}px;
}
`;
}

/** 基础主题 + 字号覆盖；后者在文件末尾，同优先级下覆盖基础主题的 font-size。 */
export function composeThemeCss(baseCss: string, input: DesktopLyricsFontInput): string {
  return `${baseCss.trimEnd()}\n\n${renderFontOverrideCss(input)}`;
}
