"""Tensor crop + blank expansion for WOSAI interactive editing nodes."""

from __future__ import annotations

from typing import Any

from wosai_core.crop_geometry import crop_placement


def apply_crop_params(tensor: Any, params: dict[str, int], pad_rgb: tuple[float, float, float] = (0.0, 0.0, 0.0)):
    """Return (image, mask) for a crop rectangle allowed to exceed source bounds."""
    import torch

    source = tensor[0]
    place = crop_placement(params)
    out_h = place["out_height"]
    out_w = place["out_width"]
    out = torch.empty((1, out_h, out_w, 3), dtype=torch.float32)
    for channel, value in enumerate(pad_rgb):
        out[:, :, :, channel] = value
    mask = torch.zeros((1, out_h, out_w), dtype=torch.float32)

    copy_w = place["copy_width"]
    copy_h = place["copy_height"]
    if copy_w > 0 and copy_h > 0:
        sx = place["src_x"]
        sy = place["src_y"]
        dx = place["dst_x"]
        dy = place["dst_y"]
        region = source[sy:sy + copy_h, sx:sx + copy_w, :3].to(dtype=torch.float32)
        out[:, dy:dy + copy_h, dx:dx + copy_w, :] = region.unsqueeze(0)
        mask[:, dy:dy + copy_h, dx:dx + copy_w] = 1.0
    return out, mask
