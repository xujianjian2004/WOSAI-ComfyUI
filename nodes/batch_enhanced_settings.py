"""WOSAI batch enhanced settings node: execution scope, interval, resume and shuffle."""

from __future__ import annotations

import math

from wosai_core.batch_prompt import (
    MAX_INTERVAL_SECONDS,
    MAX_START_NUMBER,
    SCOPE_CURRENT_LINE,
    SCOPE_FULL_WORKFLOW,
    SCOPE_OPTIONS,
    SETTINGS_TYPE,
    build_settings,
)
from wosai_core.config import CATEGORY_PREFIX


class WOSAI_BatchEnhancedSettings:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Scope, interval, resume index and random order for Batch Prompts"
    RETURN_TYPES = (SETTINGS_TYPE,)
    RETURN_NAMES = ("settings",)
    FUNCTION = "build_settings"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "interval_seconds": (
                    "FLOAT",
                    {
                        "default": 0.0,
                        "min": 0.0,
                        "max": MAX_INTERVAL_SECONDS,
                        "step": 0.1,
                        "tooltip": "Seconds to wait after submitting each task; 0 submits immediately",
                    },
                ),
                "start_number": (
                    "INT",
                    {
                        "default": 1,
                        "min": 1,
                        "max": MAX_START_NUMBER,
                        "step": 1,
                        "tooltip": "Start batch execution from this 1-based prompt number",
                    },
                ),
                "random_order": (
                    "BOOLEAN",
                    {
                        "default": False,
                        "tooltip": "Shuffle the submission order within the selected range",
                    },
                ),
                "execution_scope": (
                    list(SCOPE_OPTIONS),
                    {
                        "default": SCOPE_CURRENT_LINE,
                        "tooltip": "Only run the line connected to the batch prompt node, or the whole workflow",
                    },
                ),
            },
        }

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        interval_seconds=0.0,
        start_number=1,
        random_order=False,
        execution_scope=SCOPE_CURRENT_LINE,
    ):
        try:
            interval = float(interval_seconds)
        except (TypeError, ValueError):
            return "interval_seconds must be a number"
        if not math.isfinite(interval):
            return "interval_seconds must be a finite number"
        if interval < 0 or interval > MAX_INTERVAL_SECONDS:
            return f"interval_seconds must be between 0 and {int(MAX_INTERVAL_SECONDS)}"
        try:
            start = int(start_number)
        except (TypeError, ValueError, OverflowError):
            return "start_number must be an integer"
        if not 1 <= start <= MAX_START_NUMBER:
            return f"start_number must be between 1 and {MAX_START_NUMBER}"
        if not isinstance(random_order, (bool, int, float, str)):
            return "random_order must be a boolean"
        scope_text = str(execution_scope or "").strip()
        if scope_text not in {SCOPE_CURRENT_LINE, SCOPE_FULL_WORKFLOW, "只执行当前线", "执行整个工作流"}:
            return "execution_scope must be current_line or full_workflow"
        return True

    def build_settings(
        self,
        interval_seconds=0.0,
        start_number=1,
        random_order=False,
        execution_scope=SCOPE_CURRENT_LINE,
    ):
        return (
            build_settings(
                interval_seconds=interval_seconds,
                start_number=start_number,
                random_order=random_order,
                execution_scope=execution_scope,
            ),
        )


NODE_CLASS_MAPPINGS = {"WOSAI_BatchEnhancedSettings": WOSAI_BatchEnhancedSettings}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchEnhancedSettings": "Batch Enhanced Settings"}
