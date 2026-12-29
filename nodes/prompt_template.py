"""WOSAI prompt template node: resolve @1..@8 placeholders recursively."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import render_template, stable_digest

_SLOTS = tuple(f"text{i}" for i in range(1, 9))


class WOSAI_PromptTemplate:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Fill a template using @1..@8 slots with bounded nested resolution"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "replace_text"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "template": ("STRING", {"default": "", "multiline": True}),
            },
            "optional": {
                slot: ("STRING", {"forceInput": True}) for slot in _SLOTS
            },
        }

    @classmethod
    def IS_CHANGED(cls, template="", text1="", text2="", text3="", text4="",
                   text5="", text6="", text7="", text8=""):
        return stable_digest("prompt_template", template, text1, text2, text3,
                             text4, text5, text6, text7, text8)

    def replace_text(self, template="", text1="", text2="", text3="", text4="",
                     text5="", text6="", text7="", text8=""):
        return (render_template(template, (text1, text2, text3, text4,
                                            text5, text6, text7, text8)),)


NODE_CLASS_MAPPINGS = {"WOSAI_PromptTemplate": WOSAI_PromptTemplate}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_PromptTemplate": "Prompt Template"}
