"""Request-level integration tests for WOSAI's local aiohttp endpoints."""

from __future__ import annotations

import importlib.util
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ImportError:  # aiohttp 由 ComfyUI 运行环境提供，打包环境里未必装
    web = None
    TestClient = None
    TestServer = None

from wosai_core import batch_images, device_info


def _register_routes() -> tuple[web.RouteTableDef, object, object]:
    """Load route modules against a real aiohttp route table."""

    routes = web.RouteTableDef()
    server = types.ModuleType("server")
    server.PromptServer = types.SimpleNamespace(
        instance=types.SimpleNamespace(routes=routes)
    )
    previous = sys.modules.get("server")
    sys.modules["server"] = server
    try:
        path = Path(__file__).parents[1] / "wosai_core" / "color_presets.py"
        spec = importlib.util.spec_from_file_location(
            "_color_presets_http_test_target",
            path,
        )
        assert spec and spec.loader
        color_presets = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(color_presets)
        library_path = Path(__file__).parents[1] / "wosai_core" / "preset_library.py"
        library_spec = importlib.util.spec_from_file_location(
            "_preset_library_http_test_target",
            library_path,
        )
        assert library_spec and library_spec.loader
        preset_library = importlib.util.module_from_spec(library_spec)
        library_spec.loader.exec_module(preset_library)
        device_info.setup_routes()
        batch_images.setup_routes()
    finally:
        if previous is None:
            sys.modules.pop("server", None)
        else:
            sys.modules["server"] = previous
    return routes, color_presets, preset_library


# 缺 aiohttp 时不能走 _register_routes()：该函数会实例化 web.RouteTableDef()。
# 缺依赖就整组跳过而非报错，否则 unittest 会把模块导入失败记成 ERROR 掩盖真回归。
_ROUTES, _COLOR_PRESETS, _PRESET_LIBRARY = (
    (None, None, None) if web is None else _register_routes()
)


