"""Output-path validation, naming and frame writing for the WOSAI batch saver."""

from __future__ import annotations

import io
import json
import os
import re
import subprocess
import sys
from datetime import datetime
from typing import Any

from .batch_images import safe_folder_path
from .http_security import is_same_origin_request
from .save_meta import build_metadata, embed_metadata
from .save_naming import (
    DEFAULT_TEMPLATE,
    MAX_TEMPLATE_LENGTH,
    render_template_filename,
    sequence_text,
    stamp_text,
)
from .text_tools import MAX_ITEMS, normalize_text_items

KEEP_FORMAT = "keep"
# 保存格式名 -> (Pillow 格式名, 扩展名, 是否有损)
FORMAT_INFO: dict[str, tuple[str, str, bool]] = {
    "PNG": ("PNG", "png", False),
    "JPG": ("JPEG", "jpg", True),
    "WebP": ("WEBP", "webp", True),
    "BMP": ("BMP", "bmp", False),
    "TIFF": ("TIFF", "tif", False),
    "GIF": ("GIF", "gif", False),
}
FORMAT_OPTIONS: tuple[str, ...] = (KEEP_FORMAT, *FORMAT_INFO)
NAMING_MODES: tuple[str, ...] = (
    "keep",
    "prefix",
    "suffix",
    "seq",
    "stamp",
    "template",
)
FOLDER_POLICIES: tuple[str, ...] = ("fixed", "new_seq", "timestamp")
CONFLICT_POLICIES: tuple[str, ...] = ("increment", "overwrite")
SOURCE_FORMATS: dict[str, str] = {
    ".png": "PNG",
    ".jpg": "JPG",
    ".jpeg": "JPG",
    ".jfif": "JPG",
    ".webp": "WebP",
    ".bmp": "BMP",
    ".tif": "TIFF",
    ".tiff": "TIFF",
    ".gif": "GIF",
}
DEFAULT_QUALITY = 95
DEFAULT_SEQ_START = 1
DEFAULT_SEQ_DIGITS = 4
DEFAULT_BATCH_FOLDER = "batch"
MAX_NAME_LENGTH = 255
MAX_UNIQUE_ATTEMPTS = 1000
PREVIEW_LIMIT = 24
INVALID_NAME_CHARS = re.compile(r'[\\/:*?"<>|\r\n\t]+')


def normalize_subfolder(value: Any) -> str:
    """Normalize a user supplied output subfolder without resolving it."""

    text = str(value or "").strip().replace("\\", "/")
    while "//" in text:
        text = text.replace("//", "/")
    if text == "output":
        return ""
    if text.startswith("output/"):
        text = text[len("output/") :]
    return text[:-1] if text.endswith("/") else text


def is_invalid_name(name: Any) -> bool:
    """Reject empty, reserved, overlong or separator-bearing file names."""

    text = str(name or "")
    if not text or text in {".", ".."} or len(text) > MAX_NAME_LENGTH:
        return True
    if text.endswith((" ", ".")):
        return True
    if INVALID_NAME_CHARS.search(text) or any(ord(char) < 32 for char in text):
        return True
    is_reserved = getattr(os.path, "isreserved", None)
    return bool(is_reserved and is_reserved(text))


def resolve_output_directory(output_root: str, subfolder: Any) -> str:
    """Resolve a subfolder inside ``output_root`` without traversal or symlink escape."""

    if not output_root:
        raise ValueError("Output directory is unavailable")
    text = normalize_subfolder(subfolder)
    if any(is_invalid_name(part) for part in text.split("/") if part):
        raise ValueError("Output subfolder must be a valid relative path inside output")
    resolved = safe_folder_path(output_root, text)
    if resolved is None:
        raise ValueError("Output subfolder must stay inside the output directory")
    return resolved


def _relative_subfolder(root: str, folder: str) -> str:
    relative = os.path.relpath(folder, root)
    return "" if relative == "." else relative.replace("\\", "/")


