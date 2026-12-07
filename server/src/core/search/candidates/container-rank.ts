/**
 * 歌手/频道容器排序：只排序不丢弃。
 *
 * 搜索服务以前对容器做跨平台同名去重，导致官方歌手被同名 B 站小号按来源优先级顶掉。
 * 容器是“人/频道”实体，同名不代表同一个人；这里保留全部结果，只把精确/别名匹配和
 * 作品数/粉丝量更高的实体排到前面。没有明显名字命中时保持原来源交错顺序。
 *
 * 额外信号：
 * - 主名字精确 > 平台别名精确 > “名字 + 频道后缀”（Official/频道/粉丝…）> 其它；
 * - 上传者与账号名不一致（播客粉丝电台常见）扣分，避免粉丝频道压过官方歌手；
 * - 不做平台特判，全部使用 ArtistItem 的通用字段（name/aliases/ownerName/worksCount/fans）。
 */
import type { ArtistItem } from '@ayaka-music-pipe/plugin-sdk';
import { normalizeFolded } from '../text/variants.js';
import { textSimilarity, tokenCoverage } from '../text/similarity.js';

const KNOWN_SUFFIX_RE =
  /^(?:official|channel|ch|music|cover|covers|fans?|fandom|bilibili|bili|yt|youtube|radio|station|tv|studio|project|bot|官方|频道|粉絲|粉丝|搬运|搬運|个人向|個人向|应援|應援|音乐|音樂|电台|電台|歌单|歌單|合集|精选|精選|收藏|循环|循環|冷门|冷門|资源|資源|存档|存檔|非官方|字幕|组|組|频道主)$/i;

function nameScore(item: ArtistItem, q: string): number {
  const primary = normalizeFolded(item.name);
  if (primary === q) return 1;

  const aliases = (item.aliases ?? [])
    .map((value) => normalizeFolded(value))
    .filter((value) => value.length > 0);
  if (aliases.some((value) => value === q)) return 0.9;

  let best = 0;
  for (const name of [primary, ...aliases].filter(Boolean)) {
    if (name.startsWith(q)) {
      const suffix = name.slice(q.length);
      if (KNOWN_SUFFIX_RE.test(suffix)) best = Math.max(best, 0.85);
      else if (/^[a-z0-9]+$/i.test(suffix)) best = Math.max(best, 0.75);
      else best = Math.max(best, 0.6);
    } else if (name.endsWith(q)) {
      const prefix = name.slice(0, -q.length);
      best = Math.max(best, KNOWN_SUFFIX_RE.test(prefix) ? 0.85 : 0.6);
    } else if (name.includes(q)) {
      best = Math.max(best, 0.4);
    }
  }

  const similarity = [primary, ...aliases].length > 0
    ? Math.max(...[primary, ...aliases].map((name) => textSimilarity(q, name)))
    : 0;
  const coverage = [primary, ...aliases].length > 0
    ? Math.max(...[primary, ...aliases].map((name) => tokenCoverage(q, name)))
    : 0;
  return Math.max(best, similarity, coverage * 0.5);
}

/** 上传者是别人（播客粉丝电台常见）时扣分；B 站 ownerName 与名字相同，不触发。 */
function ownerMismatch(item: ArtistItem): boolean {
  const owner = item.ownerName?.trim();
  if (!owner) return false;
  const ownerName = normalizeFolded(owner);
  if (!ownerName) return false;
  const names = [item.name, ...(item.aliases ?? [])]
    .map((value) => normalizeFolded(value))
    .filter((value) => value.length > 0);
  return !names.some(
    (name) => name === ownerName || name.includes(ownerName) || ownerName.includes(name),
  );
}

export function rankContainers(containers: ArtistItem[], query: string): ArtistItem[] {
  if (containers.length < 2) return containers;
  const q = normalizeFolded(query);
  if (!q) return containers;

  // 中文/日文查询优先主名字也是 CJK 的账号；避免“해바라기（向日葵）”这类
  // 外文同名账号仅凭别名和高作品数压过中文/日文主名字。
  const queryHasCjk = /[\u3040-\u30ff\u3400-\u9fff]/u.test(query);
  const scored = containers.map((item, order) => {
    const score = nameScore(item, q);
    const primaryHasCjk = /[\u3040-\u30ff\u3400-\u9fff]/u.test(item.name);
    const scriptBonus = queryHasCjk && primaryHasCjk ? 3 : 0;
    const kindBonus = item.kind === 'artist' ? 8 : item.kind === 'up' ? 4 : 0;
    const signal =
      Math.log10((item.worksCount ?? 0) + 1) * 8 +
      Math.log10((item.fans ?? 0) + 1) * 4 +
      (item.verified ? 4 : 0) +
      scriptBonus +
      kindBonus +
      (ownerMismatch(item) ? -12 : 0);
    return { item, order, score, total: score * 100 + signal };
  });

  // 没有明显名字命中（类别查询/关键词查询）时保持来源交错顺序，不用粉丝量把大盘号顶到前面。
  if (Math.max(...scored.map((entry) => entry.score)) < 0.6) return containers;

  return scored
    .sort((a, b) => b.total - a.total || a.order - b.order)
    .map((entry) => entry.item);
}
