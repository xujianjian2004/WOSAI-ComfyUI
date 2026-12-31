"""Qwen llama TE image inference backend for WOSAI-ComfyUI.

Ported from comfyUI-llama-TE with WOSAI stability rules:
- English internal widget/option values, localized display via frontend nodeDefs.
- Optional ComfyUI imports so unit tests and headless tools can load the module.
- Bounded numeric inputs, validated model paths, and safe skill file reads.
"""

from __future__ import annotations

import base64
import gc
import hashlib
import importlib.util
import inspect
import io
import os
import re
import struct
import sys
from collections.abc import Mapping
from dataclasses import dataclass
from functools import wraps
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

try:
    import folder_paths
except Exception:
    folder_paths = None

try:
    import comfy.model_management as _comfy_mm
except Exception:
    _comfy_mm = None

MODEL_TYPE = "WOSAI_QWEN_TE_MODEL"
SKILL_TYPE = "QWEN_TE_SKILL"
NO_MODEL_PLACEHOLDER = "__no_llm_models__"
NONE_OPTION = "none"

DEFAULT_FAMILY = "Qwen3.6-VL"
MODEL_FAMILIES = [
    "Qwen3-VL",
    "Qwen3.5-VL",
    "Qwen3.6-VL",
    "Qwen3.8-VL",
    "Qwen3.8-Flash-Next",
]
QWEN38_FAMILIES = {"Qwen3.8-VL", "Qwen3.8-Flash-Next"}
QWEN38_REASONING_OPTIONS = ["xhigh", "medium", "low"]
DEFAULT_REASONING_EFFORT = "xhigh"
KV_CACHE_OPTIONS = ["default", "q8_0"]
DEFAULT_KV_CACHE = "default"
FLASH_ATTENTION_OPTIONS = ["default", "on", "off"]
DEFAULT_FLASH_ATTENTION = "default"
DEFAULT_MTP_DRAFT_TOKENS = 2
DEFAULT_IMAGE_PROMPT = ""
DEFAULT_IMAGE_SYSTEM_PROMPT = "描述这张图,300字左右."
DEFAULT_QWEN_TEXT_SYSTEM_PROMPT = "你是一个系统助手"
INPUT_IMAGE_JPEG_QUALITY = 90
MAX_SKILL_FILE_BYTES = 4 * 1024 * 1024
MAX_SKILL_ITEMS = 512
MAX_MODEL_PATH_LENGTH = 1024

QWEN38_THINK_SAMPLING = (1.0, 0.95, 20)
QWEN38_NO_THINK_SAMPLING = (0.7, 0.80, 20)
LEGACY_DEFAULT_TEMPERATURE = 0.7
LEGACY_DEFAULT_TOP_P = 0.9
LEGACY_DEFAULT_TOP_K = 20

GGUF_SPLIT_PATTERN = re.compile(
    r"^(?P<prefix>.+)-(?P<index>\d{5})-of-(?P<total>\d{5})(?P<extension>\.gguf)$",
    re.IGNORECASE,
)


# ---------------------------------------------------------------------------
# ComfyUI compatibility helpers
# ---------------------------------------------------------------------------


def _models_dir() -> str:
    if folder_paths is not None and getattr(folder_paths, "models_dir", None):
        return os.path.abspath(folder_paths.models_dir)
    env = os.environ.get("COMFY_MODELS_DIR")
    if env:
        return os.path.abspath(env)
    return str(Path(__file__).resolve().parents[3] / "models")


def _soft_empty_cache() -> None:
    if _comfy_mm is None:
        return
    try:
        _comfy_mm.soft_empty_cache()
    except Exception:
        pass


def _processing_interrupted() -> bool:
    if _comfy_mm is None:
        return False
    try:
        return bool(_comfy_mm.processing_interrupted())
    except Exception:
        return False


def _raise_interrupt() -> None:
    if _comfy_mm is not None and hasattr(_comfy_mm, "InterruptProcessingException"):
        raise _comfy_mm.InterruptProcessingException()
    raise InterruptedError("Generation interrupted")


# ---------------------------------------------------------------------------
# llama-cpp-python loading (mirrors llama-TE DLL search path handling)
# ---------------------------------------------------------------------------


_dll_directory_handles: list[Any] = []
_llama_dll_search_paths: list[str] = []


def _find_package_lib_dir(package_name: str) -> Path | None:
    try:
        spec = importlib.util.find_spec(package_name)
    except Exception:
        return None
    if spec is None:
        return None
    locations = spec.submodule_search_locations
    if locations:
        try:
            package_dir = Path(next(iter(locations))).resolve()
        except (StopIteration, OSError):
            return None
    elif spec.origin:
        try:
            package_dir = Path(spec.origin).resolve().parent
        except OSError:
            return None
    else:
        return None
    lib_dir = package_dir / "lib"
    return lib_dir if lib_dir.is_dir() else None


def _prepare_llama_windows_dll_paths() -> None:
    if os.name != "nt":
        return
    candidates: list[Path] = []
    for package_name in ("torch", "llama_cpp"):
        lib_dir = _find_package_lib_dir(package_name)
        if lib_dir is not None and lib_dir not in candidates:
            candidates.append(lib_dir)
    current_path = os.environ.get("PATH", "")
    known_paths = {
        os.path.normcase(os.path.abspath(part))
        for part in current_path.split(os.pathsep)
        if part
    }
    errors: list[str] = []
    for lib_dir in candidates:
        lib_path = str(lib_dir)
        normalized = os.path.normcase(os.path.abspath(lib_path))
        if hasattr(os, "add_dll_directory"):
            try:
                _dll_directory_handles.append(os.add_dll_directory(lib_path))
            except OSError as exc:
                errors.append(f"{lib_path}: {exc}")
        if normalized not in known_paths:
            current_path = lib_path + os.pathsep + current_path
            known_paths.add(normalized)
        _llama_dll_search_paths.append(lib_path)
    os.environ["PATH"] = current_path
    if _llama_dll_search_paths:
        print(
            f"[WOSAI QwenTE] Windows DLL search paths prepared: "
            f"{'; '.join(_llama_dll_search_paths)}",
            flush=True,
        )
    for error in errors:
        print(f"[WOSAI QwenTE] WARNING: Failed to add DLL directory: {error}", flush=True)


_prepare_llama_windows_dll_paths()

_llama_cpp_import_error: Exception | None = None
_llama_cpp_package = None
_llama_supports_gpu_offload = None

try:
    import llama_cpp as _llama_cpp_package
    from llama_cpp import Llama
    _llama_supports_gpu_offload = getattr(_llama_cpp_package, "llama_supports_gpu_offload", None)
except Exception as exc:
    Llama = None
    _llama_cpp_import_error = exc

try:
    from llama_cpp import SpecConfig, SpeculativeType
except Exception:
    SpecConfig = None
    SpeculativeType = None

try:
    from llama_cpp import GGML_TYPE_Q8_0
except Exception:
    GGML_TYPE_Q8_0 = 8

try:
    from llama_cpp.llama_chat_format import Qwen3VLChatHandler
except Exception:
    Qwen3VLChatHandler = None

try:
    from llama_cpp.llama_chat_format import Jinja2ChatFormatter, chat_formatter_to_chat_completion_handler
except Exception:
    Jinja2ChatFormatter = None
    chat_formatter_to_chat_completion_handler = None

try:
    from llama_cpp.llama_chat_format import Qwen35ChatHandler
except Exception:
    Qwen35ChatHandler = None

try:
    from llama_cpp.llama_multimodal import GenericMTMDChatHandler
except Exception:
    try:
        from llama_cpp.llama_chat_format import GenericMTMDChatHandler
    except Exception:
        GenericMTMDChatHandler = None

try:
    from llama_cpp.llama_chat_format import Gemma4ChatHandler
except Exception:
    Gemma4ChatHandler = None


# ---------------------------------------------------------------------------
# Model folder discovery and path safety
# ---------------------------------------------------------------------------


def _ensure_llm_folder_registered() -> None:
    if folder_paths is None:
        return
    folder_name = "LLM"
    llm_dir = os.path.join(_models_dir(), folder_name)
    supported_exts = set(getattr(folder_paths, "supported_pt_extensions", set()))
    llm_exts = supported_exts | {".gguf"}
    try:
        if folder_name not in folder_paths.folder_names_and_paths:
            folder_paths.folder_names_and_paths[folder_name] = ([llm_dir], llm_exts)
            return
        paths, exts = folder_paths.folder_names_and_paths[folder_name]
        if llm_dir not in paths:
            paths.append(llm_dir)
        if isinstance(exts, set):
            exts.update(llm_exts)
        else:
            folder_paths.folder_names_and_paths[folder_name] = (paths, set(exts) | llm_exts)
    except Exception:
        return


