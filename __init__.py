"""ComfyUI-MOSS-Layout-Editor 的入口。

V3 注册方式：定义 comfy_entrypoint()，不要同时给 NODE_CLASS_MAPPINGS
（ComfyUI 的加载器认为这两者互斥，有 NODE_CLASS_MAPPINGS 就不会调用 comfy_entrypoint）。
"""

from typing_extensions import override

from comfy_api.latest import ComfyExtension, io

from .nodes import MossLayoutEditor

# 前端扩展目录：里面的 .js 会被前端自动加载
WEB_DIRECTORY = "./js"

__all__ = ["WEB_DIRECTORY", "comfy_entrypoint"]


class MossLayoutExtension(ComfyExtension):
    @override
    async def get_node_list(self) -> list[type[io.ComfyNode]]:
        return [MossLayoutEditor]


async def comfy_entrypoint() -> MossLayoutExtension:
    return MossLayoutExtension()
