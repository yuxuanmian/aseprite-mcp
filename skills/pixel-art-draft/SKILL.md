---
name: pixel-art-draft
description: 离线绘制或修改静态像素画草稿，展示 PNG，按口述调整关节与局部。支持简笔、色块和半成品混用，可把选中的图层和路径带入 Aseprite MCP 精绘。
---

# 静态像素画草稿

判断草稿是否够用，看**用户能否通过草稿准确理解 Agent 的创作意图，并给出有效反馈**。用户只看图、口述修改。你负责维护数据、渲染和检查效果。

可以简笔起稿、从半成品开始，也可以局部直改。按需要混用或跳过。各部位允许有不同完成度，保留满意的细节，留到成稿再统一画风。无需为凑齐细节填满画面，或固定安排确认环节。

## 画和改

- 在作品工作目录另存 JSON 和 PNG。保留原稿，用工具返回的实际路径继续。不要向 Skill 目录写作品。尺寸沿用原画，关键关节命名，用相对点绑定跟随的细节。
- [格式和短例](references/format.md) 说明变宽线、旋转椭圆、曲线色块与辅助层。需要完整示例时看 [坐姿](assets/seat.json) 或 [旧格式示例](assets/staff.json)。
- 先看一张放大图，检查轮廓、重心、遮挡与接触是否表达清楚。构图有明显歧义或用户要求时可并排比较。用 `![草稿](绝对路径)` 在聊天中展示，Windows 路径用正斜杠。
- 按口述改相关点或形状，保留其他部分。移动一个关节用 `--set`，复杂改动从选中的 JSON 另存版本。保持刚性道具和握点的相对关系。

## 命令

从当前 SKILL.md 相对定位 `scripts/render.mjs`。仅需 Node.js 22.2+，无需网络、Aseprite 或安装依赖。下面使用本机默认安装位置，在作品目录运行。

```powershell
$render = Join-Path $HOME '.codex\skills\pixel-art-draft\scripts\render.mjs'
node $render pose.json
node $render pose.json --set elbow=75,62
node $render pose.json pose-v2.json --scale 3
```

`--set` 可重复，另存新版本。已有同名 PNG 会自动编号。输出的 `drafts` 和 `png` 给出实际路径。单图默认放大 3 倍，`--scale 1` 输出原尺寸。两份同尺寸草稿按命令顺序左右排列。用 `--example pose.json` 可在新位置生成旧格式示例。

## 接入精绘

在 `aseprite_parth.execute` 中用 `help("sketch")`。用 `await sketch(文件或内联对象)` 打开同一份数据。按 [分层带入示例](references/format.md#分层带入) 选择要保留的层、路径或点。背景、参考图和 `guide:true` 层仅供离线预览。对旧稿要主动排除未标记的辅助层。跨对话保留选用的 JSON 路径。
