"""WOSAI 批量展示文本节点：把批量文本拆成列表逐条展示。"""

from __future__ import annotations

import re
from typing import Any

from wosai_core.config import CATEGORY_PREFIX
from wosai_core.text_tools import MAX_ITEMS, MAX_TEXT_LEN, unwrap_list_input

# QwenTE / Gemma4TE 等「逐帧」模式会把多张图的结果拼成一个字符串：
#   ====== 第1帧 ======
#   ...
#   ====== 第2帧 ======
#   ...
# 这里按这个帧头自动拆回多条，便于逐条查看。
_FRAME_HEADER_RE = re.compile(r"^=+\s*第\s*(\d+)\s*帧\s*=+\s*$", re.MULTILINE)


def _iter_strings(value: Any):
    """递归产出原始字符串（未截断），用于判断输入是否超长。"""
    if value is None:
        return
    if isinstance(value, (list, tuple)):
        for item in value:
            yield from _iter_strings(item)
        return
    yield str(value)


def flatten_strings(value: Any) -> list[str]:
    """把嵌套 list/tuple 摊平成字符串列表（ComfyUI 列表语义），单条做长度上限。"""
    return [text[:MAX_TEXT_LEN] for text in _iter_strings(value)]


def split_frame_text(text: str) -> list[tuple[int | None, str]]:
    """把逐帧拼接文本拆成 ``(帧号, 内容)`` 列表；无帧头则原样返回一条。"""
    if not text or not _FRAME_HEADER_RE.search(text):
        return [(None, text)]
    matches = list(_FRAME_HEADER_RE.finditer(text))
    parts: list[tuple[int | None, str]] = []
    # 头部若有帧头之前的额外文本，保留为一条无名条目，避免丢内容
    prefix = text[: matches[0].start()].strip()
    if prefix:
        parts.append((None, prefix))
    for idx, match in enumerate(matches):
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(text)
        parts.append((int(match.group(1)), text[match.end() : end].strip()))
    return parts


def expand_filenames(raw_filenames: Any) -> list[str]:
    """展开文件名为逐条名称列表。

    批量加载图片的 ``filenames`` 输出是多张图用换行拼接的单个字符串
    （如 ``"a.jpg\\nb.jpg"``），这里按行拆开，避免整串文件名落到第一条。
    """
    names: list[str] = []
    for entry in flatten_strings(raw_filenames):
        lines = [line.strip() for line in entry.splitlines() if line.strip()]
        names.extend(lines or [""])
    return names


def build_text_items(
    raw_text: Any,
    raw_filenames: Any = None,
    auto_split: bool = True,
    limit: int = MAX_ITEMS,
) -> tuple[list[dict], bool]:
    """构造展示条目 ``[{index, frame, filename, text}]``，返回 ``(items, truncated)``。"""

    raw_texts = list(_iter_strings(raw_text))
    # 输入单条超长会被截断到 MAX_TEXT_LEN，需要标记 truncated 让前端提示
    truncated = any(len(text) > MAX_TEXT_LEN for text in raw_texts)
    texts = [text[:MAX_TEXT_LEN] for text in raw_texts]
    filenames = expand_filenames(raw_filenames)
    items: list[dict] = []
    for text in texts:
        entries = split_frame_text(text) if auto_split else [(None, text)]
        for frame, part in entries:
            if len(items) >= limit:
                truncated = True
                break
            idx = len(items)
            items.append(
                {
                    "index": idx,
                    "frame": frame,
                    "filename": filenames[idx] if idx < len(filenames) else "",
                    "text": part[:MAX_TEXT_LEN],
                }
            )
        if truncated:
            break
    return items, truncated


def join_display_text(items: list[dict]) -> str:
    """把条目拼成下游可用的纯文本（总长受上限保护）。"""

    joined = "\n\n".join(item["text"] for item in items if item["text"])
    return joined[:MAX_TEXT_LEN]


class WOSAI_TextListDisplay:
    # 与「批量加载图片 / 批量保存图片」同分组，搜索菜单里放在一起
    CATEGORY = CATEGORY_PREFIX + "图像"
    DESCRIPTION = "Show batch texts as cards with frame splitting, copy and TXT export"
    RETURN_TYPES = ("STRING",)
    RETURN_NAMES = ("text",)
    FUNCTION = "display"
    INPUT_IS_LIST = True
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "text": (
                    "STRING",
                    {
                        "forceInput": True,
                        "tooltip": "文本或文本列表输入；批量反推请将反推节点设为「逐帧」模式，否则只输出 1 条",
                    },
                ),
            },
            "optional": {
                "filenames": (
                    "STRING",
                    {
                        "forceInput": True,
                        "tooltip": "可选：批量加载图片的文件名输出，用来标注每条文本来源",
                    },
                ),
                "auto_split": (
                    "BOOLEAN",
                    {
                        "default": True,
                        "tooltip": "自动按 ====== 第N帧 ====== 拆分逐帧拼接文本",
                    },
                ),
            },
        }

    def display(self, text=None, filenames=None, auto_split=True):
        auto = bool(unwrap_list_input(auto_split, True))
        items, truncated = build_text_items(text, filenames, auto)
        payload = {
            "count": len(items),
            "items": items,
            "truncated": truncated,
        }
        return {
            "ui": {"wosai_text_list": [payload]},
            "result": (join_display_text(items),),
        }


NODE_CLASS_MAPPINGS = {
    "WOSAI_TextListDisplay": WOSAI_TextListDisplay,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "WOSAI_TextListDisplay": "Text List Display",
}
