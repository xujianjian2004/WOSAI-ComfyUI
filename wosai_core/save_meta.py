"""Byte-level workflow metadata embedding for WOSAI batch saving.

Nothing here re-encodes pixels except TIFF (which is lossless anyway):
    PNG  -> tEXt chunks inserted before IDAT
    JPG  -> COM comment segments after SOI
    WebP -> XMP chunk appended to the RIFF container
    GIF  -> Comment Extension block
    TIFF -> rewritten with Pillow ImageDescription
    BMP  -> unsupported, the original bytes are returned unchanged
"""

from __future__ import annotations

import io
import json
import re
import struct
import zlib
from typing import Any

META_OK = {"png", "jpg", "jpeg", "webp", "gif", "tif", "tiff"}
XMP_NAMESPACE = "ComfyUI-WOSAI-BatchSave"


def build_metadata(prompt: Any, extra_pnginfo: Any) -> dict[str, str]:
    """Build ComfyUI compatible metadata key/values (ASCII escaped JSON)."""

    meta: dict[str, str] = {}
    try:
        if isinstance(extra_pnginfo, dict):
            for key, value in extra_pnginfo.items():
                meta[str(key)] = json.dumps(value)
        if prompt is not None:
            meta["prompt"] = json.dumps(prompt)
    except Exception as error:  # 元数据失败不能阻断保存
        print(f"[WOSAI BatchSave] Failed to build workflow metadata: {error}")
        return {}
    return meta


def embed_metadata(
    data: bytes, ext: str | None, meta: dict[str, str] | None
) -> tuple[bytes, bool]:
    """Embed metadata into encoded image bytes; returns ``(bytes, written)``."""

    if not meta or not data:
        return data, False
    suffix = str(ext or "").lower().lstrip(".")
    if suffix not in META_OK:
        return data, False
    try:
        if suffix in ("tif", "tiff"):
            return _embed_tiff(data, meta)
        if suffix == "png":
            embedded = _embed_png(data, meta)
        elif suffix in ("jpg", "jpeg"):
            embedded = _embed_jpeg(data, meta)
        elif suffix == "webp":
            embedded = _embed_webp(data, meta)
        elif suffix == "gif":
            embedded = _embed_gif(data, meta)
        else:
            return data, False
        return embedded, embedded != data
    except Exception as error:
        print(f"[WOSAI BatchSave] Metadata embedding failed ({suffix}): {error}")
    return data, False


def _png_text_chunk(key: str, text: str) -> bytes:
    keyword = key.encode("latin-1", "replace")[:79] or b"meta"
    body = keyword + b"\x00" + text.encode("utf-8", "replace")
    return (
        struct.pack(">I", len(body))
        + b"tEXt"
        + body
        + struct.pack(">I", zlib.crc32(b"tEXt" + body) & 0xFFFFFFFF)
    )


def _embed_png(data: bytes, meta: dict[str, str]) -> bytes:
    if data[:8] != b"\x89PNG\r\n\x1a\n":
        return data
    blocks = b"".join(_png_text_chunk(key, value) for key, value in meta.items())
    pos = 8
    while pos + 8 <= len(data):
        length = int.from_bytes(data[pos : pos + 4], "big")
        if data[pos + 4 : pos + 8] == b"IDAT":
            break
        pos += 12 + length
    else:
        pos = data.rfind(b"\x00\x00\x00\x00IEND")
        if pos < 0:
            return data
    return data[:pos] + blocks + data[pos:]


def _embed_jpeg(data: bytes, meta: dict[str, str]) -> bytes:
    if not data.startswith(b"\xff\xd8"):
        return data
    out = bytearray(data[:2])
    for key, value in meta.items():
        buffer = f"{key}={value}".encode("utf-8", "replace")
        # 单个 COM 段最多承载 65533 字节，超长就拆成多段。
        for offset in range(0, len(buffer), 65531):
            part = buffer[offset : offset + 65531]
            out += b"\xff\xfe" + struct.pack(">H", len(part) + 2) + part
    out += data[2:]
    return bytes(out)


def _xml_escape(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
        .replace("'", "&apos;")
    )


def _xmp_field_names(meta: dict[str, str]) -> list[tuple[str, str]]:
    used: set[str] = set()
    fields: list[tuple[str, str]] = []
    for raw_key, value in meta.items():
        safe = re.sub(r"[^A-Za-z0-9_.-]", "_", str(raw_key)) or "field"
        if not safe[0].isalpha() and safe[0] != "_":
            safe = f"_{safe}"
        name = safe
        suffix = 2
        while name in used:
            name = f"{safe}_{suffix}"
            suffix += 1
        used.add(name)
        fields.append((name, str(value)))
    return fields


def _xmp_packet(meta: dict[str, str]) -> bytes:
    fields = "".join(
        f"<wosai:{key}>{_xml_escape(value)}</wosai:{key}>"
        for key, value in _xmp_field_names(meta)
    )
    return (
        '<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>'
        '<x:xmpmeta xmlns:x="adobe:ns:meta/" '
        f'xmlns:wosai="{XMP_NAMESPACE}">'
        '<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">'
        f'<rdf:Description rdf:about="" xmlns:wosai="{XMP_NAMESPACE}">'
        f"{fields}</rdf:Description>"
        "</rdf:RDF></x:xmpmeta>"
        '<?xpacket end="w"?>'
    ).encode("utf-8", "replace")


def _embed_webp(data: bytes, meta: dict[str, str]) -> bytes:
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        return data
    xmp = _xmp_packet(meta)
    chunk = b"XMP " + struct.pack("<I", len(xmp)) + xmp
    if len(xmp) % 2:
        # RIFF 块按偶数字节对齐。
        chunk += b"\x00"
    size = struct.unpack("<I", data[4:8])[0] + len(chunk)
    return data[:4] + struct.pack("<I", size) + data[8:] + chunk


def _embed_gif(data: bytes, meta: dict[str, str]) -> bytes:
    if data[:6] not in (b"GIF87a", b"GIF89a"):
        return data
    pos = 13
    flags = data[10] if len(data) > 10 else 0
    if flags & 0x80:
        pos += 3 * (2 ** ((flags & 0x07) + 1))
    pos = min(pos, len(data))

    buffer = b"".join(
        f"{key}={value}".encode("utf-8", "replace") + b"\n"
        for key, value in meta.items()
    )
    block = bytearray(b"\x21\xfe")
    for offset in range(0, len(buffer), 255):
        part = buffer[offset : offset + 255]
        block += bytes([len(part)]) + part
    block += b"\x00"
    return data[:pos] + bytes(block) + data[pos:]


def _embed_tiff(data: bytes, meta: dict[str, str]) -> tuple[bytes, bool]:
    try:
        from PIL import Image

        with Image.open(io.BytesIO(data)) as image:
            image.load()
            description = "\n".join(f"{key}={value}" for key, value in meta.items())
            output = io.BytesIO()
            image.save(output, "TIFF", description=description, compression="tiff_lzw")
            return output.getvalue(), True
    except Exception:
        return data, False