def _llm_dirs() -> list[str]:
    roots = [os.path.realpath(os.path.join(_models_dir(), "LLM"))]
    if folder_paths is not None:
        try:
            paths = folder_paths.folder_names_and_paths.get("LLM", ([], []))[0]
            for path in paths:
                real = os.path.realpath(str(path))
                if real not in roots:
                    roots.append(real)
        except Exception:
            pass
    return roots


def list_llm_files() -> list[str]:
    _ensure_llm_folder_registered()
    if folder_paths is not None:
        try:
            return list(folder_paths.get_filename_list("LLM"))
        except Exception:
            return []
    results: list[str] = []
    for root in _llm_dirs():
        if not os.path.isdir(root):
            continue
        for dirpath, dirnames, filenames in os.walk(root):
            dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
            for filename in sorted(filenames):
                if filename.startswith("."):
                    continue
                relative = os.path.relpath(os.path.join(dirpath, filename), root).replace("\\", "/")
                results.append(relative)
    return sorted(results)


def _parse_gguf_split_name(file_path: str | os.PathLike) -> tuple[str, int, int, str] | None:
    match = GGUF_SPLIT_PATTERN.fullmatch(os.path.basename(os.fspath(file_path)))
    if match is None:
        return None
    index = int(match.group("index"))
    total = int(match.group("total"))
    if total < 2 or index < 1 or index > total:
        return None
    return match.group("prefix"), index, total, match.group("extension")


def _is_non_first_gguf_shard(file_path: str | os.PathLike) -> bool:
    split_info = _parse_gguf_split_name(file_path)
    return split_info is not None and split_info[1] != 1


def filter_llm_files(files: list[str], *, is_mmproj: bool) -> list[str]:
    allowed_extensions = {".gguf", ".safetensors", ".bin"}
    if not is_mmproj:
        allowed_extensions.update({".pth", ".pt"})
    return [
        file_path
        for file_path in files
        if ("mmproj" in file_path.lower()) == is_mmproj
        and os.path.splitext(file_path)[1].lower() in allowed_extensions
        and not _is_non_first_gguf_shard(file_path)
    ]


def _validate_model_filename(name: Any, *, label: str) -> str:
    text = str(name or "").strip()
    if (
        not text
        or len(text) > MAX_MODEL_PATH_LENGTH
        or text.startswith(("/", "\\"))
        or re.match(r"^[A-Za-z]:", text)
        or any(ord(char) < 32 for char in text)
        or "\x00" in text
        or any(part in {"..", ""} for part in re.split(r"[\\/]+", text))
    ):
        raise ValueError(f"{label}文件名无效：{text[:80]}")
    return text


def _resolve_llm_path(name: Any, *, label: str) -> str:
    relative = _validate_model_filename(name, label=label)
    candidates: list[str] = []
    for root in _llm_dirs():
        candidate = os.path.realpath(os.path.join(root, relative))
        try:
            common = os.path.commonpath([root, candidate])
        except ValueError:
            continue
        if os.path.normcase(common) != os.path.normcase(root) or os.path.normcase(candidate) == os.path.normcase(root):
            continue
        candidates.append(candidate)
        if os.path.isfile(candidate):
            return candidate
    if not candidates:
        raise ValueError(f"{label}路径超出 models/LLM 目录：{relative[:80]}")
    return candidates[0]


def _validate_gguf_shards(model_path: str, *, label: str) -> None:
    split_info = _parse_gguf_split_name(model_path)
    if split_info is None:
        return
    prefix, index, total, extension = split_info
    if index != 1:
        first_name = f"{prefix}-00001-of-{total:05d}{extension}"
        raise ValueError(f"{label}选中了 GGUF 的第 {index} 个分片。请选择第一片：{first_name}")
    parent = os.path.dirname(model_path)
    missing_files: list[str] = []
    empty_files: list[str] = []
    for shard_index in range(1, total + 1):
        shard_name = f"{prefix}-{shard_index:05d}-of-{total:05d}{extension}"
        shard_path = os.path.join(parent, shard_name)
        if not os.path.isfile(shard_path):
            missing_files.append(shard_name)
        elif os.path.getsize(shard_path) <= 0:
            empty_files.append(shard_name)
    problems: list[str] = []
    if missing_files:
        problems.append("缺少分片：" + "、".join(missing_files))
    if empty_files:
        problems.append("空分片：" + "、".join(empty_files))
    if problems:
        raise FileNotFoundError(f"{label} GGUF 分片不完整（共 {total} 片）。" + "；".join(problems))
    print(
        f"[WOSAI QwenTE] Split GGUF detected for {label}: "
        f"{total} shards; loading from {os.path.basename(model_path)}",
        flush=True,
    )


# ---------------------------------------------------------------------------
# Small numeric/option helpers
# ---------------------------------------------------------------------------


def coerce_bool(value: Any, default: bool = False) -> bool:
    if isinstance(value, bool):
        return value
    if value is None:
        return default
    if isinstance(value, (int, float)):
        try:
            return bool(value) and not (isinstance(value, float) and np.isnan(value))
        except Exception:
            return default
    text = str(value).strip().lower()
    if text in {"1", "true", "yes", "on", "开启", "是"}:
        return True
    if text in {"0", "false", "no", "off", "关闭", "否", ""}:
        return False
    return default


def coerce_int(value: Any, default: int, *, minimum: int | None = None, maximum: int | None = None) -> int:
    try:
        number = int(value)
    except Exception:
        number = int(default)
    if minimum is not None:
        number = max(minimum, number)
    if maximum is not None:
        number = min(maximum, number)
    return number


def coerce_float(
    value: Any,
    default: float,
    *,
    minimum: float | None = None,
    maximum: float | None = None,
) -> float:
    try:
        number = float(value)
    except Exception:
        number = float(default)
    if not np.isfinite(number):
        number = float(default)
    if minimum is not None:
        number = max(minimum, number)
    if maximum is not None:
        number = min(maximum, number)
    return number


def normalize_input_mode(value: Any) -> str:
    text = str(value or "").strip().lower()
    aliases = {
        "image": "image",
        "图片": "image",
        "frames": "frames",
        "逐帧": "frames",
        "video": "video",
        "视频": "video",
        "text": "text",
        "文本": "text",
    }
    return aliases.get(text, "image")


def resolve_kv_cache_type(value: Any) -> int | None:
    text = str(value or DEFAULT_KV_CACHE).strip()
    if text in {DEFAULT_KV_CACHE, "默认(F16)", "默认（F16）", "F16"}:
        return None
    if text == "q8_0":
        return GGML_TYPE_Q8_0
    raise ValueError(f"未知 KV 缓存类型：{text}")


def resolve_flash_attention(value: Any) -> int | None:
    text = str(value or DEFAULT_FLASH_ATTENTION).strip()
    if text in {DEFAULT_FLASH_ATTENTION, "不开启", "自动", "default"}:
        return None
    if text in {"on", "开启"}:
        return 1
    if text in {"off", "关闭"}:
        return 0
    raise ValueError(f"未知 Flash Attention 模式：{text}")


def normalize_seed(seed_value: Any) -> int | None:
    try:
        value = int(seed_value)
    except Exception:
        return None
    if value < 0:
        return None
    return value


# ---------------------------------------------------------------------------
# Image and chat helpers
# ---------------------------------------------------------------------------


def _pil_to_jpeg(pil: Image.Image) -> bytes:
    if pil.mode in ("RGBA", "LA") or "transparency" in pil.info:
        rgba = pil.convert("RGBA")
        background = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        background.alpha_composite(rgba)
        pil = background.convert("RGB")
    elif pil.mode not in ("RGB", "L"):
        pil = pil.convert("RGB")
    buf = io.BytesIO()
    try:
        pil.save(buf, format="JPEG", quality=INPUT_IMAGE_JPEG_QUALITY, optimize=True, progressive=True)
    except Exception as exc:
        print(f"[WOSAI QwenTE] Optimized JPEG encoding failed; falling back: {exc}", flush=True)
        buf = io.BytesIO()
        pil.save(buf, format="JPEG", quality=INPUT_IMAGE_JPEG_QUALITY)
    return buf.getvalue()


def _resize_pil_max_edge(pil: Image.Image, max_edge: int) -> Image.Image:
    if max_edge <= 0:
        return pil
    width, height = pil.size
    long_edge = max(width, height)
    if long_edge <= max_edge:
        return pil
    scale = max_edge / float(long_edge)
    new_width = max(1, int(round(width * scale)))
    new_height = max(1, int(round(height * scale)))
    return pil.resize((new_width, new_height), resample=Image.BICUBIC)


