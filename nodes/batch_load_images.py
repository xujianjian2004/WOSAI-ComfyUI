"""WOSAI batch image loader: upload list or input/output folder scan with picks."""

from __future__ import annotations

import hashlib
import json
import os
import threading
from collections import OrderedDict

from wosai_core.batch_images import (
    FILTER_OPTIONS,
    LOCAL_SOURCE,
    SORTS,
    SOURCES,
    choose_pictures,
    list_folder_pictures,
    output_name,
    parse_picked,
    resolve_local_folder,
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


def _normalize_frame(frame, expected_size: tuple[int, int]):
    """Fit a frame into the batch size without distortion, then center-pad it."""

    from PIL import Image

    target_width, target_height = expected_size
    width, height = frame.size
    if (width, height) == (target_width, target_height):
        return frame
    source = frame
    if source.mode == "P" and "transparency" in source.info:
        source = source.convert("RGBA")
    scale = min(target_width / width, target_height / height)
    new_size = (
        max(1, min(target_width, round(width * scale))),
        max(1, min(target_height, round(height * scale))),
    )
    resized = (
        source
        if new_size == (width, height)
        else source.resize(new_size, Image.Resampling.LANCZOS)
    )
    canvas = Image.new(resized.mode, (target_width, target_height), 0)
    canvas.paste(
        resized,
        ((target_width - new_size[0]) // 2, (target_height - new_size[1]) // 2),
    )
    return canvas


def _exif_swaps_axes(image) -> bool:
    """Mirror the orientation check made by ImageOps.exif_transpose."""

    try:
        orientation = image.getexif().get(0x0112, 1)
    except Exception:
        return False
    return orientation in (5, 6, 7, 8)


def _inspect_image(path: str, name: str) -> tuple[str, str, int, int, int] | None:
    """Read image geometry/frame count without keeping decoded pixels."""

    from PIL import ImageSequence

    try:
        img = _open_image(path)
    except Exception:
        return None
    try:
        format_name = getattr(img, "format", None)
        width = height = None
        usable = 0
        for frame in ImageSequence.Iterator(img):
            frame_width, frame_height = frame.size
            if _exif_swaps_axes(frame):
                frame_width, frame_height = frame_height, frame_width
            if width is None:
                width, height = frame_width, frame_height
            if frame_width == width and frame_height == height:
                usable += 1
        if usable <= 0 or width is None or height is None:
            return None
        frames = usable if usable > 1 and format_name not in _EXCLUDED_FORMATS else 1
        return (path, name, int(width), int(height), int(frames))
    except (OSError, ValueError, RuntimeError, SyntaxError):
        return None
    finally:
        close = getattr(img, "close", None)
        if callable(close):
            close()


def _decode_image_into(
    img,
    target_mode: str,
    expected_size: tuple[int, int],
    max_frames: int,
    batch,
    masks,
    offset: int,
) -> int:
    """Decode one image frame at a time directly into the output tensors."""

    import numpy as np
    import torch
    from PIL import ImageOps, ImageSequence

    file_width = file_height = None
    written = 0
    iterator = ImageSequence.Iterator(img)
    while written < max_frames:
        try:
            frame = next(iterator)
        except StopIteration:
            break
        frame = ImageOps.exif_transpose(frame)
        if frame.mode == "I":
            frame = frame.point(lambda p: p * (1 / 255))
        see_through = frame.mode in ("RGBA", "LA", "PA") or (
            frame.mode == "P" and "transparency" in frame.info
        )
        frame_width, frame_height = frame.size
        if file_width is None:
            file_width, file_height = frame_width, frame_height
        elif (frame_width, frame_height) != (file_width, file_height):
            continue
        # 一个 IMAGE 端口只能承载规整张量：尺寸不同的帧等比缩放后居中填充到批次尺寸。
        normalized = _normalize_frame(frame, expected_size)
        pil_image = normalized.convert(target_mode)
        pixels = np.asarray(pil_image, dtype=np.float32)
        np.multiply(pixels, 1.0 / 255.0, out=pixels)
        batch[offset + written].copy_(torch.from_numpy(pixels))
        target_mask = masks[offset + written]
        if see_through:
            if target_mode == "RGBA":
                alpha_image = pil_image.getchannel("A")
            elif "A" in normalized.getbands():
                alpha_image = normalized.getchannel("A")
            else:
                alpha_image = normalized.convert("RGBA").getchannel("A")
            alpha = np.asarray(alpha_image, dtype=np.float32)
            np.multiply(alpha, 1.0 / 255.0, out=alpha)
            np.subtract(1.0, alpha, out=alpha)
            target_mask.copy_(torch.from_numpy(alpha))
        else:
            target_mask.zero_()
        written += 1
    return written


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
    if source == LOCAL_SOURCE:
        # 本机来源：folder_path 即任意盘符的绝对目录，以它作为扫描根
        root = resolve_local_folder(folder_text)
        if root is None:
            raise ValueError(f"Invalid folder path: {folder_path}")
        folder_base = root
        folder_rel = ""
    else:
        root = _source_root(source)
        if not root:
            raise ValueError("Source directory is unavailable")
        folder_base = safe_folder_path(root, folder_text)
        if folder_base is None or not os.path.isdir(folder_base):
            raise ValueError(f"Invalid folder path: {folder_path}")
        folder_rel = folder_text
    listed = list_folder_pictures(
        root,
        folder_rel,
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
    DESCRIPTION = "Load images from a list or folder; filter, sort and output batch/single/increment"
    RETURN_TYPES = ("IMAGE", "STRING", "MASK", "STRING", "INT", "INT")
    RETURN_NAMES = ("images", "filenames", "masks", "metadata", "width", "height")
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
        except (TypeError, ValueError, OverflowError):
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
        import torch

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
        specs = []
        size_counts: dict[tuple[int, int], int] = {}
        total_frames = 0
        for name in names:
            image_path = _resolve_image_path(name, origin, root)
            if image_path is None:
                continue
            spec = _inspect_image(image_path, name)
            if spec is None:
                continue
            size_counts[(spec[2], spec[3])] = size_counts.get((spec[2], spec[3]), 0) + 1
            specs.append(spec)
            total_frames += spec[4]
        if not specs:
            raise ValueError("No valid images found")

        # 一个 IMAGE 端口只能承载规整张量：批次尺寸取选中图片中出现最多的尺寸
        # （并列取面积较小者），避免个别超大图把整批撑大；其余图片等比缩放并居中填充
        # （见 _normalize_frame）。
        expected_size = min(
            size_counts,
            key=lambda size: (-size_counts[size], size[0] * size[1]),
        )
        unified = any((spec[2], spec[3]) != expected_size for spec in specs)
        width, height = expected_size
        channels = 4 if keep_rgba else 3
        try:
            batch = torch.empty(
                (total_frames, height, width, channels), dtype=torch.float32
            )
            masks = torch.empty((total_frames, height, width), dtype=torch.float32)
        except (MemoryError, RuntimeError) as error:
            raise ValueError(
                "Not enough memory to load the selected images in batch mode; "
                "use single/increment or Queue All to load one image at a time"
            ) from error

        output_filenames = []
        output_directories = []
        output_extensions = []
        output_relatives = []
        output_names = []
        output_source_sizes = []
        write_index = 0
        for image_path, name, source_width, source_height, frame_count in specs:
            try:
                img = _open_image(image_path)
            except Exception:
                continue
            start = write_index
            try:
                written = _decode_image_into(
                    img,
                    target_mode,
                    expected_size,
                    frame_count,
                    batch,
                    masks,
                    start,
                )
                if written <= 0:
                    continue
                basename = os.path.basename(image_path)
                stem, ext = os.path.splitext(basename)
                if folder_base is not None:
                    relative = os.path.relpath(image_path, folder_base).replace("\\", "/")
                else:
                    relative = str(name).replace("\\", "/")
                output_filenames.append(basename if show_extension else stem)
                output_directories.append(os.path.normpath(os.path.dirname(image_path)))
                output_extensions.append(custom_ext or (ext[1:] if ext.startswith(".") else ext))
                output_relatives.append(relative)
                output_names.append(output_name(relative))
                output_source_sizes.append([int(source_width), int(source_height)])
                write_index = start + written
            except (OSError, ValueError, RuntimeError, SyntaxError):
                continue
            finally:
                close = getattr(img, "close", None)
                if callable(close):
                    close()

        if write_index == 0:
            raise ValueError("No valid images found")
        if write_index < total_frames:
            batch = batch[:write_index]
            masks = masks[:write_index]
        metadata = {
            "index": selected_index,
            "total": total,
            "count": len(output_filenames),
            "size": [width, height],
            "unified": unified,
            "items": [
                {
                    "filename": filename,
                    "directory": directory,
                    "extension": extension,
                    "relative_path": relative,
                    "output_name": output_name_value,
                    "source_size": source_size,
                }
                for filename, directory, extension, relative, output_name_value, source_size in zip(
                    output_filenames,
                    output_directories,
                    output_extensions,
                    output_relatives,
                    output_names,
                    output_source_sizes,
                )
            ],
        }
        if unified:
            print(
                f"[WOSAI_BatchLoadImages] unified {len(specs)} image(s) "
                f"to {width}x{height} for the batch"
            )
        return (
            batch,
            "\n".join(output_filenames),
            masks,
            json.dumps(metadata, ensure_ascii=False),
            int(width),
            int(height),
        )


NODE_CLASS_MAPPINGS = {"WOSAI_BatchLoadImages": WOSAI_BatchLoadImages}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchLoadImages": "Batch Load Images"}
