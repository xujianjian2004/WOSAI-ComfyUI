"""Output path, naming and writing behavior for WOSAI_BatchSaveImages / WOSAI_ClearCache."""

from __future__ import annotations

import os
import sys
import tempfile
import types
import unittest
from unittest import mock

from wosai_core import batch_save

from nodes import batch_save_images, clear_cache

try:
    from PIL import Image
except ImportError:
    Image = None

try:
    import torch as _torch  # noqa: F401

    TORCH_AVAILABLE = True
except Exception:
    TORCH_AVAILABLE = False

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:
    web = None
    TestClient = None
    TestServer = None


class FakeFolderPaths:
    def __init__(self, root: str):
        self.root = root

    def get_output_directory(self) -> str:
        return self.root


class OutputPathTests(unittest.TestCase):
    def test_normalize_subfolder_strips_output_prefix(self):
        self.assertEqual(batch_save.normalize_subfolder(" output/111 "), "111")
        self.assertEqual(batch_save.normalize_subfolder("output"), "")
        self.assertEqual(batch_save.normalize_subfolder("a\\b"), "a/b")
        self.assertEqual(batch_save.normalize_subfolder("a//b/"), "a/b")
        self.assertEqual(batch_save.normalize_subfolder(""), "")

    def test_resolve_output_directory_rejects_escapes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.realpath(tmp)
            self.assertEqual(batch_save.resolve_output_directory(root, ""), root)
            self.assertEqual(
                batch_save.resolve_output_directory(root, "album/sub"),
                os.path.join(root, "album", "sub"),
            )
            for value in (
                "../outside",
                "album/../outside",
                "/absolute",
                "C:/Windows",
                "C:relative",
                "album\x00bad",
                "a" * 1025,
                "bad:name",
            ):
                with self.subTest(value=value):
                    with self.assertRaises(ValueError):
                        batch_save.resolve_output_directory(root, value)
            with self.assertRaises(ValueError):
                batch_save.resolve_output_directory("", "album")

    def test_resolve_output_directory_rejects_symlink_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.realpath(tmp)
            outside = os.path.join(root, "outside")
            os.makedirs(outside, exist_ok=True)
            link = os.path.join(root, "link")
            try:
                os.symlink(outside, link)
            except (OSError, NotImplementedError):
                self.skipTest("symlink creation is unavailable")
            with self.assertRaises(ValueError):
                batch_save.resolve_output_directory(root, "link")


