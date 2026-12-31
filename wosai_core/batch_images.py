"""Folder scanning, listing and thumbnail helpers for the WOSAI batch image loader."""

from __future__ import annotations

import json
import os
import re
import threading
from collections import OrderedDict
from io import BytesIO
from typing import Any

from .http_security import is_same_origin_request

SOURCES = ("input", "output", "local")
LOCAL_SOURCE = "local"
SORTS = ("name", "newest first", "oldest first")
IMAGE_FILTERS: dict[str, frozenset[str]] = {
    "All": frozenset({".png", ".jpg", ".jpeg", ".bmp", ".gif", ".webp", ".tiff", ".tif"}),
    "JPG": frozenset({".jpg", ".jpeg"}),
    "PNG": frozenset({".png"}),
    "BMP": frozenset({".bmp"}),
    "GIF": frozenset({".gif"}),
    "TIFF": frozenset({".tiff", ".tif"}),
    "WEBP": frozenset({".webp"}),
    "JPG+PNG": frozenset({".jpg", ".jpeg", ".png"}),
}
FILTER_OPTIONS = tuple(IMAGE_FILTERS)
MAX_FOLDER_IMAGES = 5000
_THUMB_BACK = (27, 35, 38)
_THUMB_LIMIT = 256
_THUMB_BYTES_LIMIT = 24 * 1024 * 1024
_THUMBS: "OrderedDict[tuple, bytes]" = OrderedDict()
_THUMBS_BYTES = 0
_THUMBS_LOCK = threading.Lock()


def natural_key(name: Any) -> list:
    """Sort photo_2 before photo_10, case-insensitive."""

    return [
        int(part) if part.isdigit() else part.casefold()
        for part in re.split(r"(\d+)", str(name))
    ]


def filter_extensions(option: Any) -> frozenset[str]:
    """Return supported extensions for a Goohai-style filter option."""

    return IMAGE_FILTERS.get(str(option or "All"), IMAGE_FILTERS["All"])


def safe_folder_path(input_dir: str, folder: Any) -> str | None:
    """Resolve a relative folder inside ``input_dir`` without traversal or symlink escape."""

    if not input_dir:
        return None
    folder_text = str(folder or "").replace("\\", "/").strip()
    if len(folder_text) > 1024 or any(ord(char) < 32 for char in folder_text):
        return None
    if re.match(r"^[A-Za-z]:", folder_text):
        return None
    if ".." in [part for part in folder_text.split("/") if part]:
        return None
    if folder_text.startswith("/") or os.path.isabs(folder_text):
        return None
    try:
        root = os.path.realpath(input_dir)
        candidate = os.path.abspath(os.path.join(input_dir, folder_text)) if folder_text else root
        if os.path.islink(candidate):
            return None
        real_candidate = os.path.realpath(candidate)
        if os.path.commonpath([root, real_candidate]) != root:
            return None
    except (OSError, ValueError):
        return None
    return real_candidate


def resolve_local_folder(value: Any) -> str | None:
    """Validate an absolute local directory path (any drive) for the local source.

    本机来源允许选择任意盘符的绝对路径，但仍拒绝相对路径、盘符相对路径、
    控制字符、过长路径与 ``..`` 片段；返回 realpath 供后续扫描/缩略图使用。
    """

    text = str(value or "").strip()
    if not text or len(text) > 1024 or any(ord(char) < 32 for char in text):
        return None
    normalized = text.replace("\\", "/")
    if any(part == ".." for part in normalized.split("/")):
        return None
    if os.name == "nt":
        if not (
            re.match(r"^[A-Za-z]:/", normalized)
            or normalized.startswith("//")
        ):
            return None
    elif not normalized.startswith("/"):
        return None
    try:
        real = os.path.realpath(normalized)
    except (OSError, ValueError):
        return None
    return real if os.path.isdir(real) else None


