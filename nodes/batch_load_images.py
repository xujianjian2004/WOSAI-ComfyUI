"""WOSAI batch image loader: upload list or input/output folder scan with picks."""

from __future__ import annotations

import hashlib
import json
import os
import threading
from collections import OrderedDict

from wosai_core.batch_images import (
    FILTER_OPTIONS,
    SORTS,
    SOURCES,
    choose_pictures,
    list_folder_pictures,
    output_name,
    parse_picked,
    safe_folder_path,
)
from wosai_core.config import CATEGORY_PREFIX

_EXCLUDED_FORMATS = frozenset({"MPO"})
_COUNTER_LIMIT = 256
_COUNTERS: OrderedDict[str, int] = OrderedDict()
_LAST_RESET: OrderedDict[str, bool] = OrderedDict()
_COUNTER_LOCK = threading.Lock()
_END_OPTIONS = ("restart", "stop")


def _parse_names(image_list) -> list[str]:
    return [line.strip() for line in str(image_list or "").splitlines() if line.strip()]


def _source_root(source) -> str:
    try:
        import folder_paths
    except ImportError:
        return ""
    source_text = str(source or "input")
    try:
        getter = (
            folder_paths.get_output_directory
            if source_text == "output"
            else folder_paths.get_input_directory
        )
        return getter()
    except (AttributeError, TypeError):
        return ""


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


def _resolve_image_path(name: str, origin: str, root: str | None) -> str | None:
    if origin == "list":
        if not _is_valid_annotated(name):
            return None
        try:
            return _annotated_path(name)
        except Exception:
            return None
    if not root:
        return None
    path = safe_folder_path(root, name)
    if path is None or not os.path.isfile(path):
        return None
    return path


def _open_image(path: str):
    from PIL import Image

    try:
        import node_helpers

        return node_helpers.pillow(Image.open, path)
    except (ImportError, AttributeError):
        return Image.open(path)


def _counter_key(unique_id) -> str:
    return str(unique_id or "default")[:128]


def _peek_offset(unique_id, reset_increment: bool) -> int:
    key = _counter_key(unique_id)
    with _COUNTER_LOCK:
        last_reset = _LAST_RESET.get(key, False)
        if reset_increment and not last_reset:
            return 0
        return _COUNTERS.get(key, 0)


def _advance_offset(unique_id, reset_increment: bool) -> int:
    key = _counter_key(unique_id)
    with _COUNTER_LOCK:
        last_reset = _LAST_RESET.get(key, False)
        if reset_increment and not last_reset:
            offset = 0
        else:
            offset = _COUNTERS.get(key, 0)
        _LAST_RESET[key] = bool(reset_increment)
        _LAST_RESET.move_to_end(key)
        _COUNTERS[key] = offset + 1
        _COUNTERS.move_to_end(key)
        while len(_COUNTERS) > _COUNTER_LIMIT:
            _COUNTERS.popitem(last=False)
        while len(_LAST_RESET) > _COUNTER_LIMIT:
            _LAST_RESET.popitem(last=False)
        return offset


def _resolve_candidates(
    image_list,
    folder_path,
    image_filter="All",
    scan_subfolders=True,
    source="input",
    sort="name",
    pictures="",
) -> tuple[list[str], str, str | None, str | None]:
    """Return ``(candidates, origin, folder_base, root)``; upload list wins."""

    names = _parse_names(image_list)
    if names:
        return names, "list", None, None
    folder_text = str(folder_path or "").strip()
    if not folder_text:
        return [], "empty", None, None
    if source not in SOURCES:
        raise ValueError(f"Invalid source: {source}")
    root = _source_root(source)
    if not root:
        raise ValueError("Source directory is unavailable")
    folder_base = safe_folder_path(root, folder_text)
    if folder_base is None or not os.path.isdir(folder_base):
        raise ValueError(f"Invalid folder path: {folder_path}")
    listed = list_folder_pictures(
        root,
        folder_text,
        image_filter=image_filter,
        include_subfolders=bool(scan_subfolders),
        sort=sort,
    )
    chosen = choose_pictures(listed, parse_picked(pictures))
    return [item["name"] for item in chosen], "folder", folder_base, root