class NamingTests(unittest.TestCase):
    def test_destination_name_modes_and_formats(self):
        self.assertEqual(
            batch_save.destination_name("photo.PNG", "", "", "keep"),
            ("photo.PNG", "PNG"),
        )
        self.assertEqual(
            batch_save.destination_name("photo.jpeg", "pre_", "", "keep"),
            ("pre_photo.jpeg", "JPG"),
        )
        self.assertEqual(
            batch_save.destination_name("photo.png", "", "_sm", "JPG"),
            ("photo_sm.jpg", "JPG"),
        )
        with self.assertRaises(ValueError):
            batch_save.destination_name("photo", "", "", "keep")
        with self.assertRaises(ValueError):
            batch_save.destination_name("photo.png", "", "", "bogus")
        with self.assertRaises(ValueError):
            batch_save.destination_name("bad:name.png", "", "", "keep")
        with self.assertRaises(ValueError):
            batch_save.destination_name("photo.png", "a/b", "", "keep")

    def test_parse_source_names_is_bounded(self):
        self.assertEqual(batch_save.parse_source_names("a.png\n\n b.png "), ["a.png", "b.png"])
        self.assertEqual(batch_save.parse_source_names(None), [])
        self.assertEqual(batch_save.parse_source_names(["a.png", "b.png"]), ["a.png", "b.png"])
        self.assertEqual(len(batch_save.parse_source_names("\n".join(f"{i}.png" for i in range(600)))), 512)

    def test_encode_options_only_applies_quality_to_lossy_formats(self):
        self.assertEqual(batch_save.encode_options("PNG", 10), {"optimize": True})
        self.assertEqual(
            batch_save.encode_options("JPG", 10),
            {"quality": 10, "optimize": True, "progressive": True},
        )
        self.assertEqual(
            batch_save.encode_options("WebP", 500), {"quality": 100, "method": 4}
        )
        self.assertEqual(
            batch_save.encode_options("JPG", "bad"),
            {
                "quality": batch_save.DEFAULT_QUALITY,
                "optimize": True,
                "progressive": True,
            },
        )
        self.assertEqual(batch_save.encode_options("TIFF", 10), {"compression": "tiff_lzw"})
        self.assertEqual(batch_save.encode_options("GIF", 10), {"optimize": True})
        self.assertEqual(batch_save.encode_options("BMP", 10), {})

    def test_extended_naming_modes_and_templates(self):
        from datetime import datetime

        now = datetime(2026, 1, 2, 3, 4, 5)
        self.assertEqual(
            batch_save.destination_name(
                "photo.png", "", "", "JPG", naming_mode="seq", seq=7, seq_digits=3
            ),
            ("photo_007.jpg", "JPG"),
        )
        self.assertEqual(
            batch_save.destination_name(
                "photo.png", "", "", "keep", naming_mode="stamp", now=now
            ),
            ("photo_20260102_030405.png", "PNG"),
        )
        self.assertEqual(
            batch_save.destination_name(
                "photo.png",
                "",
                "",
                "JPG",
                naming_mode="template",
                filename_template="%原文件名%-%序号%-%宽%x%高%-%扩展名%",
                seq=7,
                seq_digits=2,
                width=640,
                height=480,
            ),
            ("photo-07-640x480-jpg.jpg", "JPG"),
        )
        # 不含占位符的模板视为前缀，并在末尾补序号。
        self.assertEqual(
            batch_save.destination_name(
                "photo.png",
                "",
                "",
                "PNG",
                naming_mode="template",
                filename_template="album_",
                seq=12,
                seq_digits=4,
            ),
            ("album_0012.png", "PNG"),
        )
        with self.assertRaises(ValueError):
            batch_save.destination_name(
                "photo.png",
                "",
                "",
                "PNG",
                naming_mode="template",
                filename_template="../escape",
            )

    def test_save_naming_helpers(self):
        from datetime import datetime

        from wosai_core import save_naming

        moment = datetime(2026, 12, 31, 9, 5, 7, 123456)
        self.assertEqual(
            save_naming.format_datetime(moment, "yyyyMMdd_HHmmss_fff"),
            "20261231_090507_123",
        )
        self.assertEqual(save_naming.format_datetime(moment, "yy-M-d h:m:s f"), "26-12-31 9:5:7 1")
        self.assertEqual(
            save_naming.format_datetime(moment, "yyyy|plain"), "2026|plain"
        )
        self.assertEqual(
            save_naming.render_pattern(
                "%原文件名%_%SEQ%_%width%x%height%_%ext%_%未知%",
                stem="cat",
                seq="0007",
                width=640,
                height=480,
                ext="png",
                dt=moment,
            ),
            "cat_0007_640x480_png_%未知%",
        )
        self.assertEqual(save_naming.sequence_text(5, 0), "5")
        self.assertEqual(save_naming.sequence_text(5, 99), "00000005")
        self.assertEqual(save_naming.sequence_text(float("inf"), 4), "0000")
        afternoon = datetime(2026, 12, 31, 15, 5, 7)
        self.assertEqual(save_naming.format_datetime(afternoon, "HH hh H h"), "15 03 15 3")
        with self.assertRaises(ValueError):
            save_naming.render_pattern("x" * 600)
        with self.assertRaises(ValueError):
            save_naming.render_template_filename(
                "x" * 600,
                stem="cat",
                seq=1,
                digits=4,
                dt=moment,
                width=64,
                height=64,
                ext="png",
            )

    def test_metadata_embedding_edge_cases(self):
        import io
        import xml.etree.ElementTree as ET

        from wosai_core import save_meta

        self.assertEqual(
            save_meta.embed_metadata(b"not-a-png", "png", {"prompt": "{}"}),
            (b"not-a-png", False),
        )
        fields = save_meta._xmp_field_names({"1bad key": "a", "1bad_key": "b", "ok": "c"})
        self.assertEqual([name for name, _ in fields], ["_1bad_key", "_1bad_key_2", "ok"])
        packet = save_meta._xmp_packet({"1bad key": "<&>"})
        ET.fromstring(packet.decode("utf-8"))
        if Image is not None:
            buffer = io.BytesIO()
            Image.new("RGB", (32, 32)).save(buffer, "TIFF", compression="tiff_lzw")
            embedded, written = save_meta.embed_metadata(
                buffer.getvalue(), "tiff", {"prompt": "{}"}
            )
            self.assertTrue(written)
            with Image.open(io.BytesIO(embedded)) as tiff:
                tiff.load()
                self.assertEqual(tiff.info.get("compression"), "tiff_lzw")
                self.assertIn("prompt=", str(tiff.tag_v2.get(270, "")))

    def test_resolve_save_directory_policies(self):
        from datetime import datetime

        with tempfile.TemporaryDirectory() as tmp:
            root = os.path.realpath(tmp)
            os.makedirs(os.path.join(root, "album"))
            folder, subfolder = batch_save.resolve_save_directory(root, "album", "fixed")
            self.assertEqual(folder, os.path.join(root, "album"))
            self.assertEqual(subfolder, "album")

            folder, subfolder = batch_save.resolve_save_directory(root, "album", "new_seq")
            self.assertEqual(subfolder, "album_1")
            self.assertEqual(folder, os.path.join(root, "album_1"))
            os.makedirs(folder)
            folder, subfolder = batch_save.resolve_save_directory(root, "album", "new_seq")
            self.assertEqual(subfolder, "album_2")

            folder, subfolder = batch_save.resolve_save_directory(root, "album", "new_seq")
            os.makedirs(folder)
            folder, subfolder = batch_save.resolve_save_directory(root, "", "new_seq")
            self.assertEqual(subfolder, "batch")

            moment = datetime(2026, 1, 2, 3, 4, 5)
            folder, subfolder = batch_save.resolve_save_directory(
                root, "album", "timestamp", moment
            )
            self.assertEqual(subfolder, "album_20260102_030405")
            os.makedirs(folder)
            folder, subfolder = batch_save.resolve_save_directory(
                root, "album", "timestamp", moment
            )
            self.assertEqual(subfolder, "album_20260102_030405_1")

            with self.assertRaises(ValueError):
                batch_save.resolve_save_directory(root, "../outside", "new_seq")
            with self.assertRaises(ValueError):
                batch_save.resolve_save_directory(root, "album", "bogus")


