"""WOSAI batch image saver: write an IMAGE batch into an output subfolder."""

from __future__ import annotations

import os
from datetime import datetime

from wosai_core.batch_save import (
    CONFLICT_POLICIES,
    DEFAULT_QUALITY,
    DEFAULT_SEQ_DIGITS,
    DEFAULT_SEQ_START,
    FOLDER_POLICIES,
    FORMAT_INFO,
    FORMAT_OPTIONS,
    KEEP_FORMAT,
    NAMING_MODES,
    PREVIEW_LIMIT,
    build_save_metadata,
    destination_name,
    encode_options,
    output_root,
    parse_source_names,
    resolve_output_directory,
    resolve_save_directory,
    save_frame,
    validate_template,
)
from wosai_core.config import CATEGORY_PREFIX
from wosai_core.save_naming import DEFAULT_TEMPLATE

MAX_SEQ_START = 999999


def _int_param(value, default, minimum, maximum):
    try:
        number = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    return max(minimum, min(maximum, number))


class WOSAI_BatchSaveImages:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Save image batches with naming templates, policies and metadata"
    RETURN_TYPES = ("STRING", "INT")
    RETURN_NAMES = ("save_dir", "save_count")
    FUNCTION = "save_images"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "output_subfolder": ("STRING", {"default": "", "multiline": False}),
                "naming_mode": (list(NAMING_MODES), {"default": "keep"}),
                "filename_prefix": ("STRING", {"default": "", "multiline": False}),
                "filename_suffix": ("STRING", {"default": "", "multiline": False}),
                "save_format": (list(FORMAT_OPTIONS), {"default": KEEP_FORMAT}),
                "quality": (
                    "INT",
                    {"default": DEFAULT_QUALITY, "min": 1, "max": 100, "step": 1},
                ),
                "folder_policy": (list(FOLDER_POLICIES), {"default": "fixed"}),
                "filename_template": (
                    "STRING",
                    {"default": DEFAULT_TEMPLATE, "multiline": False},
                ),
                "seq_start": (
                    "INT",
                    {
                        "default": DEFAULT_SEQ_START,
                        "min": 0,
                        "max": MAX_SEQ_START,
                        "step": 1,
                    },
                ),
                "seq_digits": (
                    "INT",
                    {"default": DEFAULT_SEQ_DIGITS, "min": 1, "max": 8, "step": 1},
                ),
                "conflict_policy": (list(CONFLICT_POLICIES), {"default": "increment"}),
                "embed_workflow": ("BOOLEAN", {"default": True}),
            },
            "optional": {
                "filenames": ("STRING", {"forceInput": True}),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs):
        # 重新排队必须重新写盘，不能复用上一次的输出缓存。
        return float("nan")

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        output_subfolder="",
        naming_mode="keep",
        filename_prefix="",
        filename_suffix="",
        save_format=KEEP_FORMAT,
        quality=DEFAULT_QUALITY,
        folder_policy="fixed",
        filename_template=DEFAULT_TEMPLATE,
        seq_start=DEFAULT_SEQ_START,
        seq_digits=DEFAULT_SEQ_DIGITS,
        conflict_policy="increment",
        embed_workflow=True,
    ):
        if naming_mode not in NAMING_MODES:
            return f"Invalid naming_mode: {naming_mode}"
        if save_format not in FORMAT_OPTIONS:
            return f"Invalid save_format: {save_format}"
        if folder_policy not in FOLDER_POLICIES:
            return f"Invalid folder_policy: {folder_policy}"
        if conflict_policy not in CONFLICT_POLICIES:
            return f"Invalid conflict_policy: {conflict_policy}"
        try:
            quality_value = int(quality)
        except (TypeError, ValueError, OverflowError):
            return "quality must be an integer"
        if not 1 <= quality_value <= 100:
            return "quality must be between 1 and 100"
        try:
            seq_start_value = int(seq_start)
        except (TypeError, ValueError, OverflowError):
            return "seq_start must be an integer"
        if not 0 <= seq_start_value <= MAX_SEQ_START:
            return "seq_start must be between 0 and 999999"
        try:
            seq_digits_value = int(seq_digits)
        except (TypeError, ValueError, OverflowError):
            return "seq_digits must be an integer"
        if not 1 <= seq_digits_value <= 8:
            return "seq_digits must be between 1 and 8"
        template_error = validate_template(filename_template)
        if template_error:
            return template_error
        try:
            resolve_output_directory(output_root(), output_subfolder)
        except ValueError as error:
            return str(error)
        except Exception:
            # 输出目录由宿主提供；不可用时留到执行阶段给出可读错误。
            return True
        return True

    def save_images(
        self,
        images=None,
        output_subfolder="",
        naming_mode="keep",
        filename_prefix="",
        filename_suffix="",
        save_format=KEEP_FORMAT,
        quality=DEFAULT_QUALITY,
        folder_policy="fixed",
        filename_template=DEFAULT_TEMPLATE,
        seq_start=DEFAULT_SEQ_START,
        seq_digits=DEFAULT_SEQ_DIGITS,
        conflict_policy="increment",
        embed_workflow=True,
        filenames=None,
        prompt=None,
        extra_pnginfo=None,
    ):
        if images is None or getattr(images, "ndim", 0) != 4:
            raise ValueError(
                f"Invalid IMAGE tensor shape: {tuple(getattr(images, 'shape', ()))}"
            )
        channels = int(images.shape[-1])
        if channels not in (1, 3, 4):
            raise ValueError(f"Invalid IMAGE tensor shape: {tuple(images.shape)}")
        count = int(images.shape[0])
        if count <= 0:
            raise ValueError("No images to save")
        if naming_mode not in NAMING_MODES:
            raise ValueError(f"Invalid naming_mode: {naming_mode}")
        if folder_policy not in FOLDER_POLICIES:
            raise ValueError(f"Invalid folder_policy: {folder_policy}")
        if conflict_policy not in CONFLICT_POLICIES:
            raise ValueError(f"Invalid conflict_policy: {conflict_policy}")
        template_error = validate_template(filename_template)
        if template_error:
            raise ValueError(template_error)

        start = _int_param(seq_start, DEFAULT_SEQ_START, 0, MAX_SEQ_START)
        digits = _int_param(seq_digits, DEFAULT_SEQ_DIGITS, 1, 8)
        prefix = str(filename_prefix or "")
        suffix = str(filename_suffix or "")

        names = parse_source_names(filenames)
        if len(names) != count:
            names = [f"image_{index:05d}.png" for index in range(1, count + 1)]

        now = datetime.now()
        root = os.path.realpath(output_root())
        folder, subfolder = resolve_save_directory(
            root, output_subfolder, folder_policy, now
        )
        try:
            os.makedirs(folder, exist_ok=True)
        except OSError as error:
            raise ValueError(f"Cannot create the output folder: {error}") from error

        metadata = build_save_metadata(prompt, extra_pnginfo, embed_workflow)
        frame_height, frame_width = int(images.shape[1]), int(images.shape[2])
        used: set[str] = set()
        results = []
        sample = []
        total_bytes = 0
        meta_written = 0
        meta_skipped = 0
        for index in range(count):
            filename, format_name = destination_name(
                names[index],
                prefix,
                suffix,
                save_format,
                naming_mode=naming_mode,
                filename_template=filename_template,
                seq=start + index,
                seq_digits=digits,
                width=frame_width,
                height=frame_height,
                now=now,
            )
            pil_format = FORMAT_INFO[format_name][0]
            options = encode_options(format_name, quality)
            try:
                written, size, embedded = save_frame(
                    folder,
                    filename,
                    images[index],
                    pil_format,
                    options,
                    meta=metadata,
                    conflict_policy=conflict_policy,
                    used=used,
                )
            except OSError as error:
                raise ValueError(f"Cannot write {filename}: {error}") from error
            total_bytes += size
            if metadata:
                if embedded:
                    meta_written += 1
                else:
                    meta_skipped += 1
            if len(sample) < 3:
                sample.append(written)
            if len(results) < PREVIEW_LIMIT:
                results.append(
                    {"filename": written, "subfolder": subfolder, "type": "output"}
                )

        summary = {
            "subfolder": subfolder,
            "count": count,
            "total_bytes": total_bytes,
            "naming_sample": sample,
            "meta_written": meta_written,
            "meta_skipped": meta_skipped,
        }
        return {
            "ui": {"images": results, "wosai_batch_save": [summary]},
            "result": (folder, count),
        }


NODE_CLASS_MAPPINGS = {"WOSAI_BatchSaveImages": WOSAI_BatchSaveImages}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BatchSaveImages": "Batch Save Images"}