def resolve_save_directory(
    output_root: str,
    subfolder: Any,
    folder_policy: Any = "fixed",
    now: datetime | None = None,
) -> tuple[str, str]:
    """Return ``(resolved folder, actual relative subfolder)`` for one run.

    ``new_seq`` and ``timestamp`` pick the first unused directory name so every
    run lands in its own folder; all candidates still pass the output-root
    traversal and symlink checks.
    """

    if folder_policy not in FOLDER_POLICIES:
        raise ValueError(f"Invalid folder_policy: {folder_policy}")
    if folder_policy == "fixed":
        folder = resolve_output_directory(output_root, subfolder)
        root = os.path.realpath(output_root)
        return folder, _relative_subfolder(root, folder)

    base = normalize_subfolder(subfolder) or DEFAULT_BATCH_FOLDER
    if any(is_invalid_name(part) for part in base.split("/") if part):
        raise ValueError("Output subfolder must be a valid relative path inside output")
    if folder_policy == "timestamp":
        stamp = (now or datetime.now()).strftime("%Y%m%d_%H%M%S")
        first = f"{base}_{stamp}"
    else:
        first = base
    candidates = [first] + [
        f"{first}_{attempt}" for attempt in range(1, MAX_UNIQUE_ATTEMPTS + 1)
    ]
    root = os.path.realpath(output_root)
    for candidate in candidates:
        folder = resolve_output_directory(root, candidate)
        if not os.path.lexists(folder):
            return folder, _relative_subfolder(root, folder)
    raise ValueError("Too many output folders share the same name")


def parse_source_names(value: Any) -> list[str]:
    """Parse newline separated source file names with bounded item and text length."""

    names: list[str] = []
    for item in normalize_text_items(value):
        for line in str(item).splitlines():
            text = line.strip()
            if text:
                names.append(text)
            if len(names) >= MAX_ITEMS:
                return names
    return names


def resolve_format(original: Any, save_format: str) -> tuple[str, str, str]:
    """Return ``(stem, extension with dot, Pillow format name)`` for one source."""

    name = str(original or "").replace("\\", "/").rsplit("/", 1)[-1]
    if is_invalid_name(name):
        raise ValueError(f"Invalid source file name: {original!r}")
    stem, extension = os.path.splitext(name)
    if save_format == KEEP_FORMAT:
        format_name = SOURCE_FORMATS.get(extension.lower())
        if format_name is None:
            raise ValueError(
                f"Cannot keep the format of {name!r}; choose an explicit save format"
            )
    elif save_format in FORMAT_INFO:
        format_name = save_format
        extension = f".{FORMAT_INFO[save_format][1]}"
    else:
        raise ValueError(f"Invalid save format: {save_format}")
    return stem, extension, format_name


def destination_name(
    original: Any,
    prefix: str,
    suffix: str,
    save_format: str,
    *,
    naming_mode: str | None = None,
    filename_template: str = DEFAULT_TEMPLATE,
    seq: int = DEFAULT_SEQ_START,
    seq_digits: Any = DEFAULT_SEQ_DIGITS,
    width: int = 0,
    height: int = 0,
    now: datetime | None = None,
) -> tuple[str, str]:
    """Return ``(filename, format_name)`` for one source name.

    ``naming_mode=None`` keeps the legacy ``prefix + stem + suffix`` behavior.
    """

    stem, extension, format_name = resolve_format(original, save_format)
    if naming_mode is None:
        body = f"{prefix}{stem}{suffix}"
    elif naming_mode == "keep":
        body = stem
    elif naming_mode == "prefix":
        body = f"{prefix}{stem}"
    elif naming_mode == "suffix":
        body = f"{stem}{suffix}"
    elif naming_mode == "seq":
        body = f"{stem}_{sequence_text(seq, seq_digits)}"
    elif naming_mode == "stamp":
        body = f"{stem}_{stamp_text(now)}"
    elif naming_mode == "template":
        body = render_template_filename(
            filename_template,
            stem=stem,
            seq=seq,
            digits=seq_digits,
            dt=now,
            width=width,
            height=height,
            ext=FORMAT_INFO[format_name][1],
        )
    else:
        raise ValueError(f"Invalid naming_mode: {naming_mode}")
    filename = f"{body}{extension}"
    if is_invalid_name(filename):
        raise ValueError(f"Invalid output file name: {filename!r}")
    return filename, format_name


