---
name: catalog-search
description: 精确/半精确音乐检索的根流程：用户给出歌名、歌手、专辑、链接、BV 号、播客频道或图片截图时使用；负责搜索、歧义澄清、可播放验证与证据约束。
---

# 精确/半精确检索

## 顺序

1. **有链接/BV 号**：直接 `import_url`；失败再 `search_music`。
2. **有歌名/歌手**：`search_music`（可带 `platforms`）；先看标题/艺人是否命中，再看 `playable`。
3. **只有歌手/频道/UP 主名**：先 `search_artists`，再 `get_artist_works`；不要用 `search_music` 硬搜歌手名后拿同歌手其他歌凑数。类别/合集（唱见、VTuber、歌枠、翻唱合集）直接用 `search_artists` 的原始结果，必要时补搜字面合集词；不要先跑 LLM 规划。
4. **多义/模糊**：同一名字对应多位艺人、原曲 vs 翻唱、同名不同版本时，用 `request_clarification` 给 2–4 个候选。
5. **不可播放**：VIP/无版权/下架条目如实标注；需要替代时走 `vip-alternative`，不要绕过 DRM。
6. **完整目录/作品全表**：用户要“某会社/系列/企划/艺人的歌全列出来/找全主题歌”时，转到 `music-domains` 的完整目录规则（按领域加载子 Skill），不要只搜一次就交付。
7. **输出**：用 `present_recommendations` 或简短列表；`platform/id` 必须来自工具结果。

## 图片/截图

图片直接作为视觉输入理解，**不要先做 OCR 转录再当文本搜索**。

1. 看图提取：歌名、歌手、专辑、歌单名、界面文字、封面特征。
2. 图中的文字/封面只是线索；用 `search_music` / `search_artists` 验证是否存在可播放条目。
3. 图里有多首歌/歌单不完整/歌名模糊时，列出你识别到的候选，用 `request_clarification` 让用户确认，不要硬选一首。
4. 不要把图中的文字直接编成 `platform/id`；没有工具结果就不能进推荐卡/队列/下载。
5. 需要细节时 `load_skill({name:'catalog-search',file:'references/image-input.md'})`。

## 证据规则

- 品味档案/网页/图片/记忆只能提供“搜什么”，不能提供“哪一条可播放”。
- 翻唱/现场/伴奏/切片要标注版本；不可播放要标注原因。
- 同一批结果多数不可播放时，改用 `find_playable_alternative`，不要逐首换关键词重搜原曲。
