"""WOSAI batch image loader: multi-file upload, alignment, and mask output."""

from __future__ import annotations

import hashlib
import json
import os

from wosai_core.batch_image import (
    alignment_plan,
    center_geometry,
    normalize_metas,
    parse_pad_color,
    resolve_range,
)
from wosai_core.config import CATEGORY_PREFIX


class WOSAI_BatchImageLoad:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Batch-load uploaded images with inline thumbnails, size alignment, and padding masks"
    RETURN_TYPES = ("IMAGE", "MASK", "IMAGE", "MASK", "STRING")
    RETURN_NAMES = ("images", "masks", "image", "mask", "filenames")
    FUNCTION = "load_images"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images_json": ("STRING", {"default": "[]", "multiline": True}),
            },
            "optional": {
                "selected_index": ("INT", {"default": -1, "min": -1, "max": 9999, "step": 1}),
                "batch_start": ("INT", {"default": -1, "min": -1, "max": 9999, "step": 1}),
                "batch_end": ("INT", {"default": -1, "min": -1, "max": 9999, "step": 1}),
                "align_mode": (["first", "largest", "smallest"], {"default": "largest"}),
                "pad_color": ("STRING", {"default": "#000000"}),
            },
        }

    @classmethod
    def _file_signature(cls, images_json) -> str:
        """Stat every referenced file so overwriting an upload busts ComfyUI's cache."""
        try:
            metas = normalize_metas(images_json)
        except Exception:
            return str(images_json)
        parts: list[str] = []
        for meta in metas:
            path = cls._resolve_path(meta)
            if path is None:
                parts.append(f"{meta['type']}:{meta['subfolder']}/{meta['filename']}:missing")
                continue
            try:
                stat = os.stat(path)
                parts.append(f"{path}:{stat.st_mtime_ns}:{stat.st_size}")
            except OSError:
                parts.append(f"{path}:missing")
        return "|".join(parts)

    @classmethod
    def IS_CHANGED(cls, images_json="[]", selected_index=-1, batch_start=-1,
                   batch_end=-1, align_mode="largest", pad_color="#000000"):
        digest = hashlib.sha256()
        for value in (images_json, selected_index, batch_start, batch_end,
                      align_mode, pad_color, cls._file_signature(images_json)):
            digest.update(str(value).encode("utf-8"))
        return digest.hexdigest()

    @classmethod
    def VALIDATE_INPUTS(cls, images_json="[]", selected_index=-1, batch_start=-1,
                        batch_end=-1, align_mode="largest", pad_color="#000000"):
        if align_mode not in {"first", "largest", "smallest"}:
            return "align_mode must be first, largest, or smallest"
        if isinstance(images_json, str):
            raw = images_json.strip()
            if not raw:
                return True
            try:
                parsed = json.loads(raw)
            except ValueError as error:
                return f"images_json is invalid JSON: {error}"
        else:
            parsed = images_json
        if not isinstance(parsed, list):
            return "images_json must be an array"
        return True

    @staticmethod
    def _resolve_path(meta: dict[str, str]) -> str | None:
        try:
            import folder_paths
        except ImportError:
            return None

        roots = {
            "input": folder_paths.get_input_directory(),
            "temp": folder_paths.get_temp_directory(),
            "output": folder_paths.get_output_directory(),
        }
        root = roots.get(meta["type"])
        if not root:
            return None
        base = os.path.abspath(root)
        candidate = os.path.abspath(os.path.join(base, meta["subfolder"], meta["filename"]))
        try:
            if os.path.commonpath([base, candidate]) != base:
                return None
        except ValueError:
            return None
        return candidate if os.path.isfile(candidate) else None

    @staticmethod
    def _load_tensor(path: str):
        import numpy as np
        import torch
        from PIL import Image, ImageOps

        with Image.open(path) as image:
            image = ImageOps.exif_transpose(image).convert("RGB")
            array = np.asarray(image, dtype=np.float32) / 255.0
        return torch.from_numpy(array).unsqueeze(0)

    @staticmethod
    def _align_tensor(tensor, geometry: dict[str, int], pad_rgb: tuple[float, float, float]):
        import torch

        left = geometry["crop_left"]
        top = geometry["crop_top"]
        width = geometry["crop_width"]
        height = geometry["crop_height"]
        cropped = tensor[:, top:top + height, left:left + width, :]

        target_w = geometry["crop_width"] + geometry["pad_left"] + geometry["pad_right"]
        target_h = geometry["crop_height"] + geometry["pad_top"] + geometry["pad_bottom"]
        out = torch.empty((1, target_h, target_w, 3), dtype=tensor.dtype)
        for channel, value in enumerate(pad_rgb):
            out[:, :, :, channel] = value
        mask = torch.zeros((1, target_h, target_w), dtype=torch.float32)
        p_left = geometry["pad_left"]
        p_top = geometry["pad_top"]
        out[:, p_top:p_top + height, p_left:p_left + width, :] = cropped
        mask[:, p_top:p_top + height, p_left:p_left + width] = 1.0
        return out, mask

    @staticmethod
    def _empty_outputs():
        import torch

        image = torch.zeros((1, 64, 64, 3), dtype=torch.float32)
        mask = torch.ones((1, 64, 64), dtype=torch.float32)
        return image, mask, image, mask, ""

    def load_images(self, images_json="[]", selected_index=-1, batch_start=-1,
                    batch_end=-1, align_mode="largest", pad_color="#000000"):
        import torch

        metas = normalize_metas(images_json)
        if not metas:
            return self._empty_outputs()

        loaded = []
        labels = []
        for meta in metas:
            path = self._resolve_path(meta)
            if path is None:
                continue
            try:
                loaded.append(self._load_tensor(path))
            except (OSError, ValueError, RuntimeError):
                continue
            parts = [part for part in (meta["type"], meta["subfolder"], meta["filename"]) if part]
            labels.append("/".join(parts))

        if not loaded:
            return self._empty_outputs()

        sizes = [(int(tensor.shape[2]), int(tensor.shape[1])) for tensor in loaded]
        target_w, target_h = alignment_plan(sizes, align_mode)
        pad_rgb = parse_pad_color(pad_color)
        aligned = [
            self._align_tensor(tensor, center_geometry(w, h, target_w, target_h), pad_rgb)
            for tensor, (w, h) in zip(loaded, sizes)
        ]

        selected = len(aligned) - 1 if selected_index < 0 else min(max(0, selected_index), len(aligned) - 1)
        indices = resolve_range(len(aligned), selected_index, batch_start, batch_end)
        batch_images = torch.cat([aligned[i][0] for i in indices], dim=0)
        batch_masks = torch.cat([aligned[i][1] for i in indices], dim=0)
        filenames = "\n".join(labels[i] for i in indices)
        return batch_images, batch_masks, aligned[selected][0], aligned[selected][1], filenames


NODE_CLASS_MAPPINGS = {"WOSAI_BatchImageLoad": WOSAI_BatchImageLoad}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchImageLoad": "Batch Image Load"}
