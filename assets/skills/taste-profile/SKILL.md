---
name: taste-profile
description: 品味档案（profile.md / artists.md / scenes.md）与自动收听画像的使用边界；不确定推荐偏好、怎么拓展、外部元数据源怎么选时读它。
---

# 品味档案使用纪律

目标：让 Markdown 档案支撑“喜欢什么、为什么、往哪拓展”，但**不把档案当成推荐白名单，也不把它当成可播放证据**。

1. **先看 system prompt 摘要**：已经包含核心口味、喜欢/熟悉艺人、排除项、探索比例、近期 Top 艺人与音频画像。摘要够用就不要重复 `taste_profile`。
2. **`taste_profile` 只读**：`detail:'brief'` 返回摘要 + 自动画像；`detail:'full'` 返回三份 Markdown 全文。用户改文件后无需重启。要按时间查原始播放记录用 `library({action:'recent'})`；`taste_profile.auto` 只是聚合画像。
3. **喜欢列表是锚点，不是白名单**：
   - 一次推荐最多用 2–3 位喜欢艺人做种子；
   - 留出 `explorationRatio`（默认 25%）给没听过的艺人；
   - 不要因为档案里没有某位唱见就排除，也不要把同一艺人反复塞满。
4. **`collect_tracks` 负责候选收集**：你负责从档案/意图构造 2–10 个互补 query；`collect_tracks` 只做召回、去重、硬过滤和配额，最终取舍按 `discovery/references/selection.md`。不要手工 fan-out 大量 `search_music`。
5. **外部元数据源**（`external_search`）只在需要实体/别名/季番时用：
   - 艺人/唱见别名 → `utaitedb` / `musicbrainz`；
   - LoveLive → `llwiki` + `anisongdb`；
   - 季番 → `anisongdb` + `anilist`；
   - 动画标题/synonyms/idMal → `anilist`；
   - 先问 1 个最具体的源，空/报错再加第 2 个，不要一次查 5 个。
6. **外部结果是补全，不是真理**：`source` 不是 `local` 时说明来源；必须回 `collect_tracks` / `search_music` 验证可播放条目。
7. **降级语义**：外部源失败时 `errors` 会返回；不要假装查过。基于档案 + 推荐/搜索 + `web_search` 给当前最佳答案，并告知哪部分未验证。
8. **歧义处理**：同一名字对应多个实体（同名艺人/不同企划/翻唱 vs 原曲）时，用 `request_clarification` 给 2–4 个候选，不要自行选一个。
9. **回答支撑**：推荐理由可以引用档案里的“为什么喜欢/想拓展”；但“可播放/不可播放/时长/来源/发布日期”必须来自工具结果。

## 档案未命中/信息不足时

档案不覆盖新番/新歌/冷门同人，这是正常的。按顺序：

1. 用 `collect_tracks` + 场景/风格 query 先召回一批；
2. 用 `search_artists` / `get_artist_works` / `web_search` 补线索；
3. 用 `external_search` 补实体/别名/季番；
4. 仍无结果时用 `request_clarification`，不要编造实体或别名。

## 修改档案

- 内置中性模板：`assets/taste/*.md`；个人覆盖：`config/taste/*.md`（同名文件优先）。
- `artists.md` 的 `## 名字` 会被解析为喜欢/熟悉艺人；`profile.md` 的 `## 不喜欢 / 排除` 会被解析成负面约束；`## 发现倾向` 的百分比会作为默认探索比例。
- 修改后下一轮 Agent 自动重读摘要；不需要迁移 YAML，也不要重新引入实体卡片。
