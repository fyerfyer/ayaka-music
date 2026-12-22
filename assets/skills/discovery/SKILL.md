---
name: discovery
description: 泛推荐流程：用户说“推荐一些/最近/最新/热门/某类歌”但没有明确歌名、也不是给种子找相似时使用。
---

# 泛推荐

## 边界

- 精确歌名/歌手/链接/图片 → `catalog-search`。
- 给一首歌/艺人找相似 → `similar-music`。
- 某会社/系列/企划/番剧的歌曲/主题歌/OP/ED/相关歌曲（未明确说只要几首）→ `music-domains` 完整目录流程（默认找全，加载对应领域子 Skill）。
- 用户明确说“推荐几首/来几首/代表性的/只要几首”或泛门类推荐（“推荐一些 JPOP/少女乐队/动漫/术曲”）→ 留在本 Skill 选 3–8 首代表曲，按下方流程召回与取舍。
- “推荐一些 JPOP/少女乐队/动漫/术曲”等 → 本 Skill + 按需加载 `music-domains/<领域>` 的领域知识。

## 口味与召回

- system prompt 已有口味摘要；需要更多细节或自动画像时调 `taste_profile({detail:'brief'})`（原文才用 `full`）。喜欢/熟悉艺人是扩展锚点，不是白名单；每批留出探索位（默认约 25%）。
- 用 2–10 个互补方向构造 query（种子/艺人、同 Producer、场景、曲风、年代、新面孔），一次性交给 `collect_tracks`；不要手工 fan-out 大量 `search_music`。工具参数语义见工具 description。
- 需要相似艺人/外部别名时用 `listenbrainz_similar` / `external_search`，结果只是线索，必须回音源验证。
- 负反馈：不要把刚踩/排除的艺人曲目原样塞回；用户说“换一批”时把上一批 `platform:id` 放进 `exclude.ids`，并增加新艺人 query（当前没有跨会话曝光表，不要假装记得）。

## 取舍

- 同一作品默认只留 1 条（明确要不同翻唱/版本时才放宽）；同一艺人默认不超过 2 条，单平台不要占满。
- 可播放优先；VIP/不可播如实标注并用 `find_playable_alternative` 找替代；不要把 VIP 组称为“可直接播放”。
- 丢听书/广播剧/有声书、伴奏/纯音乐/卡拉OK/切片、合成音原曲（术曲翻唱见 `vocaloid-covers`）；AI 翻唱默认保留，除非用户明确不要。
- 推荐理由写可验证证据（同 Producer/风格标签/音频画像/LB 邻居/同场景/近期发布/新面孔），不要只写“相似”。
- 最新/最近类请求：用一次 `web_search` 取线索（带 `timeRange`，all=不限），再用 `search_music sort:'latest'/timeRange` 验证并核对发布日期；需要读完整列表/正文时对结果 URL 用 `web_fetch`（`page` 只翻搜索结果）。不要凭记忆编造新歌或日期。**停止条件**：同一意图不要换同义 query 重复搜；`search_music` 默认看第 1 页，足够就停，只有缺失时才传 `page`/`nextPage`；仍找不到标“未验证/音源缺失”。

## 输出

用 `present_recommendations` 按主题分组（每组一句理由）；最终回答简短说明取舍/缺失/未验证部分，不要在 Markdown 重复整份列表。拿到足够符合意图的候选就收敛，多数不可播时对代表曲做替代，不要逐首重搜原曲。
