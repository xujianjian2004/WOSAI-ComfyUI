"""Local model browser backend: catalog, covers, metadata, and notes."""

from __future__ import annotations

import json
import os
import re
import tempfile
from typing import Any

from wosai_core.http_security import is_same_origin_request

PREVIEW_EXTENSIONS = (".png", ".jpg", ".jpeg", ".webp", ".gif")
MAX_MODELS = 4000
MAX_NOTES = 100
MAX_TITLE = 120
MAX_CONTENT = 2000
# Reject traversal separators and characters Windows forbids, but allow real
# model filenames with CJK text, spaces, parentheses, '+' etc.
_SAFE_NAME = re.compile(r'^[^\\/\x00-\x1f\x7f<>:"|?*]+$')


def normalize_model_name(raw: Any) -> str | None:
    """Validate a relative model filename returned by folder_paths."""
    if not isinstance(raw, str) or not raw:
        return None
    text = raw.strip().replace("\\", "/")
    if not text or os.path.isabs(text) or ".." in text.split("/"):
        return None
    parts = text.split("/")
    if any(not part or part.startswith(".") or not _SAFE_NAME.match(part) for part in parts):
        return None
    return text


def parse_civitai_info(data: Any) -> dict[str, Any]:
    """Extract a compact summary from a sibling .civitai.info JSON object."""
    if not isinstance(data, dict):
        return {}
    metadata = data.get("metadata")
    return {
        "name": str(data.get("name") or "")[:200],
        "base_model": str(data.get("baseModel") or "")[:80],
        "fp_format": str(metadata.get("fp") or "") if isinstance(metadata, dict) else "",
        "is_nsfw": bool(data.get("nsfw")),
    }


def normalize_notes(raw: Any) -> list[dict[str, str]]:
    """Normalize and bound user notes attached to a model."""
    if not isinstance(raw, list):
        return []
    items: list[dict[str, str]] = []
    for entry in raw[:MAX_NOTES]:
        if not isinstance(entry, dict):
            continue
        items.append({
            "title": str(entry.get("title") or "")[:MAX_TITLE],
            "content": str(entry.get("content") or "")[:MAX_CONTENT],
        })
    return items


def safe_join(base: str, *parts: str) -> str | None:
    """Join paths under base and reject traversal outside it."""
    root = os.path.abspath(base)
    candidate = os.path.abspath(os.path.join(root, *parts))
    try:
        if os.path.commonpath([root, candidate]) != root:
            return None
    except ValueError:
        return None
    return candidate


def resolve_model_path(folder_type: str, model_name: str) -> str | None:
    """Resolve a model relative path through folder_paths with a root guard."""
    import folder_paths

    if folder_type not in folder_paths.folder_names_and_paths:
        return None
    name = normalize_model_name(model_name)
    if name is None:
        return None
    try:
        full = folder_paths.get_full_path(folder_type, name)
    except (KeyError, TypeError, ValueError):
        return None
    if not full:
        return None
    roots = folder_paths.folder_names_and_paths.get(folder_type, ([], set()))[0]
    for root in roots:
        candidate = safe_join(root, name)
        if candidate and os.path.abspath(full) == candidate and os.path.isfile(full):
            return full
    return None


def model_preview_path(model_path: str) -> str | None:
    """Find a sibling cover image sharing the model's basename."""
    base = os.path.splitext(model_path)[0]
    for ext in PREVIEW_EXTENSIONS:
        candidate = base + ext
        if os.path.isfile(candidate):
            return candidate
    return None


def model_info_path(model_path: str) -> str:
    return os.path.splitext(model_path)[0] + ".civitai.info"


def notes_path(model_path: str) -> str:
    return os.path.splitext(model_path)[0] + ".wosai.notes.json"


def read_notes(path: str) -> list[dict[str, str]]:
    try:
        with open(path, "r", encoding="utf-8") as handle:
            data = json.load(handle)
    except (OSError, ValueError):
        return []
    if isinstance(data, dict):
        return normalize_notes(data.get("items"))
    return []


def write_notes(path: str, items: list[dict[str, str]]) -> None:
    """Atomically persist notes via a unique sibling temp file."""
    payload = json.dumps({"version": 1, "items": normalize_notes(items)}, ensure_ascii=False, indent=2)
    directory = os.path.dirname(path) or "."
    temporary: str | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=directory,
            prefix=f".{os.path.basename(path)}.", suffix=".tmp", delete=False,
        ) as handle:
            temporary = handle.name
            handle.write(payload)
        os.replace(temporary, path)
        temporary = None
    finally:
        if temporary is not None:
            try:
                os.remove(temporary)
            except OSError:
                pass


def setup_routes() -> None:
    """Register local aiohttp endpoints on the running PromptServer."""
    from aiohttp import web
    from server import PromptServer

    import folder_paths

    routes = PromptServer.instance.routes

    @routes.get("/wosai/models")
    async def wosai_models(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.Response(status=403, text="Forbidden")
        folder_type = str(request.query.get("type") or "checkpoints")
        if folder_type not in folder_paths.folder_names_and_paths:
            return web.json_response([], status=400)
        try:
            names = folder_paths.get_filename_list(folder_type)
        except (KeyError, TypeError, ValueError):
            names = []
        result = []
        for raw in names[:MAX_MODELS]:
            name = normalize_model_name(raw)
            if name is None:
                continue
            info: dict[str, Any] = {}
            full = resolve_model_path(folder_type, name)
            if full:
                info_path = model_info_path(full)
                if os.path.isfile(info_path):
                    try:
                        with open(info_path, "r", encoding="utf-8") as handle:
                            info = parse_civitai_info(json.load(handle))
                    except (OSError, ValueError):
                        info = {}
                else:
                    info = parse_civitai_info({})
                info["has_preview"] = model_preview_path(full) is not None
            entry: dict[str, Any] = {**info, "name": name}
            if info.get("name"):
                # Keep the file name as ``name``; expose the Civitai title separately.
                entry["title"] = info["name"]
            result.append(entry)
        return web.json_response(result)

    @routes.get("/wosai/model_preview")
    async def wosai_model_preview(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.Response(status=403, text="Forbidden")
        full = resolve_model_path(str(request.query.get("type") or ""), str(request.query.get("name") or ""))
        if not full:
            return web.Response(status=404, text="Model not found")
        preview = model_preview_path(full)
        if not preview:
            return web.Response(status=404, text="Preview not found")
        return web.FileResponse(preview)

    @routes.get("/wosai/model_notes")
    async def wosai_get_model_notes(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.Response(status=403, text="Forbidden")
        full = resolve_model_path(str(request.query.get("type") or ""), str(request.query.get("name") or ""))
        if not full:
            return web.Response(status=404, text="Model not found")
        return web.json_response({"items": read_notes(notes_path(full))})

    @routes.post("/wosai/model_notes")
    async def wosai_post_model_notes(request: web.Request) -> web.Response:
        if not is_same_origin_request(request):
            return web.Response(status=403, text="Forbidden")
        try:
            data = await request.json()
        except ValueError:
            return web.json_response({"status": "error", "message": "Invalid JSON"}, status=400)
        if not isinstance(data, dict):
            return web.json_response({"status": "error", "message": "Invalid payload"}, status=400)
        full = resolve_model_path(str(data.get("type") or ""), str(data.get("name") or ""))
        if not full:
            return web.json_response({"status": "error", "message": "Model not found"}, status=404)
        try:
            write_notes(notes_path(full), data.get("items"))
        except OSError as error:
            return web.json_response({"status": "error", "message": str(error)}, status=500)
        return web.json_response({"status": "success"})
