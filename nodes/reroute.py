"""WOSAI directional reroute node: typed pass-through with optional direction UI."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.types import ANY


class WOSAI_Reroute:
    CATEGORY = CATEGORY_PREFIX + "逻辑"
    DESCRIPTION = "Pass any value through with selectable port directions on the canvas"
    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"input": (ANY,)}}
    RETURN_TYPES = (ANY,)
    RETURN_NAMES = ("output",)
    FUNCTION = "pass_through"
    OUTPUT_NODE = False

    @classmethod
    def VALIDATE_INPUTS(cls, input=None):
        return True

    def pass_through(self, input=None):
        return (input,)


NODE_CLASS_MAPPINGS = {"WOSAI_Reroute": WOSAI_Reroute}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_Reroute": "Directional Reroute"}
