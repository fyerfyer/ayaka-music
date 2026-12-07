---
name: discovery
description: 发现型音乐推荐的根流程：用户说“推荐/最近/最新/热门/某类歌/某类唱见/翻唱”但没有明确歌名时先读它；负责意图分类、口味档案使用、候选收集、取舍与分支路由。
---

# 发现型音乐推荐

先判断用户属于哪一类：

| 意图 | 判断 | 入口 |
|---|---|---|
| 精确检索 | 有明确歌名/歌手/番名/链接 | `catalog-search` |
| 发现型 | “推荐一些/最近/最新/热门/某类风格/某类唱见” | 本 Skill |
| 相似发现 | “像这首歌/这个歌手/这种曲风” | 本 Skill + `similar-music` |
| 图片/截图 | 用户发图，图中有歌名/歌单/封面 | 直接视觉理解，再 `catalog-search` 的图片小节 |

## 1. 先读口味，不要猜

- system prompt 的「品味档案与最近收听」已包含核心口味、喜欢/熟悉艺人、排除项、探索比例、近期 Top 与音频画像。
- 推荐批次先调一次 `taste_profile`（`brief` 优先，`full` 只在需要原文时），拿 `familiarArtists` 与 `auto.audio.likedStyles`。
- 喜欢艺人只是扩展锚点，不是白名单；每次至少留 20–25% 给没听过的艺人。
- 点赞/踩、最近播放是重要负反馈：不要把刚踩过的艺人/曲目原样塞回来；点赞曲的音频风格可作为种子画像的补充。

## 2. 构造互补 query

推荐不是同义改写，而是多路召回。先读 `references/query-planning.md`，然后按种子/艺人/Producer/场景/曲风/ListenBrainz 邻居准备 **2–10 个** query。同 Producer query 默认最多 1 个；用户明确要“这个 Producer/歌手的其他曲”时可放宽到 2–3 个，不要用无关常听 Producer 占满。

- 用户给了 `platform/id`：先用 `search_music` 确认条目，再用标题/艺人构造 query；不要把记忆里的歌名当 seed。
- 只给了歌名/歌手：先 `search_music` 找到真实条目，再扩展。
- 需要“像这首歌的节奏/音色”时：对种子调 `analyze_track`，把 `styleTags` / BPM / mood 转成 query（见 `references/audio.md`）。公共构建不包含 Essentia/Discogs-EffNet 脚本；依赖缺失时工具会降级为元数据。
- 需要相似艺人/同场景新面孔时：调 `listenbrainz_similar`，把返回的名字转成 query；它只是艺人级线索，必须回音源验证。
- 不要手工 fan-out 十几次 `search_music`；把 query 一次性交给 `collect_tracks`。

## 3. 用 collect_tracks 拿候选

```ts
collect_tracks({
  queries: ['<2–10 个互补检索词>'],
  seed: { platform, id } 或 { title, artist }, // 相似发现时传；用于 seedTitleMatch/ArtistMatch 标注
  styleTags: [...(audioProfile?.styleTags ?? []), ...profile.genres].slice(0, 5), // analyze_track 风格标签 + genres
  familiarArtists: taste.familiarArtists, // 来自 taste_profile；默认只做诊断
  perQueryLimit: 12,
  limit: 15,                      // 与最终数量对齐：相似发现 12–15，宽泛发现 20–30
  sort: 'relevance',              // 用户要最新时才用 latest
  timeRange: 'week'|'month'|'year'|'all', // 只在用户明确要“最近/今年”时传
  preferCover: true,              // 用户明确要翻唱时
  filters: { synthetic: true, instrumental: true, clip: true },
  exclude: { artists: [...], ids: ['platform:id', ...] }, // “换一批”时传上一批
  maxPerArtist: 2,
  maxPerWork: 1,
})
```

`collect_tracks` 只做召回、去重、硬过滤和配额；**不读口味、不生成 query、不做最终排序**。它返回：

- `items[].provenance`：来自哪些 query；
- `items[].workKey`：同一作品的不同搬运/翻唱；
- `items[].flags`：cover/live/remix/instrumental 等版本语义；
- `diagnostics`：原始候选数、过滤数、来源分布；
- `notes`：候选不足/过滤原因。

## 4. 最终取舍

按 `references/selection.md` 检查：

1. 先丢掉与意图不符的条目：听书、伴奏/卡拉OK、切片、合成音原曲、明确的男声/女声冲突、种子同名（除非用户要 covers）。AI 翻唱默认保留；只有用户明确不要 AI 时才排除。
2. 同一 `workKey` 默认只留 1 条；明确要“同一首歌的不同翻唱/版本”时才保留多条。
3. 单艺人默认 ≤2 条；单平台/单场景不要占满；保留探索位。
4. **同曲风重复可以保留**：先看 `styleMatch`/音频证据；`diagnostics.diversity` 高种子同源但低风格命中时，才补风格/邻居 query 或传可选配额。
5. 用户说“换一批/更多新面孔”时，传 `maxSeedAdjacent: 0.4`、`maxFamiliarShare: 0.6`、`maxPerFamiliarArtist: 2`。
6. 可播放优先；同作品优先用可播版本替换 VIP；VIP/无版权如实标注，不要绕过 DRM，也不要把 VIP 组叫“可直接播放”。
7. 理由只写可验证证据：`同 Producer + 同风格`、`同种子艺人`、`音频 BPM 接近`、`音色相似`、`同场景`、`LB 邻居`、`近期发布`、`新艺人探索`。不要只写“同 Producer”或“相似”。

候选不足时按顺序放宽：

- 换更具体的 query（Producer/同曲/同场景）；
- 放宽 `timeRange` 或 filters；
- 用 `listenbrainz_similar` / `search_artists` → `get_artist_works` 补线索；
- 仍不足就少给，并在回答里说明“严格过滤后只有 N 条”。

## 5. 输出

用 `present_recommendations` 按主题分组（同 Producer/同声线/同场景/探索/年代），每组 1 句理由；不要在 Markdown 里重复整份列表。

## 分支

- `similar-music`：给一首歌/一个艺人找相似歌曲。
- `vocaloid-covers`：术曲/ボカロ 人声翻唱（含“推荐一批”与“某首歌的翻唱”）。
- `japanese-music-discovery`：动漫乐队、女性 VTuber、女性唱见、JPOP 的领域检索。
- `anime-season`：最近一季/指定季度动画 OP/ED。
- `love-live`：LoveLive 企划/组合/成员/曲目。

## 停止条件

- 已拿到 5–10 条可播放、符合意图的条目 → 收敛，不要为了“更多”继续搜。
- 多数结果不可播放 → 对代表曲用 `find_playable_alternative`，不要逐首换歌名重搜原曲。
- 外部源/插件失败 → 用已有结果回答并说明哪部分未验证，不要编造。
- 用户偏好不明确（男声/女声、原曲/翻唱、年代）且结果分歧大 → 用 `request_clarification` 给 2–4 个选项。

## 检索预算

- 普通发现：1 次 `collect_tracks` + 0–2 次补充检索；不要同一意图换措辞反复搜。
- 相似发现：1 次 `analyze_track`（可选）+ 1 次 `listenbrainz_similar`（可选）+ 1 次 `collect_tracks`。
- 同一平台密集请求会触发 上游 412/406；`collect_tracks` 已经并发 2，不要在外层再并行扇出。
