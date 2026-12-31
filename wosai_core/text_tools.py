"""Pure helpers for WOSAI text and prompt queue nodes (no host imports)."""

from __future__ import annotations

import hashlib
import json
from typing import Any, Iterable

MAX_ITEMS = 512
MAX_TEXT_LEN = 65536


def unwrap_list_input(value: Any, default: Any = None) -> Any:
    """Unwrap a single value for ``INPUT_IS_LIST`` nodes.

    ComfyUI wraps constant inputs in one-element lists for list-input nodes;
    plain scalars (direct callers and tests) pass through unchanged.
    """

    if isinstance(value, (list, tuple)):
        return value[0] if value else default
    return default if value is None else value


def normalize_text_items(value: Any, *, limit: int = MAX_ITEMS) -> list[str]:
    """Flatten a string or iterable of strings into a bounded list of strings."""

    if value is None:
        return []
    if isinstance(value, (list, tuple)):
        raw_items: Iterable[Any] = value
    else:
        raw_items = (value,)
    result: list[str] = []
    for item in raw_items:
        if item is None:
            continue
        text = str(item)
        if len(text) > MAX_TEXT_LEN:
            text = text[:MAX_TEXT_LEN]
        result.append(text)
        if len(result) >= limit:
            break
    return result


def select_prompt(items: Iterable[Any], index: int = 0) -> tuple[str, int, int]:
    """Return ``(prompt, clamped_index, total)``; empty lists raise ``ValueError``."""

    normalized = normalize_text_items(list(items))
    total = len(normalized)
    if total == 0:
        raise ValueError("prompt list is empty")
    try:
        requested = int(index)
    except (TypeError, ValueError, OverflowError):
        requested = 0
    clamped = min(max(0, requested), total - 1)
    return normalized[clamped], clamped, total


def parse_prompts_json(raw: Any) -> list[str]:
    """Parse a JSON array of prompt strings with bounded size.

    ``null`` entries stay as empty prompt slots so saved queue indices never
    shift when a sparse or partially corrupted prompt list is loaded.
    """

    if raw is None:
        return []
    source: Iterable[Any]
    if isinstance(raw, (list, tuple)):
        source = raw
    else:
        text = str(raw).strip()
        if not text or text == "[]":
            return []
        try:
            parsed = json.loads(text)
        except (ValueError, RecursionError) as error:
            raise ValueError(f"prompts_json is invalid JSON: {error}") from error
        if not isinstance(parsed, list):
            raise ValueError("prompts_json must be an array")
        source = parsed
    items: list[str] = []
    for item in source:
        text_value = "" if item is None else str(item)
        if len(text_value) > MAX_TEXT_LEN:
            text_value = text_value[:MAX_TEXT_LEN]
        items.append(text_value)
        if len(items) >= MAX_ITEMS:
            break
    return items


def stable_digest(*values: Any) -> str:
    """SHA-256 over canonical JSON of the given values for ``IS_CHANGED``."""

    digest = hashlib.sha256()
    digest.update(
        json.dumps(
            list(values), ensure_ascii=False, default=str, separators=(",", ":")
        ).encode("utf-8")
    )
    return digest.hexdigest()
