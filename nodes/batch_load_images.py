"""WOSAI batch image loader: load multiple listed input images into one batch."""

from __future__ import annotations

import hashlib
import os

from wosai_core.config import CATEGORY_PREFIX

_EXCLUDED_FORMATS = frozenset({"MPO"})


def _parse_names(image_list) -> list[str]:
    return [line.strip() for line in str(image_list or "").splitlines() if line.strip()]


def _selected_names(image_list, max_images=0, mode="batch", index=0) -> list[str]:
    names = _parse_names(image_list)
    if max_images and max_images > 0:
        names = names[:max_images]
    if mode == "single":
        if not names:
            return []
        clamped = max(0, min(int(index), len(names) - 1))
        names = [names[clamped]]
    return names


def _exists_annotated(name: str) -> bool:
    import folder_paths

    return bool(folder_paths.exists_annotated_filepath(name))


def _annotated_path(name: str) -> str:
    import folder_paths

    return folder_paths.get_annotated_filepath(name)


def _is_valid_annotated(name: str) -> bool:
    try:
        return bool(_exists_annotated(name))
    except Exception:
        return False


def _open_image(path: str):
    from PIL import Image

    try:
        import node_helpers

        return node_helpers.pillow(Image.open, path)
    except (ImportError, AttributeError):
        return Image.open(path)


class WOSAI_BatchLoadImages:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Load multiple listed input images as one batch, or pick a single index"
    RETURN_TYPES = ("IMAGE", "STRING")
    RETURN_NAMES = ("images", "filenames")
    FUNCTION = "load_images"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image_list": ("STRING", {"default": "", "multiline": True}),
                "max_images": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
                "mode": (["batch", "single"], {"default": "batch"}),
                "index": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, image_list="", max_images=0, mode="batch", index=0):
        names = _selected_names(image_list, max_images, mode, index)
        digest = hashlib.sha256()
        for value in (mode, index, max_images, *names):
            digest.update(str(value).encode("utf-8"))
            digest.update(b"\0")
        for name in names:
            if not _is_valid_annotated(name):
                digest.update(f"{name}:missing".encode("utf-8"))
                digest.update(b"\0")
                continue
            try:
                path = _annotated_path(name)
                stat = os.stat(path)
                digest.update(f"{path}:{stat.st_mtime_ns}:{stat.st_size}".encode("utf-8"))
            except Exception:
                digest.update(f"{name}:error".encode("utf-8"))
            digest.update(b"\0")
        return digest.hexdigest()

    @classmethod
    def VALIDATE_INPUTS(cls, image_list="", max_images=0, mode="batch", index=0):
        names = _parse_names(image_list)
        if max_images and max_images > 0:
            names = names[:max_images]
        if not names:
            return "image_list is empty"
        if mode == "single":
            if index < 0:
                return "index must be >= 0"
            if index >= len(names):
                return f"index out of range (0..{len(names) - 1})"
        if not any(_is_valid_annotated(name) for name in names):
            return "No valid images in image_list"
        return True

    def load_images(self, image_list="", max_images=0, mode="batch", index=0):
        import numpy as np
        import torch
        from PIL import ImageOps, ImageSequence

        names = _selected_names(image_list, max_images, mode, index)
        if not names:
            raise ValueError("image_list is empty")

        output_images = []
        output_names = []
        for name in names:
            try:
                if not _is_valid_annotated(name):
                    continue
                image_path = _annotated_path(name)
                img = _open_image(image_path)
            except Exception:
                continue
            try:
                width = height = None
                frames = []
                for frame in ImageSequence.Iterator(img):
                    frame = ImageOps.exif_transpose(frame)
                    if frame.mode == "I":
                        frame = frame.point(lambda p: p * (1 / 255))
                    pil_image = frame.convert("RGB")
                    if not frames:
                        width, height = pil_image.size
                    if pil_image.size[0] != width or pil_image.size[1] != height:
                        continue
                    array = np.array(pil_image).astype(np.float32) / 255.0
                    frames.append(torch.from_numpy(array)[None,])
                if not frames:
                    continue
                if len(frames) > 1 and getattr(img, "format", None) not in _EXCLUDED_FORMATS:
                    image_tensor = torch.cat(frames, dim=0)
                else:
                    image_tensor = frames[0]
                output_images.append(image_tensor)
                output_names.append(name)
            except (OSError, ValueError, RuntimeError):
                continue
            finally:
                close = getattr(img, "close", None)
                if callable(close):
                    close()

        if not output_images:
            raise ValueError("No valid images found")
        return torch.cat(output_images, dim=0), "\n".join(output_names)


NODE_CLASS_MAPPINGS = {"WOSAI_BatchLoadImages": WOSAI_BatchLoadImages}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchLoadImages": "Batch Load Images"}
