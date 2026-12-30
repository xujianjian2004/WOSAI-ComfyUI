"""WOSAI video upload loader and info splitter nodes."""

from __future__ import annotations

import hashlib
import os
import shutil
import subprocess

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.video_load import (
    delete_uploaded_video,
    list_input_videos,
    parse_audio_stream_info,
    safe_video_path,
    target_video_size,
)

BIGMAX = 2**31 - 1
_FFMPEG_PATH: str | None = None


def _input_directory() -> str:
    try:
        import folder_paths
    except ImportError:
        return ""
    try:
        return folder_paths.get_input_directory()
    except (AttributeError, TypeError):
        return ""


def _video_choices() -> list[str]:
    return list_input_videos(_input_directory()) or [""]


def _ffmpeg_path() -> str:
    global _FFMPEG_PATH
    if _FFMPEG_PATH is not None:
        return _FFMPEG_PATH
    candidates: list[str] = []
    try:
        from imageio_ffmpeg import get_ffmpeg_exe

        imageio_path = get_ffmpeg_exe()
        if imageio_path:
            candidates.append(imageio_path)
    except Exception:
        pass
    system_path = shutil.which("ffmpeg")
    if system_path:
        candidates.append(system_path)
    for local in ("ffmpeg", "ffmpeg.exe"):
        if os.path.isfile(local):
            candidates.append(os.path.abspath(local))
    _FFMPEG_PATH = candidates[0] if candidates else ""
    return _FFMPEG_PATH


def _empty_audio(sample_rate: int = 44100):
    import torch

    return {
        "waveform": torch.zeros((1, 2, 0), dtype=torch.float32),
        "sample_rate": int(sample_rate),
    }


