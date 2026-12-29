"""Contract tests for WOSAI SeedVault, OmniSlider 2D, and Directional Reroute."""

from __future__ import annotations

import math
import unittest

from nodes.omni_slider_2d import WOSAI_OmniSlider2D
from nodes.reroute import WOSAI_Reroute
from nodes.seed_vault import WOSAI_SeedVault
from wosai_core.seed_vault import (
    MAX_SEED,
    clamp_seed,
    normalize_bounds,
    push_history,
    step_seed,
)
from wosai_core.slider_2d import normalize_config, quantize, resolve_axes
from wosai_core.types import ANY


class SeedVaultCoreTests(unittest.TestCase):
    def test_bounds_and_clamping(self):
        self.assertEqual(normalize_bounds(-10, MAX_SEED + 99), (0, MAX_SEED))
        self.assertEqual(normalize_bounds(50, 10), (50, 50))
        self.assertEqual(clamp_seed(999, 0, 10), 10)

    def test_stepping_wraps_and_random_stays_in_range(self):
        self.assertEqual(step_seed(9, 0, 10, "increment"), 10)
        self.assertEqual(step_seed(10, 0, 10, "increment"), 0)
        self.assertEqual(step_seed(0, 0, 10, "decrement"), 10)
        self.assertEqual(step_seed(4, 0, 10, "manual"), 4)
        rng = type("FixedRng", (), {"randint": lambda self, a, b: 7})()
        self.assertEqual(step_seed(0, 0, 10, "random", rng=rng), 7)

    def test_history_dedup_and_limit(self):
        self.assertEqual(push_history([1, 2, 3], 2), [2, 1, 3])
        self.assertEqual(len(push_history([1, 2, 3, 4, 5], 6)), 5)


class SeedVaultNodeTests(unittest.TestCase):
    def test_resolve_and_validation(self):
        node = WOSAI_SeedVault()
        manual = node.resolve(5, 0, 10, "manual")
        self.assertEqual(manual["result"], (5, 5, "0-10"))
        self.assertEqual(manual["ui"]["wosai_seed_vault"][0]["seed"], 5)
        incremented = node.resolve(5, 0, 10, "increment")
        self.assertEqual(incremented["result"], (6, 6, "0-10"))
        self.assertEqual(incremented["ui"]["wosai_seed_vault"][0]["seed"], 6)
        self.assertIs(WOSAI_SeedVault.VALIDATE_INPUTS(5, 0, 10, "random"), True)
        self.assertIsInstance(WOSAI_SeedVault.VALIDATE_INPUTS(50, 0, 10, "manual"), str)
        self.assertIsInstance(WOSAI_SeedVault.VALIDATE_INPUTS(5, 0, 10, "bad"), str)
        self.assertNotEqual(
            WOSAI_SeedVault.IS_CHANGED(1, 0, 10, "manual"),
            WOSAI_SeedVault.IS_CHANGED(2, 0, 10, "manual"),
        )
        self.assertTrue(math.isnan(WOSAI_SeedVault.IS_CHANGED(1, 0, 10, "random")))


class Slider2DTests(unittest.TestCase):
    def test_config_normalization_and_quantization(self):
        cfg = normalize_config('{"minX":10,"maxX":5,"stepX":0,"snap":true}')
        self.assertGreater(cfg["maxX"], cfg["minX"])
        self.assertGreater(cfg["stepX"], 0)
        self.assertEqual(quantize(15, 0, 100, 10), 20)
        self.assertEqual(quantize(15, 0, 100, 10, snap=False), 15)

    def test_axis_type_resolution(self):
        self.assertEqual(resolve_axes(12, 12.5, 34, 34.5, 0, 1), (12, 34.5))
        self.assertEqual(resolve_axes(12, 12.5, 34, 34.5, 1, 0), (12.5, 34))

    def test_node_contract(self):
        node = WOSAI_OmniSlider2D()
        self.assertEqual(node.resolve(10, 10.5, 20, 20.5, 0, 1), (10, 20.5))
        self.assertEqual(len(node.RETURN_TYPES), 2)
        self.assertEqual(node.RETURN_TYPES[0], ANY)
        self.assertTrue(WOSAI_OmniSlider2D.INPUT_TYPES()["required"]["config"][1]["hidden"])


class RerouteTests(unittest.TestCase):
    def test_passthrough_any_type(self):
        node = WOSAI_Reroute()
        payload = {"image": [1, 2, 3]}
        self.assertEqual(node.pass_through(payload), (payload,))
        self.assertIsNone(node.pass_through(None)[0])
        self.assertIs(WOSAI_Reroute.VALIDATE_INPUTS(), True)
        self.assertEqual(WOSAI_Reroute.INPUT_TYPES()["required"]["input"][0], ANY)
        self.assertEqual(WOSAI_Reroute.RETURN_TYPES[0], ANY)


if __name__ == "__main__":
    unittest.main()
