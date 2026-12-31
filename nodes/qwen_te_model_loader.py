"""WOSAI Qwen llama TE model loader."""

from __future__ import annotations

import os

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.qwen_te import (
    DEFAULT_FAMILY,
    DEFAULT_FLASH_ATTENTION,
    DEFAULT_KV_CACHE,
    DEFAULT_MTP_DRAFT_TOKENS,
    DEFAULT_REASONING_EFFORT,
    FLASH_ATTENTION_OPTIONS,
    KV_CACHE_OPTIONS,
    MODEL_FAMILIES,
    MODEL_TYPE,
    NO_MODEL_PLACEHOLDER,
    NONE_OPTION,
    QWEN38_REASONING_OPTIONS,
    QwenStorage,
    build_model_config,
    filter_llm_files,
    list_llm_files,
)


class WOSAI_QwenTEModelLoader:
    CATEGORY = CATEGORY_PREFIX + "提示词"
    DESCRIPTION = "Load a local Qwen vision/text model via llama.cpp"
    RETURN_TYPES = (MODEL_TYPE,)
    RETURN_NAMES = ("qwen_model",)
    FUNCTION = "load"

    @classmethod
    def INPUT_TYPES(cls):
        all_files = list_llm_files()
        model_list = filter_llm_files(all_files, is_mmproj=False)
        mmproj_list = [NONE_OPTION] + filter_llm_files(all_files, is_mmproj=True)
        mtp_model_list = [NONE_OPTION] + [
            file_path
            for file_path in model_list
            if "mtp" in os.path.basename(file_path).lower()
        ]
        if not model_list:
            model_list = [NO_MODEL_PLACEHOLDER]
        return {
            "required": {
                "model_family": (
                    MODEL_FAMILIES,
                    {
                        "default": DEFAULT_FAMILY,
                        "tooltip": "Model family; Qwen3.8 options enable reasoning effort handling.",
                    },
                ),
                "main_model": (
                    model_list,
                    {"tooltip": "Main model file in models/LLM; split GGUF shows only the first shard."},
                ),
                "mmproj": (
                    mmproj_list,
                    {"default": NONE_OPTION, "tooltip": "Vision projector; pick none for text-only models."},
                ),
                "enable_thinking": (
                    "BOOLEAN",
                    {"default": False, "tooltip": "Thinking mode for supported Qwen families."},
                ),
                "preserve_thinking": (
                    "BOOLEAN",
                    {"default": False, "tooltip": "Keep previous thinking blocks in multi-turn context."},
                ),
                "n_ctx": (
                    "INT",
                    {
                        "default": 8192,
                        "min": 1024,
                        "max": 327680,
                        "step": 256,
                        "tooltip": "Context window (n_ctx); Qwen3.8 supports up to 262144.",
                    },
                ),
                "gpu_layers": (
                    "INT",
                    {
                        "default": -1,
                        "min": -1,
                        "max": 9999,
                        "step": 1,
                        "tooltip": "GPU layers; -1 offloads as much as possible, 0 runs on CPU.",
                    },
                ),
                "cache_type_k": (
                    KV_CACHE_OPTIONS,
                    {"default": DEFAULT_KV_CACHE, "tooltip": "KV cache K quantization; default is F16."},
                ),
                "cache_type_v": (
                    KV_CACHE_OPTIONS,
                    {"default": DEFAULT_KV_CACHE, "tooltip": "KV cache V quantization; default is F16."},
                ),
                "cpu_moe": (
                    "BOOLEAN",
                    {"default": False, "tooltip": "Qwen3.6-VL only: keep all MoE experts on CPU."},
                ),
                "n_cpu_moe": (
                    "INT",
                    {
                        "default": 0,
                        "min": 0,
                        "max": 256,
                        "step": 1,
                        "tooltip": "Qwen3.6-VL only: keep experts of the first N layers on CPU.",
                    },
                ),
                "reasoning_effort": (
                    QWEN38_REASONING_OPTIONS,
                    {
                        "default": DEFAULT_REASONING_EFFORT,
                        "tooltip": "Qwen3.8/Flash-Next only: xhigh, medium or low; ignored when thinking is off.",
                    },
                ),
                "mtp_enabled": (
                    "BOOLEAN",
                    {"default": False, "tooltip": "Text-only MTP for GGUFs with embedded NextN layers; off with mmproj."},
                ),
                "mtp_draft_tokens": (
                    "INT",
                    {
                        "default": DEFAULT_MTP_DRAFT_TOKENS,
                        "min": 1,
                        "max": 8,
                        "step": 1,
                        "tooltip": "Maximum draft tokens per MTP step; 2 is a good start.",
                    },
                ),
                "flash_attention": (
                    FLASH_ATTENTION_OPTIONS,
                    {
                        "default": DEFAULT_FLASH_ATTENTION,
                        "tooltip": "Default leaves llama.cpp untouched; on/off overrides flash attention.",
                    },
                ),
                "mtp_draft_model": (
                    mtp_model_list,
                    {"default": NONE_OPTION, "tooltip": "Qwen3.8-Flash-Next only: external MTP draft model."},
                ),
            }
        }

    def load(
        self,
        model_family=DEFAULT_FAMILY,
        main_model=NO_MODEL_PLACEHOLDER,
        mmproj=NONE_OPTION,
        enable_thinking=False,
        preserve_thinking=False,
        n_ctx=8192,
        gpu_layers=-1,
        cache_type_k=DEFAULT_KV_CACHE,
        cache_type_v=DEFAULT_KV_CACHE,
        cpu_moe=False,
        n_cpu_moe=0,
        reasoning_effort=DEFAULT_REASONING_EFFORT,
        mtp_enabled=False,
        mtp_draft_tokens=DEFAULT_MTP_DRAFT_TOKENS,
        flash_attention=DEFAULT_FLASH_ATTENTION,
        mtp_draft_model=NONE_OPTION,
    ):
        config = build_model_config(
            model_family=model_family,
            main_model=main_model,
            mmproj=mmproj,
            enable_thinking=enable_thinking,
            preserve_thinking=preserve_thinking,
            n_ctx=n_ctx,
            gpu_layers=gpu_layers,
            cache_type_k=cache_type_k,
            cache_type_v=cache_type_v,
            cpu_moe=cpu_moe,
            n_cpu_moe=n_cpu_moe,
            reasoning_effort=reasoning_effort,
            mtp_enabled=mtp_enabled,
            mtp_draft_tokens=mtp_draft_tokens,
            flash_attention=flash_attention,
            mtp_draft_model=mtp_draft_model,
        )
        model = QwenStorage.load(config)
        return (model,)


NODE_CLASS_MAPPINGS = {"WOSAI_QwenTEModelLoader": WOSAI_QwenTEModelLoader}
NODE_DISPLAY_NAME_MAPPINGS = {"WOSAI_QwenTEModelLoader": "Qwen llama TE Loader"}