def _batch_image_index_to_base64(image_tensor: Any, index: int, max_edge: int) -> str:
    if image_tensor is None:
        return ""
    try:
        total = int(image_tensor.shape[0])
    except Exception:
        return ""
    if index < 0 or index >= total:
        return ""
    try:
        frame = image_tensor[index]
        if hasattr(frame, "cpu"):
            frame = frame.cpu()
        array = frame.numpy() if hasattr(frame, "numpy") else np.asarray(frame)
        if array.ndim == 3 and array.shape[-1] == 1:
            array = array[..., 0]
        array = np.nan_to_num(array * 255.0, nan=0.0, posinf=255.0, neginf=0.0)
        array = np.clip(array, 0, 255).astype(np.uint8)
        pil = Image.fromarray(array)
        original_size = pil.size
        pil = _resize_pil_max_edge(pil, max_edge)
        image_bytes = _pil_to_jpeg(pil)
        if original_size != pil.size:
            print(
                f"[WOSAI QwenTE] Input image auto-compressed: "
                f"{original_size[0]}x{original_size[1]} -> {pil.size[0]}x{pil.size[1]}, "
                f"JPEG quality={INPUT_IMAGE_JPEG_QUALITY}, encoded={len(image_bytes) / 1024:.1f}KB",
                flush=True,
            )
        return base64.b64encode(image_bytes).decode("utf-8")
    except Exception as exc:
        print(f"[WOSAI QwenTE] Failed to encode image frame {index}: {exc}", flush=True)
        return ""


def _print_mtp_stats(llm: Any) -> None:
    stats = getattr(llm, "last_speculative_stats", None)
    if not getattr(llm, "speculative", None) or not isinstance(stats, Mapping):
        return
    try:
        generated = int(stats.get("generation_tokens", 0) or 0)
        drafted = int(stats.get("drafted", 0) or 0)
        accepted = int(stats.get("accepted", 0) or 0)
        tok_s = float(stats.get("generation_tokens_per_second", 0.0) or 0.0)
        acceptance = float(stats.get("draft_token_acceptance_rate", 0.0) or 0.0)
    except (TypeError, ValueError, OverflowError):
        return
    if generated <= 0 and drafted <= 0:
        return
    print(
        "[WOSAI QwenTE] MTP stats: "
        f"generated={generated}, drafted={drafted}, accepted={accepted}, "
        f"acceptance={acceptance:.1%}, throughput={tok_s:.2f} tok/s",
        flush=True,
    )


def _call_chat_completion(llm: Any, *, messages: list[dict], params: dict) -> dict:
    kwargs = dict(params or {})
    kwargs["messages"] = messages
    try:
        sig = inspect.signature(llm.create_chat_completion)
        allowed = sig.parameters
        has_var_kw = any(p.kind == inspect.Parameter.VAR_KEYWORD for p in allowed.values())
    except Exception:
        sig = None
        allowed = {}
        has_var_kw = True
    if sig is not None:
        if "presence_penalty" in kwargs and "presence_penalty" not in allowed and "present_penalty" in allowed:
            kwargs["present_penalty"] = kwargs.pop("presence_penalty")
        if "present_penalty" in kwargs and "present_penalty" not in allowed and "presence_penalty" in allowed:
            kwargs["presence_penalty"] = kwargs.pop("present_penalty")
        reasoning_keys = {
            "reasoning_budget",
            "reasoning_start",
            "reasoning_end",
            "reasoning_budget_message",
            "reasoning_start_in_prompt",
            "reasoning_start_max_tokens",
        }
        if "reasoning_budget" not in allowed:
            kwargs = {k: v for k, v in kwargs.items() if k not in reasoning_keys}
        if not has_var_kw:
            kwargs = {k: v for k, v in kwargs.items() if k in allowed}
    result = llm.create_chat_completion(**kwargs)
    _print_mtp_stats(llm)
    return result


def _clean_think_text(text: Any) -> str:
    if not isinstance(text, str) or not text:
        return "" if text is None else str(text)
    cleaned = text
    cleaned = re.sub(r"<think\b[^>]*>.*?</think>", "", cleaned, flags=re.DOTALL | re.IGNORECASE)
    if re.search(r"</think>", cleaned, flags=re.IGNORECASE):
        cleaned = re.sub(r"^.*?</think>\s*", "", cleaned, count=1, flags=re.DOTALL | re.IGNORECASE)
    cleaned = re.sub(r"</?think\b[^>]*>", "", cleaned, flags=re.IGNORECASE)
    return cleaned.strip()


def _reset_llm_state(llm: Any) -> None:
    try:
        ctx = getattr(llm, "_ctx", None)
        if ctx is not None and hasattr(ctx, "memory_clear"):
            ctx.memory_clear(True)
    except Exception:
        pass
    try:
        hybrid_cache_mgr = getattr(llm, "_hybrid_cache_mgr", None)
        if hybrid_cache_mgr is not None and hasattr(hybrid_cache_mgr, "clear"):
            hybrid_cache_mgr.clear()
    except Exception:
        pass
    try:
        batch = getattr(llm, "_batch", None)
        if batch is not None and hasattr(batch, "reset"):
            batch.reset()
    except Exception:
        pass
    try:
        input_ids = getattr(llm, "input_ids", None)
        if input_ids is not None and hasattr(input_ids, "fill"):
            input_ids.fill(0)
    except Exception:
        pass
    try:
        reset = getattr(llm, "reset", None)
        if callable(reset):
            reset()
        elif hasattr(llm, "n_tokens"):
            llm.n_tokens = 0
    except Exception:
        pass


# ---------------------------------------------------------------------------
# Skill helpers (for the optional QWEN_TE_SKILL input)
# ---------------------------------------------------------------------------


def _skills_dir() -> Path:
    project_root = Path(__file__).resolve().parent.parent
    candidates = [
        project_root / "skills",
        project_root.parent / "comfyUI-llama-TE" / "skills",
    ]
    for candidate in candidates:
        try:
            if candidate.is_dir():
                return candidate.resolve()
        except OSError:
            continue
    return candidates[0]


def _safe_skill_path(path: Path, root: Path) -> Path:
    real_root = root.resolve()
    real_path = path.resolve()
    try:
        common = Path(os.path.commonpath([str(real_root), str(real_path)]))
    except ValueError as exc:
        raise ValueError("Skill 文件路径超出 Skill 目录。") from exc
    if os.path.normcase(str(common)) != os.path.normcase(str(real_root)):
        raise ValueError("Skill 文件路径超出 Skill 目录。")
    return real_path


def _read_text_limited(path: Path, *, label: str = "Skill 文件") -> str:
    try:
        if path.stat().st_size > MAX_SKILL_FILE_BYTES:
            raise ValueError(f"{label}不能超过 4 MB：{path.name}")
        with path.open("r", encoding="utf-8-sig") as file:
            return file.read()
    except UnicodeDecodeError as exc:
        raise ValueError(f"{label}不是 UTF-8 文本：{path.name}") from exc


def _parse_front_matter(text: str) -> dict[str, str]:
    if not text.startswith("---"):
        return {}
    end = text.find("\n---", 3)
    if end < 0:
        return {}
    values: dict[str, str] = {}
    lines = text[3:end].splitlines()
    index = 0
    while index < len(lines):
        match = re.match(r"^([\w-]+):\s*(.*)$", lines[index])
        if not match:
            index += 1
            continue
        key, value = match.groups()
        if value in ("|", ">"):
            index += 1
            parts: list[str] = []
            while index < len(lines) and (not lines[index].strip() or lines[index][:1].isspace()):
                parts.append(lines[index].strip())
                index += 1
            values[key] = " ".join(part for part in parts if part)
            continue
        values[key] = value.strip().strip("\"'")
        index += 1
    return values


def _read_meta_value(skill_dir: Path, key: str) -> str:
    meta_path = skill_dir / "meta.yaml"
    if not meta_path.is_file():
        return ""
    try:
        text = _read_text_limited(meta_path, label="meta.yaml")
    except ValueError:
        return ""
    for line in text.splitlines():
        match = re.match(rf"^{re.escape(key)}:\s*(.+?)\s*$", line)
        if match:
            return match.group(1).strip().strip("\"'")
    return ""


def _list_skill_references(skill_dir: Path, root: Path) -> list[str]:
    reference_dir = skill_dir / "references"
    if not reference_dir.is_dir():
        return []
    files: list[str] = []
    for dirpath, dirnames, names in os.walk(reference_dir):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith("."))
        try:
            safe_dir = _safe_skill_path(Path(dirpath), root)
        except ValueError:
            continue
        for name in sorted(names):
            if name.startswith("."):
                continue
            if os.path.splitext(name)[1].lower() not in (".md", ".txt", ".yaml", ".yml", ".json"):
                continue
            safe_file = safe_dir / name
            try:
                _safe_skill_path(safe_file, root)
            except ValueError:
                continue
            files.append(os.path.relpath(safe_file, root).replace("\\", "/"))
    return sorted(files)


