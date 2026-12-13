# 草稿数据

使用 UTF-8 JSON 和原画整数坐标，左上角为 [0,0]。只需要一个图层时可省略 `points` 和 `layers`，直接写 `draw`，默认层名为 `sketch`。

```json
{
  "size": [64, 64],
  "draw": [
    ["oval", "#e98", [26, 12], 7, 8, 15],
    ["q", "#286", [10, 15], [25, 22], [17, 33], [20, 37]],
    ["line", "#345", [10, 7, 4], [20, 37], [43, 37], [40, 56]],
    ["line", "#e98", 3, [25, 22], [36, 32], [32, 18]]
  ]
}
```

## 图形和图层

- `layers` 从后往前，可混用 `["层名",形状,...]` 和旧写法 `{"name":"层名","draw":[...]}`。名字唯一，图形按顺序覆盖。辅助层加 `"guide":true`，它仅参与预览。单层模式与 `layers` 二选一。
- 用 `[x,y]`、点名或 `["点名",dx,dy]` 定位。具名点也可相对定义，例如 `"hand":["head",10,11]`。不要循环引用。`--set head=61,27` 将点改为绝对坐标，所有引用跟随。没有关节自动求解。
- 颜色用 `#rgb`、`#rrggbb` 或 `palette` 的键。顶层 `"outline":"ink"` 为每个形状加 1 像素外描边。单个颜色可写 `"coat/ink"` 覆盖描边，或 `"coat/"` 跳过描边。
- `line` 和 `q` 的线宽可用 1–128 整数，或用数组按等弧长位置插值。圆头，偶数宽向右下偏半像素。椭圆角度用顺时针度数，默认为零。

| 形状 | 参数顺序 |
| --- | --- |
| 连续折线 | `["line",颜色,宽度,起点,终点,...]` |
| 二次贝塞尔曲线 | `["q",颜色,宽度,起点,控制点,终点,...]`，可续写控制点与终点 |
| 椭圆 | `["oval",颜色,中心,横半径,纵半径,角度]` |
| 多边形 | `["poly",颜色,顶点1,顶点2,顶点3,...]` |
| 曲线围合 | `["fill",颜色,起点,[控制点,终点],直线终点,...]`，直线与曲线可混合，自动闭合 |

例如 `["fill","coat",[30,73],[[30,40],[53,34]],[61,45],[[50,57],[62,70]]]`。参见 [完整坐姿](../assets/seat.json)。

- `size` 是原画宽高，单边 1–2048。渲染会裁切画布外的部分。`--scale` 在 1–12 之间，放大后含间隔的总面积不超过 2400 万像素。
- 可选的顶层字段 `"reference":{"file":"base.png","opacity":0.35}` 会在背景与所有图层之间铺参考底图。相对路径从 JSON 目录解析。只读本地同尺寸、非交错 PNG，支持 8 位 RGB、RGBA、灰度、灰度加透明度和 1/2/4/8 位索引色。只用用户同意展示的图，预览会包含底图。
- 背景默认浅色，可设 `"background":"transparent"`。离线 CLI 只运行可信草稿。先核对可选底图的位置和授权。

## 分层带入

在允许读取的 sprites 目录中放置选定 JSON，或传允许目录中的绝对路径。其他工作目录可把同一份数据作为内联对象传给 `sketch`。路径遵循 `ASEPRITE_MCP_FILE_DIRS`，JSON 文件上限 1 MiB。运行 `execute`，以下示例使用坐姿稿。

```js
const p = await sketch("seat.json");
const s = await sprite({ new: p.size });
p.apply(s.id, { layers: ["leg", "coat", "face", "arm"] });
const a = p.paths.arm[1];
const r = s.cel("arm").region([0, 0, ...p.size]);
r.stroke(a.path, {
  widths: [10, 8],
  bands: [
    ["#127385", 2],
    [a.color, 5],
    ["#61c5bc", 2],
  ],
});
r.apply();
await s.view({ scale: 3 });
```

- `p.apply` 需要明确列出要加的层，按草稿原序新增顶层图层。可给 `prefix`、`frame`（默认 0）和 `below`（已有顶层名称）。已有同名层或尺寸不符会拒绝。可把新建画布改成 `await sprite({id:已核对的副本ID})`。程序成功返回时一起提交，一次撤销。先保留原稿，检查当前目标再操作撤销。
- `p.layers` 仅列可用图层，`p.image("seat")` 提供原尺寸透明 Image，可用 `cel.copy` 裁取部件。背景与底图不会读入 MCP，辅助层也不能作为 Image。旧稿里未标记的辅助线需手动排除。RGB 保持原色，索引色和灰度沿用 Sprite 的颜色规则。
- 只需路径或点时无需 apply。用 `p.points.elbow` 取坐标，必要时用 `s.anchor("elbow",p.points.elbow)` 持久化。用 `p.paths.层名[图形序号]` 取几何，序号从 0 开始。椭圆给出 `center/rx/ry/angle`，其他图形给出 `path/widths`。局部 Region 先减去其原点，控制点须在范围内。精绘 `stroke` 宽度上限 64，笔刷边缘与草稿可能略有不同。要逐像素沿用就直接带入选中层。

## 旧格式示例

```json
{
  "size": [64, 64],
  "background": "#f1efe5",
  "palette": { "coat": "#23676a", "ink": "#233142", "glove": "#ed5b35" },
  "points": {
    "head": [22, 15],
    "shoulder": [21, 25],
    "hand": [42, 28],
    "tip": [51, 10]
  },
  "layers": [
    {
      "name": "body",
      "draw": [
        ["poly", "coat", "shoulder", [32, 49], [10, 49]],
        ["oval", "ink", "head", 8, 9]
      ]
    },
    { "name": "arm", "draw": [["q", "coat", 6, "shoulder", [28, 38], "hand"]] },
    {
      "name": "prop",
      "draw": [
        ["line", "ink", 3, [31, 50], "tip"],
        [
          "poly",
          "glove",
          ["tip", -4, 0],
          ["tip", 0, -6],
          ["tip", 4, 0],
          ["tip", 0, 5]
        ]
      ]
    },
    { "name": "grip", "draw": [["oval", "glove", "hand", 4, 3]] }
  ]
}
```
