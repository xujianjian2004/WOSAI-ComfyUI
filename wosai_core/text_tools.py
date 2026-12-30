"""Pure helpers for WOSAI text and prompt nodes (no ComfyUI or torch imports)."""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any, Iterable

MAX_ITEMS = 512
MAX_TEXT_LEN = 65536
MAX_TEMPLATE_DEPTH = 8

_BR_TAG = re.compile(r"<\s*br\s*/?\s*>", re.IGNORECASE)
_SLOT = re.compile(r"@(\d+)")
_ASC_NEWLINE = re.compile(r"\\r\\n|\\n|\\r")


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
    """Split a text into lines with optional HTML br, escaped newline, and trim handling."""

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
        source = _ASC_NEWLINE.sub("\n", source)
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


def render_template(
    template: Any,
    values: Iterable[Any],
    *,
    max_depth: int = MAX_TEMPLATE_DEPTH,
) -> str:
    """Resolve ``@1``..``@N`` placeholders recursively up to ``max_depth``."""

    slots = list(values)
    source = "" if template is None else str(template)
    if len(source) > MAX_TEXT_LEN:
        source = source[:MAX_TEXT_LEN]
    depth = max(0, min(int(max_depth), MAX_TEMPLATE_DEPTH))

    def _resolve(text: str, level: int) -> str:
        if level >= depth:
            return text
        parts: list[str] = []
        used = 0
        pos = 0
        for match in _SLOT.finditer(text):
            literal = text[pos:match.start()]
            room = MAX_TEXT_LEN - used
            if len(literal) >= room:
                parts.append(literal[:room])
                return "".join(parts)
            parts.append(literal)
            used += len(literal)
            index = int(match.group(1))
            if 1 <= index <= len(slots):
                value = slots[index - 1]
                if value is None or isinstance(value, (list, tuple)):
                    replacement = ""
                else:
                    # Cap every recursive expansion at MAX_TEXT_LEN. A slot that
                    # expands to many copies of another slot otherwise grows
                    # exponentially across depth levels.
                    replacement = _resolve(str(value)[:MAX_TEXT_LEN], level + 1)
            else:
                replacement = match.group(0)
            room = MAX_TEXT_LEN - used
            if len(replacement) >= room:
                parts.append(replacement[:room])
                return "".join(parts)
            parts.append(replacement)
            used += len(replacement)
            pos = match.end()
        tail = text[pos:]
        parts.append(tail[:max(0, MAX_TEXT_LEN - used)])
        return "".join(parts)

    return _resolve(source, 0)


def select_prompt(items: Iterable[Any], index: int = 0) -> tuple[str, int, int]:
    """Return ``(prompt, clamped_index, total)``; empty lists raise ``ValueError``."""

    normalized = normalize_text_items(list(items))
    total = len(normalized)
    if total == 0:
        raise ValueError("prompt list is empty")
    clamped = min(max(0, int(index)), total - 1)
    return normalized[clamped], clamped, total


def parse_prompts_json(raw: Any) -> list[str]:
    """Parse a JSON array of prompt strings with bounded size."""

    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        return normalize_text_items(raw)
    text = str(raw).strip()
    if not text or text == "[]":
        return []
    try:
        parsed = json.loads(text)
    except ValueError as error:
        raise ValueError(f"prompts_json is invalid JSON: {error}") from error
    if not isinstance(parsed, list):
        raise ValueError("prompts_json must be an array")
    return normalize_text_items(parsed)


def stable_digest(*values: Any) -> str:
    """SHA-256 over canonical JSON of the given values for ``IS_CHANGED``."""

    digest = hashlib.sha256()
    digest.update(
        json.dumps(list(values), ensure_ascii=False, default=str, separators=(",", ":")).encode("utf-8")
    )
    return digest.hexdigest()
