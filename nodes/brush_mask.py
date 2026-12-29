"""WOSAI brush mask node: rasterize lightweight normalized strokes into a MASK."""

from __future__ import annotations

import hashlib

from wosai_core.brush_geometry import normalize_strokes, rasterize_mask
from wosai_core.config import CATEGORY_PREFIX


class WOSAI_BrushMask:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Draw a mask directly on the image with brush strokes serialized as normalized points"
    RETURN_TYPES = ("IMAGE", "MASK")
    RETURN_NAMES = ("image", "mask")
    FUNCTION = "build_mask"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "strokes_json": ("STRING", {"default": "[]", "multiline": True}),
            },
            "optional": {
                "brush_size": ("INT", {"default": 24, "min": 1, "max": 256, "step": 1}),
            },
        }

    @classmethod
    def IS_CHANGED(cls, image=None, strokes_json="[]", brush_size=24):
        return hashlib.sha256(f"{strokes_json}:{brush_size}".encode("utf-8")).hexdigest()

    @classmethod
    def VALIDATE_INPUTS(cls, image=None, strokes_json="[]", brush_size=24):
        if len(str(strokes_json or "")) > 524288:
            return "strokes_json exceeds 512 KiB"
        return True

    def build_mask(self, image, strokes_json="[]", brush_size=24):
        import numpy as np
        import torch

        if image is None or len(image) == 0:
            raise ValueError("image is empty")
        height, width = int(image.shape[1]), int(image.shape[2])
        strokes = normalize_strokes(strokes_json)
        pil_mask = rasterize_mask(width, height, strokes, int(brush_size))
        mask = torch.from_numpy(np.asarray(pil_mask, dtype=np.float32) / 255.0).unsqueeze(0)
        return image[:1], mask


NODE_CLASS_MAPPINGS = {"WOSAI_BrushMask": WOSAI_BrushMask}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BrushMask": "Brush Mask"}
