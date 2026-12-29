"""Tests for WOSAI interactive crop, brush mask, BBox bridge, and session store."""

from __future__ import annotations

import importlib.util
import json
import sys
import threading
import types
import unittest
from pathlib import Path

from wosai_core.brush_geometry import normalize_strokes, serialize_strokes
from wosai_core.crop_geometry import (
    bbox_to_pixels, crop_placement, parse_bboxes, parse_crop_params, scale_crop_params, union_bbox,
)
from wosai_core.interactive_session import InteractiveSessionStore

try:
    import numpy as np
    import torch
    from PIL import Image
except ImportError:
    np = torch = Image = None

try:
    from wosai_core.brush_geometry import rasterize_mask
    from wosai_core.crop_tensor import apply_crop_params
    from nodes.bbox_bridge import WOSAI_BBoxBridge
    from nodes.brush_mask import WOSAI_BrushMask
    from nodes.interactive_crop import WOSAI_InteractiveCrop
except ModuleNotFoundError as error:
    if error.name not in {"torch", "folder_paths", "PIL", "numpy"}:
        raise
    rasterize_mask = apply_crop_params = None
    WOSAI_BBoxBridge = WOSAI_BrushMask = WOSAI_InteractiveCrop = None

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:
    web = None
    TestClient = TestServer = None


class EditGeometryTests(unittest.TestCase):
    def test_parse_crop_params_bounds(self):
        self.assertEqual(
            parse_crop_params({"x": -10, "y": 5, "width": 100, "height": 50}, 64, 64),
            {"x": -10, "y": 5, "width": 100, "height": 50, "source_width": 64, "source_height": 64},
        )
        self.assertIsNone(parse_crop_params({"x": 0, "y": 0, "width": 0, "height": 10}, 64, 64))
        self.assertIsNone(parse_crop_params("bad json", 64, 64))
        self.assertIsNone(parse_crop_params("", 64, 64))
        self.assertIsNone(parse_crop_params("  ", 64, 64))
        self.assertIsNone(parse_crop_params("{}", 64, 64))
        self.assertIsNone(parse_crop_params({}, 64, 64))

    def test_scale_crop_params(self):
        scaled = scale_crop_params(parse_crop_params({"x": 10, "y": 20, "width": 50, "height": 40}, 100, 100), 200, 200)
        self.assertEqual((scaled["x"], scaled["y"], scaled["width"], scaled["height"]), (20, 40, 100, 80))

    def test_crop_placement_expansion_and_crop(self):
        expand = crop_placement(parse_crop_params({"x": -10, "y": -5, "width": 80, "height": 70}, 64, 64))
        self.assertEqual((expand["dst_x"], expand["dst_y"]), (10, 5))
        self.assertEqual((expand["src_x"], expand["src_y"]), (0, 0))
        self.assertEqual((expand["copy_width"], expand["copy_height"]), (64, 64))
        crop = crop_placement(parse_crop_params({"x": 10, "y": 10, "width": 30, "height": 30}, 64, 64))
        self.assertEqual((crop["src_x"], crop["src_y"], crop["copy_width"], crop["copy_height"]), (10, 10, 30, 30))

    def test_parse_bboxes_and_union(self):
        raw = json.dumps({"boxes": [{"x": 0.1, "y": 0.2, "w": 0.3, "h": 0.4}, {"x": 0.5, "y": 0.5, "w": 0.2, "h": 0.2}]})
        boxes = parse_bboxes(raw)
        self.assertEqual(len(boxes), 2)
        union = union_bbox(boxes)
        self.assertAlmostEqual(union["x"], 0.1)
        self.assertAlmostEqual(union["w"], 0.6)
        pixels = bbox_to_pixels(union, 100, 100, padding=5)
        self.assertEqual((pixels["x"], pixels["y"], pixels["width"], pixels["height"]), (5, 15, 70, 60))

    def test_parse_bboxes_accepts_points_editor_pixel_quads(self):
        # WOSAI_PointsEditor outputs [[x1, y1, x2, y2], ...] in source pixels.
        boxes = parse_bboxes(json.dumps([[10, 15, 30, 23]]), 40, 30)
        self.assertEqual(len(boxes), 1)
        self.assertAlmostEqual(boxes[0]["x"], 0.25)
        self.assertAlmostEqual(boxes[0]["y"], 0.5)
        self.assertAlmostEqual(boxes[0]["w"], 0.5)
        self.assertAlmostEqual(boxes[0]["h"], 8 / 30)
        # Pixel quads require dimensions; without them they are ignored safely.
        self.assertEqual(parse_bboxes(json.dumps([[10, 15, 30, 23]])), [])
        # Reversed corners are normalized, zero-area quads dropped.
        reversed_box = parse_bboxes(json.dumps([[30, 23, 10, 15], [5, 5, 5, 9]]), 40, 30)
        self.assertEqual(len(reversed_box), 1)
        self.assertAlmostEqual(reversed_box[0]["x"], 0.25)

    def test_normalize_strokes(self):
        strokes = normalize_strokes('[[[-1, 0.5], [0.5, 2]], "bad"]')
        self.assertEqual(strokes, [[(0.0, 0.5), (0.5, 1.0)]])
        self.assertEqual(serialize_strokes(strokes), "[[[0,0.5],[0.5,1]]]")


