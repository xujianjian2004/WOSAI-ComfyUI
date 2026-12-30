"""Contract tests for WOSAI video upload and metadata nodes."""

from __future__ import annotations

import io
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest import mock

from nodes.video_upload import WOSAI_VideoInfo, WOSAI_VideoUpload
from wosai_core import video_upload as video_upload_module
from wosai_core.video_upload import (
    list_input_videos,
    probe_video,
    reserve_video_path,
    safe_video_path,
    sanitize_video_name,
    unique_video_path,
)

try:
    from aiohttp import FormData, web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:
    FormData = None
    web = None
    TestClient = None
    TestServer = None


class VideoHelpersTests(unittest.TestCase):
    def test_sanitize_name_rejects_traversal_and_bad_extensions(self):
        self.assertEqual(sanitize_video_name("my clip.MP4"), "my clip.mp4")
        self.assertEqual(sanitize_video_name("你好.mp4"), "__.mp4")
        self.assertIsNone(sanitize_video_name("../evil.mp4"))
        self.assertIsNone(sanitize_video_name("dir/evil.mp4"))
        self.assertIsNone(sanitize_video_name(".hidden.mp4"))
        self.assertIsNone(sanitize_video_name("image.png"))
        self.assertIsNone(sanitize_video_name(None))

    def test_safe_video_path_blocks_traversal(self):
        with tempfile.TemporaryDirectory() as tmp:
            self.assertEqual(safe_video_path(tmp, "a/b.mp4"), os.path.join(tmp, "a", "b.mp4"))
            self.assertIsNone(safe_video_path(tmp, "../outside.mp4"))
            self.assertIsNone(safe_video_path(tmp, "/abs.mp4"))
            self.assertIsNone(safe_video_path(tmp, "a/image.png"))

    def test_unique_path_and_listing(self):
        with tempfile.TemporaryDirectory() as tmp:
            first = unique_video_path(tmp, "clip.mp4")
            Path(first).write_bytes(b"a")
            second = unique_video_path(tmp, "clip.mp4")
            self.assertEqual(os.path.basename(second), "clip (1).mp4")
            (Path(tmp) / "sub").mkdir()
            (Path(tmp) / "sub" / "nested.mov").write_bytes(b"b")
            (Path(tmp) / "notes.txt").write_bytes(b"c")
            found = list_input_videos(tmp)
            self.assertEqual(found, ["clip.mp4", "sub/nested.mov"])

    def test_probe_video_returns_zero_shape_for_invalid_file(self):
        self.assertEqual(probe_video("")["frame_count"], 0)
        self.assertEqual(probe_video("/nonexistent/video.mp4")["fps"], 0.0)

    def test_reserve_path_claims_unique_names_atomically(self):
        with tempfile.TemporaryDirectory() as tmp:
            first = reserve_video_path(tmp, "clip.mp4")
            second = reserve_video_path(tmp, "clip.mp4")
            self.assertEqual(os.path.basename(first), "clip.mp4")
            self.assertEqual(os.path.basename(second), "clip (1).mp4")
            self.assertTrue(os.path.isfile(first) and os.path.isfile(second))
            self.assertNotEqual(first, second)


class VideoNodeTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self._previous = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = types.SimpleNamespace(
            get_input_directory=lambda: self.tmp.name
        )

    def tearDown(self):
        if self._previous is None:
            sys.modules.pop("folder_paths", None)
        else:
            sys.modules["folder_paths"] = self._previous

    def test_upload_node_validates_and_passes_path(self):
        path = Path(self.tmp.name) / "wosai_videos" / "clip.mp4"
        path.parent.mkdir()
        path.write_bytes(b"video-bytes")
        node = WOSAI_VideoUpload()
        self.assertIs(WOSAI_VideoUpload.VALIDATE_INPUTS("wosai_videos/clip.mp4"), True)
        self.assertIsInstance(WOSAI_VideoUpload.VALIDATE_INPUTS("../bad.mp4"), str)
        self.assertEqual(
            node.load_video("wosai_videos/clip.mp4"),
            ("wosai_videos/clip.mp4", "clip.mp4", str(path)),
        )
        self.assertTrue(WOSAI_VideoUpload.IS_CHANGED("wosai_videos/clip.mp4"))
        first_key = WOSAI_VideoUpload.IS_CHANGED("wosai_videos/clip.mp4")
        self.assertEqual(WOSAI_VideoInfo.IS_CHANGED("wosai_videos/clip.mp4"), first_key)
        mtime = path.stat().st_mtime_ns
        os.utime(path, ns=(mtime, mtime + 1_000_000_000))
        self.assertNotEqual(first_key, WOSAI_VideoUpload.IS_CHANGED("wosai_videos/clip.mp4"))
        self.assertEqual(WOSAI_VideoUpload.IS_CHANGED("missing.mp4"), "")
        with self.assertRaises(ValueError):
            node.load_video("missing.mp4")

    def test_info_node_returns_tuple_and_tolerates_missing_file(self):
        node = WOSAI_VideoInfo()
        self.assertEqual(node.probe(""), (0.0, 0, 0.0, 0, 0))
        self.assertTrue(WOSAI_VideoInfo.VALIDATE_INPUTS(""))
        self.assertEqual(len(node.RETURN_TYPES), 5)


