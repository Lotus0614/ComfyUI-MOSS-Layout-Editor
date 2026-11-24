# MOSS Layout Editor

在画布上摆放 `object` / `character` / `text` 三类 box，输出 MOSS Layout JSON 提示词和画布宽高。

## 输入

| 输入 | 说明 |
| --- | --- |
| `layout_json` | 由节点上的「打开布局编辑器…」维护，随工作流保存。不用手填 |

## 输出

| 输出 | 说明 |
| --- | --- |
| `layout` | MOSS Layout JSON，单行终稿形态（`abs_centralized` / `yxyx`，不含宽高） |
| `width` | 画布宽，已对齐到 16 的倍数 |
| `height` | 画布高，已对齐到 16 的倍数 |

## 用法

```
MOSS Layout Editor ── layout ──→ CLIPTextEncode
                    ├─ width  
                    └─ height ──→ EmptyLatentImage
```

点「打开布局编辑器…」，在弹窗里：

- 左侧画布加框、拖动、拉手柄；`Shift` 多选，`Alt` 穿透，`Ctrl+Z` 撤销
- 点框会在框下方弹出属性窗，填 `caption`（`text` 类型再填 `text`），可加 `tags` 和 `palette` 配色
- 右侧写 `summary.caption` 和 `summary.palette`
- 画布大小点右上角 **调整画布**：进模式后 box 锁住，任意角 / 边都能拖（吸附 32），
  上方浮窗可选宽高比 + 分辨率；`Shift` 锁比例、`Ctrl` 连 box 一起缩放，
  改完点 **确定** 才生效，**取消** / `Esc` 还原
- 「导入」粘现成 JSON，画布自动定（有宽高就用，没有就按 box 推），「复制提示词」拿最终文本

详见同名 `README.md`。

## 格式规范

只认这四层结构：

```json
{
  "summary": { "meta": ["…"], "canvas": "single", "caption": "…", "palette": ["#F2E8DA"] },
  "items": [
    { "label": "object", "caption": "…", "bbox": [y1, x1, y2, x2], "palette": ["#8A7A66"] },
    { "label": "text", "caption": "…", "bbox": [y1, x1, y2, x2], "text": "…" }
  ],
  "bbox_coord_space": "abs_centralized",
  "bbox_format": "yxyx"
}
```

`label` 只有 `object` / `character` / `text`；`bbox` 是四个整数，中心原点，
`y_min<y_max`、`x_min<x_max`。多出来的字段会被拒绝。
