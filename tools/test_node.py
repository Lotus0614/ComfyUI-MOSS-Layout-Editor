"""后端节点自测：直接调 execute()，不用启动 ComfyUI。

    cd F:\\sd\\ComfyUI_windows_portable
    .\\python_embeded\\python.exe -X utf8 ComfyUI\\custom_nodes\\ComfyUI-MOSS-Layout-Editor\\tools\\test_node.py
"""

from __future__ import annotations

import importlib.util
import json
import logging
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent
PLUGIN = HERE.parent
COMFY_ROOT = PLUGIN.parent.parent  # ComfyUI/
sys.path.insert(0, str(COMFY_ROOT))

# comfy_api 要能 import 到；同时把插件当包加载（目录名带连字符，用 spec 手动加载）
spec = importlib.util.spec_from_file_location(
    "moss_layout_editor_nodes", PLUGIN / "nodes.py"
)
nodes = importlib.util.module_from_spec(spec)
spec.loader.exec_module(nodes)

LayoutError = nodes.LayoutError
Node = nodes.MossLayoutEditor

logging.disable(logging.WARNING)  # 校验失败会打 warning，跑测试时不用看

results = []


def check(name, fn):
    try:
        fn()
        results.append(True)
        print(f"  PASS  {name}")
    except Exception as err:  # noqa: BLE001
        results.append(False)
        print(f"  FAIL  {name}\n        {type(err).__name__}: {err}")


def layout(**patch):
    doc = {
        "summary": {"meta": ["poster"], "canvas": "single", "caption": "一张海报"},
        "items": [
            {"label": "object", "caption": "a cup", "bbox": [-288, -592, 352, 32]},
            {"label": "text", "caption": "title", "bbox": [-240, 160, -64, 640], "text": "把日常，过成诗。"},
        ],
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }
    doc.update(patch)
    return json.dumps(doc, ensure_ascii=False)


def wrap(layout_text: str, width: int, height: int, scale: float = 1) -> str:
    """编辑器写进节点的外壳：画布尺寸 + 输出倍率 + 内层终稿提示词。"""
    return json.dumps(
        {"width": width, "height": height, "scale": scale, "layout_json": layout_text},
        ensure_ascii=False,
    )


def expect_empty(payload, pattern=None):
    """校验不通过时：不抛错，提示词给空字符串，宽高仍然是正数。"""
    text, width, height = Node.execute(payload).result
    assert text == "", f"应该输出空字符串，实际是：{text[:60]!r}"
    assert width > 0 and height > 0, (width, height)


# ---------------------------------------------------------------- 正常路径


def normal():
    out = Node.execute(wrap(layout(), 1536, 1024))
    text, width, height = out.result  # io.NodeOutput 的值
    assert text.startswith('{"summary"'), text[:40]
    assert json.loads(text)["items"][1]["text"] == "把日常，过成诗。"
    assert (width, height) == (1536, 1024)


def align():
    _, width, height = Node.execute(wrap(layout(), 1000, 1000)).result
    assert (width, height) == (1008, 1008), (width, height)


def align_small():
    _, width, height = Node.execute(wrap(layout(), 3, 8)).result
    assert (width, height) == (16, 16), (width, height)


# ---------------------------------------------------------------- 报错路径

check("正常布局能原样吐出提示词和宽高", normal)
check("宽高自动对齐到 16 的倍数", align)
check("小于 16 的宽高抬到 16", align_small)
check("空布局给出「还没编辑」的提示", lambda: expect_empty("", "打开布局编辑器"))
check("不是 JSON 要说清第几行", lambda: expect_empty("{oops", "不是合法 JSON"))
check("items 为空输出空提示词", lambda: expect_empty(
    json.dumps({"summary": {"caption": "x"}, "items": [], "bbox_coord_space": "abs_centralized", "bbox_format": "yxyx"}),
    "至少要有一个 box",
))
check("label 只能是三种", lambda: expect_empty(
    json.dumps({
        "summary": {"caption": "x"},
        "items": [{"label": "panel", "caption": "c", "bbox": [0, 0, 10, 10]}],
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }),
    "label",
))
check("text 项必须有 text", lambda: expect_empty(
    json.dumps({
        "summary": {"caption": "x"},
        "items": [{"label": "text", "caption": "c", "bbox": [0, 0, 10, 10]}],
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }),
    "没有写 text",
))
check("多出来的字段要拒绝", lambda: expect_empty(wrap(layout(extra="nope"), 1536, 1024), "规范之外的字段"))
check("summary.caption 不能为空", lambda: expect_empty(wrap(layout(summary={"canvas": "single"}), 1536, 1024),
    "summary.caption 不能为空",
))
check("bbox 顺序反了输出空提示词", lambda: expect_empty(
    json.dumps({
        "summary": {"caption": "x"},
        "items": [{"label": "object", "caption": "c", "bbox": [10, 10, 0, 0]}],
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }),
    "x1<x2",
))
check("bbox 不是四个数输出空提示词", lambda: expect_empty(
    json.dumps({
        "summary": {"caption": "x"},
        "items": [{"label": "object", "caption": "c", "bbox": [0, 0, 10]}],
        "bbox_coord_space": "abs_centralized",
        "bbox_format": "yxyx",
    }),
    "四个数",
))


