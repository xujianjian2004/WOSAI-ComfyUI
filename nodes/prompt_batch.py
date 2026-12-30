"""WOSAI prompt batch node: pick one prompt by index with opt-in front-end auto-increment."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import (
    normalize_text_items,
    parse_prompts_json,
    select_prompt,
    stable_digest,
    unwrap_list_input,
)


class WOSAI_PromptBatch:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Select one prompt by index; the node UI can auto-advance after each run"
    RETURN_TYPES = ("STRING", "INT", "INT")
    RETURN_NAMES = ("prompt", "index", "total")
    INPUT_IS_LIST = True
    FUNCTION = "get_prompt"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompts_json": ("STRING", {"default": "[]", "multiline": True, "hidden": True}),
                "index": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
                "auto_increment": ("BOOLEAN", {"default": False}),
            },
            "optional": {
                "prompts": ("STRING", {"forceInput": True}),
            },
        }

    @classmethod
    def IS_CHANGED(cls, prompts_json="[]", index=0, auto_increment=False, prompts=None):
        return stable_digest(
            "prompt_batch",
            unwrap_list_input(prompts_json, "[]"),
            unwrap_list_input(index, 0),
            unwrap_list_input(auto_increment, False),
            prompts,
        )

    @classmethod
    def VALIDATE_INPUTS(cls, prompts_json="[]", index=0, auto_increment=False, prompts=None):
        if prompts is not None:
            # Dynamic upstreams emit empty placeholders during validation.
            return True
        try:
            parse_prompts_json(unwrap_list_input(prompts_json, "[]"))
        except ValueError as error:
            return str(error)
        if int(unwrap_list_input(index, 0)) < 0:
            return "index must be >= 0"
        return True

    def get_prompt(self, prompts_json="[]", index=0, auto_increment=False, prompts=None):
        # INPUT_IS_LIST nodes receive constants wrapped in one-element lists
        # while linked inputs (prompts) arrive as the upstream list itself.
        index = int(unwrap_list_input(index, 0))
        if prompts is not None:
            items = normalize_text_items(prompts)
        else:
            items = parse_prompts_json(unwrap_list_input(prompts_json, "[]"))
        prompt, clamped, total = select_prompt(items, index)
        # Emit UI data so ComfyUI sends the ``executed`` event used for auto-increment.
        return {
            "ui": {"wosai_prompt_batch": [{"index": clamped, "total": total, "prompt": prompt}]},
            "result": (prompt, clamped, total),
        }


NODE_CLASS_MAPPINGS = {"WOSAI_PromptBatch": WOSAI_PromptBatch}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_PromptBatch": "Prompt Batch"}
