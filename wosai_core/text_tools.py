"""Pure helpers for WOSAI text and prompt queue nodes (no host imports)."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable

MAX_ITEMS = 512
MAX_TEXT_LEN = 65536

_BR_TAG = re.compile(r"<\s*br\s*/?\s*>", re.IGNORECASE)
_ESC_NEWLINE = re.compile(r"\\r\\n|\\n|\\r")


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


def split_lines(
    text: Any,
    *,
    ignore_empty: bool = True,
    trim: bool = True,
    split_escaped_newline: bool = True,
    split_html_br: bool = True,
    limit: int = MAX_ITEMS,
) -> list[str]:
    """Split text into lines with optional HTML br / escaped newline handling."""

    if text is None:
        return []
    if isinstance(text, (list, tuple)):
        return normalize_text_items(text, limit=limit)

    source = str(text)
    if len(source) > MAX_TEXT_LEN:
        source = source[:MAX_TEXT_LEN]
    if split_html_br:
        source = _BR_TAG.sub("\n", source)
    has_real_newline = any(
        char in source for char in ("\n", "\r", "\u2028", "\u2029", "\u0085")
    )
    if split_escaped_newline and not has_real_newline:
        source = _ESC_NEWLINE.sub("\n", source)
    source = (
        source.replace("\r\n", "\n")
        .replace("\r", "\n")
        .replace("\u2028", "\n")
        .replace("\u2029", "\n")
        .replace("\u0085", "\n")
    )
    lines = source.split("\n")
    if trim:
        lines = [line.strip() for line in lines]
    if ignore_empty:
        lines = [line for line in lines if line]
    return lines[:limit]


def select_prompt(items: Iterable[Any], index: int = 0) -> tuple[str, int, int]:
    """Return ``(prompt, clamped_index, total)``; empty lists raise ``ValueError``."""

    normalized = normalize_text_items(list(items))
    total = len(normalized)
    if total == 0:
        raise ValueError("prompt list is empty")
    clamped = min(max(0, int(index)), total - 1)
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
        except ValueError as error:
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
