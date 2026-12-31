"""WOSAI clear cache node: pass any value through and release models / execution cache."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.types import ANY


class WOSAI_ClearCache:
    CATEGORY = CATEGORY_PREFIX + "工具"
    DESCRIPTION = "Pass any input through and release models or cache by switch"
    RETURN_TYPES = (ANY,)
    RETURN_NAMES = ("value",)
    FUNCTION = "clear_cache"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "value": (
                    ANY,
                    {
                        "tooltip": "任意内容，原样透传给下游 | Any value, passed through unchanged",
                    },
                ),
                "clear_cache": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "tooltip": "释放执行与节点缓存 | Free the execution and node cache",
                    },
                ),
                "clear_models": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "tooltip": "卸载已加载模型 | Unload the loaded models",
                    },
                ),
            }
        }

    def clear_cache(self, value=None, clear_cache=True, clear_models=True):
        # 与 ComfyUI 原生 POST /free 走同一套 prompt_queue 标志位：
        #   unload_models -> unload_all_models()；free_memory -> 执行/节点缓存重置。
        try:
            from server import PromptServer

            prompt_queue = PromptServer.instance.prompt_queue
            if clear_models:
                prompt_queue.set_flag("unload_models", True)
            if clear_cache:
                prompt_queue.set_flag("free_memory", True)
        except Exception:
            # 无队列（单测、脚本环境）时静默跳过，避免影响透传。
            pass
        return (value,)


NODE_CLASS_MAPPINGS = {"WOSAI_ClearCache": WOSAI_ClearCache}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_ClearCache": "Clear Cache"}
