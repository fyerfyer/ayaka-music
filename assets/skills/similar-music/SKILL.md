---
name: similar-music
description: 给一首歌/一个艺人/一种曲风找相似歌曲时使用；负责种子解析、可播音频代理、互补 query、候选收集、可播放验证与理由。
parent: discovery
---

# 相似歌曲 / 曲风发现

## 1. 确定种子

- 用户给了 `platform/id`（来自搜索结果/图片识别后的验证结果）→ 先用 `search_music` 确认条目。
- 只给了歌名/歌手 → 先 `search_music` 找到真实条目；不要把记忆里的歌名当 seed。
- 是 视频源翻唱/搬运 → 从标题提取原曲名/演唱者，再用 `search_music` 验证原曲或同艺人。

## 2. 建画像

```ts
analyze_track({ platform, id })   // 或 { title, artist }
```

- 原曲是 VIP/不可播也照常调用：`analyze_track` 会先从最近搜索结果找同曲可播版本，找不到再补搜一次；返回 `audioFrom` 标注代理来源。
- 读 `profile.genres / moods / tags` 与 `audioProfile.styleTags / bpm`、`profile.notes`。
- `audioFrom.relation=cover` 时说明音频画像来自翻唱，编曲/人声可能与原曲有差异；不要声称分析过原曲音频。
- 音频环境缺失/代理失败时按 `notes` 说明，不要假装分析过。
- 风格证据不足时，调一次 `taste_profile({detail:'brief'})`，用 `auto.audio.likedStyles` / `familiarArtists` 补风格与配额；不要让喜欢艺人反客为主。

## 3. 构造互补 query

先 `load_skill({name:'discovery', file:'references/query-planning.md'})` 读 query 规划，然后准备 3–8 个：

- 1–2 个种子标题/艺人 query（同 Producer query 默认 **最多 1 个**；用户明确要“这个 Producer/这个歌手的其他曲”时可放宽到 2–3 个）；
- 2–3 个风格/场景 query，来自 `audioProfile.styleTags`、`profile.genres/moods`、`likedStyles`；
- 2–3 个 `listenbrainz_similar` 邻居艺人（优先 Person/Group；用户要真人翻唱时跳过 Character/合成音角色）；
- 1 个新面孔/探索 query。

不要用无关的喜欢 Producer/唱见填充 query；种子是翻唱/搬运时尤其不要只查同 Producer 的其他曲。

## 4. 收集与取舍

```ts
collect_tracks({
  queries: [...],
  seed: { platform, id } 或 { title, artist },  // 尽量传；返回 seedTitleMatch/seedArtistMatch/seedAdjacent
  styleTags: [...(audioProfile?.styleTags ?? []), ...(profile.genres ?? [])].slice(0, 5),
  familiarArtists: taste.familiarArtists,
  perQueryLimit: 12,
  limit: 15,                    // 与最终数量对齐；相似发现 12–15，宽泛发现 20–30
  sort: 'relevance',
  preferCover: true,            // 用户明确要翻唱时
  filters: { synthetic: true, instrumental: true, clip: true, aiCover: true },
  maxPerArtist: 2,
  maxPerWork: 1,                // 明确要同一首歌的不同版本时才放宽
})
```

按 `load_skill({name:'discovery', file:'references/selection.md'})` 的检查表：

- 默认不硬砍同曲风/同 Producer：先看 `styleMatch`、`audioProfile` 证据；如果确实同曲风，重复推荐可以保留。
- 看 `diagnostics.playableShare`：同作品已优先保留可播版本；如果不可播仍占一半以上，先用 `find_playable_alternative` 或补 视频源/播客 query。不要把 VIP 组叫“可直接播放”。
- 默认排除种子同名歌曲；明确要“这首歌的别的翻唱”时才保留同 `workKey` 多版本。
- 如果 `diagnostics.diversity.seedAdjacentShare` 高但 `styleMatch` 低，说明是 Producer 凑数，不是风格相似：补风格/邻居 query，或下一轮传 `maxSeedAdjacent: 0.4`。
- 用户说“换一批/别总是这几个人/更多新面孔”时，传 `maxSeedAdjacent: 0.4`、`maxFamiliarShare: 0.6`、`maxPerFamiliarArtist: 2`。
- 用户明确要“这个 Producer/这个歌手的其他曲”时反过来：`maxSeedAdjacent: 1`、`maxPerArtist: 3–5`，并说明这是同源扩展。
- 来自风格 query 但 `styleMatch=0` 的候选谨慎保留；不可播放的如实标注。

## 5. 候选不足

按顺序：

1. 换更具体的风格/邻居 query；
2. 放宽 `timeRange` / `filters`；
3. `search_artists` → `get_artist_works` 深挖同艺人/同频道；
4. 对代表曲用 `find_playable_alternative`；
5. 仍不足就少给，并说明“严格过滤后只有 N 条”。

## 6. 输出

用 `present_recommendations` 按“同曲风/同年代/同制作人/同唱见圈层”分组；每条理由写可验证证据（风格标签重合、BPM/音色、同 Producer + 同风格、LB 邻居、同声线/编曲），不要只写“同 Producer”或“感觉很像”。如果用了 `audioFrom`，在收尾说明音频画像来自同曲视频/翻唱。
