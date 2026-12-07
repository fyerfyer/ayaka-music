# 品味档案（Taste 模板）

这里的 Markdown 是 Agent 的**偏好与发现锚点**，不是可播放证据，也不是实体白名单。

- `profile.md`：核心口味、喜欢/排除项、探索比例。
- `artists.md`：喜欢的艺人/Producer/乐队，每人一句“为什么”和“想拓展什么”。
- `scenes.md`：企划/场景短笔记（术力口、动画 OP/ED 等）。
- `voices.md`：可选声线备注（女声/男声/组合/男声例外）。

仓库自带的这四份是**中性模板**；个人档案放在 `config/taste/`，同名文件覆盖模板。

## 覆盖顺序

```text
assets/taste/   内置模板（本目录）
config/taste/   个人档案（私有，公开导出时排除）
```

`agent.taste.dirs` 默认按上述顺序读取，同名文件后者覆盖前者。修改 `config/taste/*.md` 后每轮自动重读，不需要重启。

## 约定

- `artists.md` 的 `## 名字` 会被解析成“喜欢/熟悉的艺人”，用于亲和度与探索判断；它不是白名单。
- `profile.md` 的 `## 不喜欢 / 排除` 会解析成负面约束（合成音/伴奏/切片等）。
- `## 发现倾向` 里的百分比会作为默认探索比例。
- `voices.md` 的 `## 男声例外` 与 `profile.md` 的「男声例外」会合并；例外优先于男声排除。
- 推荐/发现结果仍必须来自 `collect_tracks` / `search_music` / `search_artists` / `get_artist_works` 等真实工具结果。
- 不要在模板里写个人歌手名；个人名单只放 `config/taste/`。