def _supported_skill_file(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in (".md", ".txt")


def _create_skill_record(
    root: Path,
    file_path: Path,
    *,
    skill_id: str | None = None,
    skill_dir: Path | None = None,
    legacy_label: bool = False,
) -> dict | None:
    try:
        safe_file = _safe_skill_path(file_path, root)
        safe_dir = _safe_skill_path(skill_dir or safe_file.parent, root)
        content = _read_text_limited(safe_file)
    except (OSError, ValueError):
        return None
    relative_file = os.path.relpath(safe_file, root).replace("\\", "/")
    relative_dir = os.path.relpath(safe_dir, root).replace("\\", "/")
    if relative_dir == ".":
        relative_dir = ""
    metadata = _parse_front_matter(content)
    meta_name = _read_meta_value(safe_dir, "display-name-zh")
    meta_description = _read_meta_value(safe_dir, "summary-cn")
    fallback_name = os.path.splitext(safe_file.name)[0]
    name = meta_name or metadata.get("name") or fallback_name
    description = meta_description or metadata.get("description") or ""
    entry_id = skill_id or relative_file
    if legacy_label:
        label = f"{name} [{entry_id}]" if name != entry_id else entry_id
    else:
        label = f"{name} [{relative_file}]"
    return {
        "id": entry_id,
        "name": name,
        "label": label,
        "description": description,
        "skill_file": safe_file.name,
        "skill_path": relative_file,
        "skill_dir": relative_dir,
        "references": _list_skill_references(safe_dir, root),
    }


def discover_skills() -> list[dict]:
    root = _skills_dir()
    if not root.is_dir():
        return []
    skills: list[dict] = []
    for dirpath, dirnames, filenames in os.walk(root):
        dirnames[:] = sorted(name for name in dirnames if not name.startswith(".") and name != "references")
        filenames = sorted(name for name in filenames if not name.startswith(".") and _supported_skill_file(name))
        if not filenames:
            continue
        current_dir = Path(dirpath)
        relative_dir = os.path.relpath(current_dir, root).replace("\\", "/")
        legacy_dir = relative_dir != "." and re.fullmatch(r"[A-Za-z0-9._-]+", relative_dir or "")
        default_name = "SKILL.md"
        chinese_name = "SKILL.cn.md"
        primary_name = chinese_name if chinese_name in filenames else default_name if default_name in filenames else None
        if legacy_dir and primary_name:
            record = _create_skill_record(
                root,
                current_dir / primary_name,
                skill_id=relative_dir,
                skill_dir=current_dir,
                legacy_label=True,
            )
            if record:
                skills.append(record)
        for filename in filenames:
            if filename in (default_name, chinese_name) and primary_name and legacy_dir:
                continue
            record = _create_skill_record(root, current_dir / filename, skill_dir=current_dir)
            if record:
                skills.append(record)
            if len(skills) >= MAX_SKILL_ITEMS:
                break
        if len(skills) >= MAX_SKILL_ITEMS:
            break
    return sorted(skills, key=lambda item: (str(item["label"]).casefold(), str(item["id"]).casefold()))


def get_skill(skill_id: str) -> dict | None:
    target = str(skill_id or "")
    return next((skill for skill in discover_skills() if skill["id"] == target), None)


def read_skill_body(skill: dict) -> str:
    root = _skills_dir()
    skill_path = str(skill.get("skill_path") or "")
    if not skill_path:
        skill_dir_value = str(skill.get("skill_dir") or "")
        base_dir = root / skill_dir_value if skill_dir_value else root / str(skill.get("id") or "")
        path = _safe_skill_path(base_dir / str(skill.get("skill_file") or ""), root)
    else:
        path = _safe_skill_path(root / skill_path, root)
    return _read_text_limited(path)


def build_inline_skill_system_prompt(base_system: str, file_name: str, content: str, instruction: str = "") -> str:
    name = os.path.basename(str(file_name or "loaded_skill.txt")) or "loaded_skill.txt"
    text = str(content or "").strip()
    if len(text.encode("utf-8")) > MAX_SKILL_FILE_BYTES:
        raise ValueError("加载 Skill/提示词文件不能超过 4 MB。")
    parts = [
        str(base_system or "").strip(),
        f"当前加载文件：{name}\n===== {name} =====\n{text}",
    ]
    if instruction:
        parts.append(str(instruction).strip())
    return "\n\n".join(part for part in parts if part)


def _auto_select_image_skill(llm: Any, skills: list[dict], user_text: str) -> dict | None:
    if not skills:
        return None
    catalogue = "\n".join(
        f'- {item["id"]}: {item["name"]}；{str(item.get("description") or "")[:500]}'
        for item in skills[:MAX_SKILL_ITEMS]
        if isinstance(item, Mapping)
    )
    messages = [
        {
            "role": "system",
            "content": "根据用户任务选择唯一最匹配的 Skill。只输出 Skill ID，不解释，不添加标点。",
        },
        {"role": "user", "content": f"可用 Skills：\n{catalogue}\n\n用户任务：\n{user_text}"},
    ]
    _reset_llm_state(llm)
    result = _call_chat_completion(
        llm,
        messages=messages,
        params={"max_tokens": 80, "temperature": 0.0, "top_p": 1.0, "top_k": 1, "seed": 0, "stream": False},
    )
    try:
        content = str(result.get("choices", [{}])[0].get("message", {}).get("content", ""))
    except Exception:
        content = ""
    selected = _clean_think_text(content).strip().strip("`'\".,，。 ")
    valid_ids = {str(item.get("id") or "") for item in skills if isinstance(item, Mapping)}
    selected_id = selected if selected in valid_ids else next(
        (skill_id for skill_id in valid_ids if skill_id and skill_id in selected),
        "",
    )
    if not selected_id:
        raise ValueError(f"自动选择 Skill 失败，模型返回：{selected[:120]}。请手动选择 Skill。")
    return get_skill(selected_id)


def _build_image_skill_system_prompt(base_system: str, skill: dict) -> str:
    references = "\n".join(f"- {path}" for path in skill.get("references", [])) or "- 无"
    return "\n\n".join(
        part
        for part in (
            base_system.strip(),
            f"当前 Skill：{skill['name']} ({skill['id']})\n"
            f"可用 references（本节点为单次推理，不会自动加载未请求的 reference）：\n{references}\n\n"
            f"===== {skill['skill_file']} =====\n{read_skill_body(skill)}",
            "这是一次单次图像/文本推理。请直接根据当前 Skill 完成用户任务，不要输出 qwen_te_state 状态标记。",
        )
        if part
    )


def _build_image_inline_skill_system_prompt(base_system: str, inline_file: dict) -> str:
    return build_inline_skill_system_prompt(
        base_system,
        inline_file.get("name") or "loaded_skill.txt",
        inline_file.get("content") or "",
        "这是一次单次图像/文本推理。请直接根据当前加载文件完成用户任务，不要输出 qwen_te_state 状态标记。",
    )


# ---------------------------------------------------------------------------
# Model loading and chat handler creation
# ---------------------------------------------------------------------------


def _llama_init_supports(param_name: str) -> bool | None:
    if Llama is None:
        return None
    try:
        return param_name in inspect.signature(Llama.__init__).parameters
    except Exception:
        return None


def _spec_config_supports(param_name: str) -> bool | None:
    if SpecConfig is None:
        return None
    try:
        return param_name in inspect.signature(SpecConfig).parameters
    except Exception:
        return None


def _throw_llama_unavailable() -> None:
    message = "未检测到 llama-cpp-python（llama_cpp）。请先安装/更新该依赖。"
    if _llama_cpp_import_error is not None:
        detail = f"{type(_llama_cpp_import_error).__name__}: {_llama_cpp_import_error}"
        raise RuntimeError(
            f"{message}\n当前 Python：{sys.executable}\n原始导入错误：{detail}"
        ) from _llama_cpp_import_error
    raise RuntimeError(message)


def _print_llama_runtime(n_gpu_layers: int) -> None:
    module_path = getattr(_llama_cpp_package, "__file__", None) or "unknown"
    version = getattr(_llama_cpp_package, "__version__", None) or "unknown"
    if n_gpu_layers == 0:
        requested_layers = "CPU only (0)"
    elif n_gpu_layers < 0:
        requested_layers = f"all available ({n_gpu_layers})"
    else:
        requested_layers = str(n_gpu_layers)
    gpu_offload = None
    gpu_check_error = None
    if callable(_llama_supports_gpu_offload):
        try:
            gpu_offload = bool(_llama_supports_gpu_offload())
        except Exception as exc:
            gpu_check_error = f"{type(exc).__name__}: {exc}"
    print(f"[WOSAI QwenTE] Python executable: {sys.executable}", flush=True)
    print(f"[WOSAI QwenTE] llama_cpp module: {module_path}", flush=True)
    print(f"[WOSAI QwenTE] llama_cpp version: {version}", flush=True)
    print(f"[WOSAI QwenTE] Requested GPU layers: {requested_layers}", flush=True)
    if gpu_offload is True:
        print("[WOSAI QwenTE] llama.cpp GPU offload available: yes", flush=True)
    elif gpu_offload is False:
        print("[WOSAI QwenTE] llama.cpp GPU offload available: no", flush=True)
        if n_gpu_layers != 0:
            print(
                "[WOSAI QwenTE] WARNING: GPU offload was requested, but no GPU backend is available. "
                "The model will run on CPU. Check ggml-cuda.dll, the matching CUDA runtime, "
                "the NVIDIA driver, and conflicting CUDA/OpenMP DLLs.",
                flush=True,
            )
    else:
        detail = f" ({gpu_check_error})" if gpu_check_error else ""
        print(f"[WOSAI QwenTE] llama.cpp GPU offload available: unknown{detail}", flush=True)


def _read_gguf_mtp_layers(model_path: str) -> int | None:
    if Path(model_path).suffix.lower() != ".gguf":
        return None
    fixed_types = {
        0: ("<B", 1),
        1: ("<b", 1),
        2: ("<H", 2),
        3: ("<h", 2),
        4: ("<I", 4),
        5: ("<i", 4),
        6: ("<f", 4),
        7: ("<?", 1),
        10: ("<Q", 8),
        11: ("<q", 8),
        12: ("<d", 8),
    }
    try:
        with open(model_path, "rb") as gguf:
            def read_exact(size: int) -> bytes:
                data = gguf.read(size)
                if len(data) != size:
                    raise EOFError("unexpected end of GGUF metadata")
                return data

            def read_string() -> str:
                size = struct.unpack("<Q", read_exact(8))[0]
                if size > 16 * 1024 * 1024:
                    raise ValueError("GGUF metadata string too large")
                return read_exact(size).decode("utf-8", errors="replace")

            def read_or_skip_value(value_type: int, capture: bool = False):
                if value_type in fixed_types:
                    fmt, size = fixed_types[value_type]
                    data = read_exact(size)
                    return struct.unpack(fmt, data)[0] if capture else None
                if value_type == 8:
                    value = read_string()
                    return value if capture else None
                if value_type == 9:
                    element_type = struct.unpack("<I", read_exact(4))[0]
                    count = struct.unpack("<Q", read_exact(8))[0]
                    if element_type in fixed_types:
                        gguf.seek(fixed_types[element_type][1] * count, os.SEEK_CUR)
                    else:
                        for _ in range(count):
                            read_or_skip_value(element_type, False)
                    return None
                raise ValueError(f"unsupported GGUF metadata type: {value_type}")

            if read_exact(4) != b"GGUF":
                return None
            version = struct.unpack("<I", read_exact(4))[0]
            if version not in (2, 3):
                return None
            tensor_count, metadata_count = struct.unpack("<QQ", read_exact(16))
            mtp_layers = 0
            for _ in range(metadata_count):
                key = read_string()
                value_type = struct.unpack("<I", read_exact(4))[0]
                capture = key.lower().endswith(".nextn_predict_layers")
                value = read_or_skip_value(value_type, capture)
                if capture and isinstance(value, (int, float)):
                    mtp_layers = max(mtp_layers, int(value))
            if mtp_layers <= 0:
                for _ in range(tensor_count):
                    tensor_name = read_string().lower()
                    dimensions = struct.unpack("<I", read_exact(4))[0]
                    gguf.seek(dimensions * 8 + 4 + 8, os.SEEK_CUR)
                    if ".nextn." in tensor_name or ".mtp." in tensor_name:
                        mtp_layers = 1
            return mtp_layers
    except (OSError, EOFError, ValueError, struct.error):
        return None


def _create_multimodal_handler(handler_class, mmproj_path: str, **kwargs):
    try:
        return handler_class(mmproj_path=mmproj_path, **kwargs)
    except TypeError as exc:
        error_text = str(exc)
        rejects_mmproj_path = "mmproj_path" in error_text and "unexpected" in error_text.lower()
        requires_clip_model_path = "clip_model_path" in error_text and "required" in error_text.lower()
        if not (rejects_mmproj_path or requires_clip_model_path):
            raise
        return handler_class(clip_model_path=mmproj_path, **kwargs)


def _create_qwen35_chat_handler(
    mmproj_path: str,
    *,
    enable_thinking: bool,
    preserve_thinking: bool,
    reasoning_effort: str | None = None,
    chat_template_override: str | None = None,
):
    if Qwen35ChatHandler is None:
        raise RuntimeError("当前 llama-cpp-python 不支持 Qwen35ChatHandler，请更新 llama-cpp-python。")
    shared_kwargs: dict[str, Any] = {"verbose": False}
    if reasoning_effort is not None:
        shared_kwargs["extra_template_arguments"] = {"reasoning_effort": reasoning_effort}
    if chat_template_override:
        shared_kwargs["chat_template_override"] = chat_template_override
    candidate_kwargs = [
        {"enable_thinking": enable_thinking, "add_vision_id": True, "preserve_thinking": preserve_thinking, **shared_kwargs},
        {"enable_thinking": enable_thinking, "preserve_thinking": preserve_thinking, **shared_kwargs},
        {"enable_thinking": enable_thinking, "add_vision_id": True, **shared_kwargs},
        {"enable_thinking": enable_thinking, **shared_kwargs},
    ]
    last_error = None
    for kwargs in candidate_kwargs:
        try:
            return _create_multimodal_handler(Qwen35ChatHandler, mmproj_path, **kwargs)
        except TypeError as exc:
            last_error = exc
    if last_error is not None:
        raise last_error
    raise RuntimeError("创建 Qwen35ChatHandler 失败。")


def _adapt_qwen38_mtmd_template(chat_template: str) -> str:
    if not chat_template or "<|image_pad|>" not in chat_template:
        return chat_template
    image_output_pattern = r"\{\{-?\s*(['\"])<\|vision_start\|><\|image_pad\|><\|vision_end\|>\1\s*-?\}\}"
    image_output_replacement = (
        "{{- '<|vision_start|>' }}"
        "{%- if item.image_url is string %}"
        "{{- item.image_url }}"
        "{%- else %}"
        "{{- item.image_url.url }}"
        "{%- endif %}"
        "{{- '<|vision_end|>' }}"
    )
    adapted_template, replacement_count = re.subn(image_output_pattern, image_output_replacement, chat_template)
    if replacement_count == 0:
        raise RuntimeError("Qwen3.8 聊天模板包含 <|image_pad|>，但格式无法适配当前 llama.cpp MTMD handler。")
    return adapted_template


def _create_qwen38_vision_handler(
    mmproj_path: str,
    *,
    chat_template: str,
    enable_thinking: bool,
    preserve_thinking: bool,
    reasoning_effort: str,
):
    generic_error = None
    if GenericMTMDChatHandler is not None:
        try:
            handler = _create_multimodal_handler(
                GenericMTMDChatHandler,
                mmproj_path,
                chat_format=chat_template,
                extra_template_arguments={
                    "add_vision_id": True,
                    "enable_thinking": enable_thinking,
                    "preserve_thinking": preserve_thinking,
                    "reasoning_effort": reasoning_effort,
                },
                verbose=False,
            )
            print("[WOSAI QwenTE] Qwen3.8 multimodal handler: GenericMTMDChatHandler", flush=True)
            return handler
        except TypeError as exc:
            generic_error = exc
    if Qwen35ChatHandler is not None:
        print(
            "[WOSAI QwenTE] WARNING: GenericMTMDChatHandler unavailable; using Qwen35ChatHandler fallback.",
            flush=True,
        )
        return _create_qwen35_chat_handler(
            mmproj_path,
            enable_thinking=enable_thinking,
            preserve_thinking=preserve_thinking,
            reasoning_effort=reasoning_effort,
            chat_template_override=_adapt_qwen38_mtmd_template(chat_template),
        )
    if generic_error is not None:
        raise RuntimeError("创建 Qwen3.8 GenericMTMDChatHandler 失败。") from generic_error
    raise RuntimeError(
        "当前 llama-cpp-python 不支持 GenericMTMDChatHandler 或 Qwen35ChatHandler，请更新 llama-cpp-python。"
    )


def _create_qwen38_text_handler(llm: Any, *, enable_thinking: bool, preserve_thinking: bool, reasoning_effort: str):
    if Jinja2ChatFormatter is None or chat_formatter_to_chat_completion_handler is None:
        raise RuntimeError("当前 llama-cpp-python 不支持 Qwen3.8 聊天模板，请更新 llama-cpp-python。")
    metadata = getattr(llm, "metadata", {}) or {}
    chat_template = metadata.get("tokenizer.chat_template")
    if not chat_template:
        raise RuntimeError("Qwen3.8 GGUF 缺少 tokenizer.chat_template，无法应用推理强度设置。")
    model = getattr(llm, "_model", None)

    def token_text(token_id: int) -> str:
        if token_id == -1 or model is None or not hasattr(model, "token_get_text"):
            return ""
        return model.token_get_text(token_id)

    eos_token_id = llm.token_eos()
    bos_token_id = llm.token_bos()
    eot_token_id = llm.token_eot()
    stop_token_ids = [token_id for token_id in (eos_token_id, eot_token_id) if token_id != -1] or None
    formatter = Jinja2ChatFormatter(
        template=chat_template,
        eos_token=token_text(eos_token_id),
        bos_token=token_text(bos_token_id),
        stop_token_ids=stop_token_ids,
    )

    def qwen38_formatter(*, messages, **kwargs):
        kwargs.update(
            {
                "enable_thinking": enable_thinking,
                "preserve_thinking": preserve_thinking,
                "reasoning_effort": reasoning_effort,
            }
        )
        return formatter(messages=messages, **kwargs)

    return chat_formatter_to_chat_completion_handler(qwen38_formatter)


def _apply_qwen38_recommended_sampling(qwen_model: Any, temperature: float, top_p: float, top_k: int) -> tuple[float, float, int]:
    settings = getattr(qwen_model, "settings", {}) or {}
    if settings.get("family") not in QWEN38_FAMILIES:
        return float(temperature), float(top_p), int(top_k)
    rec_temperature, rec_top_p, rec_top_k = (
        QWEN38_THINK_SAMPLING if bool(settings.get("think", False)) else QWEN38_NO_THINK_SAMPLING
    )
    effective_temperature = rec_temperature if abs(float(temperature) - LEGACY_DEFAULT_TEMPERATURE) < 1e-9 else float(temperature)
    effective_top_p = rec_top_p if abs(float(top_p) - LEGACY_DEFAULT_TOP_P) < 1e-9 else float(top_p)
    effective_top_k = rec_top_k if int(top_k) == LEGACY_DEFAULT_TOP_K else int(top_k)
    return effective_temperature, effective_top_p, effective_top_k


def _qwen38_min_p(qwen_model: Any) -> float | None:
    settings = getattr(qwen_model, "settings", {}) or {}
    return 0.0 if settings.get("family") in QWEN38_FAMILIES else None


def _log_qwen38_reasoning(qwen_model: Any) -> None:
    settings = getattr(qwen_model, "settings", {}) or {}
    if settings.get("family") not in QWEN38_FAMILIES:
        return
    thinking_enabled = bool(settings.get("think", False))
    reasoning_effort = str(settings.get("reasoning_effort", DEFAULT_REASONING_EFFORT))
    thinking_text = "true" if thinking_enabled else "false"
    effort_text = reasoning_effort if thinking_enabled else f"{reasoning_effort} (inactive because thinking is disabled)"
    print(
        f"[WOSAI QwenTE] Qwen3.8 reasoning settings: thinking_enabled={thinking_text}, "
        f"reasoning_effort={effort_text}",
        flush=True,
    )


@dataclass
class QwenModel:
    llm: Any
    settings: dict
    chat_handler: Any = None


class QwenStorage:
    model: QwenModel | None = None

    @classmethod
    def unload(cls) -> None:
        try:
            if cls.model and getattr(cls.model.llm, "close", None):
                cls.model.llm.close()
        except Exception:
            pass
        cls.model = None
        gc.collect()
        _soft_empty_cache()

    @classmethod
    def load(cls, config: dict) -> QwenModel:
        if Llama is None:
            _throw_llama_unavailable()
        if cls.model and cls.model.settings == config:
            return cls.model
        cls.unload()

        model_path = _resolve_llm_path(config.get("model"), label="主模型")
        if not os.path.isfile(model_path):
            raise FileNotFoundError(f"找不到模型文件：{model_path}")
        _validate_gguf_shards(model_path, label="main model")

        mmproj = config.get("mmproj", NONE_OPTION)
        mmproj_path = None
        if mmproj and mmproj != NONE_OPTION:
            mmproj_path = _resolve_llm_path(mmproj, label="mmproj")
            if not os.path.isfile(mmproj_path):
                raise FileNotFoundError(f"找不到 mmproj 文件：{mmproj_path}")
            _validate_gguf_shards(mmproj_path, label="mmproj")

        family = str(config.get("family") or DEFAULT_FAMILY)
        if family not in MODEL_FAMILIES:
            raise ValueError(f"未知模型系列：{family}")
        think = bool(config.get("think", False))
        preserve_thinking = bool(config.get("preserve_thinking", False))
        reasoning_effort = str(config.get("reasoning_effort", DEFAULT_REASONING_EFFORT))
        if reasoning_effort not in QWEN38_REASONING_OPTIONS:
            raise ValueError(f"未知 Qwen3.8 推理强度：{reasoning_effort}")
        cpu_moe = bool(config.get("cpu_moe", False))
        n_cpu_moe = coerce_int(config.get("n_cpu_moe", 0), 0, minimum=0, maximum=256)
        cache_type_k = config.get("cache_type_k", DEFAULT_KV_CACHE)
        cache_type_v = config.get("cache_type_v", DEFAULT_KV_CACHE)
        mtp_enabled = bool(config.get("mtp_enabled", False))
        mtp_draft_tokens = coerce_int(
            config.get("mtp_draft_tokens", DEFAULT_MTP_DRAFT_TOKENS),
            DEFAULT_MTP_DRAFT_TOKENS,
            minimum=1,
            maximum=8,
        )
        mtp_draft_model = config.get("mtp_draft_model", NONE_OPTION) or NONE_OPTION

        mtp_families = {"Qwen3.5-VL", "Qwen3.6-VL"} | QWEN38_FAMILIES
        is_flash_next = family == "Qwen3.8-Flash-Next"
        external_mtp_path = None
        use_mtp = False
        if mtp_enabled and mmproj_path:
            print(
                "[WOSAI QwenTE] MTP speculative decoding is disabled when mmproj is loaded (text-only MTP path).",
                flush=True,
            )
        elif mtp_enabled and is_flash_next:
            if mtp_draft_model == NONE_OPTION:
                raise ValueError(
                    "Qwen3.8-Flash-Next 启用了 MTP，但未选择 MTP 草稿模型。"
                    "请选择 mtp-Qwen3.8-Flash-Next-shared-Q8_0.gguf。"
                )
            external_mtp_path = _resolve_llm_path(mtp_draft_model, label="MTP 草稿模型")
            if not os.path.isfile(external_mtp_path):
                raise FileNotFoundError(f"找不到 MTP 草稿模型：{external_mtp_path}")
            _validate_gguf_shards(external_mtp_path, label="MTP draft model")
            use_mtp = True
        elif mtp_enabled and family not in mtp_families:
            print(f"[WOSAI QwenTE] MTP speculative decoding is not enabled for model family {family}.", flush=True)
        elif mtp_enabled:
            mtp_layers = _read_gguf_mtp_layers(model_path)
            if mtp_layers is None:
                print("[WOSAI QwenTE] MTP requested but selected model is not an inspectable GGUF; disabled.", flush=True)
            elif mtp_layers <= 0:
                print(f"[WOSAI QwenTE] MTP requested for {family} but GGUF has no embedded MTP/NextN layers; disabled.", flush=True)
            else:
                use_mtp = True
                print(f"[WOSAI QwenTE] Embedded MTP/NextN layers detected: {mtp_layers}", flush=True)
        if use_mtp and (SpecConfig is None or SpeculativeType is None):
            raise RuntimeError("当前 llama-cpp-python 不支持 0.3.48 的 MTP SpecConfig，请更新该依赖。")

        chat_handler = None
        if mmproj_path:
            if family == "Qwen3-VL":
                if Qwen3VLChatHandler is None:
                    raise RuntimeError("当前 llama-cpp-python 不支持 Qwen3VLChatHandler，请更新 llama-cpp-python。")
                try:
                    chat_handler = _create_multimodal_handler(Qwen3VLChatHandler, mmproj_path, force_reasoning=think, verbose=False)
                except Exception:
                    try:
                        chat_handler = _create_multimodal_handler(Qwen3VLChatHandler, mmproj_path, use_think_prompt=think, verbose=False)
                    except Exception:
                        chat_handler = _create_multimodal_handler(Qwen3VLChatHandler, mmproj_path, verbose=False)
            elif family in ("Qwen3.5-VL", "Qwen3.6-VL"):
                chat_handler = _create_qwen35_chat_handler(
                    mmproj_path,
                    enable_thinking=think,
                    preserve_thinking=preserve_thinking,
                )
            elif family in QWEN38_FAMILIES:
                chat_handler = None
            else:
                raise ValueError(f"未知模型系列：{family}")

        n_ctx = coerce_int(config.get("n_ctx", 8192), 8192, minimum=1024, maximum=327680)
        n_gpu_layers = coerce_int(config.get("n_gpu_layers", -1), -1, minimum=-1, maximum=9999)
        flash_attn_mode = config.get("flash_attn", DEFAULT_FLASH_ATTENTION)
        flash_attn_type = resolve_flash_attention(flash_attn_mode)
        llama_kwargs: dict[str, Any] = {
            "model_path": model_path,
            "chat_handler": chat_handler,
            "n_ctx": n_ctx,
            "n_gpu_layers": n_gpu_layers,
            "verbose": False,
        }
        if flash_attn_type is not None:
            if _llama_init_supports("flash_attn_type") is False:
                raise RuntimeError("当前 llama-cpp-python 不支持 Flash Attention 设置，请更新该依赖。")
            llama_kwargs["flash_attn_type"] = flash_attn_type
        if use_mtp:
            if _llama_init_supports("speculative") is False:
                raise RuntimeError("当前 llama-cpp-python 不支持 speculative 参数，请更新到 0.3.48 或更高版本。")
            if external_mtp_path and _spec_config_supports("draft_model_path") is not True:
                raise RuntimeError(
                    "当前 llama-cpp-python 的 SpecConfig 不支持 draft_model_path；"
                    "请更新到支持 Qwen3.8-Flash-Next MTP 的 0.3.49 构建。"
                )
            spec_kwargs: dict[str, Any] = {
                "spec_type": SpeculativeType.DRAFT_MTP,
                "draft_n_max": mtp_draft_tokens,
            }
            if external_mtp_path:
                spec_kwargs["draft_model_path"] = external_mtp_path
            llama_kwargs["speculative"] = SpecConfig(**spec_kwargs)
        if _llama_init_supports("ctx_checkpoints") is not False:
            llama_kwargs["ctx_checkpoints"] = 0
        type_k = resolve_kv_cache_type(cache_type_k)
        type_v = resolve_kv_cache_type(cache_type_v)
        wants_custom_kv = type_k is not None or type_v is not None
        supports_type_k = _llama_init_supports("type_k")
        supports_type_v = _llama_init_supports("type_v")
        if wants_custom_kv and (supports_type_k is False or supports_type_v is False):
            raise RuntimeError("当前 llama-cpp-python 不支持 type_k/type_v（KV cache 量化），请更新该依赖后再使用 q8_0。")
        if type_k is not None:
            llama_kwargs["type_k"] = type_k
        if type_v is not None:
            llama_kwargs["type_v"] = type_v
        if family == "Qwen3.6-VL":
            supports_cpu_moe = _llama_init_supports("cpu_moe")
            supports_n_cpu_moe = _llama_init_supports("n_cpu_moe")
            wants_cpu_moe = cpu_moe
            wants_n_cpu_moe = n_cpu_moe > 0 and not cpu_moe
            if (wants_cpu_moe and supports_cpu_moe is False) or (wants_n_cpu_moe and supports_n_cpu_moe is False):
                raise RuntimeError("当前 llama-cpp-python 不支持 cpu_moe / n_cpu_moe，请更新到 0.3.37 或更高版本。")
            if wants_cpu_moe:
                llama_kwargs["cpu_moe"] = True
            elif wants_n_cpu_moe:
                llama_kwargs["n_cpu_moe"] = n_cpu_moe
        llm = Llama(**llama_kwargs)
        _print_llama_runtime(n_gpu_layers)
        if flash_attn_type is not None:
            print(
                f"[WOSAI QwenTE] Flash Attention override: {'enabled' if flash_attn_type == 1 else 'disabled'}",
                flush=True,
            )
        if use_mtp:
            active_spec = getattr(llm, "speculative", None)
            if active_spec is not None:
                print(
                    f"[WOSAI QwenTE] MTP speculative decoding: enabled (draft_n_max={mtp_draft_tokens})",
                    flush=True,
                )
            else:
                print("[WOSAI QwenTE] WARNING: MTP was requested but no speculative engine is active.", flush=True)
        if family in QWEN38_FAMILIES:
            try:
                chat_template = (getattr(llm, "metadata", {}) or {}).get("tokenizer.chat_template")
                if not chat_template:
                    raise RuntimeError("Qwen3.8 GGUF 缺少 tokenizer.chat_template，无法应用 Qwen3.8 推理设置。")
                if mmproj_path:
                    chat_handler = _create_qwen38_vision_handler(
                        mmproj_path,
                        chat_template=chat_template,
                        enable_thinking=think,
                        preserve_thinking=preserve_thinking,
                        reasoning_effort=reasoning_effort,
                    )
                else:
                    chat_handler = _create_qwen38_text_handler(
                        llm,
                        enable_thinking=think,
                        preserve_thinking=preserve_thinking,
                        reasoning_effort=reasoning_effort,
                    )
                llm.chat_handler = chat_handler
            except Exception:
                try:
                    llm.close()
                except Exception:
                    pass
                raise
        cls.model = QwenModel(llm=llm, settings=dict(config), chat_handler=chat_handler)
        return cls.model


def install_unload_hook() -> None:
    if _comfy_mm is None:
        return
    try:
        if getattr(_comfy_mm, "_wosai_qwen_unload_hook_installed", False):
            return
        original = getattr(_comfy_mm, "unload_all_models", None)
        if original is None or not callable(original):
            return

        @wraps(original)
        def wrapped_unload_all_models(*args, **kwargs):
            try:
                QwenStorage.unload()
            except Exception:
                pass
            return original(*args, **kwargs)

        _comfy_mm.unload_all_models = wrapped_unload_all_models
        _comfy_mm._wosai_qwen_unload_hook_installed = True
    except Exception:
        return


install_unload_hook()


def build_model_config(
    *,
    model_family: Any,
    main_model: Any,
    mmproj: Any,
    enable_thinking: Any,
    preserve_thinking: Any,
    n_ctx: Any,
    gpu_layers: Any,
    cache_type_k: Any,
    cache_type_v: Any,
    cpu_moe: Any,
    n_cpu_moe: Any,
    reasoning_effort: Any,
    mtp_enabled: Any,
    mtp_draft_tokens: Any,
    flash_attention: Any,
    mtp_draft_model: Any,
) -> dict:
    family = str(model_family or DEFAULT_FAMILY)
    if family not in MODEL_FAMILIES:
        raise ValueError(f"未知模型系列：{family}")
    model_name = str(main_model or "").strip()
    if not model_name or model_name == NO_MODEL_PLACEHOLDER:
        raise RuntimeError("未找到可用模型文件。请把模型放到 ComfyUI/models/LLM/ 后重启。")
    mmproj_name = str(mmproj or NONE_OPTION).strip() or NONE_OPTION
    mtp_model_name = str(mtp_draft_model or NONE_OPTION).strip() or NONE_OPTION
    effort = str(reasoning_effort or DEFAULT_REASONING_EFFORT)
    if effort not in QWEN38_REASONING_OPTIONS:
        raise ValueError(f"未知 Qwen3.8 推理强度：{effort}")
    cache_k = str(cache_type_k or DEFAULT_KV_CACHE)
    cache_v = str(cache_type_v or DEFAULT_KV_CACHE)
    resolve_kv_cache_type(cache_k)
    resolve_kv_cache_type(cache_v)
    flash = str(flash_attention or DEFAULT_FLASH_ATTENTION)
    resolve_flash_attention(flash)
    return {
        "family": family,
        "model": model_name,
        "mmproj": mmproj_name,
        "think": coerce_bool(enable_thinking, False),
        "preserve_thinking": coerce_bool(preserve_thinking, False),
        "reasoning_effort": effort,
        "cpu_moe": coerce_bool(cpu_moe, False),
        "n_cpu_moe": coerce_int(n_cpu_moe, 0, minimum=0, maximum=256),
        "n_ctx": coerce_int(n_ctx, 8192, minimum=1024, maximum=327680),
        "n_gpu_layers": coerce_int(gpu_layers, -1, minimum=-1, maximum=9999),
        "cache_type_k": cache_k,
        "cache_type_v": cache_v,
        "mtp_enabled": coerce_bool(mtp_enabled, False),
        "mtp_draft_tokens": coerce_int(mtp_draft_tokens, DEFAULT_MTP_DRAFT_TOKENS, minimum=1, maximum=8),
        "flash_attn": flash,
        "mtp_draft_model": mtp_model_name,
    }


def _guard_auto_unload(func):
    @wraps(func)
    def wrapped(qwen_model: Any, **kwargs):
        auto_unload_value = coerce_bool(kwargs.pop("auto_unload", False), False)
        try:
            return func(qwen_model, auto_unload=False, **kwargs)
        finally:
            if auto_unload_value:
                QwenStorage.unload()

    return wrapped


@_guard_auto_unload
def run_qwen_te_image_infer(
    qwen_model: Any,
    *,
    input_mode: Any = "image",
    prompt: Any = "",
    system_prompt: Any = DEFAULT_IMAGE_SYSTEM_PROMPT,
    max_frames: Any = 24,
    max_edge: Any = 1024,
    max_tokens: Any = 1024,
    temperature: Any = LEGACY_DEFAULT_TEMPERATURE,
    top_p: Any = LEGACY_DEFAULT_TOP_P,
    top_k: Any = LEGACY_DEFAULT_TOP_K,
    repeat_penalty: Any = 1.0,
    frequency_penalty: Any = 0.0,
    presence_penalty: Any = 0.0,
    seed: Any = 0,
    keep_think: Any = True,
    auto_unload: Any = False,
    skill_loader: Any = None,
    main_image: Any = None,
    extra_images: tuple[Any, ...] = (),
) -> str:
    mode = str(input_mode or "image").strip()
    mode_aliases = {"图片": "image", "逐帧": "frames", "视频": "video", "文本": "text"}
    mode = mode_aliases.get(mode, mode)
    if mode not in {"image", "frames", "video", "text"}:
        raise ValueError(f"未知输入模式：{mode}")

    need_reload = False
    if QwenStorage.model is None:
        need_reload = True
    elif qwen_model is not QwenStorage.model:
        if hasattr(qwen_model, "settings") and getattr(qwen_model, "settings") == QwenStorage.model.settings:
            qwen_model = QwenStorage.model
        else:
            need_reload = True
    if need_reload:
        if not hasattr(qwen_model, "settings"):
            raise RuntimeError("输入的模型对象缺少配置信息，无法自动重载。请先运行「千问模型加载器」。")
        if Llama is None:
            _throw_llama_unavailable()
        QwenStorage.load(qwen_model.settings)
        qwen_model = QwenStorage.model
    if qwen_model is None or not hasattr(qwen_model, "llm") or qwen_model.llm is None:
        raise RuntimeError("模型对象内部 llm 实例无效，请检查模型文件完整性，或重新加载模型。")

    llm = qwen_model.llm
    prompt_text = str(prompt or "").strip()
    system_text = str(system_prompt or "").strip()
    frames_limit = coerce_int(max_frames, 24, minimum=2, maximum=1024)
    max_edge_value = coerce_int(max_edge, 1024, minimum=128, maximum=16384)
    max_token_value = coerce_int(max_tokens, 1024, minimum=20, maximum=1048576)
    temp_value = coerce_float(temperature, LEGACY_DEFAULT_TEMPERATURE, minimum=0.0, maximum=2.0)
    top_p_value = coerce_float(top_p, LEGACY_DEFAULT_TOP_P, minimum=0.0, maximum=1.0)
    top_k_value = coerce_int(top_k, LEGACY_DEFAULT_TOP_K, minimum=0, maximum=200)
    repeat_value = coerce_float(repeat_penalty, 1.0, minimum=0.5, maximum=2.0)
    frequency_value = coerce_float(frequency_penalty, 0.0, minimum=0.0, maximum=2.0)
    presence_value = coerce_float(presence_penalty, 0.0, minimum=0.0, maximum=2.0)
    keep_think_value = coerce_bool(keep_think, True)

    messages: list[dict] = []
    if mode == "text":
        if not system_text:
            system_text = DEFAULT_QWEN_TEXT_SYSTEM_PROMPT
    elif mode == "video" and system_text:
        system_text = "请将输入的图片序列当做视频而不是静态帧序列, " + system_text

    if isinstance(skill_loader, dict):
        selected_id = str(skill_loader.get("selected") or "").strip()
        inline_file = skill_loader.get("inline_file")
        if isinstance(inline_file, dict) and str(inline_file.get("content") or "").strip():
            if not system_text:
                system_text = DEFAULT_QWEN_TEXT_SYSTEM_PROMPT
            system_text = _build_image_inline_skill_system_prompt(system_text, inline_file)
        else:
            if selected_id:
                skill = get_skill(selected_id)
            else:
                skill = _auto_select_image_skill(
                    llm,
                    skill_loader.get("skills") or [],
                    "\n".join(part for part in (system_text, prompt_text) if str(part or "").strip()),
                )
            if skill is None:
                raise ValueError("Skill 已不存在，请刷新 Skill加载器并重新选择。")
            if not system_text:
                system_text = DEFAULT_QWEN_TEXT_SYSTEM_PROMPT
            system_text = _build_image_skill_system_prompt(system_text, skill)

    if system_text:
        messages.append({"role": "system", "content": system_text})

    image_sources = [main_image, *extra_images]
    try:
        total_images = int(main_image.shape[0]) if main_image is not None else 0
    except Exception:
        total_images = 0
    multi_image_sources = []
    for image_source in image_sources:
        if image_source is None:
            continue
        try:
            if int(image_source.shape[0]) > 0:
                multi_image_sources.append(image_source)
        except Exception:
            continue

    if mode == "image" and not multi_image_sources:
        raise ValueError("未检测到图片输入。")
    if mode in ("frames", "video") and total_images == 0:
        raise ValueError("未检测到图片输入。")

    if mode == "image":
        frame_indices = [0]
    elif mode == "frames":
        frame_indices = list(range(total_images))
    elif mode == "video":
        if total_images == 1:
            frame_indices = [0]
        else:
            count = min(frames_limit, total_images)
            frame_indices = np.linspace(0, total_images - 1, count, dtype=int).tolist()
    else:
        frame_indices = []

    effective_temperature, effective_top_p, effective_top_k = _apply_qwen38_recommended_sampling(
        qwen_model, temp_value, top_p_value, top_k_value
    )
    _log_qwen38_reasoning(qwen_model)
    params: dict[str, Any] = {
        "max_tokens": max_token_value,
        "temperature": effective_temperature,
        "top_p": effective_top_p,
        "top_k": effective_top_k,
        "repeat_penalty": repeat_value,
        "frequency_penalty": frequency_value,
        "presence_penalty": presence_value,
        "seed": normalize_seed(seed),
        "stream": False,
        "stop": ["</s>"],
    }
    qwen38_min_p = _qwen38_min_p(qwen_model)
    if qwen38_min_p is not None:
        params["min_p"] = qwen38_min_p

    if mode == "text":
        if not prompt_text:
            raise ValueError("文本模式下，提示词不能为空。")
        messages.append({"role": "user", "content": prompt_text})
        _reset_llm_state(llm)
        out = _call_chat_completion(llm, messages=messages, params=params)
        try:
            text = out["choices"][0]["message"]["content"]
        except Exception:
            text = str(out)
    elif mode == "frames":
        user_content = [{"type": "text", "text": prompt_text}, {"type": "image_url", "image_url": {"url": ""}}]
        messages.append({"role": "user", "content": user_content})
        out_parts: list[str] = []
        for idx, frame_index in enumerate(frame_indices):
            if _processing_interrupted():
                _raise_interrupt()
            img_b64 = _batch_image_index_to_base64(main_image, frame_index, max_edge_value)
            if not img_b64:
                continue
            user_content[1]["image_url"]["url"] = f"data:image/jpeg;base64,{img_b64}"
            _reset_llm_state(llm)
            out = _call_chat_completion(llm, messages=messages, params=params)
            try:
                part = out["choices"][0]["message"]["content"]
            except Exception:
                part = str(out)
            if len(frame_indices) > 1:
                out_parts.append(f"====== 第{idx+1}帧 ======\n{part}".strip())
            else:
                out_parts.append(str(part).strip())
        if not out_parts:
            raise ValueError("未检测到有效图片输入。")
        text = "\n\n".join([p for p in out_parts if p])
    else:
        user_content = [{"type": "text", "text": prompt_text}]
        if mode == "image":
            image_items = ((image_source, 0) for image_source in multi_image_sources)
        else:
            image_items = ((main_image, frame_index) for frame_index in frame_indices)
        for image_source, frame_index in image_items:
            img_b64 = _batch_image_index_to_base64(image_source, frame_index, max_edge_value)
            if not img_b64:
                continue
            user_content.append({"type": "image_url", "image_url": {"url": f"data:image/jpeg;base64,{img_b64}"}})
        if len(user_content) == 1:
            raise ValueError("未检测到有效图片输入。")
        messages.append({"role": "user", "content": user_content})
        _reset_llm_state(llm)
        out = _call_chat_completion(llm, messages=messages, params=params)
        try:
            text = out["choices"][0]["message"]["content"]
        except Exception:
            text = str(out)

    if not keep_think_value:
        text = _clean_think_text(text)
    if _processing_interrupted():
        _raise_interrupt()
    result_text = str(text).lstrip().removeprefix(": ").strip()
    return result_text
