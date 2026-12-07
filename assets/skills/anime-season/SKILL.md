---
name: anime-season
description: 查找最近一季/指定季度动漫 OP/ED 并回音源验证；季番任务先读它。
parent: discovery
---

# 季番 OP/ED 检索流程

1. 先确定用户要的年份/季度（1 月冬、4 月春、7 月夏、10 月秋）；说“最近一季”时按 system prompt 的当前日期推断，并明确告诉用户你采用的是哪一季。
2. 调 `external_search({mode:'season', sources:['anisongdb','anilist'], year, season, types:['opening','ending'], limit:30})`：
   - `season.anisongdb` 是番剧 + 主题列表；
   - `season.anilist` 是番剧标题/synonyms/idMal/热度；
   - `season.resolvedSeason`/`note` 会说明 AnisongDB 当前季未收录时的回退。
3. 合并：
   - 以 AnisongDB 的 `themes` 为主；
   - 用 AniList 的 `popularity` 排序、`title`/`aliases` 补全番名，按 `malId` 或标题对齐；
   - 只保留 `types` 指定的 OP/ED。
4. 如果 AnisongDB 为空或缺主题：
   - 取 AniList 前 3-5 个有 `idMal` 的候选；
   - 逐个调 `external_search({mode:'themes', sources:['mal'], malId})` 取 OP/ED；
   - 仍为空再用 `web_search({query:'<年份> <季度> 新番 OP ED 列表', timeRange:'year'})` 取线索。
5. 只对热度前 3-5 部目标番剧，每部用 `search_music` 验证 1-2 首 OP/ED；优先官方音源/完整版，视频源优先官方 MV/完整版/TV size，避开钢琴改编。不要对整季每部番逐首搜，否则一轮会膨胀到十几次工具调用。
6. VIP/不可播放的用 `find_playable_alternative` 找播客/视频替代，并标注版本。
7. 最终用 `present_recommendations` 按番剧分组，每组说明“番名 + 曲名 + 艺人 + 来源 + 可播放性 + 发布日期（有则写）”。
