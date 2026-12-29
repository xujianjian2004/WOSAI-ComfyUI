"""Original WOSAI video upload and metadata helpers with strict path/type guards."""

from __future__ import annotations

import os
import re
from typing import Any

from .http_security import is_same_origin_request

VIDEO_EXTENSIONS = frozenset({".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v"})
MAX_VIDEO_BYTES = 512 * 1024 * 1024
MAX_VIDEOS = 512
UPLOAD_SUBFOLDER = "wosai_videos"
_SAFE_CHARS = re.compile(r"[^A-Za-z0-9._\- ]")


def sanitize_video_name(filename: Any) -> str | None:
    """Return a safe basename with an allowed video extension, or ``None``."""

    if not isinstance(filename, str):
        return None
    if ".." in filename or "/" in filename or "\\" in filename:
        return None
    base = filename.strip()
    if not base or base.startswith("."):
        return None
    stem, ext = os.path.splitext(base)
    if ext.lower() not in VIDEO_EXTENSIONS:
        return None
    clean_stem = _SAFE_CHARS.sub("_", stem).strip(" .")
    if not clean_stem:
        return None
    clean_stem = clean_stem[:160]
    return f"{clean_stem}{ext.lower()}"


def safe_video_path(input_dir: str, relative: Any) -> str | None:
    """Resolve a relative video path inside ``input_dir`` without traversal."""

    if not isinstance(relative, str) or not relative.strip():
        return None
    relative = relative.replace("\\", "/").strip()
    if relative.startswith("/") or ".." in relative.split("/"):
        return None
    root = os.path.abspath(input_dir)
    candidate = os.path.abspath(os.path.join(root, relative))
    try:
        if os.path.commonpath([root, candidate]) != root:
            return None
    except ValueError:
        return None
    if os.path.splitext(candidate)[1].lower() not in VIDEO_EXTENSIONS:
        return None
    return candidate


def unique_video_path(directory: str, name: str) -> str:
    """Pick a non-colliding path for ``name`` inside ``directory``."""

    base, ext = os.path.splitext(name)
    candidate = os.path.join(directory, name)
    for index in range(1, 1000):
        if not os.path.exists(candidate):
            return candidate
        candidate = os.path.join(directory, f"{base} ({index}){ext}")
    return os.path.join(directory, f"{base} (overflow){ext}")


def list_input_videos(input_dir: str, *, limit: int = MAX_VIDEOS) -> list[str]:
    """List video files under ``input_dir`` as sorted relative POSIX paths."""

    if not input_dir or not os.path.isdir(input_dir):
        return []
    root = os.path.abspath(input_dir)
    found: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            name for name in dirnames
            if not os.path.islink(os.path.join(dirpath, name)) and not name.startswith(".")
        )
        for name in sorted(filenames):
            full = os.path.join(dirpath, name)
            if os.path.islink(full):
                continue
            if os.path.splitext(name)[1].lower() not in VIDEO_EXTENSIONS:
                continue
            relative = os.path.relpath(full, root).replace("\\", "/")
            found.append(relative)
            if len(found) >= limit:
                return found
    return found


def probe_video(path: str) -> dict[str, float | int]:
    """Probe video metadata via optional OpenCV; return zeros when unavailable."""

    result: dict[str, float | int] = {
        "fps": 0.0,
        "frame_count": 0,
        "duration": 0.0,
        "width": 0,
        "height": 0,
    }
    if not path or not os.path.isfile(path):
        return result
    try:
        import cv2
    except ImportError:
        return result

    capture = cv2.VideoCapture(path)
    try:
        if not capture.isOpened():
            return result
        fps = float(capture.get(cv2.CAP_PROP_FPS) or 0.0)
        frames = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        if fps < 0 or frames < 0 or width < 0 or height < 0:
            return result
        result.update(
            fps=round(fps, 3),
            frame_count=frames,
            duration=round(frames / fps, 3) if fps > 0 else 0.0,
            width=width,
            height=height,
        )
    finally:
        capture.release()
    return result


def setup_routes() -> None:
    """Register the local ``/wosai/video_upload`` endpoint on PromptServer."""

    from aiohttp import web
    from server import PromptServer

    import folder_paths

    routes = PromptServer.instance.routes

    @routes.post("/wosai/video_upload")
    async def wosai_video_upload(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response({"error": "Cross-origin upload rejected"}, status=403)
        try:
            post = await request.post()
        except Exception:
            return web.json_response({"error": "Invalid multipart payload"}, status=400)
        upload = post.get("video")
        file_obj = getattr(upload, "file", None)
        if file_obj is None:
            return web.json_response({"error": "Missing video field"}, status=400)
        name = sanitize_video_name(getattr(upload, "filename", ""))
        if name is None:
            return web.json_response({"error": "Unsupported video extension"}, status=400)
        content = file_obj.read(MAX_VIDEO_BYTES + 1)
        if not content:
            return web.json_response({"error": "Empty video file"}, status=400)
        if len(content) > MAX_VIDEO_BYTES:
            return web.json_response({"error": "Video exceeds size limit"}, status=413)

        target_dir = os.path.abspath(
            os.path.join(folder_paths.get_input_directory(), UPLOAD_SUBFOLDER)
        )
        os.makedirs(target_dir, exist_ok=True)
        final_path = unique_video_path(target_dir, name)
        tmp_path = f"{final_path}.tmp"
        try:
            with open(tmp_path, "wb") as handle:
                handle.write(content)
            os.replace(tmp_path, final_path)
        except OSError as error:
            try:
                os.remove(tmp_path)
            except OSError:
                pass
            return web.json_response({"error": f"Failed to store video: {error}"}, status=500)

        return web.json_response(
            {
                "name": os.path.basename(final_path),
                "subfolder": UPLOAD_SUBFOLDER,
                "type": "input",
                "path": f"{UPLOAD_SUBFOLDER}/{os.path.basename(final_path)}",
                "size": len(content),
            }
        )
