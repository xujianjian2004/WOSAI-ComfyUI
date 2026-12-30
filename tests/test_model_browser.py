"""Pure and route-level tests for the WOSAI model browser backend."""

from __future__ import annotations

import importlib.util
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path

from wosai_core import model_browser

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:
    web = None
    TestClient = None
    TestServer = None


class ModelBrowserCoreTests(unittest.TestCase):
    def test_normalize_model_name_rejects_traversal(self):
        self.assertEqual(model_browser.normalize_model_name("sub/a.safetensors"), "sub/a.safetensors")
        for bad in ["", "../a.safetensors", "/abs/a.safetensors", "a/../b", ".hidden",
                    "a\\..\\b", 123, "a:b.safetensors", "a*b.safetensors",
                    "a?b.safetensors", "a<b.safetensors", "a|b.safetensors"]:
            self.assertIsNone(model_browser.normalize_model_name(bad), msg=str(bad))

    def test_normalize_model_name_allows_unicode_and_punctuation(self):
        for good in [
            "中文模型 (v1).safetensors",
            "styles/sub folder/动漫+写实-2.0.ckpt",
            "model [fp16].gguf",
        ]:
            self.assertEqual(model_browser.normalize_model_name(good), good)

    def test_parse_civitai_info(self):
        info = model_browser.parse_civitai_info({
            "name": "Example", "baseModel": "SDXL", "nsfw": True, "metadata": {"fp": "fp16"},
        })
        self.assertEqual(info, {
            "name": "Example", "base_model": "SDXL", "fp_format": "fp16", "is_nsfw": True,
        })
        self.assertEqual(model_browser.parse_civitai_info(None), {})

    def test_normalize_notes_bounds(self):
        notes = model_browser.normalize_notes([
            {"title": "t" * 300, "content": "c" * 3000},
            "invalid",
        ])
        self.assertEqual(len(notes), 1)
        self.assertEqual(len(notes[0]["title"]), 120)
        self.assertEqual(len(notes[0]["content"]), 2000)

    def test_safe_join_rejects_escape(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = str(Path(tmp) / "models")
            Path(base).mkdir()
            self.assertEqual(model_browser.safe_join(base, "a", "b.safetensors"), str(Path(base) / "a" / "b.safetensors"))
            self.assertIsNone(model_browser.safe_join(base, "..", "outside.txt"))

    def test_notes_round_trip_atomic(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = str(Path(tmp) / "model.wosai.notes.json")
            model_browser.write_notes(path, [{"title": "首条", "content": "内容"}])
            self.assertEqual(model_browser.read_notes(path), [{"title": "首条", "content": "内容"}])
            self.assertFalse((Path(tmp) / "model.wosai.notes.json.tmp").exists())


class ModelBrowserValidationTests(unittest.TestCase):
    def test_validate_inputs_uses_selected_folder(self):
        from nodes.model_browser import WOSAI_ModelBrowser

        fake = types.ModuleType("folder_paths")
        fake.folder_names_and_paths = {"checkpoints": ([], set()), "loras": ([], set())}
        fake.get_filename_list = lambda kind: ["one.safetensors"] if kind == "checkpoints" else ["lora-a.safetensors"]
        previous = sys.modules.get("folder_paths")
        sys.modules["folder_paths"] = fake
        try:
            self.assertIs(WOSAI_ModelBrowser.VALIDATE_INPUTS("checkpoints", "one.safetensors"), True)
            self.assertIs(WOSAI_ModelBrowser.VALIDATE_INPUTS("loras", "lora-a.safetensors"), True)
            self.assertIs(WOSAI_ModelBrowser.VALIDATE_INPUTS("loras", ""), True)
            self.assertIsInstance(WOSAI_ModelBrowser.VALIDATE_INPUTS("nope", "x.safetensors"), str)
            self.assertIsInstance(WOSAI_ModelBrowser.VALIDATE_INPUTS("loras", "one.safetensors"), str)
        finally:
            if previous is None:
                sys.modules.pop("folder_paths", None)
            else:
                sys.modules["folder_paths"] = previous


@unittest.skipIf(web is None, "aiohttp is not installed")
class ModelBrowserRouteTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.models_dir = Path(self.tmp.name) / "models"
        self.models_dir.mkdir()
        (self.models_dir / "one.safetensors").write_bytes(b"weights")
        (self.models_dir / "one.png").write_bytes(b"preview")
        (self.models_dir / "one.civitai.info").write_text(
            json.dumps({"name": "One", "baseModel": "SDXL", "metadata": {"fp": "fp16"}}),
            encoding="utf-8",
        )
        self.routes = web.RouteTableDef()
        fake_folder_paths = types.SimpleNamespace(
            folder_names_and_paths={"checkpoints": ([str(self.models_dir)], {".safetensors"})},
            get_filename_list=lambda _type: ["one.safetensors", "../bad.safetensors"],
            get_full_path=lambda folder, name: str(Path(self.models_dir) / name) if folder == "checkpoints" else None,
        )
        fake_server = types.ModuleType("server")
        fake_server.PromptServer = types.SimpleNamespace(
            instance=types.SimpleNamespace(routes=self.routes)
        )
        self._previous_modules = {key: sys.modules.get(key) for key in ("server", "folder_paths")}
        sys.modules["server"] = fake_server
        sys.modules["folder_paths"] = fake_folder_paths
        spec = importlib.util.spec_from_file_location(
            "_wosai_model_browser_http_test",
            Path(__file__).parents[1] / "wosai_core" / "model_browser.py",
        )
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        module.setup_routes()
        application = web.Application()
        application.add_routes(self.routes)
        self.client = TestClient(TestServer(application))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()
        for key, value in self._previous_modules.items():
            if value is None:
                sys.modules.pop(key, None)
            else:
                sys.modules[key] = value

    async def test_catalog_cover_and_notes_routes(self):
        resp = await self.client.get("/wosai/models?type=checkpoints")
        self.assertEqual(resp.status, 200)
        body = await resp.json()
        self.assertEqual(len(body), 1)
        self.assertEqual(body[0]["name"], "one.safetensors")
        self.assertEqual(body[0]["title"], "One")
        self.assertEqual(body[0]["base_model"], "SDXL")
        self.assertTrue(body[0]["has_preview"])

        preview = await self.client.get("/wosai/model_preview?type=checkpoints&name=one.safetensors")
        self.assertEqual(preview.status, 200)
        self.assertEqual(await preview.read(), b"preview")

        saved = await self.client.post("/wosai/model_notes", json={
            "type": "checkpoints", "name": "one.safetensors", "items": [{"title": "A", "content": "B"}],
        })
        self.assertEqual(saved.status, 200)
        loaded = await self.client.get("/wosai/model_notes?type=checkpoints&name=one.safetensors")
        self.assertEqual((await loaded.json())["items"], [{"title": "A", "content": "B"}])

    async def test_cross_site_requests_are_rejected(self):
        resp = await self.client.get("/wosai/models?type=checkpoints", headers={"Sec-Fetch-Site": "cross-site"})
        self.assertEqual(resp.status, 403)