def _extract_audio(video_path: str, start_time: float = 0, duration: float = 0):
    ffmpeg = _ffmpeg_path()
    if not ffmpeg:
        return _empty_audio()
    args = [ffmpeg, "-hide_banner", "-i", video_path, "-vn"]
    if start_time > 0:
        args += ["-ss", str(start_time)]
    if duration > 0:
        args += ["-t", str(duration)]
    try:
        result = subprocess.run(
            args + ["-f", "f32le", "-"],
            capture_output=True,
            check=True,
            timeout=300,
        )
        sample_rate, channels = parse_audio_stream_info(result.stderr)
        if not result.stdout:
            return _empty_audio(sample_rate)
        import torch

        audio = torch.frombuffer(bytearray(result.stdout), dtype=torch.float32)
        usable = (audio.numel() // channels) * channels
        if usable <= 0:
            return _empty_audio(sample_rate)
        audio = audio[:usable].reshape((-1, channels)).transpose(0, 1).unsqueeze(0)
        return {"waveform": audio, "sample_rate": sample_rate}
    except Exception:
        return _empty_audio()


def _read_video_frames(
    video_path: str,
    force_rate: float,
    custom_width: int,
    custom_height: int,
    frame_load_cap: int,
    skip_first_frames: int,
    select_every_nth: int,
):
    try:
        import cv2
    except ImportError as error:
        raise RuntimeError("opencv-python is required for WOSAI_LoadVideoUpload") from error
    import numpy as np
    import torch

    capture = cv2.VideoCapture(video_path)
    if not capture.isOpened():
        raise ValueError(f"video could not be opened: {video_path}")
    try:
        fps = float(capture.get(cv2.CAP_PROP_FPS) or 0)
        if fps <= 0:
            fps = 24.0
        source_width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        source_height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
        source_frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        source_duration = float(source_frame_count / fps) if source_frame_count > 0 else 0.0

        skip_first_frames = max(0, int(skip_first_frames or 0))
        select_every_nth = max(1, int(select_every_nth or 1))
        frame_load_cap = max(0, int(frame_load_cap or 0))
        force_rate = float(force_rate or 0)

        target_fps = fps if force_rate <= 0 else force_rate
        sample_interval = max(1, int(round(fps / target_fps))) if force_rate > 0 else 1
        effective_step = max(1, sample_interval * select_every_nth)
        if skip_first_frames > 0:
            capture.set(cv2.CAP_PROP_POS_FRAMES, skip_first_frames)

        frames = []
        evaluated = skip_first_frames
        target_width = source_width
        target_height = source_height
        while True:
            ok, frame = capture.read()
            if not ok:
                break
            if (evaluated - skip_first_frames) % effective_step != 0:
                evaluated += 1
                continue
            frame = cv2.cvtColor(frame, cv2.COLOR_BGR2RGB)
            if target_width <= 0 or target_height <= 0:
                target_height, target_width = frame.shape[:2]
            new_width, new_height = target_video_size(
                target_width,
                target_height,
                int(custom_width or 0),
                int(custom_height or 0),
            )
            if new_width != frame.shape[1] or new_height != frame.shape[0]:
                frame = cv2.resize(
                    frame, (new_width, new_height), interpolation=cv2.INTER_AREA
                )
            frames.append(frame.astype(np.float32) / 255.0)
            evaluated += 1
            if frame_load_cap > 0 and len(frames) >= frame_load_cap:
                break
    finally:
        capture.release()

    if not frames:
        raise RuntimeError("No frames generated")

    images = torch.from_numpy(np.stack(frames, axis=0))
    loaded_height = int(images.shape[1])
    loaded_width = int(images.shape[2])
    loaded_fps = fps / effective_step if effective_step > 0 else fps
    audio_start_time = skip_first_frames / fps if fps > 0 else 0
    audio_duration = (
        len(frames) / loaded_fps if frame_load_cap > 0 and loaded_fps > 0 else 0
    )
    audio = _extract_audio(video_path, audio_start_time, audio_duration)
    video_info = {
        "source_fps": fps,
        "source_frame_count": source_frame_count,
        "source_duration": source_duration,
        "source_width": source_width,
        "source_height": source_height,
        "loaded_fps": loaded_fps,
        "loaded_frame_count": len(frames),
        "loaded_duration": len(frames) / loaded_fps if loaded_fps > 0 else 0.0,
        "loaded_width": loaded_width,
        "loaded_height": loaded_height,
        "skip_first_frames": skip_first_frames,
        "select_every_nth": select_every_nth,
    }
    return images, len(frames), audio, video_info, video_info


def _video_fingerprint(video: str, params) -> str:
    if not video:
        return ""
    digest = hashlib.sha256()
    path = safe_video_path(_input_directory(), video)
    if path is None:
        digest.update(f"invalid:{video}".encode("utf-8"))
    else:
        try:
            stat = os.stat(path)
            digest.update(f"{path}:{stat.st_mtime_ns}:{stat.st_size}".encode("utf-8"))
        except OSError:
            digest.update(f"{path}:missing".encode("utf-8"))
    for value in params:
        digest.update(b"\0")
        digest.update(str(value).encode("utf-8"))
    return digest.hexdigest()


class WOSAI_LoadVideoUpload:
    CATEGORY = CATEGORY_PREFIX + "视频"
    DESCRIPTION = "Upload a local video and load frames, audio, and source/loaded video info"
    RETURN_TYPES = ("IMAGE", "INT", "AUDIO", "WOSAI_VIDEOINFO", "VHS_VIDEOINFO")
    RETURN_NAMES = ("images", "frame_count", "audio", "video_info", "vhs_video_info")
    FUNCTION = "load_video"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        files = _video_choices()
        return {
            "required": {
                "video": (files,),
                "force_rate": ("FLOAT", {"default": 0, "min": 0, "max": 240, "step": 1}),
                "custom_width": ("INT", {"default": 0, "min": 0, "max": 16384, "step": 8}),
                "custom_height": ("INT", {"default": 0, "min": 0, "max": 16384, "step": 8}),
                "frame_load_cap": ("INT", {"default": 0, "min": 0, "max": BIGMAX, "step": 1}),
                "skip_first_frames": ("INT", {"default": 0, "min": 0, "max": BIGMAX, "step": 1}),
                "select_every_nth": ("INT", {"default": 1, "min": 1, "max": BIGMAX, "step": 1}),
                "preview_fps": ("FLOAT", {"default": 24, "min": 1, "max": 240, "step": 1}),
                "delete_after_load": ("BOOLEAN", {"default": False}),
            }
        }

    @classmethod
    def IS_CHANGED(
        cls,
        video="",
        force_rate=0,
        custom_width=0,
        custom_height=0,
        frame_load_cap=0,
        skip_first_frames=0,
        select_every_nth=1,
        preview_fps=24,
        delete_after_load=False,
    ):
        return _video_fingerprint(
            video,
            (
                force_rate,
                custom_width,
                custom_height,
                frame_load_cap,
                skip_first_frames,
                select_every_nth,
                delete_after_load,
            ),
        )

    @classmethod
    def VALIDATE_INPUTS(
        cls,
        video="",
        force_rate=0,
        custom_width=0,
        custom_height=0,
        frame_load_cap=0,
        skip_first_frames=0,
        select_every_nth=1,
        preview_fps=24,
        delete_after_load=False,
    ):
        if not video:
            return "video is empty"
        path = safe_video_path(_input_directory(), video)
        if path is None or not os.path.isfile(path):
            return f"Invalid video file: {video}"
        if int(force_rate or 0) < 0:
            return "force_rate must be >= 0"
        if int(custom_width or 0) < 0 or int(custom_height or 0) < 0:
            return "custom dimensions must be >= 0"
        if int(frame_load_cap or 0) < 0 or int(skip_first_frames or 0) < 0:
            return "frame counters must be >= 0"
        if int(select_every_nth or 0) < 1:
            return "select_every_nth must be >= 1"
        return True

    def load_video(
        self,
        video,
        force_rate=0,
        custom_width=0,
        custom_height=0,
        frame_load_cap=0,
        skip_first_frames=0,
        select_every_nth=1,
        preview_fps=24,
        delete_after_load=False,
    ):
        if not video:
            raise ValueError("video is empty")
        input_dir = _input_directory()
        video_path = safe_video_path(input_dir, video)
        if video_path is None or not os.path.isfile(video_path):
            raise ValueError(f"Invalid video file: {video}")
        result = _read_video_frames(
            video_path,
            force_rate,
            custom_width,
            custom_height,
            frame_load_cap,
            skip_first_frames,
            select_every_nth,
        )
        if delete_after_load:
            delete_uploaded_video(input_dir, video_path)
        return result


class WOSAI_VideoInfo:
    CATEGORY = CATEGORY_PREFIX + "视频"
    DESCRIPTION = "Split source and loaded video metadata from the video loader into outputs"
    RETURN_TYPES = ("FLOAT", "INT", "FLOAT", "INT", "INT", "FLOAT", "INT", "FLOAT", "INT", "INT")
    RETURN_NAMES = (
        "source_fps",
        "source_frame_count",
        "source_duration",
        "source_width",
        "source_height",
        "loaded_fps",
        "loaded_frame_count",
        "loaded_duration",
        "loaded_width",
        "loaded_height",
    )
    FUNCTION = "get_video_info"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"video_info": ("WOSAI_VIDEOINFO",)}}

    def get_video_info(self, video_info):
        if not isinstance(video_info, dict):
            raise ValueError("video_info must come from Load Video (Upload)")
        keys = ("fps", "frame_count", "duration", "width", "height")
        try:
            source_info = [video_info[f"source_{key}"] for key in keys]
            loaded_info = [video_info[f"loaded_{key}"] for key in keys]
        except KeyError as error:
            raise ValueError(f"video_info missing key: {error}") from error
        return (*source_info, *loaded_info)


NODE_CLASS_MAPPINGS = {
    "WOSAI_LoadVideoUpload": WOSAI_LoadVideoUpload,
    "WOSAI_VideoInfo": WOSAI_VideoInfo,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_LoadVideoUpload": "Load Video (Upload)",
    "WOSAI_VideoInfo": "Video Info",
}