def desktop_directories() -> list[str]:
    """Return existing desktop directory candidates (known folder first)."""

    candidates: list[str] = []
    if os.name == "nt":
        try:
            import ctypes

            buffer = ctypes.create_unicode_buffer(32768)
            # CSIDL_DESKTOPDIRECTORY 支持被 OneDrive 重定向后的真实桌面路径
            result = ctypes.windll.shell32.SHGetFolderPathW(
                None, 0x0010, None, 0, buffer
            )
            if result == 0 and buffer.value:
                candidates.append(buffer.value)
        except Exception:
            pass
    else:
        configured = os.environ.get("XDG_DESKTOP_DIR", "").strip()
        if configured:
            candidates.append(os.path.expanduser(configured))
    home = os.path.expanduser("~")
    candidates.extend(
        [
            os.path.join(home, "Desktop"),
            os.path.join(home, "OneDrive", "Desktop"),
            os.path.join(home, "桌面"),
        ]
    )
    seen: set[str] = set()
    found: list[str] = []
    for candidate in candidates:
        try:
            real = os.path.realpath(candidate)
        except (OSError, ValueError):
            continue
        key = os.path.normcase(real)
        if key in seen or not os.path.isdir(real):
            continue
        seen.add(key)
        found.append(real)
    return found


def resolve_desktop_folder(name: Any, desktop_dirs: list[str] | None = None) -> str | None:
    """Resolve a dropped folder name to a real child directory on the user's desktop."""

    text = str(name or "").strip()
    if (
        not text
        or len(text) > 255
        or text in {".", ".."}
        or any(ord(char) < 32 for char in text)
        or any(char in text for char in ("/", "\\", ":", "\x00"))
    ):
        return None
    roots = desktop_directories() if desktop_dirs is None else desktop_dirs
    for desktop in roots:
        try:
            real_desktop = os.path.realpath(str(desktop))
            if not os.path.isdir(real_desktop):
                continue
            candidate = os.path.join(real_desktop, text)
            if os.path.islink(candidate) or not os.path.isdir(candidate):
                continue
            real_candidate = os.path.realpath(candidate)
            if os.path.normcase(os.path.dirname(real_candidate)) != os.path.normcase(real_desktop):
                continue
            return real_candidate
        except (OSError, ValueError):
            continue
    return None


def list_local_drives() -> list[str]:
    """Return available local drive roots for the folder browser (any drive)."""

    if os.name != "nt":
        return ["/"] if os.path.isdir("/") else []
    drives: list[str] = []
    for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ":
        root = f"{letter}:/"
        try:
            if os.path.isdir(root):
                drives.append(root)
        except OSError:
            continue
    return drives


def list_folder_pictures(
    input_dir: str,
    folder: Any = "",
    *,
    image_filter: Any = "All",
    include_subfolders: bool = True,
    sort: Any = "name",
    limit: int = MAX_FOLDER_IMAGES,
) -> list[dict]:
    """Return sorted pictures with root-relative POSIX names, mtimes and sizes."""

    base = safe_folder_path(input_dir, folder)
    if base is None or not os.path.isdir(base):
        return []
    root = os.path.realpath(input_dir)
    extensions = filter_extensions(image_filter)
    cap = max(0, int(limit))
    if cap == 0:
        return []
    found: list[dict] = []
    if include_subfolders:
        walker = os.walk(base, followlinks=False)
    else:
        try:
            first = next(os.walk(base, followlinks=False))
        except StopIteration:
            return []
        walker = [first]
    for dirpath, dirnames, filenames in walker:
        dirnames[:] = sorted(
            name
            for name in dirnames
            if not name.startswith(".") and not os.path.islink(os.path.join(dirpath, name))
        )
        for filename in sorted(filenames):
            if filename.startswith("."):
                continue
            if os.path.splitext(filename)[1].lower() not in extensions:
                continue
            full = os.path.join(dirpath, filename)
            if os.path.islink(full):
                continue
            real_full = os.path.realpath(full)
            try:
                if os.path.commonpath([root, real_full]) != root:
                    continue
                if not os.path.isfile(real_full):
                    continue
                stat = os.stat(real_full)
            except OSError:
                continue
            found.append(
                {
                    "name": os.path.relpath(real_full, root).replace("\\", "/"),
                    "mtime": float(stat.st_mtime),
                    "size": int(stat.st_size),
                    "version": f"{int(stat.st_mtime_ns)}-{int(stat.st_size)}",
                }
            )
            if len(found) >= cap:
                break
        if len(found) >= cap:
            break
    if sort == "newest first":
        found.sort(key=lambda item: (-item["mtime"], natural_key(item["name"])))
    elif sort == "oldest first":
        found.sort(key=lambda item: (item["mtime"], natural_key(item["name"])))
    else:
        found.sort(key=lambda item: natural_key(item["name"]))
    return found[:cap]


