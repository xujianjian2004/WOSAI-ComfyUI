"""Pure 2D slider configuration and axis resolution helpers."""

from __future__ import annotations

import json
from typing import Any

MIN_LIMIT = -2147483648
MAX_LIMIT = 2147483647
DEFAULT_CONFIG: dict[str, Any] = {
    "minX": 0.0, "maxX": 1024.0, "stepX": 1.0, "decimalsX": 0,
    "minY": 0.0, "maxY": 1024.0, "stepY": 1.0, "decimalsY": 0,
    "snap": True,
}


def _number(value: Any, fallback: float) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        return fallback
    if result != result or result in (float("inf"), float("-inf")):
        return fallback
    return result


def normalize_config(raw: Any) -> dict[str, Any]:
    """Return a bounded, ordered 2D slider config from JSON or a mapping."""

    data = DEFAULT_CONFIG.copy()
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except ValueError:
            parsed = {}
    elif isinstance(raw, dict):
        parsed = raw
    else:
        parsed = {}
    if not isinstance(parsed, dict):
        parsed = {}

    for axis in ("X", "Y"):
        low = min(max(_number(parsed.get(f"min{axis}"), data[f"min{axis}"]), MIN_LIMIT), MAX_LIMIT)
        high = min(max(_number(parsed.get(f"max{axis}"), data[f"max{axis}"]), MIN_LIMIT), MAX_LIMIT)
        if high <= low:
            high = min(low + 1.0, float(MAX_LIMIT))
        step = _number(parsed.get(f"step{axis}"), data[f"step{axis}"])
        step = min(max(abs(step), 0.001), max(1.0, (high - low) / 2))
        decimals = int(_number(parsed.get(f"decimals{axis}"), data[f"decimals{axis}"]))
        data[f"min{axis}"] = low
        data[f"max{axis}"] = high
        data[f"step{axis}"] = step
        data[f"decimals{axis}"] = min(max(decimals, 0), 4)
    data["snap"] = bool(parsed.get("snap", True))
    return data


def quantize(value: Any, low: float, high: float, step: float, *, snap: bool = True) -> float:
    """Clamp and optionally snap ``value`` to a step grid inside ``[low, high]``."""

    number = min(max(_number(value, low), low), high)
    if not snap or step <= 0:
        return number
    snapped = low + round((number - low) / step) * step
    return min(max(snapped, low), high)


def resolve_axes(xi: Any, xf: Any, yi: Any, yf: Any, isfloat_x: Any, isfloat_y: Any):
    """Resolve X/Y outputs as INT or FLOAT according to ``isfloatX``/``isfloatY``."""

    x_value = float(xf) if int(bool(isfloat_x)) else int(xi)
    y_value = float(yf) if int(bool(isfloat_y)) else int(yi)
    return (x_value, y_value)
