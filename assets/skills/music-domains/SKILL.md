---
name: music-domains
description: 领域音乐检索与完整目录任务索引：按门类加载 jpop / girl-band / anime / galgame / vocaloid-covers / love-live 子 Skill；找全某会社/系列/企划作品与主题歌时先读它。
---

# 领域音乐与完整目录

需要领域知识时加载对应子 Skill：

- `jpop`：JPOP / 日系流行 / 女性唱见 / VTuber 的检索与验证。
- `girl-band`：动漫少女乐队 / 女子乐队企划的成员、作品线与版本取舍。
- `anime`：动漫 OP/ED / 主题歌 / 季番主题曲（AnisongDB、AniList、MAL 兜底）。
- `galgame`：galgame / eroge 会社作品表与主题歌（萌娘百科、ErogameScape、VNDB 等线索）。
- `vocaloid-covers`：术曲/ボカロ 人声翻唱与版本规则。
- `love-live`：LoveLive 企划/组合/小队/成员/曲目。

## 完整目录型请求（会社 / 系列 / 企划 / 艺人作品全表）

用户要“这个会社/系列的歌全列出来/找全主题歌”时：

1. **先确认实体与别名**：中日英写法、旧称/子品牌；用 `web_search` + 领域 Skill 的数据源列作品表。不能保证全时明确说明覆盖范围，不要承诺全网完整。
2. **逐部作品验证**：对每部作品构造“作品名 + OP/ED/主题歌/歌手/别名” query，用 `search_music` 逐部确认；必要时翻页（`nextPage`）或限定平台；具体曲名找不到时回 `web_search` 核对，不要用记忆编造条目。
3. **选每部作品最优版本**：完整人声版优先于 TV/short/试听；原唱/官方/原声优先于搬运；避开纯k、ニコカラ、伴奏、纯音乐、切片与卡拉OK；VIP/不可播放走 `find_playable_alternative` 并如实标注；同作品优先可播版本。
4. **按作品分组输出**：用 `present_recommendations`（最多 20 组，超出时合并相近作品或分批），并在正文列出缺失或无法验证的作品。
5. **不要用 `collect_tracks` 找全目录**：它的同艺人/同作品配额和 RRF 排序会丢掉跨作品曲目（尤其单一歌手包办全会社主题歌的情况）；它用于“推荐一些”的召回，不用于“列全”。
