"""Helpers and metadata route for the WOSAI video upload loader."""

from __future__ import annotations

import os
import re
from typing import Any

from .http_security import is_same_origin_request

VIDEO_EXTENSIONS = frozenset({".mp4", ".mov", ".webm", ".mkv", ".avi", ".m4v", ".gif"})
UPLOAD_SUBFOLDER = "wosai_video_uploads"
MAX_VIDEOS = 512

_AUDIO_STREAM_RE = re.compile(r",\s*(\d+)\s*Hz,\s*([A-Za-z0-9.]+)")
_AUDIO_LAYOUT_CHANNELS = {
    "mono": 1,
    "stereo": 2,
    "2.1": 3,
    "3.0": 3,
    "4.0": 4,
    "quad": 4,
    "5.0": 5,
    "5.1": 6,
    "6.1": 7,
    "7.1": 8,
}


def parse_audio_stream_info(
    stderr: Any,
    *,
    default_rate: int = 44100,
    default_channels: int = 2,
) -> tuple[int, int]:
    """Parse sample rate and channel count from ffmpeg stream info on stderr."""

    text = (
        stderr.decode("utf-8", errors="ignore")
        if isinstance(stderr, (bytes, bytearray))
        else str(stderr or "")
    )
    match = _AUDIO_STREAM_RE.search(text)
    if match is None:
        return default_rate, default_channels
    try:
        rate = int(match.group(1))
    except (TypeError, ValueError):
        rate = default_rate
    layout = match.group(2).lower()
    channels = _AUDIO_LAYOUT_CHANNELS.get(layout, default_channels)
    return (rate if rate > 0 else default_rate, channels)


def list_input_videos(input_dir: str, *, limit: int = MAX_VIDEOS) -> list[str]:
    """List video files under ``input_dir`` as sorted relative POSIX paths."""

    if not input_dir or not os.path.isdir(input_dir):
        return []
    root = os.path.abspath(input_dir)
    found: list[str] = []
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = sorted(
            name
            for name in dirnames
            if not os.path.islink(os.path.join(dirpath, name))
            and not name.startswith(".")
        )
        for name in sorted(filenames):
            if name.startswith("."):
                continue
            full = os.path.join(dirpath, name)
            if os.path.islink(full):
                continue
            if os.path.splitext(name)[1].lower() not in VIDEO_EXTENSIONS:
                continue
            found.append(os.path.relpath(full, root).replace("\\", "/"))
            if len(found) >= limit:
                return found
    return found


def safe_video_path(input_dir: str, relative: Any) -> str | None:
    """Resolve a relative video path inside ``input_dir`` without traversal/symlink escape."""

    if not isinstance(relative, str) or not relative.strip():
        return None
    relative = relative.replace("\\", "/").strip()
    if (
        not input_dir
        or len(relative) > 1024
        or any(ord(char) < 32 for char in relative)
        or relative.startswith("/")
        or os.path.isabs(relative)
        or re.match(r"^[A-Za-z]:", relative)
        or ".." in relative.split("/")
    ):
        return None
    try:
        root = os.path.realpath(input_dir)
        candidate = os.path.abspath(os.path.join(input_dir, relative))
        if os.path.islink(candidate):
            return None
        real_candidate = os.path.realpath(candidate)
        if os.path.commonpath([root, real_candidate]) != root:
            return None
    except (OSError, ValueError):
        return None
    if os.path.splitext(candidate)[1].lower() not in VIDEO_EXTENSIONS:
        return None
    return real_candidate


def target_video_size(
    width: int,
    height: int,
    custom_width: int,
    custom_height: int,
) -> tuple[int, int]:
    """Compute output dimensions while preserving aspect ratio for single-axis overrides."""

    width = max(1, int(width or 0))
    height = max(1, int(height or 0))
    custom_width = max(0, int(custom_width or 0))
    custom_height = max(0, int(custom_height or 0))
    if custom_width <= 0 and custom_height <= 0:
        return width, height
    if custom_width > 0 and custom_height > 0:
        return custom_width, custom_height
    if custom_width > 0:
        return custom_width, max(1, int(round(height * (custom_width / width))))
    return max(1, int(round(width * (custom_height / height)))), custom_height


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


def delete_uploaded_video(input_dir: str, video_path: str) -> bool:
    """Remove a file only when it lives in the dedicated upload subfolder."""

    if not input_dir or not video_path:
        return False
    input_root = os.path.realpath(input_dir)
    upload_path = os.path.abspath(os.path.join(input_dir, UPLOAD_SUBFOLDER))
    if os.path.islink(upload_path):
        return False
    upload_dir = os.path.realpath(upload_path)
    try:
        if os.path.commonpath([input_root, upload_dir]) != input_root:
            return False
    except ValueError:
        return False
    if os.path.islink(video_path):
        return False
    target = os.path.realpath(video_path)
    try:
        if (
            os.path.commonpath([upload_dir, target]) != upload_dir
            or target == upload_dir
        ):
            return False
    except ValueError:
        return False
    if not os.path.isfile(target):
        return False
    try:
        os.remove(target)
        return True
    except OSError:
        return False


def setup_routes() -> None:
    """Register ``GET /wosai/video_metadata`` on PromptServer."""

    from aiohttp import web
    from server import PromptServer

    import folder_paths

    routes = PromptServer.instance.routes

    @routes.get("/wosai/video_metadata")
    async def wosai_video_metadata(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.json_response(
                {"error": "Cross-origin request rejected"}, status=403
            )
        video = request.query.get("filename") or request.query.get("video") or ""
        if not video:
            return web.json_response({"error": "filename is required"}, status=400)
        try:
            input_dir = folder_paths.get_input_directory()
        except Exception:
            input_dir = ""
        video_path = safe_video_path(input_dir, video)
        if video_path is None or not os.path.isfile(video_path):
            return web.json_response(
                {"error": f"Invalid video file: {video}"}, status=404
            )
        meta: dict[str, Any] = probe_video(video_path)
        meta["filename"] = video
        return web.json_response(meta)
