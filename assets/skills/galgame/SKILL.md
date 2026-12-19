---
name: galgame
description: galgame / eroge 会社作品表与主题歌检索：会社别名、作品全表、逐部 OP/ED/角色曲验证与版本取舍。
parent: music-domains
---

# Galgame / Eroge 会社与主题歌

## 适用

用户提到 galgame/eroge 会社（可能有中文/日文别称）、某会社全部作品的主题歌/OP/ED/角色曲，或要求“找全”某会社/系列歌曲。通用完整目录规则见 `music-domains`；本 Skill 只补领域数据源与坑。

## 数据源与作品表

- 用 `web_search` 查会社中日英名称/别名/子品牌与作品列表；常用来源关键词：萌娘百科、ErogameScape、VNDB、ymgal、官方站点/维基。
- 先确认会社对应的官方作品线（含子品牌/旧作），列出“作品名 + 年份 + OP/ED/角色曲/主题歌名 + 歌手”的清单；歌词/曲名不确定时回 `web_search` 核对，不要凭记忆编造。
- 外部 `external_search` 的 AnisongDB/AniList/MAL/LLWiki 等覆盖动漫/LoveLive，不覆盖 eroge 会社；galgame 目录主要靠 `web_search` 线索 + 音源验证。

## 逐部检索与最佳版本

- 对每部作品分别用 `search_music` 查“作品名 主題歌/OP/ED/曲名/歌手”；曲名已知时直接查“曲名 + 歌手/作品名”，必要时用 `nextPage`/限定平台。
- 主题歌可能由同一歌手包办全会社作品：**不要用 `collect_tracks` 的默认同艺人配额来做找全目录**，会截断跨作品曲目；逐部搜索并在最后汇总。
- 每部作品的 OP、ED、角色曲/插入曲按用户范围保留；器乐 OST/BGM 默认不混进“主题歌”列表，除非用户要 OST。
- 版本优先级：完整人声版 > 短版/TV size/试听；原唱/官方/原声 > 搬运；避开纯k投屏、ニコカラ（消音卡拉OK）、伴奏、纯音乐、切片。
- VIP/不可播放：用 `find_playable_alternative` 找同曲可播替代并标注原曲不可播；不要绕过 DRM。
- 找不到的作品/曲目明确标注“未验证/音源缺失”，不要用合集视频冒充逐曲结果；合集视频可作为补充线索但优先给出对应单曲条目。

## 输出

用 `present_recommendations` 按作品分组（最多 20 组；超过合并或分批），每组写清 OP/ED、曲名、歌手、版本与可播放性；正文列出缺失或无法验证的作品与来源限制。