def _plan_selection(
    candidates: list[str],
    max_images: int,
    mode: str,
    index: int,
    offset: int = 0,
    at_the_end: str = "restart",
) -> tuple[list[str], int, int]:
    """Return ``(selected_names, selected_index, total_candidates)``."""

    total = len(candidates)
    if max_images and max_images > 0:
        pool = candidates[:max_images]
    else:
        pool = candidates
    if not pool:
        return [], 0, total
    if mode == "single":
        clamped = max(0, min(int(index), len(pool) - 1))
        return [pool[clamped]], clamped, total
    if mode == "increment":
        position = max(0, int(index)) + int(offset)
        if at_the_end == "stop":
            if position >= len(pool):
                raise ValueError(
                    "Reached the end of the folder; reset increment to start over"
                )
            actual = position
        else:
            actual = position % len(pool)
        return [pool[actual]], actual, total
    return list(pool), 0, total


def _file_signature(name: str, origin: str, root: str | None) -> str:
    path = _resolve_image_path(name, origin, root)
    if path is None:
        return f"{name}:missing"
    try:
        stat = os.stat(path)
        return f"{path}:{stat.st_mtime_ns}:{stat.st_size}"
    except OSError:
        return f"{name}:error"


class WOSAI_BatchLoadImages:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = (
        "Load uploaded images or scan an input/output folder with filters, "
        "picked subsets, sorting, subfolders, RGBA/mask, and batch/single/increment modes"
    )
    RETURN_TYPES = ("IMAGE", "STRING", "MASK", "STRING")
    RETURN_NAMES = ("images", "filenames", "masks", "metadata")
    FUNCTION = "load_images"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image_list": ("STRING", {"default": "", "multiline": True}),
                "max_images": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
                "mode": (["batch", "single", "increment"], {"default": "batch"}),
                "index": ("INT", {"default": 0, "min": 0, "max": 100000, "step": 1}),
                "folder_path": ("STRING", {"default": ""}),
                "source": (list(SOURCES), {"default": "input"}),
                "scan_subfolders": ("BOOLEAN", {"default": True}),
                "sort": (list(SORTS), {"default": "name"}),
                "image_filter": (list(FILTER_OPTIONS), {"default": "All"}),
                "pictures": ("STRING", {"default": ""}),
                "keep_rgba": ("BOOLEAN", {"default": False}),
                "show_extension": ("BOOLEAN", {"default": True}),
                "custom_extension": ("STRING", {"default": ""}),
                "reset_increment": ("BOOLEAN", {"default": False}),
                "at_the_end": (list(_END_OPTIONS), {"default": "restart"}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
            },
        }

    @classmethod
    def IS_CHANGED(
        cls,
        image_list="",
        max_images=0,
        mode="batch",
        index=0,
        folder_path="",
        source="input",
        scan_subfolders=True,
        sort="name",
        image_filter="All",
        pictures="",
        keep_rgba=False,
        show_extension=True,
        custom_extension="",
        reset_increment=False,
        at_the_end="restart",
        unique_id="",
    ):
        try:
            candidates, origin, _, root = _resolve_candidates(
                image_list,
                folder_path,
                image_filter,
                scan_subfolders,
                source,
                sort,
                pictures,
            )
            offset = _peek_offset(unique_id, reset_increment) if mode == "increment" else 0
            names, _, total = _plan_selection(
                candidates, max_images, mode, index, offset, at_the_end
            )
        except Exception as error:
            return f"error: {error}"
        digest = hashlib.sha256()
        for value in (
            origin,
            source,
            mode,
            index,
            max_images,
            offset,
            at_the_end,
            scan_subfolders,
            sort,
            image_filter,
            pictures,
            keep_rgba,
            show_extension,
            custom_extension,
            total,
            *names,
        ):
            digest.update(str(value).encode("utf-8"))
            digest.update(b"\0")
        # Folder additions/removals must invalidate even when the picked slice is unchanged.
        for candidate in candidates:
            digest.update(candidate.encode("utf-8"))
            digest.update(b"\0")
        for name in names:
            digest.update(_file_signature(name, origin, root).encode("utf-8"))
            digest.update(b"\0")
        return digest.hexdigest()

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        image_list="",
        max_images=0,
        mode="batch",
        index=0,
        folder_path="",
        source="input",
        scan_subfolders=True,
        sort="name",
        image_filter="All",
        pictures="",
        keep_rgba=False,
        show_extension=True,
        custom_extension="",
        reset_increment=False,
        at_the_end="restart",
        unique_id="",
    ):
        if mode not in ("batch", "single", "increment"):
            return f"Invalid mode: {mode}"
        if source not in SOURCES:
            return f"Invalid source: {source}"
        if sort not in SORTS:
            return f"Invalid sort: {sort}"
        if image_filter not in FILTER_OPTIONS:
            return f"Invalid image_filter: {image_filter}"
        if at_the_end not in _END_OPTIONS:
            return f"Invalid at_the_end: {at_the_end}"
        try:
            index_value = int(index)
            max_value = int(max_images or 0)
        except (TypeError, ValueError):
            return "index and max_images must be integers"
        if index_value < 0:
            return "index must be >= 0"
        if max_value < 0:
            return "max_images must be >= 0"
        try:
            candidates, origin, folder_base, root = _resolve_candidates(
                image_list,
                folder_path,
                image_filter,
                scan_subfolders,
                source,
                sort,
                pictures,
            )
        except ValueError as error:
            return str(error)
        if origin == "empty":
            return "image_list or folder_path is required"
        if origin == "folder" and folder_base is None:
            return f"Invalid folder path: {folder_path}"
        if not candidates:
            if origin == "folder":
                return "No matching images in folder"
            return "No valid images in image_list"
        if max_value > 0:
            pool = candidates[:max_value]
        else:
            pool = candidates
        if not pool:
            return "No valid images available"
        if mode == "single" and index_value >= len(pool):
            return f"index out of range (0..{len(pool) - 1})"
        if mode == "increment" and at_the_end == "stop":
            try:
                offset = _peek_offset(unique_id, reset_increment)
                _plan_selection(
                    candidates, max_value, mode, index_value, offset, at_the_end
                )
            except ValueError as error:
                return str(error)
        if not any(_resolve_image_path(name, origin, root) for name in pool):
            if origin == "folder":
                return "No matching images in folder"
            return "No valid images in image_list"
        return True

    def load_images(
        self,
        image_list="",
        max_images=0,
        mode="batch",
        index=0,
        folder_path="",
        source="input",
        scan_subfolders=True,
        sort="name",
        image_filter="All",
        pictures="",
        keep_rgba=False,
        show_extension=True,
        custom_extension="",
        reset_increment=False,
        at_the_end="restart",
        unique_id="",
    ):
        import numpy as np
        import torch
        from PIL import ImageOps, ImageSequence

        candidates, origin, folder_base, root = _resolve_candidates(
            image_list,
            folder_path,
            image_filter,
            scan_subfolders,
            source,
            sort,
            pictures,
        )
        if origin == "empty":
            raise ValueError("image_list or folder_path is required")
        if origin == "folder" and folder_base is None:
            raise ValueError(f"Invalid folder path: {folder_path}")
        if not candidates:
            if origin == "folder":
                raise ValueError("No matching images in folder")
            raise ValueError("No valid images in image_list")

        offset = _advance_offset(unique_id, reset_increment) if mode == "increment" else 0
        names, selected_index, total = _plan_selection(
            candidates, max_images, mode, index, offset, at_the_end
        )
        if not names:
            raise ValueError("No valid images available")

        target_mode = "RGBA" if keep_rgba else "RGB"
        custom_ext = str(custom_extension or "").strip().lstrip(".")
        output_images = []
        output_masks = []
        output_filenames = []
        output_directories = []
        output_extensions = []
        output_relatives = []
        output_names = []
        for name in names:
            image_path = _resolve_image_path(name, origin, root)
            if image_path is None:
                continue
            try:
                img = _open_image(image_path)
            except Exception:
                continue
            try:
                width = height = None
                frames = []
                frame_masks = []
                for frame in ImageSequence.Iterator(img):
                    frame = ImageOps.exif_transpose(frame)
                    if frame.mode == "I":
                        frame = frame.point(lambda p: p * (1 / 255))
                    see_through = frame.mode in ("RGBA", "LA", "PA") or (
                        frame.mode == "P" and "transparency" in frame.info
                    )
                    pil_image = frame.convert(target_mode)
                    if not frames:
                        width, height = pil_image.size
                    frame_width, frame_height = pil_image.size
                    if frame_width != width or frame_height != height:
                        continue
                    array = np.array(pil_image).astype(np.float32) / 255.0
                    frames.append(torch.from_numpy(array)[None,])
                    if see_through:
                        alpha = (
                            np.array(frame.convert("RGBA"))[..., 3].astype(np.float32)
                            / 255.0
                        )
                        mask_array = 1.0 - alpha
                    else:
                        mask_array = np.zeros((height, width), dtype=np.float32)
                    frame_masks.append(torch.from_numpy(mask_array)[None,])
                if not frames:
                    continue
                if len(frames) > 1 and getattr(img, "format", None) not in _EXCLUDED_FORMATS:
                    image_tensor = torch.cat(frames, dim=0)
                    mask_tensor = torch.cat(frame_masks, dim=0)
                else:
                    image_tensor = frames[0]
                    mask_tensor = frame_masks[0]
                basename = os.path.basename(image_path)
                stem, ext = os.path.splitext(basename)
                if folder_base is not None:
                    relative = os.path.relpath(image_path, folder_base).replace("\\", "/")
                else:
                    relative = str(name).replace("\\", "/")
                output_images.append(image_tensor)
                output_masks.append(mask_tensor)
                output_filenames.append(basename if show_extension else stem)
                output_directories.append(os.path.normpath(os.path.dirname(image_path)))
                output_extensions.append(custom_ext or (ext[1:] if ext.startswith(".") else ext))
                output_relatives.append(relative)
                output_names.append(output_name(relative))
            except (OSError, ValueError, RuntimeError):
                continue
            finally:
                close = getattr(img, "close", None)
                if callable(close):
                    close()

        if not output_images:
            raise ValueError("No valid images found")
        try:
            batch = torch.cat(output_images, dim=0)
            masks = torch.cat(output_masks, dim=0)
        except RuntimeError as error:
            raise ValueError("All selected images must share the same dimensions") from error
        metadata = {
            "index": selected_index,
            "total": total,
            "count": len(output_filenames),
            "items": [
                {
                    "filename": filename,
                    "directory": directory,
                    "extension": extension,
                    "relative_path": relative,
                    "output_name": output_name_value,
                }
                for filename, directory, extension, relative, output_name_value in zip(
                    output_filenames,
                    output_directories,
                    output_extensions,
                    output_relatives,
                    output_names,
                )
            ],
        }
        return (
            batch,
            "\n".join(output_filenames),
            masks,
            json.dumps(metadata, ensure_ascii=False),
        )


NODE_CLASS_MAPPINGS = {"WOSAI_BatchLoadImages": WOSAI_BatchLoadImages}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchLoadImages": "Batch Load Images"}
