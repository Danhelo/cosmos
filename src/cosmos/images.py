"""Uploaded images: structural validation and the text in their metadata (docs/specs/16-reports.md, 4.1).

A validator walks a PNG, JPEG or WebP file's structure and never decodes pixels. It checks that the bytes
are the type the suffix names, that the structure is whole, that the image is still (not animated) and not
too large, and that nothing but zero padding follows the image's end, so one file cannot also be a zip, an
HTML page or a second image. Any failure is an `ImageError` with a short fixed reason.

`metadata_text` gives the decompressed text of a PNG's compressed text chunks, which the secret scanner
reads besides the raw bytes. Used by the CLI and the server alike; standard library only.
"""

from __future__ import annotations

import struct
import zlib
from collections.abc import Iterator
from dataclasses import dataclass
from typing import BinaryIO

from cosmos.filetypes import IMAGE_SUFFIXES

MAX_SIDE = 12_000
MAX_PIXELS = 40_000_000
"""Width and height each at most `MAX_SIDE` px and their product at most `MAX_PIXELS`: a decompression bomb
would otherwise reach every viewer's browser."""

LABELS = {"png": "PNG", "jpeg": "JPEG", "webp": "WebP"}
PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"
JPEG_SIGNATURE = b"\xff\xd8\xff"

MAX_CHUNK_TEXT = 1024 * 1024
MAX_FILE_TEXT = 8 * 1024 * 1024
"""Decompressed metadata text read per PNG chunk and per file; past either the file is refused."""


class ImageError(Exception):
    """An image that cosmos does not take: `label` is the type (`PNG`, `JPEG`, `WebP`), `reason` a short fixed
    phrase. Reads `not a valid PNG: data after IEND`."""

    def __init__(self, label: str, reason: str) -> None:
        super().__init__(f"not a valid {label}: {reason}")
        self.label = label
        self.reason = reason


class TextTooLarge(Exception):
    """A PNG's compressed metadata text expands past `MAX_CHUNK_TEXT` in one chunk or `MAX_FILE_TEXT` in all."""


@dataclass(frozen=True)
class ImageInfo:
    type: str
    """`png`, `jpeg` or `webp`, from the bytes."""
    width: int
    height: int


def sniff(head: bytes) -> str | None:
    """The image type the first bytes say, or None."""
    if head.startswith(PNG_SIGNATURE):
        return "png"
    if head.startswith(JPEG_SIGNATURE):
        return "jpeg"
    if len(head) >= 12 and head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "webp"
    return None


def validate(data: bytes, suffix: str | None = None) -> ImageInfo:
    """Type and size of the image in `data`, whose name ends in `suffix` (`.png`; None: any image type).

    Raises `ImageError` and nothing else.
    """
    expected = IMAGE_SUFFIXES.get(suffix.lower()) if suffix else None
    found = sniff(data[:12])
    if found is None:
        raise ImageError(LABELS[expected] if expected else "image", "wrong signature")
    if expected is not None and found != expected:
        raise ImageError(LABELS[found], f"suffix says {suffix.lower()}")
    try:
        width, height = _VALIDATORS[found](data)
    except ImageError:
        raise
    except (IndexError, struct.error):
        raise ImageError(LABELS[found], "truncated") from None
    if width > MAX_SIDE or height > MAX_SIDE or width * height > MAX_PIXELS:
        raise ImageError(LABELS[found], f"{width} × {height} is too large")
    return ImageInfo(found, width, height)


def _only_padding(rest: bytes) -> bool:
    return not rest.strip(b"\x00")


# --- PNG ------------------------------------------------------------------------------------


def _png(data: bytes) -> tuple[int, int]:
    pos, size, first = len(PNG_SIGNATURE), (0, 0), True
    while True:
        if pos + 8 > len(data):
            raise ImageError("PNG", "truncated")
        length, kind = struct.unpack(">I4s", data[pos : pos + 8])
        if length > 0x7FFFFFFF or not kind.isalpha():
            raise ImageError("PNG", "bad chunk")
        end = pos + 8 + length
        if end + 4 > len(data):
            raise ImageError("PNG", "truncated")
        body = data[pos + 8 : end]
        name = kind.decode("ascii")
        if struct.unpack(">I", data[end : end + 4])[0] != zlib.crc32(kind + body):
            raise ImageError("PNG", f"bad CRC in {name}")
        if first:
            if kind != b"IHDR" or length != 13:
                raise ImageError("PNG", "IHDR is not first")
            size = struct.unpack(">II", body[:8])
            if not all(size):
                raise ImageError("PNG", "bad IHDR")
            first = False
        elif kind == b"IHDR":
            raise ImageError("PNG", "more than one IHDR")
        if kind == b"acTL":
            raise ImageError("PNG", "animated")
        pos = end + 4
        if kind == b"IEND":
            if not _only_padding(data[pos:]):
                raise ImageError("PNG", "data after IEND")
            return size


