"""Visual annotation and lightweight inspection nodes for WOSAI."""

from __future__ import annotations

import json
import math
import os
from typing import Any

import torch

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.media_preview import build_compare_payload, image_batch_size

try:
    from nodes import PreviewImage
except ImportError:  # Unit-test environments without a full ComfyUI runtime.
    PreviewImage = object


def _safe_float(value: Any, default: float = 0.0, low: float = 0.0, high: float = 1.0) -> float:
    """Coerce JSON numbers to a clamped finite float; bad input falls back."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    number = float(value)
    if not math.isfinite(number):
        return default
    return min(max(number, low), high)


def _safe_int(value: Any, default: int = 0, low: int = 0) -> int:
    """Coerce JSON numbers to a clamped finite int; bad input falls back."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return default
    number = float(value)
    if not math.isfinite(number):
        return default
    return max(low, int(number))


def _parse_annotation(raw: str) -> dict[str, Any]:
    empty = {
        "version": 1,
        "frame_index": 0,
        "positive": [],
        "negative": [],
        "boxes": [],
    }
    try:
        value = json.loads(raw or "{}")
    except (TypeError, ValueError):
        return empty
    if not isinstance(value, dict):
        return empty
    result = empty.copy()
    result["frame_index"] = _safe_int(value.get("frame_index", 0))
    for key in ("positive", "negative"):
        items = value.get(key, [])
        if isinstance(items, list):
            result[key] = [
                {
                    "x": _safe_float(item.get("x", 0)),
                    "y": _safe_float(item.get("y", 0)),
                }
                for item in items[:256]
                if isinstance(item, dict)
            ]
    boxes = value.get("boxes", [])
    if isinstance(boxes, list):
        result["boxes"] = [
            {
                "x": _safe_float(item.get("x", 0)),
                "y": _safe_float(item.get("y", 0)),
                "w": _safe_float(item.get("w", 0)),
                "h": _safe_float(item.get("h", 0)),
            }
            for item in boxes[:128]
            if isinstance(item, dict)
        ]
    return result


def _points_ui_payload(saved: dict[str, Any]) -> dict[str, Any]:
    return {
        "wosai_points": [{
            "images": saved.get("ui", {}).get("images", []),
        }],
    }


class WOSAI_PointsEditor(PreviewImage):
    CATEGORY = f"{CATEGORY_PREFIX}Image"
    DESCRIPTION = "Annotate positive points, negative points, and boxes on an image"
    RETURN_TYPES = ("STRING", "STRING", "STRING", "INT")
    RETURN_NAMES = ("positive_coords", "negative_coords", "bboxes", "frame_index")
    FUNCTION = "annotate"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "annotation_json": ("STRING", {"default": "", "multiline": False}),
                "preview_scale": (
                    "FLOAT",
                    {"default": 0.75, "min": 0.1, "max": 1.0, "step": 0.05},
                ),
            },
            "hidden": {
                "prompt": "PROMPT",
                "extra_pnginfo": "EXTRA_PNGINFO",
            },
        }

    @classmethod
    def VALIDATE_INPUTS(cls, image: "torch.Tensor | None" = None, annotation_json: str = "", preview_scale: float = 0.75, **kwargs: Any) -> "bool | str":
        scale = _safe_float(preview_scale, default=-1.0, low=-1.0, high=2.0)
        if not 0.1 <= scale <= 1.0:
            return "preview_scale must be between 0.1 and 1.0"
        _parse_annotation(annotation_json)
        return True

    def annotate(
        self,
        image: torch.Tensor,
        annotation_json: str = "",
        preview_scale: float = 0.75,
        prompt: object = None,
        extra_pnginfo: "dict | None" = None,
    ) -> dict:
        state = _parse_annotation(annotation_json)
        frame_index = min(state["frame_index"], max(0, int(image.shape[0]) - 1))
        height = int(image.shape[1])
        width = int(image.shape[2])

        def absolute_points(items):
            return [
                {
                    "x": int(round(item["x"] * max(0, width - 1))),
                    "y": int(round(item["y"] * max(0, height - 1))),
                }
                for item in items
            ]

        boxes = []
        for item in state["boxes"]:
            x1 = int(round(item["x"] * width))
            y1 = int(round(item["y"] * height))
            x2 = int(round(min(1.0, item["x"] + item["w"]) * width))
            y2 = int(round(min(1.0, item["y"] + item["h"]) * height))
            boxes.append([x1, y1, x2, y2])

        scale = _safe_float(preview_scale, default=0.75, low=0.1, high=1.0)
        preview = image
        if scale < 0.999:
            preview = torch.nn.functional.interpolate(
                image.movedim(-1, 1),
                scale_factor=scale,
                mode="bilinear",
                align_corners=False,
            ).movedim(1, -1)

        saved = super().save_images(
            preview,
            filename_prefix="wosai_points",
            prompt=prompt,
            extra_pnginfo=extra_pnginfo,
        )
        return {
            # Use a WOSAI-specific UI channel. ComfyUI treats the reserved
            # "images" channel as a request to draw its native image preview;
            # the point editor already owns the preview surface.
            "ui": _points_ui_payload(saved),
            "result": (
                json.dumps(absolute_points(state["positive"]), ensure_ascii=False),
                json.dumps(absolute_points(state["negative"]), ensure_ascii=False),
                json.dumps(boxes, ensure_ascii=False),
                frame_index,
            ),
        }


