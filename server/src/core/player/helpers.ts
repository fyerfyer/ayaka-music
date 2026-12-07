/** 解析 "mpv 0.34.1-xxx" → [0, 34]。 */
export function parseMpvVersion(versionStr: string): [number, number] {
  const m = versionStr.match(/(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2])] : [0, 0];
}

/**
 * http-header-fields 属性值：["Referer: r", "User-Agent: u"]。
 * 经 set_property 在 loadfile 之前设置（mpv 打开新流时读取），
 * 避开 loadfile per-file options 字符串的逗号转义坑（mpv 0.34 实测踩坑）。
 */
export function buildHttpHeaderFields(headers?: Record<string, string>): string[] {
  return Object.entries(headers ?? {}).map(([k, v]) => `${k}: ${v}`);
}
