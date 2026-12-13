# 离线美术参考库

本机 MCP 多一个 `reference` 工具，旧的 `execute` 保留。Node 24+ 自带 SQLite，安装项目依赖时会安装 Sharp。Aseprite 可以关闭。远程和 Tailnet 入口只提供绘画工具。

## 第一次使用

默认只读素材目录是 `~/Pictures/aseprite-mcp/references/`，设置过 `ASEPRITE_MCP_SPRITES_DIR` 时改用其下的 `references/`。可将几张自有图片放进去，也可把已有目录挂成库。每段 JSON 是一次独立的工具调用。查看帮助用 `{"op":"help"}`。

```json
{"op":"overview"}
{"op":"scan","library":"default","limit":3}
{"op":"find","limit":3,"options":{"preview":true}}
```

调用方优先沿用选定的参考。概览只读索引。通常只需看首批候选，证据够用就停。要定位一处细节，用上次的 sheet 和编号，或者用稳定的 id。

```json
{
  "op": "inspect",
  "options": {
    "sheet": "上次的sheet",
    "number": 1,
    "rect": [4, 5, 10, 8],
    "scale": 8,
    "pixels": true
  }
}
```

## 目录与项目

默认读取 `~/.config/aseprite-mcp/references.json`，遵循 `XDG_CONFIG_HOME`。可在服务环境设置 `ASEPRITE_MCP_REFERENCES` 指向另一份可信配置文件。每次调用重新加载文件。切换环境变量需重启本机服务。请使用绝对路径。以下示例路径仅用于说明。

```json
{
  "storage": "/data/art-index",
  "cacheMiB": 512,
  "libraries": {
    "shared": {
      "source": "/data/sprites",
      "medium": "sprite",
      "origin": "original",
      "storage": "/data/shared-index"
    }
  },
  "projects": {
    "garden": {
      "libraries": ["shared", "photos"],
      "sources": {
        "photos": {
          "source": "/data/photos",
          "medium": "photo",
          "files": ["leaf.jpg", "twig.png"]
        }
      },
      "storage": "/data/garden-index",
      "cacheMiB": 64,
      "prefer": []
    }
  }
}
```

- 每次传 `project:"garden"`。省略时使用 default。一个项目可挂 1–8 个库。projects 下的 sources 可新增库或按同名覆盖。指定 files 后仅授权列出的相对文件，PXLS 需同时列出主纹理。未指定 files 会授权该源目录下受支持的素材。不要将任意收到的 JSON 当成可信配置。
- 原图库只读。工具只接受配置中已有的名字。scope 使用相对路径和正斜杠，拒绝越界和链接。存储位置须在所有原图库之外。不要把配置或数据库放进允许其他绘图程序写入的目录。元数据、用户判断和缓存分别在 index、notes 和 cache SQLite 文件。库的 storage 优先于项目和全局 storage。共享同名源与同一索引位置可复用索引。项目各自保留判断、查看进度、编号和偏好。更改项目名或 storage 会切换数据位置。
- cacheMiB 限制每项目近期生成的缩略图及放大图 PNG 数据，默认 512 MiB，0 禁用。数据库页和索引另计。按最后使用时间淘汰。调用 `{"op":"clearCache","project":"garden"}` 只清该项目预览缓存。原图、标注和索引保留。
- `reference` 的预览直接返回 MCP PNG 内容块。没有 UI、后台遍历、模型调用或自动语义标注。原图、数据库和本机配置都不进 npm 包。

## 查询与断点

| op | 用法 |
| --- | --- |
| overview | 项目和库、文件数、去重素材数、帧数、最近扫描断点、已看数和缓存用量 |
| scan | 指定 library，scope 是一个文件或子目录。match 按文件名路径子串筛选。默认处理 6 个文件，limit 为 1–32。单个分层文件为一批中的最小单位 |
| find | match 按路径或动作子串，action 精确匹配。limit 默认 6，最多 16。offset 接 next。complete 表示范围覆盖程度，total 表示已索引的匹配代表数 |
| inspect | 按 options.id、ids 或 sheet 和 number 获取元数据。layer 用名称或从 0 开始的层序号。未指定层时读取合成结果 |
| todo | 按原筛选条件列出未看帧。看图后从 offset 0 继续，普通 find 分页才使用 next |
| tag、export | 按目标和维度追加带出处的标签，或按页导出 JSON 历史。调用方按需写入自己的工作目录 |
| learn、lessons | 记录或修正带证据的条件性观察，按 subject 或 id 查询有效观察 |

