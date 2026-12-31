"""WOSAI prompt queue node: pick one prompt by index from a local or upstream list."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import (
    normalize_text_items,
    parse_prompts_json,
    select_prompt,
    stable_digest,
    unwrap_list_input,
)


class WOSAI_PromptQueue:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Pick one prompt by index from the queue or upstream text list"
    RETURN_TYPES = ("STRING", "INT", "INT")
    RETURN_NAMES = ("prompt", "index", "total")
    INPUT_IS_LIST = True
    FUNCTION = "get_prompt"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "prompts_json": (
                    "STRING",
                    {"default": "[]", "multiline": True, "hidden": True},
                ),
                "index": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
            },
            "optional": {
                "prompts": ("STRING", {"forceInput": True}),
            },
        }

    @classmethod
    def IS_CHANGED(cls, prompts_json="[]", index=0, prompts=None):
        return stable_digest(
            "prompt_queue",
            unwrap_list_input(prompts_json, "[]"),
            unwrap_list_input(index, 0),
            prompts,
        )

    @staticmethod
    def _coerce_index(value) -> int | None:
        try:
            return int(unwrap_list_input(value, 0))
        except (TypeError, ValueError, OverflowError):
            return None

    @classmethod
    def VALIDATE_INPUTS(cls, prompts_json="[]", index=0, prompts=None):
        parsed_index = cls._coerce_index(index)
        if parsed_index is None:
            return "index must be an integer"
        if parsed_index < 0:
            return "index must be >= 0"
        if prompts is not None:
            # Dynamic upstreams emit empty placeholders during validation;
            # defer the content check to execution.
            return True
        raw = unwrap_list_input(prompts_json, "[]")
        if isinstance(raw, str) and raw.strip() in ("", "[]"):
            return True
        try:
            parse_prompts_json(raw)
        except ValueError as error:
            return str(error)
        return True

    def get_prompt(self, prompts_json="[]", index=0, prompts=None):
        index = self._coerce_index(index)
        if index is None:
            index = 0
        items: list[str] = []
        if prompts is not None:
            items = normalize_text_items(prompts)
        if not items:
            items = parse_prompts_json(unwrap_list_input(prompts_json, "[]"))
        prompt, clamped, total = select_prompt(items, index)
        return (prompt, clamped, total)


NODE_CLASS_MAPPINGS = {"WOSAI_PromptQueue": WOSAI_PromptQueue}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_PromptQueue": "Prompt Queue"}