class BatchSaveNodeTests(unittest.TestCase):
    def test_validation_returns_readable_errors(self):
        node = batch_save_images.WOSAI_BatchSaveImages
        self.assertTrue(node.VALIDATE_INPUTS())
        self.assertIn("naming_mode", node.VALIDATE_INPUTS(naming_mode="bogus"))
        self.assertIn("save_format", node.VALIDATE_INPUTS(save_format="bogus"))
        self.assertIn("quality", node.VALIDATE_INPUTS(quality=0))
        self.assertIn("quality", node.VALIDATE_INPUTS(quality="nope"))
        self.assertIn("quality", node.VALIDATE_INPUTS(quality=float("inf")))
        self.assertIn("seq_start", node.VALIDATE_INPUTS(seq_start=float("inf")))
        self.assertIn("seq_digits", node.VALIDATE_INPUTS(seq_digits=float("inf")))
        self.assertIn("folder_policy", node.VALIDATE_INPUTS(folder_policy="bogus"))
        self.assertIn("conflict_policy", node.VALIDATE_INPUTS(conflict_policy="bogus"))
        self.assertIn("seq_start", node.VALIDATE_INPUTS(seq_start=-1))
        self.assertIn("seq_start", node.VALIDATE_INPUTS(seq_start="nope"))
        self.assertIn("seq_digits", node.VALIDATE_INPUTS(seq_digits=0))
        self.assertIn("seq_digits", node.VALIDATE_INPUTS(seq_digits=9))
        self.assertIn("filename_template", node.VALIDATE_INPUTS(filename_template="x" * 600))
        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                self.assertTrue(node.VALIDATE_INPUTS(output_subfolder="album"))
                self.assertIn(
                    "output",
                    node.VALIDATE_INPUTS(output_subfolder="../outside"),
                )

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_saves_frames_with_names_formats_and_no_overwrite(self):
        import torch

        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                images = torch.zeros(2, 4, 4, 3)
                payload = node.save_images(
                    images,
                    output_subfolder="album",
                    naming_mode="keep",
                    filenames="a.png\nb.jpg",
                )
                self.assertEqual(
                    [item["filename"] for item in payload["ui"]["images"]],
                    ["a.png", "b.jpg"],
                )
                self.assertTrue(all(item["subfolder"] == "album" for item in payload["ui"]["images"]))
                self.assertTrue(all(item["type"] == "output" for item in payload["ui"]["images"]))
                self.assertTrue(os.path.isfile(os.path.join(tmp, "album", "a.png")))

                # 同名不覆盖：再次保存会追加序号。
                again = node.save_images(
                    images[:1],
                    output_subfolder="album",
                    naming_mode="keep",
                    filenames="a.png",
                )
                self.assertEqual(again["ui"]["images"][0]["filename"], "a_001.png")

                # 数量不一致时回落到自动编号，并按命名方式加前后缀。
                auto = node.save_images(
                    images,
                    output_subfolder="album",
                    naming_mode="prefix",
                    filename_prefix="pre_",
                    save_format="JPG",
                    filenames="only-one.png",
                )
                self.assertEqual(
                    [item["filename"] for item in auto["ui"]["images"]],
                    ["pre_image_00001.jpg", "pre_image_00002.jpg"],
                )

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_rejects_invalid_tensors_and_unknown_source_format(self):
        import torch

        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                with self.assertRaises(ValueError):
                    node.save_images(torch.zeros(4, 4, 3))
                with self.assertRaises(ValueError):
                    node.save_images(torch.zeros(1, 4, 4, 2))
                with self.assertRaises(ValueError):
                    node.save_images(torch.zeros(1, 4, 4, 3), filenames="noext")

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_rgba_is_preserved_for_png_and_composited_for_jpg(self):
        import torch

        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                rgba = torch.zeros(1, 2, 2, 4)
                rgba[..., 0] = 1.0
                rgba[..., 3] = 0.0
                node.save_images(rgba, save_format="PNG", filenames="alpha.png")
                with Image.open(os.path.join(tmp, "alpha.png")) as saved:
                    self.assertEqual(saved.mode, "RGBA")
                    self.assertEqual(saved.getpixel((0, 0))[3], 0)
                node.save_images(rgba, save_format="JPG", filenames="alpha.jpg")
                with Image.open(os.path.join(tmp, "alpha.jpg")) as saved:
                    self.assertEqual(saved.mode, "RGB")
                    self.assertEqual(saved.getpixel((0, 0)), (255, 255, 255))
                # GIF 透明分支仍保留透明像素。
                node.save_images(rgba, save_format="GIF", filenames="alpha.gif")
                with Image.open(os.path.join(tmp, "alpha.gif")) as saved:
                    self.assertEqual(saved.info.get("transparency"), 255)

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_folder_and_conflict_policies_with_summary(self):
        import torch

        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                images = torch.zeros(3, 4, 4, 3)
                payload = node.save_images(
                    images,
                    output_subfolder="album",
                    folder_policy="new_seq",
                    filenames="a.png\nb.png\nc.png",
                )
                summary = payload["ui"]["wosai_batch_save"][0]
                self.assertEqual(summary["subfolder"], "album")
                self.assertEqual(summary["count"], 3)
                self.assertEqual(
                    payload["result"],
                    (os.path.realpath(os.path.join(tmp, "album")), 3),
                )
                self.assertGreater(summary["total_bytes"], 0)
                self.assertEqual(summary["naming_sample"], ["a.png", "b.png", "c.png"])
                self.assertTrue(all(item["subfolder"] == "album" for item in payload["ui"]["images"]))

                again = node.save_images(
                    images[:1],
                    output_subfolder="album",
                    folder_policy="new_seq",
                    filenames="a.png",
                )
                self.assertEqual(again["ui"]["wosai_batch_save"][0]["subfolder"], "album_1")

                # 覆盖策略：同名文件被替换；同一批内同名仍自动加序号避免互相覆盖。
                overwrite = node.save_images(
                    images[:2],
                    output_subfolder="fixed",
                    conflict_policy="overwrite",
                    filenames="same.png\nsame.png",
                )
                self.assertEqual(
                    [item["filename"] for item in overwrite["ui"]["images"]],
                    ["same.png", "same_001.png"],
                )
                node.save_images(
                    images[:1],
                    output_subfolder="fixed",
                    conflict_policy="overwrite",
                    filenames="same.png",
                )
                self.assertFalse(os.path.exists(os.path.join(tmp, "fixed", "same_002.png")))
                self.assertTrue(os.path.isfile(os.path.join(tmp, "fixed", "same.png")))

                # 预览图最多 24 张，摘要仍记录总数。
                many = node.save_images(
                    torch.zeros(30, 2, 2, 3),
                    output_subfolder="many",
                )
                self.assertEqual(len(many["ui"]["images"]), 24)
                self.assertEqual(many["ui"]["wosai_batch_save"][0]["count"], 30)

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_workflow_metadata_embedding(self):
        import torch

        prompt = {"1": {"class_type": "Test", "inputs": {"文本": "你好"}}}
        extra = {"workflow": {"nodes": [{"id": 1}], "extra": {"名": "值"}}}
        with tempfile.TemporaryDirectory() as tmp:
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                images = torch.zeros(6, 4, 4, 3)
                payload = node.save_images(
                    images,
                    output_subfolder="meta",
                    filename_prefix="",
                    filenames="a.png\nb.jpg\nc.webp\nd.gif\ne.tif\nf.bmp",
                    prompt=prompt,
                    extra_pnginfo=extra,
                )
                summary = payload["ui"]["wosai_batch_save"][0]
                self.assertEqual(summary["meta_written"], 5)
                self.assertEqual(summary["meta_skipped"], 1)

                with Image.open(os.path.join(tmp, "meta", "a.png")) as png:
                    png.load()
                    self.assertIn("prompt", png.text)
                    self.assertIn("workflow", png.text)
                    self.assertIn("\\u4f60\\u597d", png.text["prompt"])
                with open(os.path.join(tmp, "meta", "b.jpg"), "rb") as stream:
                    jpg_bytes = stream.read()
                self.assertTrue(jpg_bytes.startswith(b"\xff\xd8"))
                self.assertIn(b"prompt=", jpg_bytes)
                with Image.open(os.path.join(tmp, "meta", "b.jpg")) as jpg:
                    jpg.load()
                with open(os.path.join(tmp, "meta", "c.webp"), "rb") as stream:
                    webp_bytes = stream.read()
                self.assertIn(b"XMP ", webp_bytes)
                with Image.open(os.path.join(tmp, "meta", "c.webp")) as webp:
                    webp.load()
                with open(os.path.join(tmp, "meta", "d.gif"), "rb") as stream:
                    gif_bytes = stream.read()
                self.assertIn(b"\x21\xfe", gif_bytes)
                with Image.open(os.path.join(tmp, "meta", "d.gif")) as gif:
                    gif.load()
                with Image.open(os.path.join(tmp, "meta", "e.tif")) as tiff:
                    tiff.load()
                    self.assertIn("prompt=", str(tiff.tag_v2.get(270, "")))
                with Image.open(os.path.join(tmp, "meta", "f.bmp")) as bmp:
                    bmp.load()

                # 关闭嵌入后不写入任何元数据。
                node.save_images(
                    images[:1],
                    output_subfolder="plain",
                    filenames="plain.png",
                    embed_workflow=False,
                    prompt=prompt,
                    extra_pnginfo=extra,
                )
                with Image.open(os.path.join(tmp, "plain", "plain.png")) as png:
                    self.assertNotIn("prompt", png.text)

    @unittest.skipIf(Image is None, "Pillow is required for image writing tests")
    @unittest.skipIf(not TORCH_AVAILABLE, "torch runtime is required for image tensor tests")
    def test_overwrite_refuses_symlinked_target(self):
        import torch

        with tempfile.TemporaryDirectory() as tmp:
            folder = os.path.join(tmp, "album")
            os.makedirs(folder, exist_ok=True)
            outside = os.path.join(tmp, "outside.png")
            with open(outside, "wb") as stream:
                stream.write(b"keep")
            link = os.path.join(folder, "target.png")
            try:
                os.symlink(outside, link)
            except (OSError, NotImplementedError):
                self.skipTest("symlink creation is unavailable")
            fake = FakeFolderPaths(tmp)
            with mock.patch.dict(sys.modules, {"folder_paths": fake}):
                node = batch_save_images.WOSAI_BatchSaveImages()
                with self.assertRaises(ValueError):
                    node.save_images(
                        torch.zeros(1, 2, 2, 3),
                        output_subfolder="album",
                        conflict_policy="overwrite",
                        save_format="PNG",
                        filenames="target.png",
                    )
            with open(outside, "rb") as stream:
                self.assertEqual(stream.read(), b"keep")


