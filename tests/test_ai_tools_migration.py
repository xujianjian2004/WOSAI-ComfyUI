"""Tests for the AI tools migrated from ComfyUI-AICoser-Tools."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
from unittest import mock

from wosai_core import text_tools

from nodes import batch_load_images, prompt_queue

try:
    from PIL import Image
except ImportError:
    Image = None

try:
    import torch as _torch  # noqa: F401
    TORCH_AVAILABLE = True
except Exception:
    TORCH_AVAILABLE = False


class FakeFolderPaths:
    def __init__(self, root: str):
        self.root = root

    def exists_annotated_filepath(self, name: str) -> bool:
        return os.path.isfile(os.path.join(self.root, name))

    def get_annotated_filepath(self, name: str) -> str:
        return os.path.join(self.root, name)

    def get_input_directory(self) -> str:
        return self.root


class TextToolsTest(unittest.TestCase):
    def test_select_prompt_and_parse(self):
        self.assertEqual(text_tools.select_prompt(["a", "b"], 9), ("b", 1, 2))
        with self.assertRaises(ValueError):
            text_tools.select_prompt([], 0)
        # null slots preserve indices instead of shifting later prompts.
        self.assertEqual(text_tools.parse_prompts_json('["x", null, "y"]'), ["x", "", "y"])
        with self.assertRaises(ValueError):
            text_tools.parse_prompts_json("not-json")
        with self.assertRaises(ValueError):
            text_tools.parse_prompts_json("{}")
        with self.assertRaises(ValueError):
            text_tools.parse_prompts_json("[" * 2000)
        self.assertEqual(text_tools.select_prompt(["a", "b"], float("inf")), ("a", 0, 2))

    def test_prompt_queue_selection_and_validation(self):
        node = prompt_queue.WOSAI_PromptQueue()
        self.assertEqual(node.get_prompt('["a","b"]', index=5), ("b", 1, 2))
        self.assertEqual(node.get_prompt('["a", null, "c"]', index=1), ("", 1, 3))
        self.assertEqual(node.get_prompt('["a"]', index=0, prompts=["up"]), ("up", 0, 1))
        self.assertEqual(node.get_prompt('["a"]', index=[0], prompts=None), ("a", 0, 1))
        self.assertIn("invalid JSON", node.VALIDATE_INPUTS('not-json'))
        self.assertIn(">= 0", node.VALIDATE_INPUTS('["a"]', index=-1))
        self.assertIn("integer", node.VALIDATE_INPUTS('["a"]', index=float("inf")))
        self.assertEqual(node.get_prompt('["a"]', index=float("inf")), ("a", 0, 1))
        self.assertTrue(node.VALIDATE_INPUTS("[]", index=0))
        self.assertTrue(node.VALIDATE_INPUTS("[]", index=0, prompts=["(None,)"]))
        with self.assertRaises(ValueError):
            node.get_prompt("[]", index=0)


class BatchLoadImagesTest(unittest.TestCase):
    def test_validation_and_fingerprint(self):
        class ExplodingFolderPaths(FakeFolderPaths):
            def exists_annotated_filepath(self, name: str) -> bool:
                if name == "bad.png":
                    raise ValueError("invalid annotated name")
                return super().exists_annotated_filepath(name)

        with tempfile.TemporaryDirectory() as tmp:
            open(os.path.join(tmp, "a.png"), "wb").close()
            open(os.path.join(tmp, "b.png"), "wb").close()
            fake = ExplodingFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                self.assertIn("out of range", node.VALIDATE_INPUTS("a.png", mode="single", index=3))
                self.assertIn(
                    "integers",
                    node.VALIDATE_INPUTS("a.png", mode="single", index=float("inf")),
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("  "), "image_list or folder_path is required"
                )
                self.assertEqual(node.VALIDATE_INPUTS("missing.png"), "No valid images in image_list")
                self.assertEqual(node.VALIDATE_INPUTS("bad.png"), "No valid images in image_list")
                self.assertTrue(node.VALIDATE_INPUTS("a.png\nb.png"))
                first = node.IS_CHANGED("a.png\nb.png", mode="batch")
                self.assertNotEqual(first, node.IS_CHANGED("a.png", mode="batch"))
                self.assertEqual(first, node.IS_CHANGED("a.png\nb.png", mode="batch"))
                self.assertIsInstance(node.IS_CHANGED("bad.png", mode="batch"), str)
                if TORCH_AVAILABLE and Image is not None:
                    with self.assertRaises(ValueError):
                        node.load_images("bad.png")

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_batch_and_single_loading(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name, color in (("a.png", (255, 0, 0)), ("b.png", (0, 0, 255))):
                Image.new("RGB", (8, 6), color).save(os.path.join(tmp, name))
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                images, names, masks, metadata, _w, _h = node.load_images(
                    "a.png\nb.png", mode="batch"
                )
                self.assertEqual(tuple(images.shape), (2, 6, 8, 3))
                self.assertEqual(names, "a.png\nb.png")
                self.assertEqual(tuple(masks.shape), (2, 6, 8))
                info = json.loads(metadata)
                self.assertEqual((info["index"], info["total"], info["count"]), (0, 2, 2))
                self.assertEqual(
                    [item["relative_path"] for item in info["items"]],
                    ["a.png", "b.png"],
                )
                self.assertEqual(
                    [item["extension"] for item in info["items"]],
                    ["png", "png"],
                )
                self.assertEqual(
                    [item["output_name"] for item in info["items"]],
                    ["a", "b"],
                )
                single, one_name, one_mask, one_meta, _one_w, _one_h = node.load_images(
                    "a.png\nb.png", max_images=2, mode="single", index=1
                )
                self.assertEqual(tuple(single.shape), (1, 6, 8, 3))
                self.assertEqual(one_name, "b.png")
                self.assertEqual(tuple(one_mask.shape), (1, 6, 8))
                one_info = json.loads(one_meta)
                self.assertEqual((one_info["index"], one_info["total"]), (1, 2))
                self.assertEqual(one_info["items"][0]["output_name"], "b")
                self.assertIn("out of range", node.VALIDATE_INPUTS("a.png", mode="single", index=3))
                self.assertEqual(
                    node.VALIDATE_INPUTS("  "), "image_list or folder_path is required"
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("missing.png"),
                    "No valid images in image_list",
                )
                with self.assertRaises(ValueError):
                    node.load_images("missing.png")
                first = node.IS_CHANGED("a.png\nb.png", mode="batch")
                self.assertNotEqual(first, node.IS_CHANGED("a.png", mode="batch"))
                self.assertEqual(first, node.IS_CHANGED("a.png\nb.png", mode="batch"))


if __name__ == "__main__":
    unittest.main()
