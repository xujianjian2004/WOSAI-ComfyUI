"""WOSAI SeedVault node: bounded seed control with deterministic stepping."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.seed_vault import (
    MAX_SEED,
    SEED_MODES,
    clamp_seed,
    normalize_bounds,
    step_seed,
)
from wosai_core.text_tools import stable_digest


class WOSAI_SeedVault:
    CATEGORY = CATEGORY_PREFIX + "工具"
    DESCRIPTION = "Bounded seed vault with increment, decrement, random, and history"
    RETURN_TYPES = ("INT", "INT", "STRING")
    RETURN_NAMES = ("seed", "display_seed", "range")
    FUNCTION = "resolve"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "seed": ("INT", {"default": 0, "min": 0, "max": MAX_SEED, "step": 1}),
                "min": ("INT", {"default": 0, "min": 0, "max": MAX_SEED, "step": 1}),
                "max": ("INT", {"default": MAX_SEED, "min": 0, "max": MAX_SEED, "step": 1}),
                "mode": (list(SEED_MODES), {"default": "manual"}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, seed=0, min=0, max=MAX_SEED, mode="manual"):
        return stable_digest("seed_vault", seed, min, max, mode)

    @classmethod
    def VALIDATE_INPUTS(cls, seed=0, min=0, max=MAX_SEED, mode="manual"):
        if mode not in SEED_MODES:
            return f"mode must be one of {', '.join(SEED_MODES)}"
        low, high = normalize_bounds(min, max)
        if clamp_seed(seed, low, high) != int(seed):
            return f"seed must be between {low} and {high}"
        return True

    def resolve(self, seed=0, min=0, max=MAX_SEED, mode="manual"):
        low, high = normalize_bounds(min, max)
        clamped = clamp_seed(seed, low, high)
        resolved = step_seed(clamped, low, high, mode)
        # ``seed`` is the stable widget value; ``display_seed`` reflects the mode.
        return (clamped, resolved, f"{low}-{high}")


NODE_CLASS_MAPPINGS = {"WOSAI_SeedVault": WOSAI_SeedVault}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_SeedVault": "Seed Vault"}
