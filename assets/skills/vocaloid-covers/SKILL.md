---
name: vocaloid-covers
description: 术曲/ボカロ 人声翻唱检索与推荐；用户要“推荐一些术曲翻唱/女声翻唱”或某首歌的翻唱时使用。
parent: music-domains
---

# 术曲翻唱检索

偏好：术曲/ボカロ默认听人声翻唱（歌ってみた/翻唱），原曲只用于识别；默认女声，档案里的男声例外可保留。合成音原曲默认排除；**女性 AI 翻唱默认保留**，只有用户明确不要 AI 时才排除。

- 未指定曲目：从口味/场景取 2–3 个扩展方向（唱见、Producer、高速/病み等场景词、喜欢唱见名 + `歌ってみた`），交给 `collect_tracks` 时设 `preferCover: true`、`filters: { synthetic: true, instrumental: true, clip: true }`；结果不足再用 `search_artists`→`get_artist_works` 或 `web_search` 年榜线索补，回音源验证。
- 指定某首歌：先确认原曲（`search_music`，必要时 `external_search` 补别名），再用 `collect_tracks` 搜 `<曲名> 歌ってみた`/`翻唱` 并放宽 `maxPerWork`（只保留该曲的翻唱/版本，原曲只作识别）；替代源用 `find_playable_alternative({preference:'cover'})`。
- 过滤：排除合成音原曲/伴奏/纯音乐/卡拉OK/切片/杂谈；AI Cover 保留；不要用无关的常听 Producer 占满 query。
- 输出：`present_recommendations` 按 Producer/声线/探索分组，每条写清唱见、平台、版本（完整/短片/Live）、可播放性；理由写声线/编曲/版本证据。
