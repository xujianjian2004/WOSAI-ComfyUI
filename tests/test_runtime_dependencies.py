"""CI guard: runtime-dependent tests must never silently skip.

Local developer interpreters may lack PyTorch/Pillow; those tests are marked
``skipIf``. CI installs the real ComfyUI runtime and sets
WOSAI_REQUIRE_RUNTIME_DEPS=1, turning any missing dependency into a hard
failure instead of a green build with dozens of skipped tests.
"""

from __future__ import annotations

import importlib
import os
import unittest

REQUIRED_MODULES = ("aiohttp", "PIL", "torch")
STRICT_ENV = "WOSAI_REQUIRE_RUNTIME_DEPS"


class RuntimeDependencyTests(unittest.TestCase):
    def test_runtime_modules_are_importable_in_ci(self):
        if os.environ.get(STRICT_ENV) != "1":
            self.skipTest(f"set {STRICT_ENV}=1 to enforce runtime dependencies")
        for name in REQUIRED_MODULES:
            with self.subTest(module=name):
                importlib.import_module(name)


if __name__ == "__main__":
    unittest.main()
