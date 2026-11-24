# MOSS Layout Editor

ComfyUI 节点的可视化 **MOSS Layout JSON** 编辑器。

节点只有一件事：在画布上摆 `object` / `character` / `text` 三类 box，输出
**MOSS Layout 提示词** + **画布宽高**。跟漫画、分镜、角色表都无关，只认 MOSS Layout 规范。

```
MOSS Layout Editor ── layout (STRING) ──→ CLIPTextEncode
                    ├─ width  (INT)  ──→ EmptyLatentImage
                    └─ height (INT)  ──┘
```

## 安装

放到 `ComfyUI/custom_nodes/` 下，重启 ComfyUI。没有第三方依赖。

```
custom_nodes/ComfyUI-MOSS-Layout-Editor/
```

节点在菜单 **MOSS → layout → MOSS Layout Editor**。

## 用法

1. 加一个 **MOSS Layout Editor** 节点
2. 点节点上的 **打开布局编辑器…**
3. 左侧画布：`+ object` / `+ character` / `+ text` 加框，拖拽移动，手柄改尺寸
4. 点任意一个框，**框下方**弹出属性窗，填 `caption`（`text` 类型再填要渲染的字），
   需要的话加 `tags` 和 `palette`（一排色块，点「＋ 颜色」加，最多 5 个）
5. 右侧填 `summary.caption`，同页还有 `summary.palette`（整图主色）；要改画布点 **修改画布**
6. 右栏最下面是**所有 box 的列表**：一行一个，左边色条区分 `object` / `character` / `text`，
   点某一行的内容就选中画布上对应的框（框在视野外会自动滚过去）
7. 想复用一段现成的布局：点 **导入** 粘 JSON（宽高也能按比例算）；想拿走提示词：点 **复制提示词**

### 画布操作

| 操作 | 效果 |
| --- | --- |
| 拖拽框 | 移动；靠近其他框的边缘会吸附并显示参考线 |
| 拖手柄 | 改尺寸（8 个方向），最小 40×40，按网格步长取整 |
| `Shift` + 点击 | 加选 / 减选 |
| `Alt` + 点击 | 框叠在一起时，往下穿一层选 |
| `Ctrl` + 滚轮 | 缩放；工具栏「视图」里也能拉滑杆、调底色、改网格（悬停或点一下打开） |
| `Ctrl+Z` / `Ctrl+Shift+Z` | 撤销 / 重做（在输入框里按就撤文字，不动画布） |
| `Del` | 删除选中的框 |
| `Ctrl+C` / `Ctrl+V` | 复制 / 粘贴框 |
| `Esc` | 先收起属性浮窗，再按一次关弹窗 |

框**可以拖到画布外面**：画布周围留了一圈空间，越界的框照样画出来、能选中能拖回来，
不会被视口裁掉（虚线是画布边界）。

## 画布尺寸

点 **修改画布**：

- 直接填宽高（自动对齐到 16 的倍数）
- 或按官方 `ResolutionSelector` 的算法算：比例 + 百万像素 + 对齐 → 得到一个尺寸
- 改尺寸时可选现有 box 怎么处理：**按轴缩放**（默认）/ **等比缩放** / **不缩放**

节点输出的 `width` / `height` 就是这里定的，已对齐到 16 的倍数。

比例 / 百万像素 / 对齐 / 缩放方式会记在浏览器里，**下次打开（导入弹窗也算）还是上次那套**。

## 输出倍率

右栏「输出倍率」默认 `1`，**只影响输出**：

```
画布 800 × 1200，倍率 1.5  →  输出 width 1200、height 1800，提示词里的坐标同比放大
```

编辑器里的画布、坐标、box 大小都不会变。倍率随工作流保存，重新打开还在。
放大发生在后端（`nodes.py`），所以拿到的 `layout` 和 `width/height` 永远是一致的。

## 导入 / 导出

**导入** 认两种形态：

- 终稿形态：`bbox_coord_space: "abs_centralized"`、`bbox_format: "yxyx"`，没有宽高
- 草稿形态：`"abs"` / `"xyxy"`，根上带 `width` / `height`

不带标记时靠「有没有负坐标」猜。JSON 里带宽高的话会自动填进尺寸框。

**改尺寸** 和 **导入** 共用同一套宽高控件：可以直接填，也可以「比例 + 百万像素 + 对齐」
按官方 `ResolutionSelector` 的算法算一组（导入弹窗里只有尺寸，没有 box 缩放选意）。

**配色** `palette` 在 `summary`（整图主色）和单个 item（该元素局部色）上都能填，
格式 `#RRGGBB`，1–5 个，按面积从大到小。空着就不写进提示词。

**复制提示词** 复制的是最终发给模型的那段单行 JSON（`summary` → `items` →
`bbox_coord_space` → `bbox_format`，不含宽高）。

## 数据存在哪

全部在节点的一个 socketless 隐藏输入 `layout_json` 里，形如：

```json
{"width": 800, "height": 1200, "layout_json": "{\"summary\":{…},\"items\":[…]}"}
```

随工作流保存。外壳和提示词绑在一起，避免尺寸和坐标各说各话。

## 后端校验

排队时 `nodes.py` 会再校验一遍。**校验不通过不会抛错**，而是：

- `layout` 输出空字符串
- `width` / `height` 尽量沿用节点里记下的尺寸（拿不到就 16）
- 具体原因打一条 warning 到 ComfyUI 控制台

这样接在后面的节点照常跑，不会因为一段坏数据把整条流程炸掉。

检查项：

- 字段超出规范白名单
- `label` 不是三种之一
- `text` 项没写 `text`
- `bbox` 不是四个整数 / `x1>=x2`
- `summary.caption` 为空
- `palette` 不是 #RRGGBB / 超过 5 个

## 自测

```bash
# 纯逻辑（坐标换算、编解码、缩放、分辨率算法）
node tools/test-doc.mjs

# 后端节点
..\..\..\python_embeded\python.exe -X utf8 tools/test_node.py

# 浏览器端到端（需要 ComfyUI 在跑 + 本机 Chrome）
node tools/e2e.mjs
```

## 目录

```
├── __init__.py          V3 入口（comfy_entrypoint + WEB_DIRECTORY）
├── nodes.py             MossLayoutEditor 节点
├── pyproject.toml
├── docs/                节点帮助页
├── js/
│   ├── moss_layout.js   扩展入口：按钮、隐藏 widget、打开弹窗
│   ├── style.css
│   └── lib/
│       ├── doc.js       MOSS Layout 编解码 / 校验 / 缩放（纯函数）
│       ├── canvas.js    画布（框、手柄、参考线、网格）
│       ├── editor.js    弹窗主体 + 内联浮窗
│       ├── dialogs.js   弹窗外壳 + 尺寸弹窗 + 导入弹窗
│       └── vendor/      preact / htm（自包含 ESM）
└── tools/               自测
```
