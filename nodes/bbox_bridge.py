"""WOSAI BBox bridge: turn PointsEditor boxes into cropped images and masks."""

from __future__ import annotations

import json

from wosai_core.batch_image import parse_pad_color
from wosai_core.config import CATEGORY_PREFIX
from wosai_core.crop_geometry import bbox_to_pixels, parse_bboxes, union_bbox
from wosai_core.crop_tensor import apply_crop_params


class WOSAI_BBoxBridge:
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Crop an image using normalized boxes from PointsEditor, with padding and mask"
    RETURN_TYPES = ("IMAGE", "MASK", "STRING")
    RETURN_NAMES = ("image", "mask", "bbox_json")
    FUNCTION = "crop_by_box"
    OUTPUT_NODE = False

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "bboxes": ("STRING", {"default": "[]", "multiline": True}),
            },
            "optional": {
                "box_index": ("INT", {"default": -1, "min": -1, "max": 128, "step": 1}),
                "padding": ("INT", {"default": 0, "min": 0, "max": 2048, "step": 8}),
                "pad_color": ("STRING", {"default": "#000000"}),
            },
        }

    def crop_by_box(self, image, bboxes="[]", box_index=-1, padding=0, pad_color="#000000"):
        import torch

        if image is None or len(image) == 0:
            raise ValueError("image is empty")
        height, width = int(image.shape[1]), int(image.shape[2])
        boxes = parse_bboxes(bboxes, width, height)
        chosen = union_bbox(boxes) if box_index < 0 else (boxes[box_index] if -1 < box_index < len(boxes) else None)
        if chosen is None:
            return image[:1], torch.ones((1, height, width), dtype=torch.float32), "{}"
        params = bbox_to_pixels(chosen, width, height, padding)
        cropped, mask = apply_crop_params(image, params, parse_pad_color(pad_color))
        return cropped, mask, json.dumps(params, ensure_ascii=False)


NODE_CLASS_MAPPINGS = {"WOSAI_BBoxBridge": WOSAI_BBoxBridge}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_BBoxBridge": "BBox Bridge"}