def list_folder_images(
    input_dir: str,
    folder: Any = "",
    *,
    image_filter: Any = "All",
    include_subfolders: bool = True,
    sort: Any = "name",
    limit: int = MAX_FOLDER_IMAGES,
) -> list[str]:
    """Return sorted input-relative POSIX paths for images found in ``folder``."""

    return [
        item["name"]
        for item in list_folder_pictures(
            input_dir,
            folder,
            image_filter=image_filter,
            include_subfolders=include_subfolders,
            sort=sort,
            limit=limit,
        )
    ]


def list_subfolders(input_dir: str, folder: Any = "") -> list[str]:
    """Return natural-sorted child folder names below ``folder``."""

    base = safe_folder_path(input_dir, folder)
    if base is None or not os.path.isdir(base):
        return []
    names = []
    try:
        entries = list(os.scandir(base))
    except OSError:
        return []
    for entry in entries:
        if entry.name.startswith(".") or entry.is_symlink():
            continue
        try:
            if entry.is_dir(follow_symlinks=False):
                names.append(entry.name)
        except OSError:
            continue
    return sorted(names, key=natural_key)


def parse_picked(text: Any) -> list[str] | None:
    """Parse the picked-picture widget; ``None`` means every picture."""

    raw = str(text or "").strip()
    if not raw:
        return None
    try:
        value = json.loads(raw)
    except ValueError as error:
        raise ValueError("picked pictures list is invalid") from error
    if not isinstance(value, list) or not all(isinstance(item, str) for item in value):
        raise ValueError("picked pictures list is invalid")
    names = [item.replace("\\", "/") for item in value]
    return list(dict.fromkeys(names))


def choose_pictures(pictures: list[dict], picked: list[str] | None) -> list[dict]:
    """Filter listed pictures by the picked names while keeping folder order."""

    if not pictures:
        return []
    if picked is None:
        return list(pictures)
    if not picked:
        raise ValueError("No pictures are picked")
    wanted = set(picked)
    chosen = [item for item in pictures if item["name"] in wanted]
    if not chosen:
        raise ValueError("None of the picked pictures are in the folder")
    return chosen


def output_name(relative: Any) -> str:
    """File name stem for saving; nested folders become underscores."""

    name = str(relative or "").replace("\\", "/")
    leaf = name.rsplit("/", 1)[-1]
    stem = name.rsplit(".", 1)[0] if "." in leaf else name
    return stem.replace("/", "_")


def _has_see_through(frame) -> bool:
    return frame.mode in ("RGBA", "LA", "PA") or (
        frame.mode == "P" and "transparency" in frame.info
    )


