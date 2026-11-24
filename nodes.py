"""MOSS Layout Editor —— 节点实现（ComfyUI V3 API）。

节点只做三件事：
    1. 收下前端编辑器写好的 MOSS Layout JSON（已经是终稿形态）
    2. 把它校验一遍，顺便把画布宽高对齐到 16 的倍数
    3. 原样吐出提示词 + 宽 + 高

格式规范见 MOSS Layout JSON：只认 summary / items / bbox_coord_space / bbox_format
这四层结构，label 只有 object、character、text 三种。
"""

from __future__ import annotations

import json
import logging
import math
import re
from typing import Any

from comfy_api.latest import io

log = logging.getLogger(__name__)

LABELS = ("object", "character", "text")

ALLOWED_TOP = {"summary", "items", "bbox_coord_space", "bbox_format", "width", "height"}
ALLOWED_SUMMARY = {"meta", "canvas", "caption", "palette"}
ALLOWED_ITEM = {"label", "caption", "bbox", "text", "tags", "palette"}
CANVAS_VALUES = {"single", "multi_panel", "collage"}

PALETTE_HEX = re.compile(r"^#[0-9A-Fa-f]{6}$")
MAX_PALETTE = 5

ALIGN = 16


class LayoutError(ValueError):
    """布局不合法。错误消息直接给用户看，所以要写人话。"""


