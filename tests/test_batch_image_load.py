"""Contract and algorithm tests for WOSAI_BatchImageLoad."""

from __future__ import annotations

import json
import os
import tempfile
import unittest
from unittest import mock

from wosai_core.batch_image import (
    alignment_plan,
    center_geometry,
    normalize_metas,
    parse_pad_color,
    resolve_range,
)

try:
    import torch
except ImportError:
    torch = None

try:
    from nodes.batch_image_load import WOSAI_BatchImageLoad
except ModuleNotFoundError as error:
    if error.name not in {"torch", "folder_paths", "PIL", "numpy"}:
        raise
    WOSAI_BatchImageLoad = None


class BatchImageCoreTests(unittest.TestCase):
    def test_normalize_metas_filters_unsafe_paths(self):
        metas = normalize_metas([
            {"filename": "a.png", "subfolder": "sub", "type": "temp"},
            {"filename": "../x.png", "type": "input"},
            {"filename": "/etc/passwd", "type": "input"},
            {"filename": "b.jpg", "subfolder": "a/../b", "type": "input"},
            {"filename": "c.webp", "type": "unknown"},
            {"filename": "d.png", "subfolder": "ok/dir", "type": "output"},
        ])
        self.assertEqual(metas, [
            {"filename": "a.png", "subfolder": "sub", "type": "temp"},
            {"filename": "d.png", "subfolder": "ok/dir", "type": "output"},
        ])

    def test_normalize_metas_accepts_json_string(self):
        self.assertEqual(
            normalize_metas('[{"filename":"a.png","type":"input"}]'),
            [{"filename": "a.png", "subfolder": "", "type": "input"}],
        )
        self.assertEqual(normalize_metas("bad json"), [])

    def test_normalize_metas_accepts_unicode_names(self):
        metas = normalize_metas([
            {"filename": "我的 图片.png", "type": "temp"},
            {"filename": "图 1.jpg", "subfolder": "参考 图", "type": "input"},
            {"filename": "a/b.png", "type": "input"},
            {"filename": "a..png", "type": "input"},
            {"filename": "bad\u0000.png", "type": "input"},
        ])
        self.assertEqual(metas, [
            {"filename": "我的 图片.png", "subfolder": "", "type": "temp"},
            {"filename": "图 1.jpg", "subfolder": "参考 图", "type": "input"},
        ])

    def test_parse_pad_color(self):
        self.assertEqual(parse_pad_color("#f00"), (1.0, 0.0, 0.0))
        self.assertEqual(parse_pad_color("00ff00"), (0.0, 1.0, 0.0))
        self.assertEqual(parse_pad_color("invalid"), (0.0, 0.0, 0.0))

    def test_alignment_plan_modes(self):
        sizes = [(100, 50), (80, 80)]
        self.assertEqual(alignment_plan(sizes, "first"), (100, 50))
        self.assertEqual(alignment_plan(sizes, "largest"), (100, 80))
        self.assertEqual(alignment_plan(sizes, "smallest"), (80, 50))
        self.assertEqual(alignment_plan([], "largest"), (64, 64))

    def test_center_geometry_pad_and_crop(self):
        pad = center_geometry(40, 30, 60, 50)
        self.assertEqual((pad["pad_left"], pad["pad_top"], pad["pad_right"], pad["pad_bottom"]), (10, 10, 10, 10))
        self.assertEqual((pad["crop_left"], pad["crop_top"], pad["crop_width"], pad["crop_height"]), (0, 0, 40, 30))
        crop = center_geometry(100, 80, 60, 40)
        self.assertEqual((crop["pad_left"], crop["pad_top"]), (0, 0))
        self.assertEqual((crop["crop_left"], crop["crop_top"], crop["crop_width"], crop["crop_height"]), (20, 20, 60, 40))

    def test_resolve_range(self):
        self.assertEqual(resolve_range(4, -1, -1, -1), [3])
        self.assertEqual(resolve_range(4, 0, -1, -1), [0])
        self.assertEqual(resolve_range(4, -1, 1, 2), [1, 2])
        self.assertEqual(resolve_range(4, -1, 3, 1), [1, 2, 3])
        self.assertEqual(resolve_range(0, -1, -1, -1), [])


@unittest.skipIf(WOSAI_BatchImageLoad is None, "batch image node dependencies unavailable")
class BatchImageNodeContractTests(unittest.TestCase):
    def test_schema_and_validation(self):
        node = WOSAI_BatchImageLoad
        inputs = node.INPUT_TYPES()
        self.assertIn("images_json", inputs["required"])
        self.assertEqual(node.RETURN_NAMES, ("images", "masks", "image", "mask", "filenames"))
        self.assertEqual(node.VALIDATE_INPUTS("[]"), True)
        self.assertEqual(node.VALIDATE_INPUTS(""), True)
        self.assertIsInstance(node.VALIDATE_INPUTS("not-json"), str)
        self.assertIsInstance(node.VALIDATE_INPUTS("[]", align_mode="bad"), str)
        self.assertIs(node.VALIDATE_INPUTS([{"filename": "a.png"}]), True)
        self.assertIsInstance(node.VALIDATE_INPUTS({"filename": "a.png"}), str)

    def test_is_changed_tracks_file_stat(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "shot.png")
            with open(path, "wb") as handle:
                handle.write(b"v1")
            payload = json.dumps([{"filename": "shot.png", "type": "temp"}])
            with mock.patch.object(WOSAI_BatchImageLoad, "_resolve_path", return_value=path):
                os.utime(path, ns=(1_000_000_000, 1_000_000_000))
                first = WOSAI_BatchImageLoad.IS_CHANGED(payload)
                second = WOSAI_BatchImageLoad.IS_CHANGED(payload)
                os.utime(path, ns=(2_000_000_000, 2_000_000_000))
                third = WOSAI_BatchImageLoad.IS_CHANGED(payload)
                with open(path, "wb") as handle:
                    handle.write(b"version-2")
                fourth = WOSAI_BatchImageLoad.IS_CHANGED(payload)
                self.assertEqual(first, second)
                self.assertNotEqual(second, third)
                self.assertNotEqual(third, fourth)

    @unittest.skipIf(torch is None, "torch is unavailable")
    def test_align_tensor_pads_and_masks(self):
        tensor = torch.ones((1, 2, 4, 3), dtype=torch.float32)
        geom = center_geometry(4, 2, 6, 4)
        aligned, mask = WOSAI_BatchImageLoad._align_tensor(tensor, geom, (0.5, 0.0, 0.0))
        self.assertEqual(tuple(aligned.shape), (1, 4, 6, 3))
        self.assertEqual(tuple(mask.shape), (1, 4, 6))
        self.assertEqual(float(mask[0, 0, 0]), 0.0)
        self.assertEqual(float(mask[0, 1, 1]), 1.0)
        self.assertAlmostEqual(float(aligned[0, 0, 0, 0]), 0.5)
        self.assertAlmostEqual(float(aligned[0, 1, 1, 1]), 1.0)
