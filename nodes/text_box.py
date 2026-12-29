"""WOSAI text box node: multiline string with a stable cache fingerprint."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import stable_digest


class WOSAI_TextBox:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Multiline text box with a content-based cache key"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "output_text"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": ("STRING", {"default": "", "multiline": True}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, text=""):
        return stable_digest("text_box", text)

    def output_text(self, text=""):
        return ("" if text is None else str(text),)


NODE_CLASS_MAPPINGS = {"WOSAI_TextBox": WOSAI_TextBox}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_TextBox": "Text Box"}