class InteractiveSessionTests(unittest.TestCase):
    def test_heartbeat_confirm_and_cancel(self):
        store = InteractiveSessionStore()
        store.create("1", {"width": 64})
        self.assertTrue(store.heartbeat("1"))
        self.assertFalse(store.submit("missing", {"a": 1}))
        self.assertTrue(store.submit("1", {"a": 1}))
        self.assertEqual(store.wait("1", timeout=0.1), {"a": 1})
        self.assertFalse(store.heartbeat("1"))

        store.create("2", {})
        self.assertTrue(store.cancel("2"))
        self.assertIsNone(store.wait("2", timeout=0.1))

    def test_prune_expires_stale_sessions(self):
        store = InteractiveSessionStore()
        store.create("3", {})
        store.prune(max_age=10, now=store.get("3").updated_at + 20)
        self.assertIsNone(store.get("3"))

    def test_wait_timeout_returns_none(self):
        store = InteractiveSessionStore()
        store.create("4", {})
        self.assertIsNone(store.wait("4", timeout=0.01))
        self.assertIsNone(store.get("4"))


@unittest.skipIf(torch is None, "torch is unavailable")
class EditTensorTests(unittest.TestCase):
    def test_apply_crop_params_expands_with_mask(self):
        tensor = torch.ones((1, 4, 4, 3), dtype=torch.float32)
        params = parse_crop_params({"x": -2, "y": 0, "width": 8, "height": 4}, 4, 4)
        image, mask = apply_crop_params(tensor, params, (0.5, 0.25, 0.0))
        self.assertEqual(tuple(image.shape), (1, 4, 8, 3))
        self.assertEqual(float(mask[0, 0, 0]), 0.0)
        self.assertEqual(float(mask[0, 0, 2]), 1.0)
        self.assertAlmostEqual(float(image[0, 0, 0, 0]), 0.5)
        self.assertAlmostEqual(float(image[0, 0, 0, 1]), 0.25)

    def test_bbox_bridge_node(self):
        tensor = torch.ones((1, 10, 10, 3), dtype=torch.float32)
        result = WOSAI_BBoxBridge().crop_by_box(tensor, json.dumps([{"x": 0.2, "y": 0.2, "w": 0.4, "h": 0.4}]), -1, 0)
        self.assertEqual(tuple(result[0].shape), (1, 4, 4, 3))
        self.assertEqual(tuple(result[1].shape), (1, 4, 4))
        self.assertTrue(json.loads(result[2])["width"] == 4)
        # Contract with WOSAI_PointsEditor: bboxes arrive as pixel quads.
        from_points = WOSAI_BBoxBridge().crop_by_box(tensor, json.dumps([[2, 2, 6, 6]]), -1, 0)
        self.assertEqual(tuple(from_points[0].shape), (1, 4, 4, 3))
        self.assertEqual(tuple(from_points[1].shape), (1, 4, 4))
        self.assertEqual(json.loads(from_points[2])["x"], 2)

    def test_brush_mask_node(self):
        tensor = torch.zeros((1, 16, 16, 3), dtype=torch.float32)
        image, mask = WOSAI_BrushMask().build_mask(tensor, "[[[0.5, 0.5], [0.5, 0.5]]]", 24)
        self.assertEqual(tuple(mask.shape), (1, 16, 16))
        self.assertGreater(float(mask.max()), 0.0)

    def test_interactive_crop_reuse_path(self):
        tensor = torch.ones((1, 8, 8, 3), dtype=torch.float32)
        params = json.dumps({"x": 1, "y": 1, "width": 4, "height": 4, "source_width": 8, "source_height": 8})
        image, mask, out = WOSAI_InteractiveCrop().interactive_crop(tensor, "auto", params, "#000000", "unit-node")
        self.assertEqual(tuple(image.shape), (1, 4, 4, 3))
        self.assertEqual(tuple(mask.shape), (1, 4, 4))
        self.assertEqual(json.loads(out)["width"], 4)

    def test_interactive_crop_blank_params_passthrough_without_node_id(self):
        tensor = torch.ones((1, 8, 8, 3), dtype=torch.float32)
        image, mask, out = WOSAI_InteractiveCrop().interactive_crop(tensor, "auto", "", "#000000", "")
        self.assertEqual(tuple(image.shape), (1, 8, 8, 3))
        self.assertEqual(tuple(mask.shape), (1, 8, 8))
        self.assertEqual(out, "{}")

    def test_interactive_crop_reuse_mode_never_requires_params(self):
        tensor = torch.ones((1, 8, 8, 3), dtype=torch.float32)
        image, mask, out = WOSAI_InteractiveCrop().interactive_crop(tensor, "reuse", "", "#000000", "reuse-node")
        self.assertEqual(tuple(image.shape), (1, 8, 8, 3))
        self.assertEqual(out, "{}")


