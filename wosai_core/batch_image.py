"""Pure helpers for WOSAI batch image loading (no host imports)."""

from __future__ import annotations

import json
import re
from typing import Any

MAX_METAS = 256
ALLOWED_TYPES = frozenset({"input", "temp", "output"})
_INVALID_NAME = re.compile(r"[\\/\x00-\x1f\x7f]")
_HEX = re.compile(r"^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")


def normalize_metas(raw: Any) -> list[dict[str, str]]:
    """Validate and normalize uploaded-image descriptors from the frontend."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except (TypeError, ValueError):
            return []
    if not isinstance(raw, list):
        return []

    result: list[dict[str, str]] = []
    for item in raw[:MAX_METAS]:
        if not isinstance(item, dict):
            continue
        filename = str(item.get("filename") or item.get("name") or "").strip()
        subfolder = str(item.get("subfolder") or "").strip().replace("\\", "/")
        file_type = str(item.get("type") or "input").strip().lower()
        if not _valid_component(filename):
            continue
        if file_type not in ALLOWED_TYPES:
            continue
        if subfolder:
            parts = subfolder.split("/")
            if any(not _valid_component(part) for part in parts):
                continue
        result.append({"filename": filename, "subfolder": subfolder, "type": file_type})
    return result


def _valid_component(value: str) -> bool:
    """Accept Unicode file/folder names while rejecting traversal and control chars."""
    if not value or value in {".", ".."} or value.startswith("."):
        return False
    if ".." in value:
        return False
    return _INVALID_NAME.search(value) is None


def parse_pad_color(raw: Any, default: tuple[float, float, float] = (0.0, 0.0, 0.0)) -> tuple[float, float, float]:
    """Parse #RGB / #RRGGBB into normalized RGB floats."""
    text = str(raw or "").strip()
    match = _HEX.match(text)
    if not match:
        return default
    digits = match.group(1)
    if len(digits) == 3:
        digits = "".join(ch * 2 for ch in digits)
    return tuple(int(digits[i:i + 2], 16) / 255.0 for i in (0, 2, 4))


def alignment_plan(sizes: list[tuple[int, int]], mode: str) -> tuple[int, int]:
    """Pick a common (width, height) from a list of (width, height) pairs."""
    if not sizes:
        return (64, 64)
    widths = [max(1, int(w)) for w, _ in sizes]
    heights = [max(1, int(h)) for _, h in sizes]
    if mode == "first":
        return (widths[0], heights[0])
    if mode == "smallest":
        return (min(widths), min(heights))
    return (max(widths), max(heights))


def center_geometry(width: int, height: int, target_w: int, target_h: int) -> dict[str, int]:
    """Compute centered pad/crop geometry to fit (width, height) into target.

    Positive offsets pad symmetrically; negative offsets crop symmetrically.
    Exactly one of pad or crop is active per axis.
    """
    dx = (target_w - width) // 2
    dy = (target_h - height) // 2
    pad_left = max(0, dx)
    pad_top = max(0, dy)
    pad_right = max(0, target_w - width - pad_left)
    pad_bottom = max(0, target_h - height - pad_top)
    crop_left = max(0, -dx)
    crop_top = max(0, -dy)
    crop_w = min(width, target_w)
    crop_h = min(height, target_h)
    return {
        "pad_left": pad_left,
        "pad_top": pad_top,
        "pad_right": pad_right,
        "pad_bottom": pad_bottom,
        "crop_left": crop_left,
        "crop_top": crop_top,
        "crop_width": crop_w,
        "crop_height": crop_h,
    }


def resolve_range(length: int, selected_index: int, batch_start: int, batch_end: int) -> list[int]:
    """Resolve selected single index and optional batch slice into valid indices."""
    if length <= 0:
        return []
    selected = length - 1 if selected_index < 0 else min(selected_index, length - 1)
    if batch_start < 0:
        return [selected]
    start = min(max(0, batch_start), length - 1)
    end = length - 1 if batch_end < 0 else min(max(0, batch_end), length - 1)
    if start > end:
        start, end = end, start
    return list(range(start, end + 1))