def encode_options(format_name: str, quality: Any) -> dict[str, Any]:
    """Return Pillow save options with format specific optimizations."""

    if format_name == "PNG":
        return {"optimize": True}
    if format_name == "TIFF":
        return {"compression": "tiff_lzw"}
    if format_name == "GIF":
        return {"optimize": True}
    if format_name in ("JPG", "WebP"):
        try:
            value = int(quality)
        except (TypeError, ValueError, OverflowError):
            value = DEFAULT_QUALITY
        clamped = max(1, min(100, value))
        if format_name == "JPG":
            return {"quality": clamped, "optimize": True, "progressive": True}
        return {"quality": clamped, "method": 4}
    return {}


def _open_unique(folder: str, filename: str) -> tuple[Any, str]:
    """Open a new file exclusively so an existing image is never overwritten."""

    stem, extension = os.path.splitext(filename)
    path = os.path.join(folder, filename)
    attempt = 0
    while attempt <= MAX_UNIQUE_ATTEMPTS:
        try:
            return open(path, "xb"), path
        except FileExistsError:
            attempt += 1
            path = os.path.join(folder, f"{stem}_{attempt:03d}{extension}")
    raise ValueError("Too many files share the same name in the output folder")


def _write_bytes(
    folder: str,
    filename: str,
    data: bytes,
    conflict_policy: str,
    used: set[str],
) -> tuple[str, int]:
    """Write encoded bytes and return ``(written basename, byte size)``."""

    key = os.path.normcase(filename)
    if conflict_policy == "overwrite" and key not in used:
        path = os.path.join(folder, filename)
        if os.path.lexists(path):
            if os.path.islink(path) or not os.path.isfile(path):
                raise ValueError(
                    "Refusing to overwrite a linked or non-regular output file"
                )
        real_folder = os.path.realpath(folder)
        try:
            if os.path.commonpath([real_folder, os.path.realpath(path)]) != real_folder:
                raise ValueError("Refusing to write outside the output folder")
        except ValueError as error:
            raise ValueError("Refusing to write outside the output folder") from error
        with open(path, "wb") as stream:
            stream.write(data)
        used.add(key)
        return filename, len(data)

    stream, path = _open_unique(folder, filename)
    try:
        with stream:
            stream.write(data)
    except BaseException:
        try:
            os.unlink(path)
        except OSError:
            pass
        raise
    written = os.path.basename(path)
    used.add(os.path.normcase(written))
    return written, len(data)


def _encode_pil(image: Any, pil_format: str, options: dict[str, Any]) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, format=pil_format, **options)
    return buffer.getvalue()


def _composite_on_white(rgba: Any) -> Any:
    from PIL import Image

    background = Image.new("RGB", rgba.size, (255, 255, 255))
    background.paste(rgba, mask=rgba.getchannel("A"))
    return background


def _encode_gif(rgba: Any, options: dict[str, Any]) -> bytes:
    with rgba.getchannel("A") as alpha, rgba.convert("RGB") as rgb:
        if alpha.getextrema()[0] >= 128:
            with rgb.quantize(colors=256) as palette_image:
                return _encode_pil(palette_image, "GIF", options)
        # 保留一个调色板索引给透明像素，避免同色不透明像素被一并透明化。
        with rgb.quantize(colors=255) as palette_image:
            palette = palette_image.getpalette()
            palette_image.putpalette(palette + [0] * (768 - len(palette)))
            with alpha.point([255] * 128 + [0] * 128) as transparent:
                palette_image.paste(255, mask=transparent)
            return _encode_pil(
                palette_image,
                "GIF",
                {**options, "transparency": 255, "optimize": False},
            )


