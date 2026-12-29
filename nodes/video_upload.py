"""WOSAI video upload bridge and metadata probe nodes."""

from __future__ import annotations

import hashlib
import os

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.video_upload import list_input_videos, probe_video, safe_video_path


def _input_dir() -> str:
    try:
        import folder_paths
    except ImportError:
        return ""
    try:
        return folder_paths.get_input_directory()
    except (AttributeError, TypeError):
        return ""


def _video_choices() -> list[str]:
    return list_input_videos(_input_dir()) or [""]


def _file_digest(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


class WOSAI_VideoUpload:
    CATEGORY = CATEGORY_PREFIX + "视频"
    DESCRIPTION = "Upload a local video and pass its filename and resolved path downstream"
    RETURN_TYPES = ("STRING", "STRING", "STRING")
    RETURN_NAMES = ("video", "filename", "video_path")
    FUNCTION = "load_video"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video": (_video_choices(),),
            }
        }

    @classmethod
    def IS_CHANGED(cls, video=""):
        path = safe_video_path(_input_dir(), video)
        if path is None or not os.path.isfile(path):
            return ""
        try:
            return _file_digest(path)
        except OSError:
            return f"missing:{video}"

    @classmethod
    def VALIDATE_INPUTS(cls, video=""):
        path = safe_video_path(_input_dir(), video)
        if path is None:
            return "Invalid video filename or extension"
        if not os.path.isfile(path):
            return f"Video file not found: {video}"
        return True

    def load_video(self, video=""):
        path = safe_video_path(_input_dir(), video)
        if path is None or not os.path.isfile(path):
            raise ValueError(f"Invalid video file: {video}")
        return (video, os.path.basename(path), path)


class WOSAI_VideoInfo:
    CATEGORY = CATEGORY_PREFIX + "视频"
    DESCRIPTION = "Probe video fps, frame count, duration, width, and height"
    RETURN_TYPES = ("FLOAT", "INT", "FLOAT", "INT", "INT")
    RETURN_NAMES = ("fps", "frame_count", "duration", "width", "height")
    FUNCTION = "probe"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video": ("STRING", {"default": ""}),
            }
        }

    @classmethod
    def IS_CHANGED(cls, video=""):
        path = safe_video_path(_input_dir(), video)
        if path is None or not os.path.isfile(path):
            return ""
        try:
            return _file_digest(path)
        except OSError:
            return f"missing:{video}"

    @classmethod
    def VALIDATE_INPUTS(cls, video=""):
        if not video:
            return True
        return WOSAI_VideoUpload.VALIDATE_INPUTS(video)

    def probe(self, video=""):
        path = safe_video_path(_input_dir(), video)
        if path is None or not os.path.isfile(path):
            zeros: tuple[float, int, float, int, int] = (0.0, 0, 0.0, 0, 0)
            return zeros
        info = probe_video(path)
        return (
            float(info["fps"]),
            int(info["frame_count"]),
            float(info["duration"]),
            int(info["width"]),
            int(info["height"]),
        )


NODE_CLASS_MAPPINGS = {
    "WOSAI_VideoUpload": WOSAI_VideoUpload,
    "WOSAI_VideoInfo": WOSAI_VideoInfo,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_VideoUpload": "Video Upload",
    "WOSAI_VideoInfo": "Video Info",
}
