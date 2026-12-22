---
name: anime
description: 动漫 OP/ED / 主题歌检索与季番主题曲发现：用 AnisongDB + AniList + MAL 兜底，再回音源验证；单部番/系列默认找全全部相关歌曲。
parent: music-domains
---

# 动漫 OP/ED 与季番主题曲

## 单部番 / 系列：全部相关歌曲（默认完整目录）

- 用户说某部动漫/系列的歌曲、主题歌、所有 OP/ED/相关歌曲时默认按完整目录处理，只有明确说“推荐几首/代表性的/只要几首”才抽样。先确定番剧及所有季、分割 cour、剧场版/OVA 清单，只查清单内条目；默认收 OP/ED/插入歌，角色歌/OST 仅在用户明确要求时扩展。
- **取主题线索**：先用 `external_search({mode:'search', sources:['anilist','anisongdb'], kind:'anime', query:'番名'})` 确定番剧/别名/MAL id；每季/剧场版用 `external_search({mode:'themes', sources:['mal'], malId})` 取 OP/ED/主题。缺曲名、缺某季主题或 MAL 无数据时，用 `web_search`/`web_search_batch` 找到 Wikipedia/官网/主题歌列表页后用 `web_fetch` 读正文补齐（每项一个 query，第一页够就停，不要用 page=2 当网页翻页）。
- **回音源验证**：多部/多季用 `search_music_batch`，单条曲目用 `search_music`；已知曲名/歌手直接查，未知时用“番名/季 + OP/ED/主题歌”。目标是**可播放的完整版**（完整时长人声 OP/ED/插入歌；排除试听、short/TV size、伴奏、纯音乐、卡拉OK、切片）。
- **停止条件**：找到合格完整可播放版本立即停止该曲目搜索，不继续翻页或补搜；缺失、不匹配、`playable=false` 或仅 TV size/试听时才继续传 `page=2`/`nextPage`、换精准 query、限定平台或 `find_playable_alternative`；**不设硬次数上限**。仍找不到完整版时如实标注“未验证/仅找到 TV size/MV/不可播放”，保留真实最接近条目。
- 输出按番剧/季分组，写清曲名/艺人/版本/来源/可播放性/发布日期（有则写），正文列缺失或未验证部分。

## 季番发现

- 季番任务先确定年份/季度（1 月冬、4 月春、7 月夏、10 月秋）；用户说“最近一季”时按 system prompt 日期推断并说明采用的季度。
- 结构化线索优先：`external_search({mode:'season', sources:['anisongdb','anilist'], year, season, types:['opening','ending'], limit:30})`
  - `season.anisongdb` 提供番剧+主题列表（`songType` 是 `Opening 1`/`Ending 2` 这类前缀，按前缀匹配）；
  - `season.anilist` 提供标题/别名/`idMal`/热度；按 `malId` 或标题合并，用热度排序与补全番名。
  - 当前季可能尚未收录 AnisongDB：使用返回的 `resolvedSeason`/`note` 回退到最近有数据的季度，并在回答中说明；空季度结果不要当作“没有主题曲”。
- 兜底：AnisongDB 为空或缺主题时，取 AniList 前几个有 `idMal` 的候选逐个 `external_search({mode:'themes', sources:['mal'], malId})`；仍空再用 `web_search`/`web_search_batch` 查“<年份> <季度> 新番 OP ED 列表”取线索，对权威结果用 `web_fetch` 读正文，不要重复搜同一番。
- 季番回音源验证同样优先可播放完整版：已拿到曲名/歌手时用 `search_music_batch` 批量验证或逐首 `search_music`；找到合格版本即停，缺失/仅 TV size/不可播时继续精准搜索（不设硬次数上限）；避开钢琴改编、伴奏、切片。