def thumbnail(path: Any, edge: int = 160) -> bytes:
    """Render a small JPEG thumbnail, cached in a bounded LRU."""

    global _THUMBS_BYTES
    from PIL import Image, ImageOps

    edge = max(48, min(512, int(edge)))
    real = os.path.realpath(str(path))
    stat = os.stat(real)
    key = (real, int(stat.st_mtime_ns), int(stat.st_size), edge)
    with _THUMBS_LOCK:
        hit = _THUMBS.get(key)
        if hit is not None:
            _THUMBS.move_to_end(key)
            return hit
    with Image.open(real) as source:
        try:
            source.draft("RGB", (edge * 2, edge * 2))
        except Exception:
            pass
        frame = ImageOps.exif_transpose(source)
        if frame.mode == "I":
            frame = frame.point(lambda value: value * (1 / 255))
        if _has_see_through(frame):
            rgba = frame.convert("RGBA")
            rgba.thumbnail((edge, edge), Image.Resampling.LANCZOS)
            small = Image.new("RGB", rgba.size, _THUMB_BACK)
            small.paste(rgba, (0, 0), rgba)
        else:
            small = frame.convert("RGB")
            small.thumbnail((edge, edge), Image.Resampling.LANCZOS)
    out = BytesIO()
    small.save(out, format="JPEG", quality=82)
    data = out.getvalue()
    with _THUMBS_LOCK:
        if key not in _THUMBS:
            _THUMBS[key] = data
            _THUMBS_BYTES += len(data)
            while len(_THUMBS) > _THUMB_LIMIT or (
                _THUMBS_BYTES > _THUMB_BYTES_LIMIT and len(_THUMBS) > 1
            ):
                _, old = _THUMBS.popitem(last=False)
                _THUMBS_BYTES -= len(old)
    return data


def _source_root(source: Any) -> str:
    import folder_paths

    source_text = str(source or "input")
    if source_text not in SOURCES:
        raise ValueError(f"Invalid source: {source_text}")
    try:
        getter = (
            folder_paths.get_output_directory
            if source_text == "output"
            else folder_paths.get_input_directory
        )
        return getter()
    except (AttributeError, TypeError):
        return ""


def _picture_path(root: str, name: Any) -> str | None:
    path = safe_folder_path(root, name)
    if path is None or not os.path.isfile(path):
        return None
    if os.path.splitext(path)[1].lower() not in IMAGE_FILTERS["All"]:
        return None
    return path


