"""Pure crop / bounding-box geometry shared by WOSAI editing nodes."""

from __future__ import annotations

import json
from typing import Any

MAX_DIMENSION = 16384


def _number(value: Any, default: float = 0.0) -> float:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return default
    if number != number or number in {float("inf"), float("-inf")}:
        return default
    return number


def _dimension(value: Any, fallback: int) -> int:
    try:
        number = int(round(_number(value, fallback)))
    except (OverflowError, ValueError):
        return fallback
    return number if number > 0 else fallback


def parse_crop_params(raw: Any, source_w: int, source_h: int) -> dict[str, int] | None:
    """Validate crop parameters; coordinates may be negative for expansion.

    A crop payload saved from an earlier run carries its own ``source_width`` /
    ``source_height``; keep them so callers can scale the box onto a new image.
    """
    if isinstance(raw, str):
        text = raw.strip()
        if not text:
            return None
        try:
            raw = json.loads(text)
        except ValueError:
            return None
    if not isinstance(raw, dict) or not raw:
        return None
    x = int(round(_number(raw.get("x"))))
    y = int(round(_number(raw.get("y"))))
    width = int(round(_number(raw.get("width"), source_w)))
    height = int(round(_number(raw.get("height"), source_h)))
    if width <= 0 or height <= 0 or width > MAX_DIMENSION or height > MAX_DIMENSION:
        return None
    stored_w = _dimension(raw.get("source_width"), 0)
    stored_h = _dimension(raw.get("source_height"), 0)
    if stored_w > 0 and stored_h > 0:
        out_w, out_h = stored_w, stored_h
    else:
        out_w, out_h = int(source_w), int(source_h)
    return {
        "x": x, "y": y, "width": width, "height": height,
        "source_width": out_w, "source_height": out_h,
    }


def scale_crop_params(params: dict[str, int], new_w: int, new_h: int) -> dict[str, int]:
    """Scale saved crop coordinates proportionally to a new source size."""
    old_w = max(1, int(params.get("source_width", new_w)))
    old_h = max(1, int(params.get("source_height", new_h)))
    sx = new_w / old_w
    sy = new_h / old_h
    return {
        "x": int(round(params["x"] * sx)),
        "y": int(round(params["y"] * sy)),
        "width": min(MAX_DIMENSION, max(1, int(round(params["width"] * sx)))),
        "height": min(MAX_DIMENSION, max(1, int(round(params["height"] * sy)))),
        "source_width": int(new_w),
        "source_height": int(new_h),
    }


def crop_placement(params: dict[str, int]) -> dict[str, int]:
    """Compute source-to-output copy rectangles for crop + blank expansion."""
    out_w = max(1, int(params["width"]))
    out_h = max(1, int(params["height"]))
    x = int(params["x"])
    y = int(params["y"])
    # The crop box origin defines where the source image lands on the output canvas.
    # Negative x/y expands the canvas on the left/top; positive x/y crops into it.
    dst_x = max(0, -x)
    dst_y = max(0, -y)
    src_x = max(0, x)
    src_y = max(0, y)
    source_w = max(0, int(params.get("source_width", 0)))
    source_h = max(0, int(params.get("source_height", 0)))
    copy_w = max(0, min(source_w - src_x, out_w - dst_x))
    copy_h = max(0, min(source_h - src_y, out_h - dst_y))
    return {
        "dst_x": dst_x, "dst_y": dst_y,
        "src_x": src_x, "src_y": src_y,
        "copy_width": copy_w, "copy_height": copy_h,
        "out_width": out_w, "out_height": out_h,
    }


def parse_bboxes(
    raw: Any,
    width: int | None = None,
    height: int | None = None,
    limit: int = 128,
) -> list[dict[str, float]]:
    """Parse boxes from normalized dicts or PointsEditor's pixel quad output.

    ``WOSAI_PointsEditor`` emits ``[[x1, y1, x2, y2], ...]`` in source pixels, while
    annotation payloads use normalized ``{"x", "y", "w", "h"}`` dicts. Pixel quads
    are converted with the supplied image dimensions; dict boxes pass through.
    """
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except ValueError:
            return []
    if isinstance(raw, dict):
        raw = raw.get("boxes", [])
    if not isinstance(raw, list):
        return []
    boxes: list[dict[str, float]] = []
    for item in raw[:limit]:
        if isinstance(item, dict):
            x = max(0.0, min(1.0, _number(item.get("x"))))
            y = max(0.0, min(1.0, _number(item.get("y"))))
            w = max(0.0, min(1.0 - x, _number(item.get("w"))))
            h = max(0.0, min(1.0 - y, _number(item.get("h"))))
        elif isinstance(item, (list, tuple)) and len(item) >= 4:
            if not width or not height or width <= 0 or height <= 0:
                continue
            x1 = _number(item[0])
            y1 = _number(item[1])
            x2 = _number(item[2])
            y2 = _number(item[3])
            left, right = min(x1, x2), max(x1, x2)
            top, bottom = min(y1, y2), max(y1, y2)
            x = max(0.0, min(1.0, left / float(width)))
            y = max(0.0, min(1.0, top / float(height)))
            w = max(0.0, min(1.0 - x, (right - left) / float(width)))
            h = max(0.0, min(1.0 - y, (bottom - top) / float(height)))
        else:
            continue
        if w > 0 and h > 0:
            boxes.append({"x": x, "y": y, "w": w, "h": h})
    return boxes


def bbox_to_pixels(box: dict[str, float], width: int, height: int, padding: int = 0) -> dict[str, int]:
    """Convert a normalized box into crop parameters with optional padding."""
    x0 = int(round(box["x"] * width)) - max(0, int(padding))
    y0 = int(round(box["y"] * height)) - max(0, int(padding))
    x1 = int(round((box["x"] + box["w"]) * width)) + max(0, int(padding))
    y1 = int(round((box["y"] + box["h"]) * height)) + max(0, int(padding))
    return {
        "x": x0, "y": y0,
        "width": max(1, min(MAX_DIMENSION, x1 - x0)),
        "height": max(1, min(MAX_DIMENSION, y1 - y0)),
        "source_width": int(width), "source_height": int(height),
    }


def union_bbox(boxes: list[dict[str, float]]) -> dict[str, float] | None:
    if not boxes:
        return None
    x0 = min(box["x"] for box in boxes)
    y0 = min(box["y"] for box in boxes)
    x1 = max(box["x"] + box["w"] for box in boxes)
    y1 = max(box["y"] + box["h"] for box in boxes)
    return {"x": x0, "y": y0, "w": x1 - x0, "h": y1 - y0}
