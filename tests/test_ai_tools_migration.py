"""Tests for the AI tools migrated from ComfyUI-AICoser-Tools."""

from __future__ import annotations

import os
import sys
import tempfile
import unittest
from unittest import mock

from wosai_core import text_tools, video_load

from nodes import batch_load_images, prompt_queue, text_tools as text_nodes, video_load as video_nodes

try:
    from PIL import Image
except ImportError:
    Image = None

try:
    import cv2
except ImportError:
    cv2 = None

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
    def test_split_lines_options(self):
        self.assertEqual(
            text_tools.split_lines("a\n\n b <br/>c", trim=False, ignore_empty=False),
            ["a", "", " b ", "c"],
        )
        self.assertEqual(text_tools.split_lines("a\\nb\\nc"), ["a", "b", "c"])
        self.assertEqual(
            text_tools.split_lines("a\\nb", split_escaped_newline=False), ["a\\nb"]
        )
        self.assertEqual(text_tools.split_lines("a<b>R</b>c<br>d"), ["a<b>R</b>c", "d"])
        self.assertEqual(text_tools.split_lines("  a  \n b ", trim=True), ["a", "b"])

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

    def test_text_nodes_contracts(self):
        splitter = text_nodes.WOSAI_SplitLines()
        self.assertEqual(splitter.split("a\n\nb ")[0], ["a", "b"])
        self.assertEqual(splitter.split("")[0], [""])
        lister = text_nodes.WOSAI_TextList()
        self.assertEqual(lister.build(["a", "b"], ["c"])[0], ["a", "b", "c"])
        self.assertEqual(lister.build()[0], [""])
        self.assertEqual(len(lister.build(["a"] * 400, ["b"] * 400)[0]), text_tools.MAX_ITEMS)

    def test_prompt_queue_selection_and_validation(self):
        node = prompt_queue.WOSAI_PromptQueue()
        self.assertEqual(node.get_prompt('["a","b"]', index=5), ("b", 1, 2))
        self.assertEqual(node.get_prompt('["a", null, "c"]', index=1), ("", 1, 3))
        self.assertEqual(node.get_prompt('["a"]', index=0, prompts=["up"]), ("up", 0, 1))
        self.assertEqual(node.get_prompt('["a"]', index=[0], prompts=None), ("a", 0, 1))
        self.assertIn("invalid JSON", node.VALIDATE_INPUTS('not-json'))
        self.assertIn(">= 0", node.VALIDATE_INPUTS('["a"]', index=-1))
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
                (
                    images,
                    names,
                    directories,
                    extensions,
                    relatives,
                    selected,
                    total,
                    masks,
                    output_names,
                ) = node.load_images("a.png\nb.png", mode="batch")
                self.assertEqual(tuple(images.shape), (2, 6, 8, 3))
                self.assertEqual(names, "a.png\nb.png")
                self.assertEqual(len(directories.splitlines()), 2)
                self.assertEqual(extensions, "png\npng")
                self.assertEqual(relatives, "a.png\nb.png")
                self.assertEqual((selected, total), (0, 2))
                self.assertEqual(tuple(masks.shape), (2, 6, 8))
                self.assertEqual(output_names, "a\nb")
                (
                    single,
                    one_name,
                    _,
                    _,
                    one_relative,
                    one_index,
                    one_total,
                    one_mask,
                    one_output,
                ) = node.load_images(
                    "a.png\nb.png", max_images=2, mode="single", index=1
                )
                self.assertEqual(tuple(single.shape), (1, 6, 8, 3))
                self.assertEqual(one_name, "b.png")
                self.assertEqual(one_relative, "b.png")
                self.assertEqual((one_index, one_total), (1, 2))
                self.assertEqual(tuple(one_mask.shape), (1, 6, 8))
                self.assertEqual(one_output, "b")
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


