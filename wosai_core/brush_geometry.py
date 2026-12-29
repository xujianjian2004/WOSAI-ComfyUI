"""Pure brush-stroke normalization and rasterization helpers."""

from __future__ import annotations

import json
from typing import Any

MAX_STROKES = 256
MAX_POINTS_PER_STROKE = 4096


def normalize_strokes(raw: Any) -> list[list[tuple[float, float]]]:
    """Normalize stroke point lists into clamped [0,1] coordinates."""
    if isinstance(raw, str):
        try:
            raw = json.loads(raw or "[]")
        except ValueError:
            return []
    if not isinstance(raw, list):
        return []
    result: list[list[tuple[float, float]]] = []
    for stroke in raw[:MAX_STROKES]:
        if not isinstance(stroke, list):
            continue
        points: list[tuple[float, float]] = []
        for point in stroke[:MAX_POINTS_PER_STROKE]:
            if not isinstance(point, (list, tuple)) or len(point) < 2:
                continue
            try:
                x = min(1.0, max(0.0, float(point[0])))
                y = min(1.0, max(0.0, float(point[1])))
            except (TypeError, ValueError):
                continue
            points.append((x, y))
        if points:
            result.append(points)
    return result


def serialize_strokes(strokes: list[list[tuple[float, float]]]) -> str:
    def _short(value: float):
        rounded = round(float(value), 5)
        return int(rounded) if rounded.is_integer() else rounded

    return json.dumps(
        [[[_short(x), _short(y)] for x, y in stroke] for stroke in strokes],
        separators=(",", ":"),
    )


def rasterize_mask(width: int, height: int, strokes: list[list[tuple[float, float]]], brush_size: int) -> Any:
    """Draw normalized strokes onto a grayscale PIL mask (same size as image)."""
    from PIL import Image, ImageDraw

    canvas = Image.new("L", (max(1, width), max(1, height)), 0)
    draw = ImageDraw.Draw(canvas)
    scale = max(width, height) / 512.0
    radius = max(1.0, float(brush_size) * 0.5 * scale)
    diameter = radius * 2.0
    for stroke in strokes:
        pixel = [(x * width, y * height) for x, y in stroke]
        if len(pixel) == 1:
            x, y = pixel[0]
            draw.ellipse((x - radius, y - radius, x + radius, y + radius), fill=255)
            continue
        for (x0, y0), (x1, y1) in zip(pixel, pixel[1:]):
            draw.line((x0, y0, x1, y1), fill=255, width=max(1, int(round(diameter))))
            draw.ellipse((x1 - radius, y1 - radius, x1 + radius, y1 + radius), fill=255)
        x0, y0 = pixel[0]
        draw.ellipse((x0 - radius, y0 - radius, x0 + radius, y0 + radius), fill=255)
    return canvas
