"""WOSAI interactive crop / outpaint with bounded session wait and reuse modes."""

from __future__ import annotations

import hashlib
import json
import os
from collections import OrderedDict

from wosai_core.batch_image import parse_pad_color
from wosai_core.config import CATEGORY_PREFIX
from wosai_core.crop_geometry import parse_crop_params, scale_crop_params
from wosai_core.crop_tensor import apply_crop_params
from wosai_core.interactive_session import DEFAULT_TIMEOUT, STORE, emit_event

_SAVED_LIMIT = 256
_SAVED: OrderedDict[str, dict[str, int]] = OrderedDict()


def _remember(node_id: str, params: dict[str, int]) -> None:
    """Store the latest crop for a node id, evicting the oldest beyond the limit."""
    if not node_id:
        return
    _SAVED[node_id] = params
    _SAVED.move_to_end(node_id)
    while len(_SAVED) > _SAVED_LIMIT:
        _SAVED.popitem(last=False)


def _recall(node_id: str) -> dict[str, int] | None:
    if not node_id:
        return None
    saved = _SAVED.get(node_id)
    if saved is not None:
        _SAVED.move_to_end(node_id)
    return saved


def _save_preview(image, node_id: str) -> str:
    """Write the first frame into ComfyUI's temp dir so the crop dialog can show it."""
    try:
        import numpy as np
        from PIL import Image

        import folder_paths

        frame = image[0]
        if hasattr(frame, "detach"):
            frame = frame.detach().cpu().numpy()
        array = np.clip(np.asarray(frame, dtype="float32"), 0.0, 1.0)
        pixels = (array * 255.0).round().astype("uint8")
        directory = folder_paths.get_temp_directory()
        os.makedirs(directory, exist_ok=True)
        safe_id = "".join(ch if (ch.isalnum() or ch in "-_") else "_" for ch in str(node_id))[:64] or "node"
        filename = f"wosai_crop_preview_{safe_id}.png"
        Image.fromarray(pixels).save(os.path.join(directory, filename), "PNG")
        return filename
    except Exception:
        return ""


def _resolve_saved(saved: dict[str, int] | None, width: int, height: int) -> dict[str, int] | None:
    if saved is None:
        return None
    if (saved["source_width"], saved["source_height"]) == (width, height):
        return saved
    return scale_crop_params(saved, width, height)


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
        if mode == "auto" and parse_crop_params(crop_json, 1, 1) is None:
            # Fresh auto-mode node must re-open the dialog instead of caching a passthrough.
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
        saved = _recall(node_id)

        explicit = parse_crop_params(crop_json, width, height)
        if explicit is not None and explicit["source_width"] != width:
            explicit = scale_crop_params(explicit, width, height)

        # auto: use explicit crop_json; open the dialog when it is missing. Do not fall
        # back to the in-memory map here, so unrelated workflows sharing a node id never
        # inherit stale crops. reuse: explicit or last saved params, never a dialog.
        params = explicit
        if mode == "reuse" and params is None:
            params = _resolve_saved(saved, width, height)
        needs_interaction = mode == "interactive" or (mode == "auto" and params is None)

        if needs_interaction and node_id:
            preview = _save_preview(image, node_id)
            STORE.create(node_id, {"width": width, "height": height, "mode": mode})
            payload = {"node_id": node_id, "width": width, "height": height}
            if preview:
                payload["preview"] = preview
            emit_event("wosai_interactive_init", payload)
            result = STORE.wait(node_id, timeout=DEFAULT_TIMEOUT)
            chosen = parse_crop_params(result, width, height)
            if chosen is not None:
                if chosen["source_width"] != width:
                    chosen = scale_crop_params(chosen, width, height)
                params = chosen
            # cancel or timeout falls back to the explicit/saved params (or passthrough)

        if params is None:
            return self._passthrough(image)

        _remember(node_id, params)
        cropped, mask = apply_crop_params(image, params, pad_rgb)
        return cropped, mask, json.dumps(params, ensure_ascii=False)


NODE_CLASS_MAPPINGS = {"WOSAI_InteractiveCrop": WOSAI_InteractiveCrop}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_InteractiveCrop": "Interactive Crop"}