# --- JPEG -----------------------------------------------------------------------------------

_SOF_TAKEN = {0xC0, 0xC1, 0xC2}
"""Baseline, extended and progressive Huffman frames."""
_SOF_REFUSED = {0xC3, 0xC5, 0xC6, 0xC7, 0xC9, 0xCA, 0xCB, 0xCD, 0xCE, 0xCF}
"""Lossless, hierarchical and arithmetic-coded frames."""
_SEGMENTS = {0xC4, 0xDB, 0xDD, 0xFE} | set(range(0xE0, 0xF0))
"""DHT, DQT, DRI, COM and APPn: read by their length and passed over."""


def _jpeg(data: bytes) -> tuple[int, int]:
    pos, size, scanned = 2, None, False
    while True:
        if pos >= len(data) or data[pos] != 0xFF:
            raise ImageError("JPEG", "truncated" if pos >= len(data) else "bad marker")
        while pos < len(data) and data[pos] == 0xFF:  # fill bytes before a marker
            pos += 1
        if pos >= len(data):
            raise ImageError("JPEG", "truncated")
        marker = data[pos]
        pos += 1
        if marker == 0xD9:  # EOI
            if not scanned:
                raise ImageError("JPEG", "no scan")
            if not _only_padding(data[pos:]):
                raise ImageError("JPEG", "data after EOI")
            assert size is not None
            return size
        if 0xD0 <= marker <= 0xD7:  # a stray RST: no length, nothing to read
            continue
        if pos + 2 > len(data):
            raise ImageError("JPEG", "truncated")
        length = struct.unpack(">H", data[pos : pos + 2])[0]
        end = pos + length
        if length < 2 or end > len(data):
            raise ImageError("JPEG", "truncated")
        if marker in _SOF_TAKEN:
            if size is not None:
                raise ImageError("JPEG", "more than one frame")
            if length < 8:
                raise ImageError("JPEG", "truncated")
            height, width = struct.unpack(">HH", data[pos + 3 : pos + 7])
            if not (height and width):
                raise ImageError("JPEG", "bad frame")
            size = (width, height)
        elif marker in _SOF_REFUSED:
            raise ImageError("JPEG", "unsupported coding")
        elif marker == 0xDA:  # SOS: its header, then entropy-coded data up to the next marker
            if size is None:
                raise ImageError("JPEG", "scan before frame")
            scanned = True
            end = _entropy_end(data, end)
        elif marker not in _SEGMENTS:
            raise ImageError("JPEG", "unsupported marker")
        pos = end


def _entropy_end(data: bytes, pos: int) -> int:
    """Where the entropy-coded data from `pos` ends: the next `FF xx` that is neither a stuffed `FF 00` nor an
    RST marker (`FF D0` to `FF D7`); fill `FF` bytes before a marker belong to the marker."""
    while True:
        pos = data.find(b"\xff", pos)
        if pos < 0 or pos + 1 >= len(data):
            raise ImageError("JPEG", "truncated")
        following = data[pos + 1]
        if following == 0x00 or 0xD0 <= following <= 0xD7:
            pos += 2
        else:
            return pos


# --- WebP -----------------------------------------------------------------------------------


def _webp(data: bytes) -> tuple[int, int]:
    riff = struct.unpack("<I", data[4:8])[0]
    if riff + 8 > len(data):
        raise ImageError("WebP", "truncated")
    extra = len(data) - 8 - riff
    if extra > 1 or (extra == 1 and data[-1] != 0):
        raise ImageError("WebP", "data after the image")
    end, pos, size = 8 + riff, 12, None
    first = True
    while pos < end:
        if pos + 8 > end:
            raise ImageError("WebP", "truncated")
        kind, length = struct.unpack("<4sI", data[pos : pos + 8])
        body = data[pos + 8 : pos + 8 + length]
        if pos + 8 + length > end:
            raise ImageError("WebP", "truncated")
        if first:
            if kind not in (b"VP8 ", b"VP8L", b"VP8X"):
                raise ImageError("WebP", "bad first chunk")
            size = _webp_size(kind, body)
            first = False
        if kind in (b"ANIM", b"ANMF"):
            raise ImageError("WebP", "animated")
        pos += 8 + length + (length & 1)
    if size is None:
        raise ImageError("WebP", "truncated")
    return size