# ---------------------------------------------------------------- palette


def palette_ok():
    payload = json.loads(layout())
    payload["summary"]["palette"] = ["#F2E8DA", "#8a7a66"]
    payload["items"][0]["palette"] = ["#1F3D2B"]
    text, _, _ = Node.execute(wrap(json.dumps(payload, ensure_ascii=False), 1536, 1024)).result
    out = json.loads(text)
    assert out["summary"]["palette"] == ["#F2E8DA", "#8a7a66"]
    assert out["items"][0]["palette"] == ["#1F3D2B"]


def palette_bad_hex():
    payload = json.loads(layout())
    payload["items"][0]["palette"] = ["red"]
    expect_empty(wrap(json.dumps(payload, ensure_ascii=False), 1536, 1024), "不是 #RRGGBB")


def palette_too_many():
    payload = json.loads(layout())
    payload["summary"]["palette"] = ["#000000"] * 6
    expect_empty(wrap(json.dumps(payload, ensure_ascii=False), 1536, 1024), "最多")


check("palette 能透传", palette_ok)
check("palette 色值不合法输出空提示词", palette_bad_hex)
check("palette 超过 5 个输出空提示词", palette_too_many)

# ---------------------------------------------------------------- 输出倍率


def scale_doubles():
    base = json.loads(layout())
    text, width, height = Node.execute(wrap(layout(), 800, 1200, scale=2)).result
    assert (width, height) == (1600, 2400), (width, height)
    out = json.loads(text)
    for before, after in zip(base["items"], out["items"]):
        for i in range(4):
            assert after["bbox"][i] == before["bbox"][i] * 2, (before["bbox"], after["bbox"])


def scale_one_is_passthrough():
    original = layout()
    text, width, height = Node.execute(wrap(original, 800, 1200)).result
    assert text == original
    assert (width, height) == (800, 1200)


def scale_half():
    base = json.loads(layout())
    text, width, height = Node.execute(wrap(layout(), 800, 1200, scale=0.5)).result
    # 600 不是 16 的倍数，对齐后是 608
    assert (width, height) == (400, 608), (width, height)
    out = json.loads(text)
    sx, sy = 400 / 800, 608 / 1200
    before = base["items"][0]["bbox"]
    after = out["items"][0]["bbox"]
    expect = [round(before[0] * sy), round(before[1] * sx), round(before[2] * sy), round(before[3] * sx)]
    assert all(abs(a - b) <= 1 for a, b in zip(after, expect)), (after, expect)


def canvas_on_32_grid():
    """前端的画布现在是 32 的倍数（拖拽 / 导入都会对齐），后端要原样透传。"""
    original = layout()
    text, width, height = Node.execute(wrap(original, 1216, 688)).result
    assert (width, height) == (1216, 688), (width, height)
    assert text == original


check("画布 1216×688（32 的倍数）原样透传", canvas_on_32_grid)
check("输出倍率 2：尺寸和坐标一起放大", scale_doubles)
check("倍率 1：原样输出，连字符串都不变", scale_one_is_passthrough)
check("输出倍率 0.5：尺寸和坐标一起缩小", scale_half)
passed = sum(results)
print(f"\n{passed}/{len(results)} 通过")
sys.exit(0 if passed == len(results) else 1)
