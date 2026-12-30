"""WOSAI text list node: collect up to four upstream text strings into a list."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import normalize_text_items, stable_digest

_SLOTS = ("text1", "text2", "text3", "text4")


class WOSAI_TextList:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Merge up to four upstream text inputs into one text list"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("texts",)
    INPUT_IS_LIST = True
    OUTPUT_IS_LIST = (True,)
    FUNCTION = "build"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                slot: ("STRING", {"forceInput": True}) for slot in _SLOTS
            },
        }

    @classmethod
    def IS_CHANGED(cls, text1=None, text2=None, text3=None, text4=None):
        return stable_digest("text_list", text1, text2, text3, text4)

    def build(self, text1=None, text2=None, text3=None, text4=None):
        items: list[str] = []
        for value in (text1, text2, text3, text4):
            items.extend(normalize_text_items(value))
        # ComfyUI crashes on empty OUTPUT_IS_LIST values; keep one prompt slot.
        return (items or [""],)


NODE_CLASS_MAPPINGS = {"WOSAI_TextList": WOSAI_TextList}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_TextList": "Text List"}
