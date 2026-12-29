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
                # SeedVault owns its own stepping/random modes (see resolve). Letting
                # ComfyUI attach its seed control widget would randomize or double-step
                # the value right after queueing and overwrite the executed writeback.
                "seed": (
                    "INT",
                    {"default": 0, "min": 0, "max": MAX_SEED, "step": 1, "control_after_generate": False},
                ),
                "min": ("INT", {"default": 0, "min": 0, "max": MAX_SEED, "step": 1}),
                "max": ("INT", {"default": MAX_SEED, "min": 0, "max": MAX_SEED, "step": 1}),
                "mode": (list(SEED_MODES), {"default": "manual"}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, seed=0, min=0, max=MAX_SEED, mode="manual"):
        if mode == "random":
            # Random mode must never serve a cached seed on repeated runs.
            return float("NaN")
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
        seed_range = f"{low}-{high}"
        # Both sockets expose the effective seed for this run; the UI payload lets
        # the frontend write it back into the widget so stepping/random advance.
        return {
            "ui": {"wosai_seed_vault": [{"seed": resolved, "display_seed": resolved, "range": seed_range}]},
            "result": (resolved, resolved, seed_range),
        }


NODE_CLASS_MAPPINGS = {"WOSAI_SeedVault": WOSAI_SeedVault}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_SeedVault": "Seed Vault"}
