"""WOSAI Qwen llama TE unload node."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.qwen_te import QwenStorage
from wosai_core.types import ANY


class WOSAI_QwenTEUnload:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Unload the Qwen model to free memory; passes any input through"
    RETURN_TYPES = (ANY,)
    RETURN_NAMES = ("any_output",)
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "any_input": (ANY, {"tooltip": "Any input passed straight through after unloading."}),
            }
        }

    def run(self, any_input=None):
        QwenStorage.unload()
        return (any_input,)


NODE_CLASS_MAPPINGS = {"WOSAI_QwenTEUnload": WOSAI_QwenTEUnload}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_QwenTEUnload": "Qwen llama TE Unload"}