class ClearCacheNodeTests(unittest.TestCase):
    def test_passthrough_and_flags(self):
        calls: list[tuple[str, bool]] = []
        queue = types.SimpleNamespace(
            set_flag=lambda name, value: calls.append((name, value))
        )
        server = types.ModuleType("server")
        server.PromptServer = types.SimpleNamespace(
            instance=types.SimpleNamespace(prompt_queue=queue)
        )
        node = clear_cache.WOSAI_ClearCache()
        with mock.patch.dict(sys.modules, {"server": server}):
            self.assertEqual(node.clear_cache("payload"), ("payload",))
            self.assertEqual(
                calls,
                [("unload_models", True), ("free_memory", True)],
            )
            calls.clear()
            self.assertEqual(node.clear_cache("payload", False, True), ("payload",))
            self.assertEqual(calls, [("unload_models", True)])
            calls.clear()
            self.assertEqual(node.clear_cache("payload", True, False), ("payload",))
            self.assertEqual(calls, [("free_memory", True)])
            calls.clear()
            self.assertEqual(node.clear_cache("payload", False, False), ("payload",))
            self.assertEqual(calls, [])

    def test_passthrough_without_prompt_queue(self):
        node = clear_cache.WOSAI_ClearCache()
        with mock.patch.dict(sys.modules, {"server": None}):
            self.assertEqual(node.clear_cache({"a": 1}), ({"a": 1},))


