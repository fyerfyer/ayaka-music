---
name: anime
description: 动漫 OP/ED / 主题歌检索与季番主题曲发现：用 AnisongDB + AniList + MAL 兜底，再回音源验证。
parent: music-domains
---

# 动漫 OP/ED 与季番主题曲

- 季番任务先确定年份/季度（1 月冬、4 月春、7 月夏、10 月秋）；用户说“最近一季”时按 system prompt 日期推断并说明采用的季度。
- 结构化线索：`external_search({mode:'season', sources:['anisongdb','anilist'], year, season, types:['opening','ending'], limit:30})`
  - `season.anisongdb` 提供番剧+主题列表（`songType` 是 `Opening 1`/`Ending 2` 这类前缀，按前缀匹配）；
  - `season.anilist` 提供标题/别名/`idMal`/热度；按 `malId` 或标题合并，用热度排序与补全番名。
  - 当前季可能尚未收录 AnisongDB：使用返回的 `resolvedSeason`/`note` 回退到最近有数据的季度，并在回答中说明；空季度结果不要当作“没有主题曲”。
- 兜底：AnisongDB 为空或缺主题时，取 AniList 前几个有 `idMal` 的候选逐个 `external_search({mode:'themes', sources:['mal'], malId})`；仍空再用 `web_search` 搜“<年份> <季度> 新番 OP ED 列表”取线索。
- 回音源验证：按用户要求范围或热度前几部，用 `search_music` 查具体曲名/番名；优先官方/完整版/TV size 的合适版本，避开钢琴改编、伴奏、切片。VIP/不可播走 `find_playable_alternative`。
- 非季番的动漫主题歌/某番歌曲：先用 `web_search` 或 `external_search({mode:'themes', sources:['mal'] | ['anisongdb']})` 拿曲名，再逐首 `search_music`；找全某作品/系列主题歌时遵循 `music-domains` 的完整目录规则。
- 输出按番剧分组，写清曲名/艺人/版本/来源/可播放性/发布日期（有则写）。