同一 library、scope、match 的 scan 未完时会从上次完成的文件继续，已完成后再调用会增量复查。用 `options.restart:true` 重开一次部分扫描。文件时间、大小和依赖图集状态决定是否重新解析。未覆盖或有读取错误时避免声称全库无结果。删除文件后重新扫其父目录。整库整理只在用户明确要求时做。

完全相同的文件按内容指纹去重，返回相对来源列表（每条至多 16 个）。同动作方向的帧和相似亮度缩略图只作分组。默认浏览按组取代表，指定 action 会展开。用 `options.representative:false` 检查几像素的差别。独立源原位更新尽量保留 ID，重新命名的相同文件按指纹找回。重复文件分叉、帧身份改变时可能得到新 ID。重扫不改人工记录，内容有变时用 recheck 标记复核。

options 支持 format、medium、origin、subject、tags、frame、direction、prefer、style 和 unseen。ID 列表 ids 按给出顺序查找，prefer 优先展示指定参考。图像坐标以原图或合成帧左上角为原点。帧、层从 0 开始，合集编号从 1 开始。一次最多返回一张编号合集及一张局部对照图。rect 为 [x,y,w,h]。不同位置可给前 1–4 项分别传同尺寸的 rects。scale 为 1–24，放大后单个局部每边最多 1024。preview:false 只取数据。pixels:true 限制每块 512 像素，超过 91 个字符键时读取 map.tiles，spriteRect 保留原图坐标。行尾省略的点代表透明像素。

## 标注和经验

```json
{"op":"tag","project":"garden","options":{"updates":[{"id":"实际ID","level":"asset","by":"agent","tags":{"subject":["fern","leaf"],"reference_for":["shape","color"]}},{"id":"实际ID","level":"region","rect":[3,4,5,4],"by":"agent","tags":{"part":"tip"},"note":"尖端仅占一像素。"}]}}
{"op":"find","project":"garden","options":{"subject":"fern","tags":{"part":"tip"},"style":true,"preview":true}}
{"op":"learn","project":"garden","options":{"lesson":{"ids":["实际ID"],"subject":"fern","when":"16 像素图标","text":"保留叶尖处的一像素轮廓。"}}}
```

每次 1–64 个更新，level 可选 asset、action、frame、layer、region。默认 frame。一个维度可以有多个值，同一目标同一维度按 user、agent、auto 从高到低生效，同级以后写的为准。空数组清除该维度。仅将用户亲自确认的内容记作 user。程序读取的格式、帧序、尺寸和变换独立保存。标签中的 medium 表示媒介，reference_for 表示用途，origin 表示原作、衍生或草稿等来源。设置 origin 为 agent、draft、generated 或 derivative 的素材默认排除在 style 查询和经验归纳外，只有用户明确批准后再标 user 的 approved 为 yes。工具无法仅凭像素判断来源。

修正经验时传 lesson.key 和需改的字段，废弃时加 retired:true。export 每页最多 64 项，按 next 续读。标注和经验不会自动改变画布。

## 格式边界

- PNG、JPEG 按源像素方向和 sRGB 解码。高分辨率图片按需缩放、裁切，不推断 EXIF 旋转后的坐标。单文件上限 128 MiB，单图上限 64 兆像素。
- Aseprite 支持常规 RGBA、灰度及现代索引色图层、链接 cel、标签和常用混合。direction 表示标签播放方向，duration 单位毫秒。暂不支持瓦片图层。复杂嵌套分组混合、旧调色板和特殊色彩配置可能与编辑器预览不同。
- PXLS 支持带 PACK 和 POSE 段的分层帧，主纹理可内嵌，或为同目录、同级 Texture2D 目录下的 `文件名.texture_0.png` 等。图集 rect 去除留边，x/y 表示帧内中心，记录 scale、rotation、方向、ticks 及序列偏移。负缩放表示翻转。预览不执行游戏运行时特效、辅助材质或自动生成另一朝向，复杂姿势仍需比对原作。
