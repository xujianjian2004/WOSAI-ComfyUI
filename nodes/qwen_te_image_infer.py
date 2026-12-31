"""WOSAI Qwen llama TE image inference node."""

from __future__ import annotations

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.qwen_te import (
    DEFAULT_IMAGE_PROMPT,
    DEFAULT_IMAGE_SYSTEM_PROMPT,
    MODEL_TYPE,
    SKILL_TYPE,
    run_qwen_te_image_infer,
)


class WOSAI_QwenTEImageInfer:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Run Qwen image, per-frame, video or text inference"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "run"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "model": (MODEL_TYPE,),
                "input_mode": (
                    ["image", "frames", "video", "text"],
                    {
                        "default": "image",
                        "tooltip": "image: first frame of each image port; frames: every frame; video: sampled frames; text: no image.",
                    },
                ),
                "prompt": (
                    "STRING",
                    {"default": DEFAULT_IMAGE_PROMPT, "multiline": True, "tooltip": "User prompt; optional except in text mode."},
                ),
                "system_prompt": (
                    "STRING",
                    {
                        "default": DEFAULT_IMAGE_SYSTEM_PROMPT,
                        "multiline": True,
                        "tooltip": "System prompt; empty text mode uses the default assistant prompt.",
                    },
                ),
                "max_frames": (
                    "INT",
                    {
                        "default": 24,
                        "min": 2,
                        "max": 1024,
                        "step": 1,
                        "tooltip": "Uniformly sampled frames in video mode.",
                    },
                ),
                "max_edge": (
                    "INT",
                    {
                        "default": 1024,
                        "min": 128,
                        "max": 16384,
                        "step": 64,
                        "tooltip": "Resize input to this maximum edge, then encode optimized JPEG quality 90.",
                    },
                ),
                "max_tokens": (
                    "INT",
                    {
                        "default": 1024,
                        "min": 20,
                        "max": 0xFFFFFFFFFFFFFFFF,
                        "step": 1,
                        "tooltip": "Maximum generated tokens; bounded by context and memory.",
                    },
                ),
                "temperature": (
                    "FLOAT",
                    {
                        "default": 0.7,
                        "min": 0.0,
                        "max": 2.0,
                        "step": 0.01,
                        "tooltip": "Qwen3.8 recommends 1.0 with thinking and 0.7 without; manual values are kept.",
                    },
                ),
                "top_p": (
                    "FLOAT",
                    {
                        "default": 0.9,
                        "min": 0.0,
                        "max": 1.0,
                        "step": 0.01,
                        "tooltip": "Qwen3.8 recommends 0.95 with thinking and 0.80 without; manual values are kept.",
                    },
                ),
                "top_k": (
                    "INT",
                    {
                        "default": 20,
                        "min": 0,
                        "max": 200,
                        "step": 1,
                        "tooltip": "Top-k sampling; Qwen3.8 recommends 20, manual values are kept.",
                    },
                ),
                "repeat_penalty": (
                    "FLOAT",
                    {"default": 1.0, "min": 0.5, "max": 2.0, "step": 0.01},
                ),
                "frequency_penalty": (
                    "FLOAT",
                    {"default": 0.0, "min": 0.0, "max": 2.0, "step": 0.01},
                ),
                "presence_penalty": (
                    "FLOAT",
                    {"default": 0.0, "min": 0.0, "max": 2.0, "step": 0.01},
                ),
                "seed": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 0xFFFFFFFFFFFFFFFF,
                        "step": 1,
                        "control_after_generate": True,
                        "tooltip": "Random seed; use ComfyUI generate-after controls to fix, step or randomize.",
                    },
                ),
                "keep_think": (
                    "BOOLEAN",
                    {"default": True, "tooltip": "Keep raw <think> blocks; off removes them from the final text."},
                ),
                "auto_unload": (
                    "BOOLEAN",
                    {"default": False, "tooltip": "Unload the Qwen model after generation to release memory."},
                ),
            },
            "optional": {
                "skill_loader": (
                    SKILL_TYPE,
                    {"forceInput": True, "tooltip": "Optional Skill loader output; injects selected or auto-picked Skill into the system prompt."},
                ),
                "image": ("IMAGE", {"tooltip": "Main image input; image mode combines it with image_2..image_8."}),
                "image_2": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_3": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_4": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_5": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_6": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_7": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
                "image_8": ("IMAGE", {"tooltip": "Additional image port for image mode (first frame only)."}),
            },
        }

    def run(
        self,
        model,
        input_mode="image",
        prompt=DEFAULT_IMAGE_PROMPT,
        system_prompt=DEFAULT_IMAGE_SYSTEM_PROMPT,
        max_frames=24,
        max_edge=1024,
        max_tokens=1024,
        temperature=0.7,
        top_p=0.9,
        top_k=20,
        repeat_penalty=1.0,
        frequency_penalty=0.0,
        presence_penalty=0.0,
        seed=0,
        keep_think=True,
        auto_unload=False,
        skill_loader=None,
        image=None,
        image_2=None,
        image_3=None,
        image_4=None,
        image_5=None,
        image_6=None,
        image_7=None,
        image_8=None,
    ):
        result = run_qwen_te_image_infer(
            model,
            input_mode=input_mode,
            prompt=prompt,
            system_prompt=system_prompt,
            max_frames=max_frames,
            max_edge=max_edge,
            max_tokens=max_tokens,
            temperature=temperature,
            top_p=top_p,
            top_k=top_k,
            repeat_penalty=repeat_penalty,
            frequency_penalty=frequency_penalty,
            presence_penalty=presence_penalty,
            seed=seed,
            keep_think=keep_think,
            auto_unload=auto_unload,
            skill_loader=skill_loader,
            main_image=image,
            extra_images=(image_2, image_3, image_4, image_5, image_6, image_7, image_8),
        )
        return (result,)


NODE_CLASS_MAPPINGS = {"WOSAI_QwenTEImageInfer": WOSAI_QwenTEImageInfer}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_QwenTEImageInfer": "Qwen llama TE Infer"}
