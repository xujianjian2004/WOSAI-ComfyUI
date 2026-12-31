"""Fake-request tests for preset library body reading (chunked HTTP payloads)."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import sys
import types
import unittest
from pathlib import Path
from unittest import mock


class FakeResponse:
    def __init__(self, data=None, status: int = 200):
        self.data = data
        self.status = status


class FakeRoutes:
    def get(self, _path):
        return lambda handler: handler

    def post(self, _path):
        return lambda handler: handler


class FakeWeb:
    @staticmethod
    def json_response(data, status: int = 200):
        return FakeResponse(data, status)


class FakeContent:
    """Mimics aiohttp StreamReader.read(n): returns at most one small chunk."""

    def __init__(self, data: bytes, chunk_size: int = 7):
        self.data = data
        self.pos = 0
        self.chunk_size = chunk_size

    async def read(self, n: int = -1) -> bytes:
        if self.pos >= len(self.data):
            return b""
        limit = self.chunk_size if self.chunk_size > 0 else len(self.data)
        if n is not None and n >= 0:
            limit = min(limit, n)
        chunk = self.data[self.pos : self.pos + limit]
        self.pos += len(chunk)
        return chunk

    def at_eof(self) -> bool:
        return self.pos >= len(self.data)


class FakeRequest:
    def __init__(self, data: bytes, content_length: int | None = None, chunk_size: int = 7):
        self.content = FakeContent(data, chunk_size=chunk_size)
        self.content_length = content_length


def _load_preset_library():
    fake_server = types.ModuleType("server")
    fake_server.PromptServer = types.SimpleNamespace(
        instance=types.SimpleNamespace(routes=FakeRoutes())
    )
    fake_aiohttp = types.ModuleType("aiohttp")
    fake_aiohttp.web = FakeWeb
    root = Path(__file__).resolve().parents[1]
    path = root / "wosai_core" / "preset_library.py"
    with mock.patch.dict(sys.modules, {"aiohttp": fake_aiohttp, "server": fake_server}):
        spec = importlib.util.spec_from_file_location("_preset_library_body_probe", path)
        module = importlib.util.module_from_spec(spec)
        module.__package__ = "wosai_core"
        spec.loader.exec_module(module)
    return module


class PresetLibraryBodyTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.module = _load_preset_library()

    def _read(self, request, max_body=None):
        if max_body is None:
            return asyncio.run(self.module._read_json_body(request))
        with mock.patch.object(self.module, "_MAX_BODY", max_body):
            return asyncio.run(self.module._read_json_body(request))

    def test_chunked_json_body_is_fully_assembled(self):
        payload = {"categories": [{"label": "x" * 120, "presets": ["a", "b"]}]}
        request = FakeRequest(json.dumps(payload).encode("utf-8"), chunk_size=7)
        parsed, error = self._read(request)
        self.assertIsNone(error)
        self.assertEqual(parsed, payload)

    def test_oversized_chunked_body_returns_413(self):
        payload = json.dumps({"x": "y" * 200}).encode("utf-8")
        request = FakeRequest(payload, chunk_size=5)
        parsed, error = self._read(request, max_body=32)
        self.assertIsNone(parsed)
        self.assertEqual(error.status, 413)

    def test_content_length_limit_returns_413_before_reading(self):
        request = FakeRequest(b"{}", content_length=1000)
        parsed, error = self._read(request, max_body=32)
        self.assertIsNone(parsed)
        self.assertEqual(error.status, 413)

    def test_invalid_json_and_non_object_return_400(self):
        parsed, error = self._read(FakeRequest(b"{bad"))
        self.assertIsNone(parsed)
        self.assertEqual(error.status, 400)
        parsed, error = self._read(FakeRequest(b"[1, 2]"))
        self.assertIsNone(parsed)
        self.assertEqual(error.status, 400)

    def test_intentionally_empty_library_is_not_replaced_by_catalog(self):
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            directory = Path(tmp)
            file_path = directory / "preset_library.json"
            file_path.write_text(
                json.dumps({"version": 1, "categories": []}, ensure_ascii=False),
                encoding="utf-8",
            )
            with (
                mock.patch.object(self.module, "_PRESETS_DIR", directory),
                mock.patch.object(self.module, "_PRESETS_FILE", file_path),
                mock.patch.object(self.module, "_BACKUP_FILE", directory / "backup.json"),
            ):
                loaded = self.module._load()
            self.assertEqual(loaded, {"version": 1, "categories": []})
            self.assertFalse((directory / "backup.json").exists())


if __name__ == "__main__":
    unittest.main()
