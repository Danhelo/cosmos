"""Small PNG, JPEG and WebP files built byte by byte for the image tests (no imaging library).

The validator (`cosmos.images`) reads structure only, so these carry the structure of real files and as
little else as the format allows.
"""

from __future__ import annotations

import struct
import zlib


def chunk(kind: bytes, data: bytes) -> bytes:
    return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))


def png(
    width: int = 2,
    height: int = 2,
    *,
    extra: tuple[tuple[bytes, bytes], ...] = (),
    trailing: bytes = b"",
) -> bytes:
    """A grey PNG; `extra` chunks go between IHDR and IDAT, `trailing` after IEND."""
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 0, 0, 0, 0)
    rows = b"".join(b"\x00" + b"\x80" * width for _ in range(min(height, 4)))
    body = b"".join(chunk(kind, data) for kind, data in extra)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + body
        + chunk(b"IDAT", zlib.compress(rows))
        + chunk(b"IEND", b"")
        + trailing
    )


def ztxt(keyword: bytes, text: bytes) -> tuple[bytes, bytes]:
    return b"zTXt", keyword + b"\x00\x00" + zlib.compress(text)


def itxt(keyword: bytes, text: bytes, *, compressed: bool = True) -> tuple[bytes, bytes]:
    payload = zlib.compress(text) if compressed else text
    return b"iTXt", keyword + b"\x00" + bytes([int(compressed), 0]) + b"en\x00\x00" + payload


def _segment(marker: int, data: bytes) -> bytes:
    return bytes([0xFF, marker]) + struct.pack(">H", len(data) + 2) + data


def jpeg(
    width: int = 16, height: int = 8, *, sof: int = 0xC0, scans: int = 1, trailing: bytes = b""
) -> bytes:
    """A JPEG's segments: APP0, DQT, one SOF of type `sof`, DHT, DRI, then `scans` scans (each after its own
    DHT, as a progressive file has them) whose entropy data holds stuffed `FF 00` bytes and RST markers."""
    frame = _segment(sof, struct.pack(">BHHB", 8, height, width, 1) + b"\x01\x11\x00")
    scan = _segment(0xDA, b"\x01\x01\x00\x00\x3f\x00") + b"\x12\xff\x00\x34\xff\xd0\x56\xff\xd1\x78"
    huffman = _segment(0xC4, b"\x00" + b"\x01" + b"\x00" * 15 + b"\x00")
    return (
        b"\xff\xd8"
        + _segment(0xE0, b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00")
        + _segment(0xDB, b"\x00" + b"\x01" * 64)
        + frame
        + _segment(0xDD, b"\x00\x04")
        + b"".join(huffman + scan for _ in range(scans))
        + _segment(0xFE, b"a comment")
        + b"\xff\xd9"
        + trailing
    )


def _riff(chunks: bytes) -> bytes:
    return b"RIFF" + struct.pack("<I", 4 + len(chunks)) + b"WEBP" + chunks


def _webp_chunk(kind: bytes, data: bytes) -> bytes:
    return kind + struct.pack("<I", len(data)) + data + (b"\x00" if len(data) % 2 else b"")


def webp_lossless(width: int = 3, height: int = 5) -> bytes:
    bits = (width - 1) | ((height - 1) << 14)
    return _riff(_webp_chunk(b"VP8L", b"\x2f" + struct.pack("<I", bits) + b"\x00\x00\x00"))


def webp_lossy(width: int = 7, height: int = 9) -> bytes:
    frame = b"\x10\x02\x00\x9d\x01\x2a" + struct.pack("<HH", width, height) + b"\x00" * 6
    return _riff(_webp_chunk(b"VP8 ", frame))


def webp_extended(
    width: int = 20, height: int = 10, *, animated: bool = False, anim_chunk: bool = False
) -> bytes:
    flags = 0x02 if animated else 0x00
    vp8x = bytes([flags, 0, 0, 0]) + (width - 1).to_bytes(3, "little") + (height - 1).to_bytes(3, "little")
    chunks = _webp_chunk(b"VP8X", vp8x)
    if anim_chunk:
        chunks += _webp_chunk(b"ANIM", b"\x00" * 6)
    return _riff(chunks + _webp_chunk(b"VP8L", b"\x2f" + b"\x00" * 7))
