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
5. 右侧填 `summary.caption`，同页还有 `summary.palette`（整图主色）；要改画布点右上角 **调整画布**
6. 右栏最下面是**所有 box 的列表**：一行一个，左边色条区分 `object` / `character` / `text`，
   点某一行的内容就选中画布上对应的框（框在视野外会自动滚过去）
7. 想复用一段现成的布局：点 **导入** 粘 JSON（画布大小自动定）；想拿走提示词：点 **复制提示词**

### 画布操作

| 操作 | 效果 |
| --- | --- |
| 拖拽框 | 移动；靠近其他框的边缘会吸附并显示参考线 |
| 拖框手柄 | 改框尺寸（8 个方向），最小 40×40，按网格步长取整 |
| 右上角 **调整画布** | 进调整模式：box 全部锁住，画布出现 8 个手柄和上方浮窗 |
| 调整模式里拖手柄 | 拖任意角 / 边改尺寸（对面固定），吸附到 **32**；拖动时网格也变成 32 |
| 调整模式里 `Shift` 拖 | 锁住宽高比（主边吸 32，另一边按比例） |
| 调整模式里 `Ctrl` 拖 | 所有 box 按轴跟着缩放（x、y 各用各的倍率） |
| `Shift` + 点击 | 加选 / 减选 |
| `Alt` + 点击 | 框叠在一起时，往下穿一层选 |
| `Ctrl` + 滚轮 | 缩放；工具栏「视图」里也能拉滑杆、调底色、改网格（悬停或点一下打开） |
| `Ctrl+Z` / `Ctrl+Shift+Z` | 撤销 / 重做（在输入框里按就撤文字，不动画布） |
| `Del` | 删除选中的框 |
| `Ctrl+C` / `Ctrl+V` | 复制 / 粘贴框 |
| `Esc` | 先收起属性浮窗（调整模式里是取消调整），再按一次关弹窗 |

框**可以拖到画布外面**：画布周围留了一圈空间，越界的框照样画出来、能选中能拖回来，
不会被视口裁掉（虚线是画布边界）。

## 画布尺寸

点右上角 **调整画布** 进模式，**改的东西先预览，点「确定」才生效**：

- 画布 8 个角 / 边都有手柄，拖哪个都行，吸附到 32 的倍数；对面那条边 / 角固定不动
- 上方的浮窗里可以直接选 **宽高比 + 百万像素 + 对齐**（和官方 `ResolutionSelector` 一个算法），
  选完按**中心为原点**改尺寸
- 浮窗里的 `box 跟着缩放` 勾上（或者拖的时候按住 `Ctrl`），box 会按轴跟着画布一起缩放；
  不勾就只改画布，内容原地不动
- **左上角**一直显示当前尺寸和宽高比，比如 `1024 × 576 · 16:9`，拖动时实时变
- **确定** = 一次历史（`Ctrl+Z` 整段撤销）；**取消** / `Esc` = 什么都没发生

调整期间画布比例是冻住的，所以手柄跟手；松手或确定后才重新「适应」窗口。

节点输出的 `width` / `height` 就是这个画布尺寸，后端会再对齐到 16 的倍数
（画布本身是 32 的倍数，所以通常原样透传）。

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

不带标记时靠「有没有负坐标」猜。

**不用填宽高**，导入时自动定：

| JSON 里 | 画布怎么来 |
| --- | --- |
| 带 `width` / `height` | 用它们，向上对齐到 32 的倍数（多出来的是右侧 / 底部空白） |
| 没带 | 按所有 box 的包围盒推一个刚好装下的尺寸，对齐到 32，内容居中 |

粘进去就能在弹窗里看到算出来的画布，确定前不用猜。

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
# 纯逻辑（坐标换算、编解码、缩放、画布对齐、自动定尺寸）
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
│       ├── doc.js       MOSS Layout 编解码 / 校验 / 预览（纯函数）
│       ├── canvas.js    画布（框、手柄、参考线、网格）
│       ├── editor.js    弹窗主体 + 内联浮窗 + 调整画布
│       ├── sizebar.js   调整画布时上方的浮窗
│       ├── dialogs.js   弹窗外壳 + 导入弹窗
│       └── vendor/      preact / htm（自包含 ESM）
└── tools/               自测
```
