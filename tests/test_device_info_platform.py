"""Platform launcher contracts for the DeviceInfo directory action."""

from __future__ import annotations

import shutil
import sys
import tempfile
import types
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

from wosai_core import device_info


class DeviceInfoCacheTests(unittest.TestCase):
    def setUp(self):
        device_info._cache.clear()
        self.addCleanup(device_info._cache.clear)

    def test_cache_timestamp_is_sampled_after_slow_factory(self):
        clock = {"now": 100.0}

        def slow_factory():
            clock["now"] += 300.0  # factory takes longer than the static TTL
            return "fresh"

        with patch.object(device_info.time, "monotonic", lambda: clock["now"]):
            self.assertEqual(device_info._cached("static", slow_factory), "fresh")
            self.assertEqual(device_info._cache["static"][0], 400.0)
            # Immediately after insertion the value must still be considered fresh.
            self.assertEqual(device_info._cached("static", lambda: "stale"), "fresh")


class DeviceInfoPathCollectionTests(unittest.TestCase):
    def test_missing_model_folder_type_does_not_discard_other_paths(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            for name in ("input", "output", "temp", "user", "models"):
                (root / name).mkdir()
            models = str(root / "models")

            def folder_paths_for(kind):
                if kind in {"unet", "text_encoders"}:
                    raise KeyError(kind)
                return [models]

            fake = types.ModuleType("folder_paths")
            fake.__file__ = str(root / "folder_paths.py")
            fake.get_user_directory = lambda: str(root / "user")
            fake.get_input_directory = lambda: str(root / "input")
            fake.get_output_directory = lambda: str(root / "output")
            fake.get_temp_directory = lambda: str(root / "temp")
            fake.get_folder_paths = folder_paths_for
            previous = sys.modules.get("folder_paths")
            sys.modules["folder_paths"] = fake
            try:
                paths = device_info._paths()
            finally:
                if previous is None:
                    sys.modules.pop("folder_paths", None)
                else:
                    sys.modules["folder_paths"] = previous

        self.assertEqual(paths["comfyui"]["status"], "ok")
        self.assertEqual(paths["comfyui"]["value"][0]["path"], str(root.resolve()))
        self.assertEqual(paths["input"]["status"], "ok")
        self.assertEqual(paths["models_checkpoints"]["status"], "ok")
        self.assertNotIn("models_unet", paths)
        self.assertNotIn("models_text_encoders", paths)

    def test_single_directory_getter_failure_is_isolated(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "output").mkdir()
            fake = types.ModuleType("folder_paths")
            fake.__file__ = str(root / "folder_paths.py")
            fake.get_user_directory = lambda: (_ for _ in ()).throw(OSError("missing"))
            fake.get_input_directory = lambda: str(root / "output")
            fake.get_output_directory = lambda: str(root / "output")
            fake.get_temp_directory = lambda: None
            fake.get_folder_paths = lambda _kind: []
            previous = sys.modules.get("folder_paths")
            sys.modules["folder_paths"] = fake
            try:
                paths = device_info._paths()
            finally:
                if previous is None:
                    sys.modules.pop("folder_paths", None)
                else:
                    sys.modules["folder_paths"] = previous
        self.assertEqual(paths["user"]["status"], "error")
        self.assertEqual(paths["input"]["status"], "ok")
        self.assertEqual(paths["output"]["status"], "ok")
        self.assertEqual(paths["temp"]["status"], "ok")


class DeviceInfoRobustnessTests(unittest.TestCase):
    def test_nvidia_smi_skips_malformed_rows_and_fields(self):
        output = (
            "1024, 8192, 55, 120.5, 550.54\n"
            "N/A, [Not Supported], [N/A], , 535.1\n"
            "broken,row\n"
        )
        with patch.object(device_info, "_run", return_value=output):
            rows = device_info._nvidia_smi()
        self.assertEqual(len(rows), 2)
        self.assertEqual(rows[0]["memory_used_mib"], 1024.0)
        self.assertEqual(rows[0]["power_w"], 120.5)
        self.assertEqual(rows[0]["driver"], "550.54")
        self.assertIsNone(rows[1]["memory_total_mib"])
        self.assertIsNone(rows[1]["temperature_c"])
        self.assertIsNone(rows[1]["power_w"])
        self.assertEqual(rows[1]["driver"], "535.1")

    def test_health_ignores_non_numeric_disk_percent(self):
        data = {
            "dynamic": {
                "disks": [
                    {"percent": {"status": "error", "value": None}},
                    {"percent": {"status": "ok", "value": 50}},
                ],
                "gpus": [],
            },
            "static": {"dependencies": {}},
        }
        self.assertEqual(device_info._health(data), {"score": 100, "issues": []})
        data["dynamic"]["disks"].append({"percent": {"status": "ok", "value": 95}})
        health = device_info._health(data)
        self.assertEqual(health["score"], 80)
        self.assertIn("disk_low", health["issues"])

    def test_disks_skip_zero_capacity_and_collection_errors(self):
        # Relative paths have empty anchors on every platform, so each entry is distinct.
        paths = {
            "a": {"status": "ok", "value": [{"path": "wosai_disk_a"}]},
            "b": {"status": "ok", "value": [{"path": "wosai_disk_b"}]},
            "c": {"status": "ok", "value": [{"path": "wosai_disk_c"}]},
        }
        usages = [
            SimpleNamespace(used=0, total=0, free=0),
            OSError("device not ready"),
            SimpleNamespace(used=50, total=100, free=50),
        ]

        def fake_disk_usage(_path):
            value = usages.pop(0)
            if isinstance(value, Exception):
                raise value
            return value

        with patch.object(device_info, "_cached", return_value=paths), patch.object(
            shutil, "disk_usage", side_effect=fake_disk_usage
        ):
            disks = device_info._disks()
        self.assertEqual(len(disks), 1)
        self.assertEqual(disks[0]["percent"]["value"], 50.0)


class DeviceInfoDirectoryLauncherTests(unittest.TestCase):
    def setUp(self):
        self.path = Path("C:/ComfyUI/output")

    def test_windows_uses_startfile_without_a_shell(self):
        with (
            patch.object(device_info.sys, "platform", "win32"),
            patch.object(device_info.os, "startfile", create=True) as startfile,
            patch.object(device_info.subprocess, "Popen") as popen,
        ):
            device_info._open_directory(self.path)

        startfile.assert_called_once_with(str(self.path))
        popen.assert_not_called()

    def test_macos_and_linux_use_argument_arrays(self):
        for platform, executable in (("darwin", "open"), ("linux", "xdg-open")):
            with self.subTest(platform=platform):
                with (
                    patch.object(device_info.sys, "platform", platform),
                    patch.object(device_info.subprocess, "Popen") as popen,
                ):
                    device_info._open_directory(self.path)

                popen.assert_called_once_with([executable, str(self.path)])


if __name__ == "__main__":
    unittest.main()
