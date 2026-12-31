"""Folder scan and batch-load behavior for WOSAI_BatchLoadImages."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import unittest
import uuid
from unittest import mock

from wosai_core import batch_images

from nodes import batch_load_images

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
    def __init__(self, root: str, output_root: str | None = None):
        self.root = root
        self.output_root = output_root or root

    def exists_annotated_filepath(self, name: str) -> bool:
        return os.path.isfile(os.path.join(self.root, name))

    def get_annotated_filepath(self, name: str) -> str:
        return os.path.join(self.root, name)

    def get_input_directory(self) -> str:
        return self.root

    def get_output_directory(self) -> str:
        return self.output_root


def touch(base: str, relative: str) -> str:
    target = os.path.join(base, relative)
    os.makedirs(os.path.dirname(target), exist_ok=True)
    with open(target, "wb"):
        pass
    return target


class FolderScanTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = self.tmp.name
        touch(self.root, "album/a.png")
        touch(self.root, "album/b.JPG")
        touch(self.root, "album/c.webp")
        touch(self.root, "album/notes.txt")
        touch(self.root, "album/.hidden.png")
        touch(self.root, "album/sub/d.png")
        touch(self.root, "album/sub/e.jpg")
        touch(self.root, "album/sub/.hidden/f.png")
        touch(self.root, "outside/secret.png")

    def test_filter_and_subfolder_options(self):
        self.assertEqual(
            batch_images.list_folder_images(self.root, "album"),
            [
                "album/a.png",
                "album/b.JPG",
                "album/c.webp",
                "album/sub/d.png",
                "album/sub/e.jpg",
            ],
        )
        self.assertEqual(
            batch_images.list_folder_images(self.root, "album", image_filter="PNG"),
            ["album/a.png", "album/sub/d.png"],
        )
        self.assertEqual(
            batch_images.list_folder_images(
                self.root, "album", image_filter="JPG+PNG", include_subfolders=False
            ),
            ["album/a.png", "album/b.JPG"],
        )
        self.assertEqual(
            batch_images.list_folder_images(self.root, "album", image_filter="WEBP"),
            ["album/c.webp"],
        )
        listed = batch_images.list_folder_pictures(self.root, "album")
        self.assertTrue(all(item.get("version") for item in listed))
        self.assertRegex(listed[0]["version"], r"^\d+-\d+$")

    def test_safe_folder_path_rejects_escape(self):
        self.assertIsNone(batch_images.safe_folder_path(self.root, "../outside"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "album/../outside"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "/absolute"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "C:/Windows"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "C:relative"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "album\x00bad"))
        self.assertIsNone(batch_images.safe_folder_path(self.root, "a" * 1025))
        self.assertEqual(
            batch_images.safe_folder_path(self.root, "album"),
            os.path.realpath(os.path.join(self.root, "album")),
        )

    def test_resolve_local_folder_accepts_any_absolute_dir(self):
        with tempfile.TemporaryDirectory() as other:
            album = os.path.join(other, "album")
            os.makedirs(album)
            resolved = batch_images.resolve_local_folder(album)
            self.assertIsNotNone(resolved)
            self.assertEqual(
                os.path.normcase(resolved), os.path.normcase(os.path.realpath(album))
            )
            # 正斜杠写法同样可用（前端常用 D:/图片 形式）
            self.assertIsNotNone(batch_images.resolve_local_folder(album.replace("\\", "/")))
            self.assertIsNone(batch_images.resolve_local_folder("relative/album"))
            self.assertIsNone(batch_images.resolve_local_folder("C:relative"))
            self.assertIsNone(batch_images.resolve_local_folder(os.path.join(other, "..")))
            self.assertIsNone(batch_images.resolve_local_folder(os.path.join(other, "missing")))
            self.assertIsNone(batch_images.resolve_local_folder(album + "\x00bad"))
            self.assertIsNone(batch_images.resolve_local_folder("/" + "a" * 1025))
        drives = batch_images.list_local_drives()
        self.assertIsInstance(drives, list)
        if os.name == "nt":
            self.assertTrue(any(d.endswith(":/") for d in drives))

    def test_resolve_desktop_folder_only_direct_child(self):
        with tempfile.TemporaryDirectory() as desktop:
            folder = os.path.join(desktop, "相册")
            os.makedirs(os.path.join(folder, "sub"))
            resolved = batch_images.resolve_desktop_folder("相册", [desktop])
            self.assertIsNotNone(resolved)
            self.assertEqual(
                os.path.normcase(resolved), os.path.normcase(os.path.realpath(folder))
            )
            self.assertIsNone(batch_images.resolve_desktop_folder("sub", [desktop]))
            self.assertIsNone(batch_images.resolve_desktop_folder("missing", [desktop]))
            for bad in ("", ".", "..", "a/b", "a\\b", "C:album", "x\x00y", "a" * 256):
                self.assertIsNone(batch_images.resolve_desktop_folder(bad, [desktop]))
            # 符号链接目录不允许作为桌面文件夹解析结果
            link = os.path.join(desktop, "linked")
            try:
                os.symlink(folder, link)
            except (OSError, NotImplementedError):
                pass
            else:
                self.assertIsNone(batch_images.resolve_desktop_folder("linked", [desktop]))

    def test_symlink_is_skipped(self):
        outside = os.path.join(self.root, "outside", "secret.png")
        link = os.path.join(self.root, "album", "link.png")
        try:
            os.symlink(outside, link)
        except (OSError, NotImplementedError):
            self.skipTest("symlink creation is unavailable")
        self.assertNotIn("album/link.png", batch_images.list_folder_images(self.root, "album"))

    def test_natural_sort_and_mtime_order(self):
        touch(self.root, "numbers/photo_10.png")
        touch(self.root, "numbers/photo_2.png")
        touch(self.root, "numbers/photo_1.png")
        self.assertEqual(
            batch_images.list_folder_images(self.root, "numbers"),
            [
                "numbers/photo_1.png",
                "numbers/photo_2.png",
                "numbers/photo_10.png",
            ],
        )
        os.utime(os.path.join(self.root, "numbers/photo_10.png"), (300, 300))
        os.utime(os.path.join(self.root, "numbers/photo_2.png"), (200, 200))
        os.utime(os.path.join(self.root, "numbers/photo_1.png"), (100, 100))
        self.assertEqual(
            batch_images.list_folder_images(self.root, "numbers", sort="newest first"),
            [
                "numbers/photo_10.png",
                "numbers/photo_2.png",
                "numbers/photo_1.png",
            ],
        )
        self.assertEqual(
            batch_images.list_folder_images(self.root, "numbers", sort="oldest first"),
            [
                "numbers/photo_1.png",
                "numbers/photo_2.png",
                "numbers/photo_10.png",
            ],
        )

    def test_subfolders_and_output_names(self):
        self.assertEqual(batch_images.list_subfolders(self.root, "album"), ["sub"])
        self.assertEqual(batch_images.list_subfolders(self.root, ""), ["album", "outside"])
        self.assertEqual(batch_images.output_name("album/sub/photo_2.png"), "album_sub_photo_2")
        self.assertEqual(batch_images.output_name("photo.png"), "photo")

    def test_picked_parsing_and_choose(self):
        pictures = [{"name": "a.png"}, {"name": "b.png"}]
        self.assertIsNone(batch_images.parse_picked(""))
        self.assertEqual(batch_images.parse_picked('["a.png"]'), ["a.png"])
        with self.assertRaises(ValueError):
            batch_images.parse_picked("not-json")
        with self.assertRaises(ValueError):
            batch_images.parse_picked('["a", 1]')
        self.assertEqual(batch_images.choose_pictures(pictures, None), pictures)
        self.assertEqual(
            batch_images.choose_pictures(pictures, ["b.png"]),
            [{"name": "b.png"}],
        )
        with self.assertRaises(ValueError):
            batch_images.choose_pictures(pictures, [])
        with self.assertRaises(ValueError):
            batch_images.choose_pictures(pictures, ["missing.png"])

    @unittest.skipIf(Image is None, "Pillow is required for thumbnail tests")
    def test_thumbnail_is_cached_jpeg(self):
        path = os.path.join(self.root, "album", "thumb.png")
        Image.new("RGBA", (32, 24), (255, 0, 0, 120)).save(path)
        first = batch_images.thumbnail(path, 64)
        second = batch_images.thumbnail(path, 64)
        self.assertTrue(first.startswith(b"\xff\xd8"))
        self.assertEqual(first, second)


class BatchLoadFolderNodeTest(unittest.TestCase):
    def test_folder_validation_and_priority(self):
        with tempfile.TemporaryDirectory() as tmp:
            touch(tmp, "album/a.png")
            touch(tmp, "album/sub/b.jpg")
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                self.assertTrue(node.VALIDATE_INPUTS("", folder_path="album"))
                self.assertEqual(
                    node.VALIDATE_INPUTS("", folder_path="../outside"),
                    "Invalid folder path: ../outside",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", image_filter="WEBP"
                    ),
                    "No matching images in folder",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "missing.png", folder_path="album"
                    ),
                    "No valid images in image_list",
                )
                self.assertTrue(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", scan_subfolders=False, image_filter="JPG"
                    )
                )
                self.assertIn(
                    "out of range",
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", max_images=1, mode="single", index=1
                    ),
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", mode="single", index="nope"
                    ),
                    "index and max_images must be integers",
                )

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_folder_loading_metadata_rgba_and_extensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "album", "sub"), exist_ok=True)
            Image.new("RGBA", (4, 3), (255, 0, 0, 128)).save(
                os.path.join(tmp, "album", "a.png")
            )
            Image.new("RGB", (4, 3), (0, 0, 255)).save(
                os.path.join(tmp, "album", "sub", "b.jpg")
            )
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                images, names, masks, metadata, _width, _height = node.load_images(
                    folder_path="album",
                    keep_rgba=True,
                    show_extension=False,
                    custom_extension=".WEBP",
                )
                self.assertEqual(tuple(images.shape), (2, 3, 4, 4))
                self.assertEqual(names, "a\nb")
                info = json.loads(metadata)
                self.assertEqual((info["index"], info["total"], info["count"]), (0, 2, 2))
                self.assertEqual(
                    [item["extension"] for item in info["items"]],
                    ["WEBP", "WEBP"],
                )
                self.assertEqual(
                    [item["relative_path"] for item in info["items"]],
                    ["a.png", "sub/b.jpg"],
                )
                self.assertEqual(
                    [item["directory"] for item in info["items"]],
                    [
                        os.path.join(tmp, "album"),
                        os.path.join(tmp, "album", "sub"),
                    ],
                )
                self.assertEqual(tuple(masks.shape), (2, 3, 4))
                self.assertAlmostEqual(float(masks[0, 0, 0]), 1.0 - 128 / 255.0, places=2)
                self.assertEqual(float(masks[1, 0, 0]), 0.0)
                self.assertEqual(
                    [item["output_name"] for item in info["items"]],
                    ["a", "sub_b"],
                )

                rgb, default_names, rgb_mask, rgb_meta, _rgb_w, _rgb_h = node.load_images(
                    folder_path="album", index=1, mode="single"
                )
                self.assertEqual(tuple(rgb.shape), (1, 3, 4, 3))
                self.assertEqual(default_names, "b.jpg")
                self.assertEqual(json.loads(rgb_meta)["items"][0]["extension"], "jpg")
                self.assertEqual(tuple(rgb_mask.shape), (1, 3, 4))

                limited, limited_names, _, limited_meta, _lim_w, _lim_h = node.load_images(
                    folder_path="album", max_images=1
                )
                self.assertEqual(tuple(limited.shape), (1, 3, 4, 3))
                self.assertEqual(limited_names, "a.png")
                self.assertEqual(json.loads(limited_meta)["total"], 2)

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_local_source_reads_any_drive_absolute_folder(self):
        with tempfile.TemporaryDirectory() as input_root, tempfile.TemporaryDirectory() as other:
            album = os.path.join(other, "album")
            os.makedirs(os.path.join(album, "sub"))
            Image.new("RGB", (4, 3), (10, 20, 30)).save(os.path.join(album, "b.png"))
            Image.new("RGB", (4, 3), (40, 50, 60)).save(os.path.join(album, "sub", "a.png"))
            fake = FakeFolderPaths(input_root)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                self.assertTrue(node.VALIDATE_INPUTS("", folder_path=album, source="local"))
                self.assertIn(
                    "Invalid folder path",
                    node.VALIDATE_INPUTS("", folder_path="album", source="local"),
                )
                images, names, _masks, metadata, width, height = node.load_images(
                    "", folder_path=album, source="local", mode="batch"
                )
                self.assertEqual(tuple(images.shape), (2, 3, 4, 3))
                self.assertEqual(names, "b.png\na.png")
                self.assertEqual((width, height), (4, 3))
                info = json.loads(metadata)
                self.assertEqual(
                    [item["relative_path"] for item in info["items"]],
                    ["b.png", "sub/a.png"],
                )
                picked = node.load_images(
                    "",
                    folder_path=album,
                    source="local",
                    pictures='["sub/a.png"]',
                )
                self.assertEqual(picked[1], "a.png")
                self.assertEqual(tuple(picked[0].shape), (1, 3, 4, 3))

    def test_picked_validation_and_output_source(self):
        with tempfile.TemporaryDirectory() as tmp:
            output_root = os.path.join(tmp, "output")
            touch(tmp, "album/a.png")
            touch(tmp, "album/b.png")
            touch(output_root, "posted/c.png")
            fake = FakeFolderPaths(tmp, output_root)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                self.assertTrue(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", pictures='["album/b.png"]'
                    )
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("", folder_path="album", pictures="[]"),
                    "No pictures are picked",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", pictures='["album/missing.png"]'
                    ),
                    "None of the picked pictures are in the folder",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("", folder_path="album", pictures="bad"),
                    "picked pictures list is invalid",
                )
                self.assertTrue(
                    node.VALIDATE_INPUTS(
                        "", folder_path="posted", source="output"
                    )
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("", folder_path="posted", source="bogus"),
                    "Invalid source: bogus",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "", folder_path="album", sort="newest first"
                    ),
                    True,
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS("", folder_path="album", sort="bogus"),
                    "Invalid sort: bogus",
                )
                self.assertEqual(
                    node.VALIDATE_INPUTS(
                        "",
                        folder_path="album",
                        mode="increment",
                        at_the_end="stop",
                        unique_id=f"stop-{uuid.uuid4().hex}",
                    ),
                    True,
                )

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_increment_counter_reset_and_fingerprints(self):
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("a.png", "b.png", "c.png"):
                Image.new("RGB", (4, 3), (10, 20, 30)).save(os.path.join(tmp, name))
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                key = f"increment-{uuid.uuid4().hex}"
                listing = "a.png\nb.png\nc.png"

                before = node.IS_CHANGED(listing, mode="increment", unique_id=key)
                self.assertEqual(
                    node.load_images(listing, mode="increment", unique_id=key)[1],
                    "a.png",
                )
                after = node.IS_CHANGED(listing, mode="increment", unique_id=key)
                self.assertNotEqual(before, after)
                self.assertEqual(
                    node.load_images(listing, mode="increment", unique_id=key)[1],
                    "b.png",
                )

                reset_key = f"increment-{uuid.uuid4().hex}"
                self.assertEqual(
                    node.load_images(
                        listing, mode="increment", unique_id=reset_key
                    )[1],
                    "a.png",
                )
                self.assertEqual(
                    node.load_images(
                        listing, mode="increment", unique_id=reset_key
                    )[1],
                    "b.png",
                )
                self.assertEqual(
                    node.load_images(
                        listing,
                        mode="increment",
                        reset_increment=True,
                        unique_id=reset_key,
                    )[1],
                    "a.png",
                )
                self.assertEqual(
                    node.load_images(
                        listing, mode="increment", unique_id=reset_key
                    )[1],
                    "b.png",
                )

                start_key = f"increment-{uuid.uuid4().hex}"
                self.assertEqual(
                    node.load_images(
                        listing,
                        mode="increment",
                        index=1,
                        unique_id=start_key,
                    )[1],
                    "b.png",
                )
                self.assertEqual(
                    node.load_images(
                        listing,
                        mode="increment",
                        index=1,
                        unique_id=start_key,
                    )[1],
                    "c.png",
                )

                stop_key = f"increment-{uuid.uuid4().hex}"
                self.assertEqual(
                    node.load_images(
                        "a.png\nb.png",
                        mode="increment",
                        at_the_end="stop",
                        unique_id=stop_key,
                    )[1],
                    "a.png",
                )
                self.assertEqual(
                    node.load_images(
                        "a.png\nb.png",
                        mode="increment",
                        at_the_end="stop",
                        unique_id=stop_key,
                    )[1],
                    "b.png",
                )
                end_message = node.VALIDATE_INPUTS(
                    "a.png\nb.png",
                    mode="increment",
                    at_the_end="stop",
                    unique_id=stop_key,
                )
                self.assertIn("Reached the end", end_message)
                with self.assertRaises(ValueError):
                    node.load_images(
                        "a.png\nb.png",
                        mode="increment",
                        at_the_end="stop",
                        unique_id=stop_key,
                    )
                self.assertEqual(
                    node.load_images(
                        "a.png\nb.png",
                        mode="increment",
                        at_the_end="stop",
                        reset_increment=True,
                        unique_id=stop_key,
                    )[1],
                    "a.png",
                )

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_output_source_picks_and_sort_in_load(self):
        with tempfile.TemporaryDirectory() as tmp:
            output_root = os.path.join(tmp, "output")
            os.makedirs(os.path.join(output_root, "posted", "nested"), exist_ok=True)
            Image.new("RGB", (4, 3), (1, 2, 3)).save(
                os.path.join(output_root, "posted", "b.png")
            )
            Image.new("RGB", (4, 3), (4, 5, 6)).save(
                os.path.join(output_root, "posted", "nested", "a.png")
            )
            fake = FakeFolderPaths(tmp, output_root)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                images, names, _masks, metadata, _w, _h = node.load_images(
                    folder_path="posted",
                    source="output",
                    pictures='["posted/nested/a.png"]',
                )
                self.assertEqual(tuple(images.shape), (1, 3, 4, 3))
                self.assertEqual(names, "a.png")
                info = json.loads(metadata)
                self.assertEqual(info["items"][0]["relative_path"], "nested/a.png")
                self.assertEqual(info["items"][0]["output_name"], "nested_a")
                self.assertEqual((info["index"], info["total"]), (0, 1))

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_batch_loading_streams_into_preallocated_tensors(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "album"), exist_ok=True)
            Image.new("RGB", (3, 2), (255, 0, 0)).save(
                os.path.join(tmp, "album", "a.png")
            )
            Image.new("RGB", (3, 2), (0, 255, 0)).save(
                os.path.join(tmp, "album", "b.png")
            )
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                with mock.patch(
                    "torch.cat",
                    side_effect=AssertionError("batch loader must not copy the full output"),
                ):
                    images, names, masks, _metadata, _w, _h = node.load_images(
                        folder_path="album"
                    )
            self.assertEqual(tuple(images.shape), (2, 2, 3, 3))
            self.assertEqual(names, "a.png\nb.png")
            self.assertEqual(tuple(masks.shape), (2, 2, 3))
            self.assertAlmostEqual(float(images[0, 0, 0, 0]), 1.0)
            self.assertAlmostEqual(float(images[0, 0, 0, 1]), 0.0)
            self.assertAlmostEqual(float(images[1, 0, 0, 1]), 1.0)

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_batch_loading_gif_frames_orientation_and_invalid_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            gif_dir = os.path.join(tmp, "gif")
            rotated_dir = os.path.join(tmp, "rotated")
            os.makedirs(gif_dir, exist_ok=True)
            os.makedirs(rotated_dir, exist_ok=True)
            frames = [
                Image.new("RGB", (2, 2), (255, 0, 0)),
                Image.new("RGB", (2, 2), (0, 0, 255)),
            ]
            frames[0].save(
                os.path.join(gif_dir, "anim.gif"),
                save_all=True,
                append_images=frames[1:],
            )
            with open(os.path.join(gif_dir, "broken.png"), "wb") as handle:
                handle.write(b"not an image")
            rotated = Image.new("RGB", (8, 4), (0, 0, 0))
            rotated.paste((255, 0, 0), (0, 0, 4, 4))
            rotated.paste((0, 0, 255), (4, 0, 8, 4))
            exif = Image.Exif()
            exif[0x0112] = 6
            rotated.save(
                os.path.join(rotated_dir, "rotated.jpg"),
                quality=100,
                exif=exif,
            )
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                images, names, masks, metadata, _w, _h = node.load_images(
                    folder_path="gif"
                )
                self.assertEqual(tuple(images.shape), (2, 2, 2, 3))
                self.assertEqual(names, "anim.gif")
                self.assertEqual(tuple(masks.shape), (2, 2, 2))
                self.assertEqual(json.loads(metadata)["count"], 1)
                self.assertAlmostEqual(float(images[0, 0, 0, 0]), 1.0)
                self.assertAlmostEqual(float(images[1, 0, 0, 2]), 1.0)

                rotated_images, rotated_names, _, _, _rot_w, _rot_h = node.load_images(
                    folder_path="rotated"
                )
                self.assertEqual(tuple(rotated_images.shape), (1, 8, 4, 3))
                self.assertEqual(rotated_names, "rotated.jpg")

    @unittest.skipIf(Image is None, "Pillow is required for image loading tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_batch_loading_unifies_mixed_dimensions(self):
        with tempfile.TemporaryDirectory() as tmp:
            os.makedirs(os.path.join(tmp, "album"), exist_ok=True)
            Image.new("RGB", (4, 3), (255, 0, 0)).save(
                os.path.join(tmp, "album", "a.png")
            )
            Image.new("RGB", (5, 3), (0, 255, 0)).save(
                os.path.join(tmp, "album", "b.png")
            )
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                images, names, masks, metadata, _w, _h = node.load_images(folder_path="album")

            # 批次尺寸取出现最多的尺寸（并列取面积较小者）；其余图片等比缩放后居中填充，不再报错。
            self.assertEqual(tuple(images.shape), (2, 3, 4, 3))
            self.assertEqual(tuple(masks.shape), (2, 3, 4))
            self.assertEqual(names, "a.png\nb.png")
            info = json.loads(metadata)
            self.assertEqual(info["size"], [4, 3])
            self.assertTrue(info["unified"])
            self.assertEqual(
                [item["source_size"] for item in info["items"]],
                [[4, 3], [5, 3]],
            )
            self.assertAlmostEqual(float(images[0, 0, 0, 0]), 1.0)
            self.assertAlmostEqual(float(images[1, 0, 0, 1]), 1.0)

    def test_folder_fingerprint_invalidates_on_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            first_file = touch(tmp, "album/a.png")
            touch(tmp, "album/b.png")
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_load_images.WOSAI_BatchLoadImages()
                first = node.IS_CHANGED("", folder_path="album")
                self.assertEqual(first, node.IS_CHANGED("", folder_path="album"))
                os.utime(first_file, ns=(1_000_000_000, 1_000_000_000))
                modified = node.IS_CHANGED("", folder_path="album")
                self.assertNotEqual(first, modified)
                touch(tmp, "album/c.png")
                self.assertNotEqual(
                    modified, node.IS_CHANGED("", folder_path="album")
                )


if __name__ == "__main__":
    unittest.main()
