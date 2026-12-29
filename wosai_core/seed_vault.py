"""Pure seed bounds, stepping, and history helpers for WOSAI SeedVault."""

from __future__ import annotations

import random
from typing import Any, Iterable

MAX_SEED = 4294967295
SEED_MODES = ("manual", "increment", "decrement", "random")
HISTORY_LIMIT = 5


def normalize_bounds(min_seed: Any, max_seed: Any) -> tuple[int, int]:
    """Clamp seed bounds into ``[0, MAX_SEED]`` and keep ``max >= min``."""

    try:
        low = int(min_seed)
    except (TypeError, ValueError):
        low = 0
    try:
        high = int(max_seed)
    except (TypeError, ValueError):
        high = MAX_SEED
    low = min(max(0, low), MAX_SEED)
    high = min(max(0, high), MAX_SEED)
    if high < low:
        high = low
    return low, high


def clamp_seed(seed: Any, low: int, high: int) -> int:
    """Clamp a seed into ``[low, high]``."""

    try:
        value = int(seed)
    except (TypeError, ValueError):
        value = low
    return min(max(value, low), high)


def step_seed(current: Any, low: int, high: int, mode: str, *, rng: Any = None) -> int:
    """Resolve the effective seed according to ``mode``."""

    low, high = normalize_bounds(low, high)
    value = clamp_seed(current, low, high)
    if mode == "increment":
        return low if value >= high else value + 1
    if mode == "decrement":
        return high if value <= low else value - 1
    if mode == "random":
        generator = rng or random.SystemRandom()
        return int(generator.randint(low, high))
    return value


def push_history(history: Iterable[Any], seed: Any, *, limit: int = HISTORY_LIMIT) -> list[int]:
    """Prepend ``seed`` to history, deduplicating and truncating to ``limit``."""

    result = [int(item) for item in history if _is_int_like(item)]
    value = int(seed)
    result = [item for item in result if item != value]
    result.insert(0, value)
    return result[: max(1, min(int(limit), HISTORY_LIMIT))]


def _is_int_like(value: Any) -> bool:
    try:
        int(value)
    except (TypeError, ValueError):
        return False
    return True
