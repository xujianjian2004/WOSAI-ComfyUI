"""WOSAI text list and line splitter nodes."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import MAX_ITEMS, normalize_text_items, split_lines, stable_digest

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
            "optional": {slot: ("STRING", {"forceInput": True}) for slot in _SLOTS},
        }

    @classmethod
    def IS_CHANGED(cls, text1=None, text2=None, text3=None, text4=None):
        return stable_digest("text_list", text1, text2, text3, text4)

    def build(self, text1=None, text2=None, text3=None, text4=None):
        items: list[str] = []
        for value in (text1, text2, text3, text4):
            for item in normalize_text_items(value):
                if len(items) >= MAX_ITEMS:
                    break
                items.append(item)
            if len(items) >= MAX_ITEMS:
                break
        # ComfyUI crashes on empty OUTPUT_IS_LIST values; keep one prompt slot.
        return (items or [""],)


class WOSAI_SplitLines:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Split multiline text into a clean text list"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("texts",)
    OUTPUT_IS_LIST = (True,)
    FUNCTION = "split"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "text": ("STRING", {"forceInput": True}),
                "ignore_empty": ("BOOLEAN", {"default": True}),
                "trim": ("BOOLEAN", {"default": True}),
                "split_escaped_newline": ("BOOLEAN", {"default": True}),
                "split_html_br": ("BOOLEAN", {"default": True}),
            },
        }

    @classmethod
    def IS_CHANGED(
        cls,
        text=None,
        ignore_empty: bool = True,
        trim: bool = True,
        split_escaped_newline: bool = True,
        split_html_br: bool = True,
    ):
        return stable_digest(
            "split_lines", text, ignore_empty, trim, split_escaped_newline, split_html_br
        )

    def split(
        self,
        text=None,
        ignore_empty: bool = True,
        trim: bool = True,
        split_escaped_newline: bool = True,
        split_html_br: bool = True,
    ):
        texts = split_lines(
            text,
            ignore_empty=ignore_empty,
            trim=trim,
            split_escaped_newline=split_escaped_newline,
            split_html_br=split_html_br,
        )
        # Keep one (possibly empty) item so downstream list-input nodes never
        # receive an empty list from ComfyUI's fan-out.
        return (texts or [""],)


NODE_CLASS_MAPPINGS = {
    "WOSAI_TextList": WOSAI_TextList,
    "WOSAI_SplitLines": WOSAI_SplitLines,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_TextList": "Text List",
    "WOSAI_SplitLines": "Split Lines",
}
