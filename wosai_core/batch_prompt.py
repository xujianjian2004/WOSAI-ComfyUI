"""Batch prompt parsing, settings normalization and selection helpers."""

from __future__ import annotations

import hashlib
import json
import math
import re
from typing import Any

MAX_PROMPTS = 512
MAX_PROMPT_LENGTH = 65536
MAX_INDEX = 100000
MAX_TASKS_DEFAULT = 100
MAX_TASKS_MAX = 10000
MAX_INTERVAL_SECONDS = 86400.0
MAX_START_NUMBER = 100000
SCOPE_CURRENT_LINE = "current_line"
SCOPE_FULL_WORKFLOW = "full_workflow"
SCOPE_OPTIONS: tuple[str, ...] = (SCOPE_CURRENT_LINE, SCOPE_FULL_WORKFLOW)
SCOPE_ALIASES: dict[str, str] = {
    SCOPE_CURRENT_LINE: SCOPE_CURRENT_LINE,
    SCOPE_FULL_WORKFLOW: SCOPE_FULL_WORKFLOW,
    "只执行当前线": SCOPE_CURRENT_LINE,
    "执行整个工作流": SCOPE_FULL_WORKFLOW,
}
SETTINGS_TYPE = "WOSAI_BATCH_ENHANCED_SETTINGS"

_FENCE_RE = re.compile(r"```[a-zA-Z0-9_-]*\s*\n?(.*?)```", re.S)
_SEPARATOR_RE = re.compile(r"^\s*-{3,}\s*$", re.M)
_LINE_PREFIX_RE = re.compile(
    r"^\s*(?:[-*•]\s+|\d{1,4}[.)、）]\s*|[一二三四五六七八九十百]+[、.)）]\s*)"
)
_PROMPT_ITEM_KEYS = ("prompt", "text", "content")
_PROMPT_DICT_KEYS = ("prompts", "items", "data", "list")


def _prompt_from_item(item: Any) -> str:
    if item is None:
        return ""
    if isinstance(item, dict):
        for key in _PROMPT_ITEM_KEYS:
            if key in item and item[key] is not None:
                return str(item[key]).strip()
        return ""
    if isinstance(item, (list, dict, set)):
        return ""
    return str(item).strip()


def _bounded(items: list[str]) -> list[str]:
    result: list[str] = []
    for item in items:
        text = str(item or "").strip()
        if not text:
            continue
        result.append(text[:MAX_PROMPT_LENGTH])
        if len(result) >= MAX_PROMPTS:
            break
    return result


def _json_list_items(data: list[Any]) -> list[str]:
    return [_prompt_from_item(item) for item in data]


def _json_value_items(value: Any) -> list[str]:
    if isinstance(value, list):
        return _json_list_items(value)
    if isinstance(value, str):
        text = value.strip()
        return [text] if text else []
    return []


def parse_batch_prompts(value: Any) -> list[str]:
    """Parse upstream text: lines, numbered/bullet lists, ``---`` blocks or JSON."""

    if value is None:
        return []
    text = str(value).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not text:
        return []
    if "```" in text:
        match = _FENCE_RE.search(text)
        if match:
            fenced = match.group(1).strip()
            if fenced:
                text = fenced
        else:
            text = text.split("```", 1)[0].strip()
        if not text:
            return []

    try:
        data = json.loads(text)
    except Exception:
        data = None
    else:
        items: list[str] = []
        if isinstance(data, list):
            items = _json_list_items(data)
        elif isinstance(data, dict):
            for key in _PROMPT_DICT_KEYS:
                if key in data:
                    items = _json_value_items(data[key])
                    if items:
                        break
            if not items:
                for value_item in data.values():
                    items = _json_value_items(value_item)
                    if items:
                        break
        elif isinstance(data, str):
            if data.strip():
                items = [data.strip()]
        if items:
            return _bounded(items)

    if _SEPARATOR_RE.search(text):
        return _bounded([block.strip() for block in _SEPARATOR_RE.split(text)])

    lines: list[str] = []
    for raw_line in text.split("\n"):
        line = raw_line.strip()
        if not line:
            continue
        cleaned = _LINE_PREFIX_RE.sub("", line).strip()
        if cleaned:
            lines.append(cleaned)
    return _bounded(lines)


def parse_prompts_json(value: Any) -> list[str]:
    """Parse the serialized prompt list stored by the node widget."""

    if value is None:
        return []
    text = str(value).strip()
    if not text:
        return []
    try:
        data = json.loads(text)
    except Exception as error:
        raise ValueError("prompts_json is not valid JSON") from error
    if isinstance(data, list):
        return _bounded(_json_list_items(data))
    if isinstance(data, str):
        return _bounded([data])
    if isinstance(data, dict):
        for key in _PROMPT_DICT_KEYS:
            if key in data:
                items = _json_value_items(data[key])
                if items:
                    return _bounded(items)
    return []


def resolve_prompts(prompts_json: Any, prompts: Any = None) -> list[str]:
    """Return effective prompt list; connected upstream text overrides local data."""

    if prompts is not None and str(prompts).strip():
        return parse_batch_prompts(prompts)
    return parse_prompts_json(prompts_json)


def normalize_index(index: Any, count: int) -> int:
    """Clamp index into ``[0, count - 1]``; invalid values fall back to 0."""

    try:
        if isinstance(index, float) and not math.isfinite(index):
            return 0
        value = int(index)
    except (TypeError, ValueError, OverflowError):
        return 0
    if count <= 0:
        return 0
    return max(0, min(count - 1, value))


def prompt_signature(prompts_json: Any, index: Any, prompts: Any = None) -> str:
    """Stable digest used by ``IS_CHANGED`` to invalidate cached results."""

    payload = json.dumps(
        [
            "" if prompts_json is None else str(prompts_json),
            "" if index is None else str(index),
            "" if prompts is None else str(prompts),
        ],
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(payload.encode("utf-8")).hexdigest()


def coerce_bool(value: Any) -> bool:
    if isinstance(value, bool):
        return value
    if isinstance(value, (int, float)):
        return bool(value) and not (isinstance(value, float) and math.isnan(value))
    text = str(value or "").strip().lower()
    return text in {"1", "true", "yes", "on"}


def normalize_scope(value: Any) -> str:
    text = str(value or "").strip()
    if text in SCOPE_ALIASES:
        return SCOPE_ALIASES[text]
    return SCOPE_ALIASES.get(text.lower(), SCOPE_CURRENT_LINE)


def _coerce_interval(value: Any) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 0.0
    if not math.isfinite(number):
        return 0.0
    return max(0.0, min(MAX_INTERVAL_SECONDS, number))


def _coerce_start_number(value: Any) -> int:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return 1
    if not math.isfinite(number):
        return 1
    return max(1, min(MAX_START_NUMBER, int(number)))


def build_settings(
    interval_seconds: Any = 0.0,
    start_number: Any = 1,
    random_order: Any = False,
    execution_scope: Any = SCOPE_CURRENT_LINE,
) -> dict[str, Any]:
    """Normalize enhanced batch execution settings with safe fallbacks."""

    return {
        "type": SETTINGS_TYPE,
        "interval_seconds": _coerce_interval(interval_seconds),
        "start_number": _coerce_start_number(start_number),
        "random_order": coerce_bool(random_order),
        "execution_scope": normalize_scope(execution_scope),
    }
