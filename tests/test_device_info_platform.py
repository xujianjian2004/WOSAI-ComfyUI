"""Platform launcher contracts for the DeviceInfo directory action."""

from __future__ import annotations

import sys
import tempfile
import types
import unittest
from pathlib import Path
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
        self.assertEqual(paths["input"]["status"], "ok")
        self.assertEqual(paths["models_checkpoints"]["status"], "ok")
        self.assertNotIn("models_unet", paths)
        self.assertNotIn("models_text_encoders", paths)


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