class VideoLoadTest(unittest.TestCase):
    def test_path_helpers_and_metadata_fallback(self):
        self.assertEqual(video_load.target_video_size(100, 50, 200, 0), (200, 100))
        self.assertEqual(video_load.target_video_size(100, 50, 0, 100), (200, 100))
        self.assertEqual(video_load.target_video_size(100, 50, 60, 60), (60, 60))
        self.assertEqual(video_load.target_video_size(0, 0, 0, 0), (1, 1))
        with tempfile.TemporaryDirectory() as tmp:
            upload_dir = os.path.join(tmp, video_load.UPLOAD_SUBFOLDER)
            files = (
                "root.mp4",
                "nested/clip.MOV",
                "ignore.txt",
                ".hidden.mp4",
                f"{video_load.UPLOAD_SUBFOLDER}/nested/clip.MOV",
            )
            for relative in files:
                target = os.path.join(tmp, relative)
                os.makedirs(os.path.dirname(target), exist_ok=True)
                with open(target, "wb") as handle:
                    handle.write(b"x")
            found = video_load.list_input_videos(tmp)
            self.assertEqual(
                found,
                [
                    "root.mp4",
                    "nested/clip.MOV",
                    f"{video_load.UPLOAD_SUBFOLDER}/nested/clip.MOV",
                ],
            )
            self.assertIsNotNone(video_load.safe_video_path(tmp, "root.mp4"))
            self.assertIsNone(video_load.safe_video_path(tmp, "../root.mp4"))
            self.assertIsNone(video_load.safe_video_path(tmp, "C:relative.mp4"))
            self.assertIsNone(video_load.safe_video_path(tmp, "root.mp4\x00"))
            self.assertIsNone(video_load.safe_video_path(tmp, "a" * 1025 + ".mp4"))
            self.assertIsNone(video_load.safe_video_path(tmp, os.path.join(tmp, "root.mp4")))
            self.assertIsNone(video_load.safe_video_path(tmp, "ignore.txt"))
            outside_dir = os.path.join(tempfile.gettempdir(), "wosai_video_outside")
            os.makedirs(outside_dir, exist_ok=True)
            secret = os.path.join(outside_dir, "secret.mp4")
            try:
                with open(secret, "wb") as handle:
                    handle.write(b"x")
                link_path = os.path.join(tmp, "link.mp4")
                try:
                    os.symlink(secret, link_path)
                except (OSError, NotImplementedError, AttributeError):
                    pass
                else:
                    self.assertIsNone(video_load.safe_video_path(tmp, "link.mp4"))
            finally:
                try:
                    os.remove(secret)
                except OSError:
                    pass
            uploaded = os.path.join(upload_dir, "nested", "clip.MOV")
            outside = os.path.join(tmp, "root.mp4")
            self.assertTrue(video_load.delete_uploaded_video(tmp, uploaded))
            self.assertFalse(os.path.exists(uploaded))
            self.assertFalse(video_load.delete_uploaded_video(tmp, outside))
            self.assertTrue(os.path.exists(outside))
            self.assertEqual(video_load.probe_video(outside)["fps"], 0.0)

    def test_parse_audio_stream_info(self):
        stderr = (
            b"Stream #0:0: Video: h264, yuv420p, 1920x1080, 30 fps\n"
            b"Stream #0:1: Audio: aac, 48000 Hz, 5.1, fltp, 384 kb/s\n"
        )
        self.assertEqual(video_load.parse_audio_stream_info(stderr), (48000, 6))
        self.assertEqual(
            video_load.parse_audio_stream_info("Audio: pcm, 22050 Hz, mono, s16"), (22050, 1)
        )
        self.assertEqual(video_load.parse_audio_stream_info(""), (44100, 2))

    def test_video_nodes_validation_and_info(self):
        with tempfile.TemporaryDirectory() as tmp:
            open(os.path.join(tmp, "clip.mp4"), "wb").close()
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = video_nodes.WOSAI_LoadVideoUpload()
                input_types = node.INPUT_TYPES()
                self.assertIn("clip.mp4", input_types["required"]["video"][0])
                self.assertIn("video is empty", node.VALIDATE_INPUTS(""))
                self.assertIn("../clip.mp4", node.VALIDATE_INPUTS("../clip.mp4"))
                self.assertTrue(node.VALIDATE_INPUTS("clip.mp4"))
                fingerprint = node.IS_CHANGED("clip.mp4")
                self.assertNotEqual(fingerprint, node.IS_CHANGED("clip.mp4", frame_load_cap=5))
                info = {
                    "source_fps": 24.0,
                    "source_frame_count": 10,
                    "source_duration": 0.4,
                    "source_width": 64,
                    "source_height": 48,
                    "loaded_fps": 12.0,
                    "loaded_frame_count": 5,
                    "loaded_duration": 0.4,
                    "loaded_width": 32,
                    "loaded_height": 24,
                }
                self.assertEqual(
                    video_nodes.WOSAI_VideoInfo().get_video_info(info),
                    (24.0, 10, 0.4, 64, 48, 12.0, 5, 0.4, 32, 24),
                )
                with self.assertRaises(ValueError):
                    video_nodes.WOSAI_VideoInfo().get_video_info({"source_fps": 24})
                with self.assertRaises(ValueError):
                    video_nodes.WOSAI_VideoInfo().get_video_info(None)

    @unittest.skipIf(cv2 is None, "OpenCV is required for frame decoding tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for frame decoding")
    def test_load_video_decodes_frames(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "sample.mp4")
            writer = cv2.VideoWriter(
                path, cv2.VideoWriter_fourcc(*"mp4v"), 10.0, (16, 12)
            )
            if not writer.isOpened():
                self.skipTest("OpenCV mp4v encoder unavailable")
            try:
                import numpy as np

                for index in range(5):
                    frame = np.full((12, 16, 3), index * 40, dtype=np.uint8)
                    writer.write(frame)
            finally:
                writer.release()
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = video_nodes.WOSAI_LoadVideoUpload()
                images, count, audio, info, vhs = node.load_video(
                    "sample.mp4", frame_load_cap=3, select_every_nth=1
                )
                self.assertEqual(tuple(images.shape), (3, 12, 16, 3))
                self.assertEqual(count, 3)
                self.assertEqual(info["source_width"], 16)
                self.assertEqual(info["loaded_height"], 12)
                self.assertEqual(vhs, info)
                self.assertIn("waveform", audio)
                node.load_video("sample.mp4", custom_width=8)
                self.assertEqual(video_nodes.WOSAI_LoadVideoUpload.VALIDATE_INPUTS("sample.mp4", select_every_nth=0), "select_every_nth must be >= 1")


if __name__ == "__main__":
    unittest.main()