class WOSAI_ImageCompare(PreviewImage):
    CATEGORY = f"{CATEGORY_PREFIX}Image"
    DESCRIPTION = "Compare two images with an interactive split view"
    # 与 rgthree-comfy 的 Image Comparer 对齐：公开一个 images(IMAGE) 输出端口，
    # 把参与对比的图像透传给下游。旧版继承 SaveImage 的 ("images",) 名称却把
    # RETURN_TYPES 显式设空，导致 /object_info 出现名称/类型不匹配的幽灵端口。
    RETURN_TYPES = ("IMAGE",)
    RETURN_NAMES = ("images",)
    FUNCTION = "compare"
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "image_a": ("IMAGE",),
                "image_b": ("IMAGE",),
            },
            "hidden": {
                "prompt": "PROMPT",
                "unique_id": "UNIQUE_ID",
            },
        }

    def compare(
        self,
        image_a: Any = None,
        image_b: Any = None,
        prompt: object = None,
        unique_id: object = None,
    ) -> dict:
        # 载荷构造全部下沉到 wosai_core.media_preview：它负责「能直引上游文件就
        # 不落 temp 副本」「批次最多导出 10 帧」「两侧都未连接时保留上次预览」，
        # 并保留 a/b 的 filename/type/subfolder 字段以兼容既有前端。
        payload = build_compare_payload(image_a, image_b, prompt, unique_id)

        # images 端口与 rgthree Image Comparer 同构：优先透传 A，其次 B，让下游
        # 能继续用其中一路图像。本仓额外支持视频与路径输入，而端口声明为 IMAGE，
        # 故只透传真正的图像张量；视频对象塞进 IMAGE 连线会破坏类型契约。
        forwarded = image_a if image_a is not None else image_b
        if image_batch_size(forwarded) <= 0:
            forwarded = None

        # result 键必须存在：缺失时 /object_info 虽声明了端口，任何连线都会拿到空值。
        return {
            "ui": {"wosai_compare": [payload]},
            "result": (forwarded,),
        }


class WOSAI_GetWidget:
    CATEGORY = f"{CATEGORY_PREFIX}Tools"
    DESCRIPTION = "Read one or all serialized widget values from a connected node"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("widget_value",)
    FUNCTION = "get_widget"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {},
            "optional": {
                "target_output": ("*", {}),
                "widget_name": ("STRING", {"default": "", "multiline": False}),
                "include_name": ("BOOLEAN", {"default": True}),
                "include_extension": ("BOOLEAN", {"default": True}),
            },
            "hidden": {
                "unique_id": "UNIQUE_ID",
                "dynprompt": "DYNPROMPT",
            },
        }

    @classmethod
    def IS_CHANGED(cls, **kwargs: Any) -> float:
        # 返回 NaN 使 ComfyUI 在每次执行时都重新计算本节点：
        # 其输出随所连接目标节点的控件动态变化，不应被缓存复用。
        return float("nan")

    @staticmethod
    def _is_link(value):
        return (
            isinstance(value, list)
            and len(value) >= 2
            and isinstance(value[0], (int, str))
            and isinstance(value[1], int)
        )

    @staticmethod
    def _format(value, include_extension):
        if isinstance(value, (dict, list)):
            text = json.dumps(value, ensure_ascii=False)
        else:
            text = str(value)
        if not include_extension:
            base, extension = os.path.splitext(text)
            if extension.lower() in {
                ".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov",
                ".mkv", ".wav", ".mp3", ".json", ".txt", ".safetensors",
                ".ckpt", ".pt", ".pth",
            }:
                text = base
        return text

    def get_widget(
        self,
        unique_id: str,
        dynprompt: object,
        target_output: object = None,
        widget_name: str = "",
        include_name: bool = True,
        include_extension: bool = True,
    ) -> tuple:
        current = dynprompt.get_node(unique_id)
        target_link = current.get("inputs", {}).get("target_output")
        if not self._is_link(target_link):
            raise ValueError("Connect any output of the target node")
        target_id = target_link[0]
        if not dynprompt.has_node(target_id):
            raise KeyError(f"Target node not found: {target_id}")
        inputs = dynprompt.get_node(target_id).get("inputs", {})

        def render(name, value):
            formatted = self._format(value, include_extension)
            return f"{name}: {formatted}" if include_name else formatted

        requested = str(widget_name or "").strip()
        if requested:
            if requested not in inputs:
                available = ", ".join(sorted(inputs))
                raise NameError(f"Widget not found: {requested}. Available: {available}")
            return (render(requested, inputs[requested]),)
        return ("\n".join(render(name, value) for name, value in inputs.items()),)


class WOSAI_FirstLastFrame:
    CATEGORY = f"{CATEGORY_PREFIX}Image"
    DESCRIPTION = "Extract the first and last frame from an image batch"
    RETURN_TYPES = ("IMAGE", "IMAGE")
    RETURN_NAMES = ("first_frame", "last_frame")
    FUNCTION = "extract"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"image": ("IMAGE",)}}

    def extract(self, image: torch.Tensor) -> tuple:
        if image is None or int(image.shape[0]) == 0:
            if image is None:
                raise ValueError("image is required")
            empty = image.new_zeros((1, *image.shape[1:]))
            return empty, empty.clone()
        return image[:1], image[-1:]


NODE_CLASS_MAPPINGS = {
    "WOSAI_PointsEditor": WOSAI_PointsEditor,
    "WOSAI_ImageCompare": WOSAI_ImageCompare,
    "WOSAI_GetWidget": WOSAI_GetWidget,
    "WOSAI_FirstLastFrame": WOSAI_FirstLastFrame,
}

NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_PointsEditor": "Points Editor",
    "WOSAI_ImageCompare": "Image Compare",
    "WOSAI_GetWidget": "Get Widget",
    "WOSAI_FirstLastFrame": "First / Last Frame",
}
