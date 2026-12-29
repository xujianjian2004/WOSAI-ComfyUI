"""WOSAI 2D slider node: draggable pad driving two wildcard numeric outputs."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.slider_2d import MAX_LIMIT, MIN_LIMIT, resolve_axes
from wosai_core.text_tools import stable_digest
from wosai_core.types import ANY


class WOSAI_OmniSlider2D:
    CATEGORY = CATEGORY_PREFIX + "工具"
    DESCRIPTION = "2D drag pad outputting two independent INT or FLOAT values"
    RETURN_TYPES = (ANY, ANY)
    RETURN_NAMES = ("X", "Y")
    FUNCTION = "resolve"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "Xi": ("INT", {"default": 512, "min": MIN_LIMIT, "max": MAX_LIMIT, "step": 1}),
                "Xf": ("FLOAT", {"default": 512.0, "min": MIN_LIMIT, "max": MAX_LIMIT, "step": 0.01}),
                "Yi": ("INT", {"default": 512, "min": MIN_LIMIT, "max": MAX_LIMIT, "step": 1}),
                "Yf": ("FLOAT", {"default": 512.0, "min": MIN_LIMIT, "max": MAX_LIMIT, "step": 0.01}),
                "isfloatX": ("INT", {"default": 0, "min": 0, "max": 1, "step": 1}),
                "isfloatY": ("INT", {"default": 0, "min": 0, "max": 1, "step": 1}),
                "config": ("STRING", {"default": "{}", "multiline": True, "hidden": True}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, Xi=512, Xf=512.0, Yi=512, Yf=512.0, isfloatX=0, isfloatY=0, config="{}"):
        return stable_digest("slider_2d", Xi, Xf, Yi, Yf, isfloatX, isfloatY, config)

    def resolve(self, Xi=512, Xf=512.0, Yi=512, Yf=512.0, isfloatX=0, isfloatY=0, config="{}"):
        return resolve_axes(Xi, Xf, Yi, Yf, isfloatX, isfloatY)


NODE_CLASS_MAPPINGS = {"WOSAI_OmniSlider2D": WOSAI_OmniSlider2D}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_OmniSlider2D": "OmniSlider 2D"}
