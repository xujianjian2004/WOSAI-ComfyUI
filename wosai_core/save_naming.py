"""Filename templates for WOSAI batch saving.

Supported placeholders (Chinese and English aliases, case-insensitive):

    %date:yyyyMMdd_HHmmss%  date/time with a pattern (see below)
    %date%                  same as %date:yyyyMMdd_HHmmss%
    %序号% / %seq%          zero padded sequence number
    %原文件名% / %stem%     source file name without extension
    %宽% / %width%          output pixel width
    %高% / %height%         output pixel height
    %扩展名% / %ext%        actual saved extension without the dot

Date pattern letters: yyyy yy MM M dd d HH hh H h mm m ss s fff ff f.
Unknown characters are kept verbatim, unknown placeholders stay intact.
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

TOKEN_RE = re.compile(r"%([^%:]+)(?::([^%]*))?%")
_DATE_PART_RE = re.compile(r"yyyy|yy|MM|M|dd|d|HH|hh|H|h|mm|m|ss|s|fff|ff|f")
DEFAULT_DATE_FORMAT = "yyyyMMdd_HHmmss"
STAMP_FORMAT = "%Y%m%d_%H%M%S"
DEFAULT_TEMPLATE = "%原文件名%_%序号%"
MAX_TEMPLATE_LENGTH = 512

KIND_ALIASES: dict[str, str] = {
    "date": "date",
    "日期": "date",
    "时间": "date",
    "时间戳": "date",
    "time": "date",
    "datetime": "date",
    "stamp": "date",
    "序号": "seq",
    "编号": "seq",
    "序列": "seq",
    "号": "seq",
    "seq": "seq",
    "index": "seq",
    "num": "seq",
    "no": "seq",
    "原文件名": "stem",
    "原名": "stem",
    "文件名": "stem",
    "name": "stem",
    "stem": "stem",
    "filename": "stem",
    "宽": "width",
    "宽px": "width",
    "width": "width",
    "w": "width",
    "高": "height",
    "高px": "height",
    "height": "height",
    "h": "height",
    "扩展名": "ext",
    "格式": "ext",
    "后缀": "ext",
    "ext": "ext",
    "format": "ext",
}


def format_datetime(dt: datetime | None, pattern: str) -> str:
    """Format a datetime with C# style pattern letters; unknown text stays."""

    if dt is None:
        dt = datetime.now()
    pattern = pattern or DEFAULT_DATE_FORMAT
    ms = dt.microsecond // 1000
    hour12 = dt.hour % 12 or 12
    table = {
        "yyyy": f"{dt.year:04d}",
        "yy": f"{dt.year % 100:02d}",
        "MM": f"{dt.month:02d}",
        "M": str(dt.month),
        "dd": f"{dt.day:02d}",
        "d": str(dt.day),
        "HH": f"{dt.hour:02d}",
        "hh": f"{hour12:02d}",
        "H": str(dt.hour),
        "h": str(hour12),
        "mm": f"{dt.minute:02d}",
        "m": str(dt.minute),
        "ss": f"{dt.second:02d}",
        "s": str(dt.second),
        "fff": f"{ms:03d}",
        "ff": f"{ms // 10:02d}",
        "f": str(ms // 100),
    }
    return _DATE_PART_RE.sub(lambda match: table[match.group(0)], pattern)


def has_token(pattern: Any) -> bool:
    """Return whether the template contains any ``%...%`` placeholder."""

    return bool(TOKEN_RE.search(str(pattern or "")))


def render_pattern(
    pattern: Any,
    *,
    stem: str = "",
    seq: str = "",
    dt: datetime | None = None,
    width: int = 0,
    height: int = 0,
    ext: str = "",
) -> str:
    """Render a template into a file name body (without extension)."""

    text = str(pattern or "")
    if len(text) > MAX_TEMPLATE_LENGTH:
        raise ValueError("filename_template is too long")
    if dt is None:
        dt = datetime.now()

    def replace(match: re.Match[str]) -> str:
        key = (match.group(1) or "").strip()
        option = (match.group(2) or "").strip()
        kind = KIND_ALIASES.get(key) or KIND_ALIASES.get(key.lower())
        if kind is None:
            return match.group(0)
        if kind == "date":
            return format_datetime(dt, option)
        if kind == "seq":
            return seq
        if kind == "stem":
            return stem
        if kind == "width":
            return str(width)
        if kind == "height":
            return str(height)
        return ext

    return TOKEN_RE.sub(replace, text)


def sequence_text(seq: int, digits: Any) -> str:
    """Return the zero padded sequence string, digits clamped to 1..8."""

    try:
        width = int(digits)
    except (TypeError, ValueError, OverflowError):
        width = 4
    width = max(1, min(8, width))
    try:
        number = max(0, int(seq))
    except (TypeError, ValueError, OverflowError):
        number = 0
    return str(number).zfill(width)


def render_template_filename(
    template: Any,
    *,
    stem: str,
    seq: int,
    digits: Any,
    dt: datetime | None,
    width: int,
    height: int,
    ext: str,
) -> str:
    """Render the ``template`` naming mode; token-less templates act as prefix+seq."""

    text = str(template or "").strip() or DEFAULT_TEMPLATE
    if len(text) > MAX_TEMPLATE_LENGTH:
        raise ValueError("filename_template is too long")
    padded = sequence_text(seq, digits)
    if not has_token(text):
        return f"{text}{padded}"
    return render_pattern(
        text,
        stem=stem,
        seq=padded,
        dt=dt,
        width=width,
        height=height,
        ext=ext,
    )


def stamp_text(dt: datetime | None) -> str:
    """Return the timestamp suffix used by the ``stamp`` naming mode."""

    return (dt or datetime.now()).strftime(STAMP_FORMAT)
