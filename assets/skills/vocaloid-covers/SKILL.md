---
name: vocaloid-covers
description: 术曲/ボカロ 人声翻唱检索与推荐；用户要“推荐一些术曲翻唱/女声翻唱”或某首歌的翻唱时使用。
parent: discovery
---

# 术曲翻唱检索

用户偏好：术曲/ボカロ 默认听人声翻唱（歌ってみた/翻唱），原曲只用于识别；默认女声，但不排斥档案里的男声例外。合成音原曲默认排除；**女性 AI 翻唱默认保留**，只有用户明确不要 AI 时才排除。

## A. 用户没有指定曲目（“推荐一些术曲翻唱”）

1. 从档案/用户话里取 2–3 个扩展方向（唱见、Producer、场景），构造 query：
   - `术曲 歌ってみた`
   - `ボカロ 歌ってみた 女性`
   - `高速 ボカロ 歌ってみた`
   - `病み 歌ってみた`
   - 2–3 位喜欢唱见的名字 + `歌ってみた`
2. 调：
   ```ts
   collect_tracks({
     queries: [...],
     seed: { platform, id } 或 { title, artist },
     perQueryLimit: 12,
     limit: 30,
     sort: 'relevance',
     preferCover: true,
     filters: { synthetic: true, instrumental: true, clip: true },
     maxPerArtist: 2,
     maxPerWork: 1,
   })
   ```
3. 结果不足时：
   - `search_artists` 找候选唱见 → `get_artist_works` 展开最新投稿；
   - `web_search` 搜“<当前年份> ボカロ 歌ってみた 人気”取线索，回 `collect_tracks` 验证；
   - 用 `search_music` 验证具体曲目。
4. 过滤：
   - 排除初音ミク/重音テト/鏡音リン・レン/巡音ルカ/洛天依/MEIKO/GUMI/IA/flower 等合成音原曲（`filters.synthetic` 已处理，仍要肉眼核对）；**AI Cover 不是合成音原曲，默认保留**；
   - 默认女声；档案里的男声例外可以保留，但不要让男声占主导；
   - 排除伴奏/纯音乐/卡拉OK/切片/杂谈。

## B. 用户指定了某首歌

1. 先确定原曲：用 `search_music` 找原曲，或用 `external_search({sources:['utaitedb','musicbrainz'], query})` 补别名。
2. 搜翻唱：
   ```ts
   collect_tracks({
     queries: ['<曲名> 歌ってみた', '<曲名> 翻唱', '<曲名>'],
     seed: { platform, id } 或 { title, artist },
     perQueryLimit: 12,
     limit: 30,
     sort: 'relevance',
     preferCover: true,
     filters: { synthetic: true, instrumental: true, clip: true },
     maxPerArtist: 2,
     maxPerWork: 6,          // 明确要同一首歌的不同版本
   })
   ```
   注意：`collect_tracks` 不知道“种子同名是否该保留”，要在最终取舍时只保留 `<曲名>` 的翻唱/版本；原曲只用于识别。
3. 需要替代源/原曲不可播时用 `find_playable_alternative({preference:'cover'})`；它会提升翻唱、压低原曲与伴奏。
4. 如果用户只是要“类似风格”，不要保留同 `workKey` 的多版本；把 `maxPerWork` 设回 1。

## 输出

- 用 `present_recommendations` 按 Producer/声线/探索分组；
- 每条写清：唱见名、来源（各音源/播客）、版本（完整/短片/Live）、发布日期（有则写）；
- 理由写“声线/编曲/版本特点”，不要只写“相似”；
- 不要用 Markdown 重复整份列表。