@unittest.skipIf(web is None, "aiohttp is not installed")
class VideoUploadRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.routes = web.RouteTableDef()
        self._previous = {key: sys.modules.get(key) for key in ("server", "folder_paths")}
        sys.modules["server"] = types.SimpleNamespace(
            PromptServer=types.SimpleNamespace(instance=types.SimpleNamespace(routes=self.routes))
        )
        sys.modules["folder_paths"] = types.SimpleNamespace(
            get_input_directory=lambda: self.tmp.name
        )
        from wosai_core.video_upload import setup_routes
        setup_routes()
        application = web.Application()
        application.add_routes(self.routes)
        self.client = TestClient(TestServer(application))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        for key, value in self._previous.items():
            if value is None:
                sys.modules.pop(key, None)
            else:
                sys.modules[key] = value

    @staticmethod
    def _form(filename: str, payload: bytes) -> FormData:
        form = FormData()
        form.add_field("video", io.BytesIO(payload), filename=filename, content_type="video/mp4")
        return form

    async def test_upload_stores_sanitized_unique_file(self):
        resp = await self.client.post("/wosai/video_upload", data=self._form("my_clip.MP4", b"abc"))
        self.assertEqual(resp.status, 200)
        body = await resp.json()
        self.assertEqual(body["path"], "wosai_videos/my_clip.mp4")
        self.assertTrue((Path(self.tmp.name) / body["path"]).is_file())

        second = await self.client.post("/wosai/video_upload", data=self._form("my_clip.mp4", b"def"))
        self.assertEqual(second.status, 200)
        second_body = await second.json()
        self.assertIn(" (1).mp4", second_body["path"])

    async def test_rejects_cross_origin_and_bad_extension(self):
        cross = await self.client.post(
            "/wosai/video_upload",
            data=self._form("ok.mp4", b"abc"),
            headers={"Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(cross.status, 403)

        bad = await self.client.post("/wosai/video_upload", data=self._form("bad.png", b"abc"))
        self.assertEqual(bad.status, 400)

    async def test_rejects_oversized_video_and_cleans_partial_file(self):
        with mock.patch.object(video_upload_module, "MAX_VIDEO_BYTES", 8):
            resp = await self.client.post(
                "/wosai/video_upload", data=self._form("big.mp4", b"0123456789"),
            )
        self.assertEqual(resp.status, 413)
        upload_dir = Path(self.tmp.name) / "wosai_videos"
        leftovers = list(upload_dir.glob("*")) if upload_dir.exists() else []
        self.assertEqual(leftovers, [])

    async def test_rejects_empty_missing_and_non_multipart_payloads(self):
        empty = await self.client.post("/wosai/video_upload", data=self._form("empty.mp4", b""))
        self.assertEqual(empty.status, 400)
        self.assertEqual((await empty.json())["error"], "Empty video file")

        boundary = "----wosaiTestBoundary"
        text_only = (
            f"--{boundary}\r\n"
            'Content-Disposition: form-data; name="video"\r\n'
            "\r\n"
            "plain-text\r\n"
            f"--{boundary}--\r\n"
        ).encode()
        missing = await self.client.post(
            "/wosai/video_upload", data=text_only,
            headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
        )
        self.assertEqual(missing.status, 400)
        self.assertEqual((await missing.json())["error"], "Missing video field")

        other = FormData()
        other.add_field("other", io.BytesIO(b"abc"), filename="clip.mp4")
        wrong_field = await self.client.post("/wosai/video_upload", data=other)
        self.assertEqual(wrong_field.status, 400)

        raw = await self.client.post(
            "/wosai/video_upload", data=b"not-multipart",
            headers={"Content-Type": "application/octet-stream"},
        )
        self.assertEqual(raw.status, 400)


if __name__ == "__main__":
    unittest.main()
