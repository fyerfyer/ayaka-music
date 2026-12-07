# 音频画像

> 公共构建不包含 Essentia/Discogs-EffNet 脚本；没有脚本时 `analyze_track` 只返回元数据。

`analyze_track` 是本项目的本地音频分析入口：Essentia MIR + Discogs-EffNet，返回 BPM、danceability、loudness、key、styleTags、moods、genres、embedding 摘要。

## 什么时候用

- 用户说“节奏感/音色/氛围像这首歌”，而标题/标签信息不足；
- 冷门术曲/同人曲，平台标签稀疏；
- 需要解释“为什么相似”时，拿 BPM/风格标签作证据；
- 种子是 VIP/不可播：工具会自动找同曲可播版本（`audioFrom`），不用先手动换源。

## 什么时候不用

- 只要精确歌名/歌手检索 → `search_music`；
- 只要同艺人/同 Producer 作品 → `search_music` / `get_artist_works`；
- 音频环境未安装/模型缺失 → 工具会降级为元数据画像，不要假装做过音频分析。

## 怎么用

1. 用 `search_music` 拿到真实 `platform/id`，再传给 `analyze_track`；
2. 读返回的 `profile` / `audioProfile` / `audioFrom`：
   - `styleTags` / `genres` → 1–3 个风格 query；
   - `bpm` → 与用户说的“高速/慢抒情”对照；
   - `moods` → party/dark/aggressive/melancholic 等；
   - `audioFrom.relation` → `exact` 同曲原版/搬运、`cover` 同曲翻唱、`alternate` 替代版本；
   - `notes` → 依赖缺失、代理失败、标签冲突等降级说明。
3. 把风格词交给 `collect_tracks`，不要直接把 embedding 当检索词。

## 边界

- 音频分析是“增强证据”，不是推荐正确性的保证；
- `audioFrom=cover` 时编曲/人声可能与原曲有差异，理由里要说明；
- 不要用音频分析替代音源可播放验证；
- 分析失败时按 `notes` 说明，不要编造 BPM/风格；可改用 `taste_profile.auto.audio.likedStyles` 与平台标签。
