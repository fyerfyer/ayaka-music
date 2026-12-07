---
name: vip-alternative
description: VIP/不可播放歌曲的播客/视频/翻唱替代流程；原曲不可播时先读它。
parent: catalog-search
---

# VIP / 不可播放替代流程

1. 先确认原曲确实不可播放：`search_music` 结果里 `playable=false`（VIP/无版权）或取流失败；不要因为平台 VIP 就放弃，也不要绕过 DRM。
2. 调 `find_playable_alternative`：
   - 普通歌曲 `preference=any`，优先播客单集/视频完整搬运；
   - 术曲/用户只要翻唱时 `preference=cover`，优先「歌ってみた/翻唱」，原曲只作识别；
   - 全局术曲偏好开启时，Vocaloid 查询即使传 `any` 也会被工具强制为 `cover`；只有用户明确要原曲时才传 `original`。
3. 该工具只做搜索期判断，不解析播放地址、不保证取流成功；候选按 exact/cover/alternate 标注，检查标题、艺人、时长、版本关键词（伴奏/纯音乐/Live/切片/TV size）。
4. 推荐时写清“原曲不可播放（VIP）+ 替代来源 + 版本差异”；播客搬运可能缺歌词/封面，视频搬运可能被下架。
5. 没有可靠替代时如实说明，并建议用户换关键词、换平台，或让用户自己提供链接；不要反复逐首搜原曲。
6. 最终用 `present_recommendations` 分组展示，不要把不可播放原曲混进推荐列表。
7. 替代条目同样必须来自工具结果，不能用图片/品味档案/记忆里的标题编 `platform/id`。
