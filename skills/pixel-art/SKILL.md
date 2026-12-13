---
name: pixel-art
description: 用本机 Aseprite MCP 创作像素画、改动作或局部精修。按需选择查参考、简笔草稿、复用半成品和分层精绘。仅管理素材时用 pixel-art-reference。
---

# 像素画创作

沿用作品尺寸、图层、调色板和用户明确的参考。先分清这次要改的部位和必须保留的锚点。

判断草稿是否够用，看**用户能否通过草稿准确理解 Agent 的创作意图，并给出有效反馈**。用户只看图、口述修改。简笔起稿、从半成品开始、局部直改可混用或跳过。图中允许同时存在手绘细节、复用部件、粗线和色块。只为当前需要表达或解决的问题投入细节，成稿再统一。

- 查造型、画风或动作时，用 `$pixel-art-reference` 取少量候选，记下采用的 ID、部位、坐标和用途。
- 构图需要讨论时，用 `$pixel-art-draft` 在作品目录创建同尺寸草稿。用 PNG 展示意图，按反馈局部改动。目标明确或用户要求直接画时可直接精绘。
- 继续已有草稿时，在 `aseprite_parth.execute` 里查 `help("sketch")`。用 `const p=await sketch("pose.json")` 获取坐标和路径。可在新画布或同尺寸的工作副本上用 `p.apply(s.id,{layers:["arm"]})` 只加所选层。也可用 `p.image`、`part` 和 `cel.copy` 组合部件。只需要几何时直接用 `p.points`、`p.paths`。

## 精绘与检查

确认目标 Sprite、帧和图层，保留原稿与未保存的工作。小局部可用 Region，多层试画可用 `s.variants`。按需查 `help("space")`、`help("drafts")` 和 `help("paint")`。

改姿势时可用 `sampleStroke` 从现有部位提取横截面，再沿草稿路径用 `stroke` 绘制。用 `s.contacts` 检查接触，`s.alignedDiff` 检查保留部分，`s.compare` 或 `r.inspect` 看合成和局部。交付时展示 PNG，说明仍需判断的地方。
