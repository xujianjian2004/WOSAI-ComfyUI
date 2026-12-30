"""WOSAI split lines node: turn multiline text into a text list."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import split_lines, stable_digest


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
        # ComfyUI indexes OUTPUT_IS_LIST values per downstream execution and
        # crashes on an empty list; keep one (possibly empty) prompt instead.
        return (texts or [""],)


NODE_CLASS_MAPPINGS = {"WOSAI_SplitLines": WOSAI_SplitLines}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_SplitLines": "Split Lines"}
