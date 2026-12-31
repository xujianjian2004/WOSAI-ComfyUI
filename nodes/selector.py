"""Compact WOSAI selector nodes.

The Python side owns stable workflow fields.  The richer button UI is added by
``web/selector.js`` without changing the serialized input names.
"""

from __future__ import annotations

import json

from wosai_core.config import CATEGORY_PREFIX


MAX_LABELS = 10
MAX_COLUMNS = 5
DEFAULT_LABELS = [str(index) for index in range(MAX_LABELS)]
DEFAULT_SETTINGS_JSON = "{}"


def normalize_labels(raw: str) -> list[str]:
    """Return a bounded, non-empty list of selector labels."""
    try:
        value = json.loads(raw)
    except (TypeError, ValueError):
        value = DEFAULT_LABELS
    if not isinstance(value, list):
        value = DEFAULT_LABELS
    labels = [str(item).strip()[:48] for item in value if str(item).strip()]
    return labels[:MAX_LABELS] or DEFAULT_LABELS.copy()


class WOSAI_Selector:
    CATEGORY = f"{CATEGORY_PREFIX}Logic"
    DESCRIPTION = "Pick a labelled option and output its zero-based index"
    RETURN_TYPES = ("INT",)
    RETURN_NAMES = ("index",)
    FUNCTION = "select"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "selected_index": (
                    "INT",
                    {"default": 0, "min": 0, "max": MAX_LABELS - 1, "step": 1},
                ),
                "labels_json": (
                    "STRING",
                    {
                        "default": json.dumps(DEFAULT_LABELS, ensure_ascii=False),
                        "multiline": False,
                    },
                ),
                "columns": (
                    "INT",
                    {
                        "default": MAX_COLUMNS,
                        "min": 1,
                        "max": MAX_COLUMNS,
                        "step": 1,
                    },
                ),
                "settings_json": (
                    "STRING",
                    {"default": DEFAULT_SETTINGS_JSON, "multiline": False},
                ),
            }
        }

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        selected_index: int = 0,
        labels_json: str = "",
        columns: int = MAX_COLUMNS,
        settings_json: str = DEFAULT_SETTINGS_JSON,
    ) -> "bool | str":
        labels = normalize_labels(labels_json)
        try:
            columns_value = int(columns)
            selected_value = int(selected_index)
        except (TypeError, ValueError, OverflowError):
            return "columns and selected_index must be integers"
        if not 1 <= columns_value <= MAX_COLUMNS:
            return f"columns must be between 1 and {MAX_COLUMNS}"
        if not 0 <= selected_value < len(labels):
            return f"selected_index must be between 0 and {len(labels) - 1}"
        return True

    @staticmethod
    def _as_int(value: object, default: int = 0) -> int:
        try:
            return int(value)
        except (TypeError, ValueError, OverflowError):
            return default

    @classmethod
    def IS_CHANGED(
        cls,
        selected_index: int = 0,
        labels_json: str = "",
        columns: int = MAX_COLUMNS,
        settings_json: str = DEFAULT_SETTINGS_JSON,
    ) -> tuple:
        return cls._as_int(selected_index), str(labels_json), cls._as_int(columns, MAX_COLUMNS)

    def select(
        self,
        selected_index: int = 0,
        labels_json: str = "",
        columns: int = MAX_COLUMNS,
        settings_json: str = DEFAULT_SETTINGS_JSON,
    ) -> tuple:
        labels = normalize_labels(labels_json)
        index = max(0, min(self._as_int(selected_index), len(labels) - 1))
        return (index,)


class WOSAI_BooleanSelector:
    CATEGORY = f"{CATEGORY_PREFIX}Logic"
    DESCRIPTION = "Compact two-button False/True selector"
    RETURN_TYPES = ("BOOLEAN",)
    RETURN_NAMES = ("value",)
    FUNCTION = "select"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "value": ("BOOLEAN", {"default": False}),
                "settings_json": (
                    "STRING",
                    {"default": DEFAULT_SETTINGS_JSON, "multiline": False},
                ),
            }
        }

    @classmethod
    def IS_CHANGED(cls, value: bool = False, settings_json: str = DEFAULT_SETTINGS_JSON) -> bool:
        return bool(value)

    def select(self, value: bool = False, settings_json: str = DEFAULT_SETTINGS_JSON) -> tuple:
        return (bool(value),)


NODE_CLASS_MAPPINGS = {
    "WOSAI_Selector": WOSAI_Selector,
    "WOSAI_BooleanSelector": WOSAI_BooleanSelector,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_Selector": "Selector",
    "WOSAI_BooleanSelector": "Boolean Selector",
}