def _webp_size(kind: bytes, body: bytes) -> tuple[int, int]:
    if kind == b"VP8X":
        if len(body) < 10:
            raise ImageError("WebP", "truncated")
        if body[0] & 0x02:
            raise ImageError("WebP", "animated")
        width = int.from_bytes(body[4:7], "little") + 1
        height = int.from_bytes(body[7:10], "little") + 1
        return width, height
    if kind == b"VP8L":
        if len(body) < 5 or body[0] != 0x2F:
            raise ImageError("WebP", "truncated" if len(body) < 5 else "bad VP8L")
        bits = int.from_bytes(body[1:5], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if len(body) < 10 or body[3:6] != b"\x9d\x01\x2a":
        raise ImageError("WebP", "truncated" if len(body) < 10 else "bad VP8")
    width, height = struct.unpack("<HH", body[6:10])
    width, height = width & 0x3FFF, height & 0x3FFF
    if not (width and height):
        raise ImageError("WebP", "bad VP8")
    return width, height


_VALIDATORS = {"png": _png, "jpeg": _jpeg, "webp": _webp}


# --- metadata text --------------------------------------------------------------------------


PIECE = 64 * 1024
"""Bytes of a text chunk read at a time: a chunk may be as long as its file, and is never read whole."""


def metadata_text(fh: BinaryIO) -> Iterator[bytes]:
    """The decompressed text of a PNG's `zTXt` chunks and compressed `iTXt` chunks, one piece per chunk, read
    from the seekable `fh` chunk by chunk (other chunks are passed over). Nothing for any other file.

    Text that is stored plain (`tEXt`, an uncompressed `iTXt`, a JPEG's EXIF or XMP, a WebP's `EXIF`) is in
    the raw bytes, which the scanner reads anyway. Stops quietly at a malformed chunk; unreadable zlib data
    ends that chunk's text. Raises `TextTooLarge` past `MAX_CHUNK_TEXT` in one chunk or `MAX_FILE_TEXT` in all.
    Memory stays at one chunk's text and a `PIECE`, whatever the chunk's and the file's size.
    """
    fh.seek(0)
    if fh.read(len(PNG_SIGNATURE)) != PNG_SIGNATURE:
        return
    total = 0
    while len(head := fh.read(8)) == 8:
        length, kind = struct.unpack(">I4s", head)
        if length > 0x7FFFFFFF or kind == b"IEND":
            return
        after = fh.tell() + length + 4
        if kind in (b"zTXt", b"iTXt"):
            body = _Body(fh, length)
            if _at_compressed_text(kind, body):
                text = _inflate(body)
                total += len(text)
                if total > MAX_FILE_TEXT:
                    raise TextTooLarge(
                        f"metadata text expands to more than {MAX_FILE_TEXT // 1024 // 1024} MB"
                    )
                yield text
        fh.seek(after)


class _Body:
    """A chunk's body, read from the file a piece at a time."""

    def __init__(self, fh: BinaryIO, length: int) -> None:
        self.fh, self.left = fh, length

    def read(self, size: int = PIECE) -> bytes:
        piece = self.fh.read(min(size, self.left))
        self.left -= len(piece)
        return piece

    def past_zero(self) -> bool:
        """Move past the next zero byte; False when the rest of the body has none."""
        while piece := self.read():
            at = piece.find(b"\x00")
            if at >= 0:
                unread = len(piece) - at - 1
                self.fh.seek(-unread, 1)
                self.left += unread
                return True
        return False


def _at_compressed_text(kind: bytes, body: _Body) -> bool:
    """Move `body` to the zlib stream of a `zTXt` chunk, or of an `iTXt` chunk whose compression flag is set;
    False when it has none."""
    if not body.past_zero():  # the keyword
        return False
    if kind == b"zTXt":
        return len(body.read(1)) == 1  # the compression method
    flags = body.read(2)
    if len(flags) < 2 or flags[0] != 1:
        return False
    return body.past_zero() and body.past_zero()  # the language tag, the translated keyword


def _inflate(body: _Body) -> bytes:
    inflater = zlib.decompressobj()
    text = bytearray()
    while not inflater.eof and (piece := body.read()):
        try:
            text += inflater.decompress(piece, MAX_CHUNK_TEXT + 1 - len(text))
        except zlib.error:
            break  # what inflated before the bad data is still text
        if len(text) > MAX_CHUNK_TEXT:
            raise TextTooLarge(
                f"metadata text expands to more than {MAX_CHUNK_TEXT // 1024 // 1024} MB in one chunk"
            )
    return bytes(text)