@unittest.skipIf(web is None, "aiohttp is not installed")
class InteractiveSessionRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.routes = web.RouteTableDef()
        fake_server = types.ModuleType("server")
        fake_server.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=self.routes))
        self._prev = sys.modules.get("server")
        sys.modules["server"] = fake_server
        spec = importlib.util.spec_from_file_location(
            "_wosai_interactive_session_http_test",
            Path(__file__).parents[1] / "wosai_core" / "interactive_session.py",
        )
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        sys.modules[spec.name] = module
        spec.loader.exec_module(module)
        module.STORE = InteractiveSessionStore()
        module.setup_routes()
        self.module = module
        app = web.Application()
        app.add_routes(self.routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        sys.modules.pop(self.module.__name__, None)
        if self._prev is None:
            sys.modules.pop("server", None)
        else:
            sys.modules["server"] = self._prev

    async def test_heartbeat_and_confirm_release_waiter(self):
        self.module.STORE.create("42", {"width": 32})
        worker = threading.Thread(target=lambda: self.module.STORE.wait("42", timeout=1))
        worker.start()
        hb = await self.client.post("/wosai/interactive_session", json={"node_id": "42", "action": "heartbeat"})
        self.assertEqual((await hb.json())["status"], "ok")
        confirm = await self.client.post("/wosai/interactive_session", json={
            "node_id": "42", "action": "confirm", "result": {"x": 0, "y": 0},
        })
        self.assertEqual((await confirm.json())["status"], "ok")
        worker.join(timeout=1)
        self.assertFalse(worker.is_alive())