def _encode_frame(
    frame: Any,
    pil_format: str,
    options: dict[str, Any],
    meta: dict[str, str] | None,
) -> tuple[bytes, bool]:
    import numpy as np
    from PIL import Image

    if getattr(frame, "ndim", 0) != 3:
        raise ValueError(f"Invalid image frame shape: {tuple(getattr(frame, 'shape', ()))}")
    channels = int(frame.shape[2])
    if channels not in (1, 3, 4):
        raise ValueError(f"Unsupported channel count: {channels}")
    pixels = frame.detach().cpu().float().clamp(0, 1).mul(255).round().byte().numpy()
    if channels == 1:
        pixels = np.repeat(pixels, 3, axis=2)
    extension = {
        "PNG": "png",
        "JPEG": "jpg",
        "WEBP": "webp",
        "BMP": "bmp",
        "TIFF": "tif",
        "GIF": "gif",
    }[pil_format]
    if channels == 3:
        with Image.fromarray(pixels) as image:
            data = _encode_pil(image, pil_format, options)
    elif channels == 4:
        with Image.fromarray(pixels) as rgba:
            if pil_format == "GIF":
                data = _encode_gif(rgba, options)
            elif pil_format in ("JPEG", "BMP"):
                with _composite_on_white(rgba) as rgb:
                    data = _encode_pil(rgb, pil_format, options)
            else:
                data = _encode_pil(rgba, pil_format, options)
    else:
        raise ValueError(f"Unsupported channel count: {channels}")
    if not meta:
        return data, False
    return embed_metadata(data, extension, meta)


def save_frame(
    folder: str,
    filename: str,
    frame: Any,
    pil_format: str,
    options: dict[str, Any],
    *,
    meta: dict[str, str] | None = None,
    conflict_policy: str = "increment",
    used: set[str] | None = None,
) -> tuple[str, int, bool]:
    """Write one ``[H, W, C]`` frame; return ``(written name, byte size, meta embedded)``."""

    if conflict_policy not in CONFLICT_POLICIES:
        raise ValueError(f"Invalid conflict_policy: {conflict_policy}")
    data, embedded = _encode_frame(frame, pil_format, options, meta)
    written, size = _write_bytes(
        folder, filename, data, conflict_policy, used if used is not None else set()
    )
    return written, size, embedded


def build_save_metadata(
    prompt: Any, extra_pnginfo: Any, embed_workflow: Any
) -> dict[str, str]:
    """Return workflow metadata only when embedding is enabled."""

    if not embed_workflow:
        return {}
    return build_metadata(prompt, extra_pnginfo)


def validate_template(value: Any) -> str | None:
    """Return an error message when the template is unusable."""

    if value is None:
        return None
    text = str(value)
    if len(text) > MAX_TEMPLATE_LENGTH:
        return "filename_template is too long"
    return None


def output_root() -> str:
    """Return ComfyUI's output directory."""

    import folder_paths

    return folder_paths.get_output_directory()


def open_directory(path: str) -> None:
    """Open a directory in the host file manager."""

    if os.name == "nt":
        os.startfile(path)  # type: ignore[attr-defined]  # Windows-only API
    elif sys.platform == "darwin":
        subprocess.Popen(["open", path])
    else:
        subprocess.Popen(["xdg-open", path])


def setup_routes() -> None:
    """Register the output-folder route on PromptServer."""

    from aiohttp import web
    from server import PromptServer

    routes = PromptServer.instance.routes

    @routes.post("/wosai/batch_save/open_output")
    async def wosai_open_output(request: Any) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "cross-origin request rejected"}, status=403)
        try:
            chunks: list[bytes] = []
            remaining = 4097
            while remaining:
                chunk = await request.content.read(remaining)
                if not chunk:
                    break
                chunks.append(chunk)
                remaining -= len(chunk)
            raw_body = b"".join(chunks)
            if len(raw_body) > 4096:
                return web.json_response({"error": "payload too large"}, status=413)
            body = json.loads(raw_body.decode("utf-8")) if raw_body else {}
        except (ValueError, RecursionError):
            return web.json_response({"error": "invalid request"}, status=400)
        if not isinstance(body, dict):
            return web.json_response({"error": "invalid request"}, status=400)
        subfolder = body.get("subfolder", "")
        if not isinstance(subfolder, str):
            return web.json_response({"error": "invalid request"}, status=400)
        try:
            folder = resolve_output_directory(output_root(), subfolder)
        except ValueError:
            return web.json_response({"error": "invalid output subfolder"}, status=400)
        except Exception:
            return web.json_response({"error": "output directory is unavailable"}, status=500)
        if not os.path.isdir(folder):
            return web.json_response({"error": "output folder does not exist"}, status=404)
        try:
            open_directory(folder)
        except Exception:
            return web.json_response({"error": "could not open output folder"}, status=500)
        return web.json_response({"opened": True, "path": folder})