def setup_routes() -> None:
    """Register list/folders/thumbnail routes on PromptServer."""

    from aiohttp import web
    from server import PromptServer

    routes = PromptServer.instance.routes

    def query(request: web.Request, name: str) -> str:
        return str(request.rel_url.query.get(name, "")).strip()

    def source_and_root(request: web.Request):
        source = query(request, "source") or "input"
        if source not in SOURCES:
            raise ValueError(f"Invalid source: {source}")
        if source == LOCAL_SOURCE:
            raise ValueError("Local source requires an absolute folder")
        root = _source_root(source)
        if not root:
            raise ValueError("Source directory is unavailable")
        return source, root

    def request_root(request: web.Request, folder: str):
        """Resolve (source, root, folder_rel) for list/folders.

        ``local`` 来源允许任意盘符的绝对目录，此时 folder 即根目录本身，
        扫描以该绝对目录为根，后续图片名仍是相对于它的相对路径。
        """

        source = query(request, "source") or "input"
        if source not in SOURCES:
            raise ValueError(f"Invalid source: {source}")
        if source == LOCAL_SOURCE:
            root = resolve_local_folder(folder)
            if root is None:
                raise ValueError("Invalid folder path")
            return source, root, ""
        root = _source_root(source)
        if not root:
            raise ValueError("Source directory is unavailable")
        if folder:
            resolved = safe_folder_path(root, folder)
            if resolved is None or not os.path.isdir(resolved):
                raise ValueError("Invalid folder path")
        return source, root, folder

    @routes.get("/wosai/batch_images/resolve_folder")
    async def wosai_batch_images_resolve_folder(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "Cross-origin request rejected"}, status=403)
        name = query(request, "name")
        if (
            not name
            or len(name) > 255
            or name in {".", ".."}
            or any(ord(char) < 32 for char in name)
            or any(char in name for char in ("/", "\\", ":", "\x00"))
        ):
            return web.json_response({"error": "Invalid folder name"}, status=400)
        try:
            path = resolve_desktop_folder(name)
        except Exception:
            path = None
        return web.json_response({"name": name, "path": path})

    @routes.get("/wosai/batch_images/list")
    async def wosai_batch_images_list(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "Cross-origin request rejected"}, status=403)
        folder = query(request, "folder")
        image_filter = query(request, "filter") or "All"
        sort = query(request, "sort") or "name"
        subfolders_raw = query(request, "subfolders") or "1"
        include_subfolders = subfolders_raw.strip().lower() not in {
            "0",
            "false",
            "off",
            "no",
        }
        if image_filter not in IMAGE_FILTERS:
            return web.json_response({"error": "Invalid image filter"}, status=400)
        if sort not in SORTS:
            return web.json_response({"error": "Invalid sort order"}, status=400)
        try:
            source, root, folder_rel = request_root(request, folder)
            pictures = list_folder_pictures(
                root,
                folder_rel,
                image_filter=image_filter,
                include_subfolders=include_subfolders,
                sort=sort,
            )
        except ValueError as error:
            return web.json_response({"error": str(error)}, status=400)
        names = [item["name"] for item in pictures]
        return web.json_response(
            {
                "source": source,
                "folder": folder,
                "filter": image_filter,
                "subfolders": include_subfolders,
                "sort": sort,
                "images": names,
                "pictures": [
                    {"name": item["name"], "v": item["version"]} for item in pictures
                ],
                "total": len(names),
                "full": len(names) >= MAX_FOLDER_IMAGES,
            }
        )

    @routes.get("/wosai/batch_images/folders")
    async def wosai_batch_images_folders(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "Cross-origin request rejected"}, status=403)
        folder = query(request, "folder")
        source = query(request, "source") or "input"
        if source not in SOURCES:
            return web.json_response({"error": f"Invalid source: {source}"}, status=400)
        try:
            if source == LOCAL_SOURCE:
                # 空目录表示展示可用盘符列表；否则列出该绝对目录的子文件夹
                if not folder:
                    return web.json_response(
                        {
                            "source": source,
                            "folder": "",
                            "folders": list_local_drives(),
                            "roots": True,
                        }
                    )
                resolved = resolve_local_folder(folder)
                if resolved is None:
                    raise ValueError("Invalid folder path")
                folders = list_subfolders(resolved, "")
                return web.json_response(
                    {"source": source, "folder": folder, "folders": folders}
                )
            _, root, folder_rel = request_root(request, folder)
            folders = list_subfolders(root, folder_rel)
        except ValueError as error:
            return web.json_response({"error": str(error)}, status=400)
        return web.json_response({"source": source, "folder": folder, "folders": folders})

    @routes.get("/wosai/batch_images/thumb")
    async def wosai_batch_images_thumb(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "Cross-origin request rejected"}, status=403)
        name = query(request, "name")
        source = query(request, "source") or "input"
        if source not in SOURCES:
            return web.json_response({"error": f"Invalid source: {source}"}, status=400)
        if source == LOCAL_SOURCE:
            root = resolve_local_folder(query(request, "folder"))
            if root is None:
                return web.json_response({"error": "Invalid folder path"}, status=400)
        else:
            try:
                _, root = source_and_root(request)
            except ValueError as error:
                return web.json_response({"error": str(error)}, status=400)
        path = _picture_path(root, name)
        if path is None:
            return web.json_response({"error": "No such picture"}, status=404)
        try:
            edge = int(query(request, "size") or 160)
        except ValueError:
            edge = 160
        try:
            data = thumbnail(path, edge)
        except Exception:
            return web.json_response({"error": "Cannot render thumbnail"}, status=415)
        return web.Response(
            body=data,
            content_type="image/jpeg",
            headers={"Cache-Control": "private, max-age=86400"},
        )
