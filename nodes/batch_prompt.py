"""WOSAI batch prompt node: pick one prompt by index for batch execution."""

from __future__ import annotations

from wosai_core.batch_prompt import (
    MAX_INDEX,
    MAX_TASKS_DEFAULT,
    MAX_TASKS_MAX,
    SETTINGS_TYPE,
    normalize_index,
    parse_prompts_json,
    prompt_signature,
    resolve_prompts,
)
from wosai_core.config import CATEGORY_PREFIX


class WOSAI_BatchPrompt:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Edit and queue prompts with interval, random order and scope controls"
    RETURN_TYPES = ("STRING", "STRING")
    RETURN_NAMES = ("prompt", "index_label")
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
                "index": (
                    "INT",
                    {"default": 0, "min": 0, "max": MAX_INDEX, "step": 1},
                ),
                "max_tasks": (
                    "INT",
                    {
                        "default": MAX_TASKS_DEFAULT,
                        "min": 1,
                        "max": MAX_TASKS_MAX,
                        "step": 1,
                        "tooltip": "Maximum tasks before the batch UI asks for confirmation",
                    },
                ),
            },
            "optional": {
                "enhanced_settings": (
                    SETTINGS_TYPE,
                    {
                        "forceInput": True,
                        "tooltip": "Connect batch enhanced settings to control scope, interval, start index and random order",
                    },
                ),
                "prompts": (
                    "STRING",
                    {
                        "forceInput": True,
                        "tooltip": "Optional upstream text: one per line, numbered list, --- blocks or JSON array",
                    },
                ),
            },
        }

    @classmethod
    def IS_CHANGED(
        cls,
        prompts_json="[]",
        index=0,
        max_tasks=MAX_TASKS_DEFAULT,
        enhanced_settings=None,
        prompts=None,
    ):
        return prompt_signature(prompts_json, index, prompts)

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        prompts_json="[]",
        index=0,
        max_tasks=MAX_TASKS_DEFAULT,
        enhanced_settings=None,
        prompts=None,
    ):
        try:
            index_value = int(index)
        except (TypeError, ValueError, OverflowError):
            return "index must be an integer"
        if index_value < 0:
            return "index must be >= 0"
        try:
            max_tasks_value = int(max_tasks)
        except (TypeError, ValueError, OverflowError):
            return "max_tasks must be an integer"
        if not 1 <= max_tasks_value <= MAX_TASKS_MAX:
            return f"max_tasks must be between 1 and {MAX_TASKS_MAX}"
        if prompts is not None:
            # Upstream text overrides the local list at execution time.
            return True
        try:
            items = parse_prompts_json(prompts_json)
        except ValueError as error:
            return str(error)
        if not items:
            return "Batch prompt list is empty"
        return True

    def get_prompt(
        self,
        prompts_json="[]",
        index=0,
        max_tasks=MAX_TASKS_DEFAULT,
        enhanced_settings=None,
        prompts=None,
    ):
        items = resolve_prompts(prompts_json, prompts)
        if not items:
            raise ValueError("Batch prompt list is empty")
        safe_index = normalize_index(index, len(items))
        return (items[safe_index], str(safe_index + 1))


NODE_CLASS_MAPPINGS = {"WOSAI_BatchPrompt": WOSAI_BatchPrompt}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchPrompt": "Batch Prompts"}