@unittest.skipIf(web is None, "aiohttp is not installed in this environment")
class OpenOutputRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_dir.cleanup)
        self.output_dir = os.path.join(self.tmp_dir.name, "output")
        os.makedirs(os.path.join(self.output_dir, "album"), exist_ok=True)

        routes = web.RouteTableDef()
        server = types.ModuleType("server")
        server.PromptServer = types.SimpleNamespace(instance=types.SimpleNamespace(routes=routes))
        previous = sys.modules.get("server")
        sys.modules["server"] = server
        try:
            batch_save.setup_routes()
        finally:
            if previous is None:
                sys.modules.pop("server", None)
            else:
                sys.modules["server"] = previous

        app = web.Application()
        app.add_routes(routes)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_open_output_guards_and_success(self):
        fake = FakeFolderPaths(self.output_dir)
        with mock.patch.dict(sys.modules, {"folder_paths": fake}):
            response = await self.client.post(
                "/wosai/batch_save/open_output",
                json={"subfolder": "album"},
                headers={
                    "Origin": "https://example.invalid",
                    "Sec-Fetch-Site": "cross-site",
                },
            )
            self.assertEqual(response.status, 403)

            response = await self.client.post(
                "/wosai/batch_save/open_output",
                data=b"{",
                headers={"Content-Type": "application/json"},
            )
            self.assertEqual(response.status, 400)

            response = await self.client.post(
                "/wosai/batch_save/open_output",
                json={"subfolder": "../outside"},
            )
            self.assertEqual(response.status, 400)

            response = await self.client.post(
                "/wosai/batch_save/open_output",
                json={"subfolder": "missing"},
            )
            self.assertEqual(response.status, 404)

            with mock.patch.object(batch_save, "open_directory") as opener:
                response = await self.client.post(
                    "/wosai/batch_save/open_output",
                    json={"subfolder": "album"},
                )
            self.assertEqual(response.status, 200)
            self.assertTrue((await response.json())["opened"])
            opener.assert_called_once_with(
                os.path.realpath(os.path.join(self.output_dir, "album"))
            )


if __name__ == "__main__":
    unittest.main()
