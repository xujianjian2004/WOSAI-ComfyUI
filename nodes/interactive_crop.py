"""WOSAI interactive crop / outpaint with bounded session wait and reuse modes."""

from __future__ import annotations

import hashlib
import json

from wosai_core.batch_image import parse_pad_color
from wosai_core.config import CATEGORY_PREFIX
from wosai_core.crop_geometry import parse_crop_params, scale_crop_params
from wosai_core.crop_tensor import apply_crop_params
from wosai_core.interactive_session import DEFAULT_TIMEOUT, STORE, emit_event

_SAVED: dict[str, dict[str, int]] = {}


class WOSAI_InteractiveCrop:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Interactive crop and canvas expansion with reusable parameters"
    RETURN_TYPES = ("IMAGE", "MASK", "STRING")
    RETURN_NAMES = ("image", "mask", "crop_params")
    FUNCTION = "interactive_crop"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "mode": (["auto", "interactive", "reuse"], {"default": "auto"}),
            },
            "optional": {
                "crop_json": ("STRING", {"default": "", "multiline": True}),
                "pad_color": ("STRING", {"default": "#000000"}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    @classmethod
    def IS_CHANGED(cls, image=None, mode="auto", crop_json="", pad_color="#000000", unique_id=""):
        if mode == "interactive":
            return float("NaN")
        return hashlib.sha256(str((crop_json, pad_color, unique_id)).encode("utf-8")).hexdigest()

    @staticmethod
    def _passthrough(image):
        import torch

        height, width = int(image.shape[1]), int(image.shape[2])
        return image[:1], torch.ones((1, height, width), dtype=torch.float32), "{}"

    def interactive_crop(self, image, mode="auto", crop_json="", pad_color="#000000", unique_id=""):
        if image is None or len(image) == 0:
            raise ValueError("image is empty")
        height, width = int(image.shape[1]), int(image.shape[2])
        pad_rgb = parse_pad_color(pad_color)
        node_id = str(unique_id or "")
        saved = _SAVED.get(node_id)

        params = parse_crop_params(crop_json, width, height)
        if params is not None and params["source_width"] != width:
            params = scale_crop_params(params, width, height)
        elif params is None and saved is not None and mode != "interactive":
            params = scale_crop_params(saved, width, height) if (saved["source_width"], saved["source_height"]) != (width, height) else saved

        needs_interaction = mode == "interactive" or (params is None)
        if needs_interaction and mode == "reuse" and saved is None:
            needs_interaction = False

        if needs_interaction and node_id:
            STORE.create(node_id, {"width": width, "height": height, "mode": mode})
            emit_event("wosai_interactive_init", {"node_id": node_id, "width": width, "height": height})
            result = STORE.wait(node_id, timeout=DEFAULT_TIMEOUT)
            params = parse_crop_params(result or {}, width, height)

        if params is None:
            return self._passthrough(image)

        _SAVED[node_id] = params
        cropped, mask = apply_crop_params(image, params, pad_rgb)
        return cropped, mask, json.dumps(params, ensure_ascii=False)


NODE_CLASS_MAPPINGS = {"WOSAI_InteractiveCrop": WOSAI_InteractiveCrop}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_InteractiveCrop": "Interactive Crop"}
