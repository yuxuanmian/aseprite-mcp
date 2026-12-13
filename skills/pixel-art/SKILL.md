---
name: pixel-art
description: 用本机 Aseprite MCP 创作像素画、改动作或局部精修。按任务选择查美术参考、展示静态姿势草稿、分层试画与验收。仅管理素材时用 pixel-art-reference。
---

# 像素画创作

沿用作品尺寸、图层、调色板和用户明确的参考。先确定这次允许改变的部位和必须保留的锚点。

- 已知目标的小修、局部调色或用户明确要求直接动笔，可以从精绘开始。
- 需要核对造型、画风或动作时，用 `$pixel-art-reference` 让本地 MCP 的 `reference` 返回少量候选。记录选中 ID、部位、坐标及各自用途。
- 新动作或构图大改时，用 `$pixel-art-draft` 在作品目录做一张同尺寸静态草稿，直接展示 PNG。按反馈改同一份数据，沿用选定的关键坐标。

## 精绘与检查

用 `aseprite_parth.execute` 确认当前 Sprite 和目标层。按需在程序内查 `help("space")`、`help("drafts")`、`help("paint")`。小局部用 Region，大改用跨层 `s.variants`。以 `s.compare` 或 `r.inspect` 核对完整合成和放大局部，原稿和未保存工作要保留。

改姿势时可从单独的肢体层用 `sampleStroke` 提取横截面，再用 `stroke` 绘制新路径。用 `s.contacts` 核对接触，用 `s.alignedDiff` 检查保留部分。按用户意图决定是否应用。交付时展示 PNG，说明仍需判断的地方。