@unittest.skipIf(web is None, "aiohttp is not installed in this environment")
class HttpRouteIntegrationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.tmp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp_dir.cleanup)
        _COLOR_PRESETS._PRESETS_DIR = Path(self.tmp_dir.name) / "presets"
        _COLOR_PRESETS._PRESETS_FILE = (
            _COLOR_PRESETS._PRESETS_DIR / "color_presets.json"
        )
        _PRESET_LIBRARY._PRESETS_DIR = Path(self.tmp_dir.name) / "presets"
        _PRESET_LIBRARY._PRESETS_FILE = _PRESET_LIBRARY._PRESETS_DIR / "preset_library.json"
        _PRESET_LIBRARY._BACKUP_FILE = _PRESET_LIBRARY._PRESETS_DIR / "preset_library.backup.json"
        _PRESET_LIBRARY._CATALOG_FILE = _PRESET_LIBRARY._PRESETS_DIR / "preset_prompt_catalog.json"
        _PRESET_LIBRARY._PRESETS_DIR.mkdir(parents=True)
        _PRESET_LIBRARY._CATALOG_FILE.write_text(json.dumps({"presets": [{
            "category": "Repair", "label": "Remove", "prompt_cn": "中文", "prompt_en": "English",
        }]}), encoding="utf-8")

        app = web.Application(client_max_size=max(_COLOR_PRESETS._MAX_BODY, _PRESET_LIBRARY._MAX_BODY) * 2)
        app.add_routes(_ROUTES)
        self.client = TestClient(TestServer(app))
        await self.client.start_server()

    async def asyncTearDown(self):
        await self.client.close()

    async def test_color_presets_round_trip_sanitizes_values(self):
        response = await self.client.post(
            "/wosai/color_presets",
            json={
                "version": 99,
                "recent": [{"hex": "#abcdef"}, {"hex": "invalid"}],
                "customSolid": [
                    {"type": "solid", "title": "  Accent  ", "bg": "#123456"},
                    {"type": "solid", "title": "bad", "bg": "nope"},
                ],
                "customGrad2": [
                    {"type": "grad2", "dir": "→", "stops": [
                        {"hex": "#111111", "p": -5},
                        {"hex": "#222222", "p": 9},
                    ]},
                ],
                "customGrad3": [
                    {"type": "grad3", "dir": "bogus", "stops": [
                        {"hex": "#111111", "p": 0},
                        {"hex": "#222222", "p": 0.5},
                        {"hex": "#333333", "p": 1},
                    ]},
                    {"type": "grad3", "dir": "↓", "stops": [{"hex": "#111111", "p": 0}]},
                ],
            },
        )
        self.assertEqual(response.status, 200)
        self.assertEqual(await response.json(), {"ok": True})

        response = await self.client.get("/wosai/color_presets")
        self.assertEqual(response.status, 200)
        self.assertEqual(
            await response.json(),
            {
                "version": 2,
                "recent": [{"hex": "#abcdef"}],
                "customSolid": [
                    {"type": "solid", "title": "Accent", "bg": "#123456"},
                ],
                "customGrad2": [{"type": "grad2", "dir": "→", "stops": [
                    {"hex": "#111111", "p": 0.0},
                    {"hex": "#222222", "p": 1.0},
                ]}],
                "customGrad3": [{"type": "grad3", "dir": "↓", "stops": [
                    {"hex": "#111111", "p": 0.0},
                    {"hex": "#222222", "p": 0.5},
                    {"hex": "#333333", "p": 1.0},
                ]}],
            },
        )

    async def test_color_presets_rejects_cross_origin_request(self):
        response = await self.client.post(
            "/wosai/color_presets",
            json={"recent": [], "custom": []},
            headers={
                "Origin": "https://example.invalid",
                "Sec-Fetch-Site": "cross-site",
            },
        )
        self.assertEqual(response.status, 403)

    async def test_color_presets_rejects_invalid_json_and_payload_shape(self):
        invalid_json = await self.client.post(
            "/wosai/color_presets",
            data=b"{",
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(invalid_json.status, 400)

        invalid_shape = await self.client.post(
            "/wosai/color_presets",
            data=json.dumps([]).encode("utf-8"),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(invalid_shape.status, 400)

    async def test_color_presets_rejects_oversized_body(self):
        response = await self.client.post(
            "/wosai/color_presets",
            data=b"x" * (_COLOR_PRESETS._MAX_BODY + 1),
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(response.status, 413)

    async def test_preset_library_initializes_from_catalog_and_persists(self):
        response = await self.client.get("/wosai/preset_library")
        self.assertEqual(response.status, 200)
        library = await response.json()
        self.assertEqual(library["categories"][0]["label"], "Repair")
        self.assertEqual(library["categories"][0]["presets"][0]["prompt_en"], "English")
        self.assertTrue(_PRESET_LIBRARY._PRESETS_FILE.exists())

        response = await self.client.post("/wosai/preset_library", json={
            "categories": [{"id": "cat", "label": "Custom", "presets": [{
                "id": "one", "label": "One", "prompt_cn": "A", "prompt_en": "B",
            }]}],
        })
        self.assertEqual(response.status, 200)
        self.assertEqual(await response.json(), {"ok": True, "categories": 1})
        response = await self.client.get("/wosai/preset_library")
        self.assertEqual((await response.json())["categories"][0]["id"], "cat")

    async def test_preset_library_rejects_cross_origin_request(self):
        response = await self.client.post(
            "/wosai/preset_library",
            json={"categories": []},
            headers={"Origin": "https://example.invalid", "Sec-Fetch-Site": "cross-site"},
        )
        self.assertEqual(response.status, 403)

    async def test_batch_images_routes_list_folders_and_guards(self):
        input_dir = Path(self.tmp_dir.name) / "input"
        output_dir = Path(self.tmp_dir.name) / "output"
        (input_dir / "album" / "sub").mkdir(parents=True)
        output_dir.mkdir(parents=True)
        for relative in ("album/photo_10.png", "album/photo_2.png", "album/sub/photo_1.jpg"):
            target = input_dir / relative
            target.write_bytes(b"x")
        (output_dir / "posted.png").write_bytes(b"x")
        fake = types.SimpleNamespace(
            get_input_directory=lambda: str(input_dir),
            get_output_directory=lambda: str(output_dir),
        )
        with patch.dict(sys.modules, {"folder_paths": fake}):
            response = await self.client.get(
                "/wosai/batch_images/list",
                params={"folder": "album", "filter": "All", "sort": "name"},
            )
            self.assertEqual(response.status, 200)
            payload = await response.json()
            self.assertEqual(
                payload["images"],
                [
                    "album/photo_2.png",
                    "album/photo_10.png",
                    "album/sub/photo_1.jpg",
                ],
            )
            self.assertTrue(all("-" in item["v"] for item in payload["pictures"]))

            response = await self.client.get(
                "/wosai/batch_images/list",
                params={"folder": "album", "sort": "newest first"},
            )
            self.assertEqual(response.status, 200)
            self.assertEqual((await response.json())["total"], 3)

            response = await self.client.get(
                "/wosai/batch_images/list", params={"folder": "missing"}
            )
            self.assertEqual(response.status, 400)
            response = await self.client.get(
                "/wosai/batch_images/list", params={"filter": "BOGUS"}
            )
            self.assertEqual(response.status, 400)
            response = await self.client.get(
                "/wosai/batch_images/list", params={"source": "bogus"}
            )
            self.assertEqual(response.status, 400)

            response = await self.client.get(
                "/wosai/batch_images/folders", params={"folder": "album"}
            )
            self.assertEqual(response.status, 200)
            self.assertEqual((await response.json())["folders"], ["sub"])
            response = await self.client.get(
                "/wosai/batch_images/folders", params={"folder": "missing"}
            )
            self.assertEqual(response.status, 400)

            response = await self.client.get(
                "/wosai/batch_images/list", params={"source": "output"}
            )
            self.assertEqual(response.status, 200)
            self.assertEqual((await response.json())["images"], ["posted.png"])

            response = await self.client.get(
                "/wosai/batch_images/list",
                headers={
                    "Origin": "https://example.invalid",
                    "Sec-Fetch-Site": "cross-site",
                },
            )
            self.assertEqual(response.status, 403)
            response = await self.client.get(
                "/wosai/batch_images/thumb",
                params={"name": "../outside.png"},
            )
            self.assertEqual(response.status, 404)

    async def test_batch_images_local_source_allows_any_absolute_folder(self):
        external = Path(self.tmp_dir.name) / "external" / "album"
        (external / "sub").mkdir(parents=True)
        (external / "photo_1.png").write_bytes(b"x")
        (external / "sub" / "photo_2.jpg").write_bytes(b"x")
        fake = types.SimpleNamespace(
            get_input_directory=lambda: str(Path(self.tmp_dir.name) / "input"),
            get_output_directory=lambda: str(Path(self.tmp_dir.name) / "output"),
        )
        with patch.dict(sys.modules, {"folder_paths": fake}):
            response = await self.client.get(
                "/wosai/batch_images/list",
                params={"source": "local", "folder": str(external), "filter": "All"},
            )
            self.assertEqual(response.status, 200)
            payload = await response.json()
            self.assertEqual(payload["images"], ["photo_1.png", "sub/photo_2.jpg"])
            self.assertEqual(payload["source"], "local")

            # local 来源必须使用绝对路径，相对路径仍被拒绝
            response = await self.client.get(
                "/wosai/batch_images/list", params={"source": "local", "folder": "album"}
            )
            self.assertEqual(response.status, 400)

            # 空 folder 返回可用盘符列表；绝对目录返回其子文件夹
            response = await self.client.get(
                "/wosai/batch_images/folders", params={"source": "local"}
            )
            self.assertEqual(response.status, 200)
            roots = await response.json()
            self.assertEqual(roots["source"], "local")
            self.assertIsInstance(roots["folders"], list)
            if os.name == "nt":
                self.assertTrue(any(d.endswith(":/") for d in roots["folders"]))

            response = await self.client.get(
                "/wosai/batch_images/folders",
                params={"source": "local", "folder": str(external)},
            )
            self.assertEqual(response.status, 200)
            self.assertEqual((await response.json())["folders"], ["sub"])

            # 缩略图在 local 来源下需要 folder 根目录，且仍拒绝越界名称
            response = await self.client.get(
                "/wosai/batch_images/thumb",
                params={
                    "source": "local",
                    "folder": str(external),
                    "name": "../escape.png",
                },
            )
            self.assertEqual(response.status, 404)
            response = await self.client.get(
                "/wosai/batch_images/thumb",
                params={"source": "local", "name": "photo_1.png"},
            )
            self.assertEqual(response.status, 400)

    async def test_batch_images_resolve_folder_from_desktop(self):
        desktop = Path(self.tmp_dir.name) / "desktop"
        target = desktop / "相册"
        (target / "sub").mkdir(parents=True)
        with patch.object(batch_images, "desktop_directories", return_value=[str(desktop)]):
            response = await self.client.get(
                "/wosai/batch_images/resolve_folder", params={"name": "相册"}
            )
            self.assertEqual(response.status, 200)
            payload = await response.json()
            self.assertEqual(
                os.path.normcase(payload["path"]),
                os.path.normcase(os.path.realpath(target)),
            )

            response = await self.client.get(
                "/wosai/batch_images/resolve_folder", params={"name": "sub"}
            )
            self.assertEqual(response.status, 200)
            self.assertIsNone((await response.json())["path"])

            response = await self.client.get(
                "/wosai/batch_images/resolve_folder", params={"name": "../outside"}
            )
            self.assertEqual(response.status, 400)
            response = await self.client.get(
                "/wosai/batch_images/resolve_folder",
                params={"name": "相册"},
                headers={
                    "Origin": "https://example.invalid",
                    "Sec-Fetch-Site": "cross-site",
                },
            )
            self.assertEqual(response.status, 403)

    async def test_device_info_refresh_uses_requested_cache_scope(self):
        payload = {"health": {"score": 100}}
        with patch.object(device_info, "collect_device_info", return_value=payload) as collect:
            response = await self.client.get("/wosai/device_info?refresh=dynamic")
        self.assertEqual(response.status, 200)
        self.assertEqual(await response.json(), payload)
        collect.assert_called_once_with(False, True)

    async def test_device_info_rejects_cross_origin_request(self):
        response = await self.client.get(
            "/wosai/device_info?refresh=all",
            headers={
                "Origin": "https://example.invalid",
                "Sec-Fetch-Site": "cross-site",
            },
        )
        self.assertEqual(response.status, 403)

    async def test_open_path_rejects_cross_origin_request(self):
        response = await self.client.post(
            "/wosai/device_info/open_path",
            json={"key": "output", "index": 0},
            headers={
                "Origin": "https://example.invalid",
                "Sec-Fetch-Site": "cross-site",
            },
        )
        self.assertEqual(response.status, 403)

    async def test_open_path_rejects_invalid_json_and_unknown_directory(self):
        invalid_json = await self.client.post(
            "/wosai/device_info/open_path",
            data=b"{",
            headers={"Content-Type": "application/json"},
        )
        self.assertEqual(invalid_json.status, 400)

        with patch.object(device_info, "_known_path", return_value=None):
            unknown = await self.client.post(
                "/wosai/device_info/open_path",
                json={"key": "output", "index": 0},
            )
        self.assertEqual(unknown.status, 404)

    async def test_open_path_only_opens_a_resolved_known_directory(self):
        known = Path(self.tmp_dir.name).resolve()
        with (
            patch.object(device_info, "_known_path", return_value=known) as resolve,
            patch.object(device_info, "_open_directory") as open_directory,
        ):
            response = await self.client.post(
                "/wosai/device_info/open_path",
                json={"key": "output", "index": 0},
            )
        self.assertEqual(response.status, 200)
        self.assertEqual(await response.json(), {"path": str(known)})
        resolve.assert_called_once_with("output", 0)
        open_directory.assert_called_once_with(known)


if __name__ == "__main__":
    unittest.main()