def _align(value: int, align: int = ALIGN) -> int:
    """宽高对齐到 16 的倍数（向上取整），最小值 = align。"""
    value = int(value)
    if value <= 0:
        return align
    return max(align, ((value + align - 1) // align) * align)


def _round(value: float) -> int:
    """四舍五入（.5 向上），跟前端 Math.round 一致。"""
    return int(math.floor(value + 0.5)) if value >= 0 else int(math.ceil(value - 0.5))


def _as_int_list(value: Any, where: str) -> list[int]:
    if not isinstance(value, (list, tuple)) or len(value) != 4:
        raise LayoutError(f"{where} 的 bbox 必须是四个数，收到的是 {value!r}")
    out = []
    for one in value:
        if isinstance(one, bool) or not isinstance(one, (int, float)):
            raise LayoutError(f"{where} 的 bbox 必须全是数字，收到的是 {value!r}")
        if float(one) != int(one):
            raise LayoutError(f"{where} 的 bbox 必须是整数，收到的是 {value!r}")
        out.append(int(one))
    return out


def _check_palette(value: Any, where: str) -> None:
    """palette 只能是 1–5 个 #RRGGBB。"""
    if value is None:
        return
    if not isinstance(value, list) or not all(isinstance(one, str) for one in value):
        raise LayoutError(f"{where} 的 palette 必须是字符串数组")
    if len(value) > MAX_PALETTE:
        raise LayoutError(f"{where} 的 palette 最多 {MAX_PALETTE} 个颜色，收到 {len(value)} 个")
    for one in value:
        if not PALETTE_HEX.match(one):
            raise LayoutError(f"{where} 的 palette 里「{one}」不是 #RRGGBB")


def validate_layout(doc: Any) -> dict:
    """按规范校验一遍。返回解析后的 doc（不改内容，只检查）。"""
    if not isinstance(doc, dict):
        raise LayoutError("MOSS Layout 的最外层必须是一个 JSON 对象")

    extra = set(doc) - ALLOWED_TOP
    if extra:
        raise LayoutError(
            "MOSS Layout 出现了规范之外的字段：" + "、".join(sorted(extra))
        )
    if doc.get("bbox_coord_space") != "abs_centralized":
        raise LayoutError('bbox_coord_space 必须是 "abs_centralized"')
    if doc.get("bbox_format") != "yxyx":
        raise LayoutError('bbox_format 必须是 "yxyx"')

    summary = doc.get("summary")
    if not isinstance(summary, dict):
        raise LayoutError("summary 不能为空，至少要写 caption")
    extra = set(summary) - ALLOWED_SUMMARY
    if extra:
        raise LayoutError("summary 出现了规范之外的字段：" + "、".join(sorted(extra)))
    caption = summary.get("caption")
    if not isinstance(caption, str) or not caption.strip():
        raise LayoutError("summary.caption 不能为空：整张图的画面描述写在这里")
    if summary.get("canvas") is not None and summary["canvas"] not in CANVAS_VALUES:
        raise LayoutError(
            'summary.canvas 只能是 single / multi_panel / collage，收到的是 '
            + repr(summary["canvas"])
        )
    meta = summary.get("meta")
    if meta is not None and not (
        isinstance(meta, list) and all(isinstance(x, str) for x in meta)
    ):
        raise LayoutError("summary.meta 必须是字符串数组")
    _check_palette(summary.get("palette"), "summary")

    items = doc.get("items")
    if not isinstance(items, list) or not items:
        raise LayoutError("MOSS Layout 至少要有一个 box（items 不能为空）")

    for index, item in enumerate(items, start=1):
        where = f"第 {index} 个 box"
        if not isinstance(item, dict):
            raise LayoutError(f"{where} 不是对象")
        extra = set(item) - ALLOWED_ITEM
        if extra:
            raise LayoutError(
                f"{where} 出现了规范之外的字段：" + "、".join(sorted(extra))
            )
        label = item.get("label")
        if label not in LABELS:
            raise LayoutError(
                f"{where} 的 label「{label}」不合法，只能是 object / character / text"
            )
        item_caption = item.get("caption")
        if not isinstance(item_caption, str) or not item_caption.strip():
            raise LayoutError(f"{where} 的 caption 不能为空")
        bbox = _as_int_list(item.get("bbox"), where)
        y1, x1, y2, x2 = bbox
        if not (x1 < x2 and y1 < y2):
            raise LayoutError(f"{where} 的 bbox 要满足 x1<x2 且 y1<y2，收到的是 {bbox}")
        if label == "text":
            text = item.get("text")
            if not isinstance(text, str) or not text:
                raise LayoutError(f"{where} 的 label 是 text，但没有写 text 字段")
        tags = item.get("tags")
        if tags is not None and not (
            isinstance(tags, list) and all(isinstance(x, str) for x in tags)
        ):
            raise LayoutError(f"{where} 的 tags 必须是字符串数组")
        _check_palette(item.get("palette"), where)

    return doc


class MossLayoutEditor(io.ComfyNode):
    """画布上摆 box，输出 MOSS Layout 提示词和画布宽高。"""

    @classmethod
    def define_schema(cls) -> io.Schema:
        return io.Schema(
            node_id="MossLayoutEditor",
            display_name="MOSS Layout Editor",
            category="MOSS/layout",
            description=(
                "用可视化编辑器摆放 object / character / text 三类 box，"
                "输出 MOSS Layout JSON 提示词与画布宽高。"
                "输入由节点上的按钮维护，不需要手填。"
            ),
            inputs=[
                io.String.Input(
                    "layout_json",
                    default="",
                    socketless=True,
                    tooltip="由「打开布局编辑器」写入；一般不用手改",
                ),
            ],
            outputs=[
                io.String.Output("layout", tooltip="MOSS Layout JSON 单行提示词"),
                io.Int.Output("width", tooltip="画布宽（已对齐到 16 的倍数）"),
                io.Int.Output("height", tooltip="画布高（已对齐到 16 的倍数）"),
            ],
        )

    @classmethod
    def execute(cls, layout_json: str) -> io.NodeOutput:
        """按 MOSS Layout 校验并输出。

        校验不通过**不抛错**：提示词给空字符串，宽高给对齐后的值，
        原因写进控制台日志。这样接在后面的节点照常跑，不会整条流程炸掉。
        """
        text = (layout_json or "").strip()
        if not text:
            log.warning("[MOSS Layout] 还没有布局，输出空提示词")
            return io.NodeOutput("", 1024, 1024)

        try:
            return cls._build(text)
        except LayoutError as err:
            log.warning("[MOSS Layout] 校验没通过，输出空提示词：%s", err)
            return io.NodeOutput("", *cls._fallback_size(text))
        except Exception as err:  # noqa: BLE001 - 任何意外都不该炸掉整条工作流
            log.warning("[MOSS Layout] 解析失败，输出空提示词：%s", err)
            return io.NodeOutput("", *cls._fallback_size(text))

    @staticmethod
    def _fallback_size(text: str) -> tuple[int, int]:
        """校验失败时尽量保住画布尺寸，保不住就用 16×16。"""
        try:
            payload = json.loads(text)
            width = _align(payload.get("width") or ALIGN)
            height = _align(payload.get("height") or ALIGN)
            return width, height
        except Exception:  # noqa: BLE001
            return ALIGN, ALIGN

    @classmethod
    def _build(cls, text: str) -> io.NodeOutput:
        try:
            payload = json.loads(text)
        except json.JSONDecodeError as err:
            raise LayoutError(
                f"节点数据不是合法 JSON（第 {err.lineno} 行第 {err.colno} 列）：{err.msg}"
            ) from err

        # 编辑器存的是「编辑态」：画布尺寸 + 输出倍率 + 按画布尺寸算好的布局。
        # 倍率只在输出时生效——这里把尺寸和坐标一起放大，画布本身不变。
        width = height = None
        scale = 1.0
        if isinstance(payload, dict) and "layout_json" in payload:
            width = payload.get("width")
            height = payload.get("height")
            try:
                scale = float(payload.get("scale") or 1)
            except (TypeError, ValueError):
                scale = 1.0
            inner = payload.get("layout_json")
            if not isinstance(inner, str) or not inner.strip():
                raise LayoutError("节点数据的 layout_json 是空的：重新打开编辑器保存一次")
            try:
                doc = json.loads(inner)
            except json.JSONDecodeError as err:
                raise LayoutError(
                    f"MOSS Layout 不是合法 JSON（第 {err.lineno} 行第 {err.colno} 列）：{err.msg}"
                ) from err
            prompt = inner.strip()
        else:
            # 兼容只有布局、没有外壳的老数据
            doc = payload
            prompt = text

        validate_layout(doc)

        base_w = _align(width if width else 1024)
        base_h = _align(height if height else 1024)
        if not (scale > 0):
            scale = 1.0

        out_w = _align(base_w * scale) if scale != 1.0 else base_w
        out_h = _align(base_h * scale) if scale != 1.0 else base_h
        if (out_w, out_h) != (base_w, base_h):
            # 坐标是中心原点，所以直接按各自倍率乘，等价于绕画布中心缩放
            sx = out_w / base_w
            sy = out_h / base_h
            for item in doc["items"]:
                y1, x1, y2, x2 = item["bbox"]
                item["bbox"] = [
                    _round(y1 * sy),
                    _round(x1 * sx),
                    _round(y2 * sy),
                    _round(x2 * sx),
                ]
            prompt = json.dumps(doc, ensure_ascii=False, separators=(",", ":"))

        return io.NodeOutput(prompt, out_w, out_h)
