"""`cosmos.images`: structural validation of uploaded images and their metadata text (spec 16 §4.1, §9)."""

from __future__ import annotations

import io
import random
import struct
import zlib

import pytest
from support.images import chunk, itxt, jpeg, png, webp_extended, webp_lossless, webp_lossy, ztxt

from cosmos import filetypes
from cosmos.images import ImageError, ImageInfo, TextTooLarge, metadata_text, sniff, validate


def _refused(data: bytes, suffix: str | None) -> str:
    with pytest.raises(ImageError) as caught:
        validate(data, suffix)
    return str(caught.value)


def test_valid_images_give_type_and_size() -> None:
    assert validate(png(3, 4), ".png") == ImageInfo("png", 3, 4)
    assert validate(jpeg(16, 8), ".jpg") == ImageInfo("jpeg", 16, 8)
    assert validate(jpeg(16, 8), ".JPEG") == ImageInfo("jpeg", 16, 8)
    assert validate(webp_lossless(3, 5), ".webp") == ImageInfo("webp", 3, 5)
    assert validate(webp_lossy(7, 9), ".webp") == ImageInfo("webp", 7, 9)
    assert validate(webp_extended(20, 10), ".webp") == ImageInfo("webp", 20, 10)
    assert validate(png(), None).type == "png"


def test_progressive_jpeg_with_several_scans_and_tables_between() -> None:
    assert validate(jpeg(40, 30, sof=0xC2, scans=3), ".jpg") == ImageInfo("jpeg", 40, 30)
    assert validate(jpeg(40, 30, sof=0xC1), ".jpg").type == "jpeg"


def test_suffix_and_signature_must_agree() -> None:
    assert _refused(jpeg(), ".png") == "not a valid JPEG: suffix says .png"
    assert _refused(png(), ".webp") == "not a valid PNG: suffix says .webp"
    assert _refused(b"<html>" + b"x" * 20, ".png") == "not a valid PNG: wrong signature"
    assert _refused(b"GIF89a" + b"\x00" * 20, ".jpg") == "not a valid JPEG: wrong signature"


def test_png_structure() -> None:
    good = png()
    flipped = bytearray(good)
    flipped[20] ^= 0xFF  # inside IHDR's data
    assert _refused(bytes(flipped), ".png") == "not a valid PNG: bad CRC in IHDR"
    assert _refused(good[: -len(chunk(b"IEND", b""))], ".png") == "not a valid PNG: truncated"
    no_ihdr = b"\x89PNG\r\n\x1a\n" + chunk(b"IDAT", b"") + chunk(b"IEND", b"")
    assert _refused(no_ihdr, ".png") == "not a valid PNG: IHDR is not first"
    assert _refused(png(extra=((b"acTL", b"\x00" * 8),)), ".png") == "not a valid PNG: animated"


def test_only_zero_padding_may_follow_the_image() -> None:
    assert validate(png(trailing=b"\x00" * 64), ".png").type == "png"
    assert validate(jpeg(trailing=b"\x00" * 7), ".jpg").type == "jpeg"
    zip_tail = b"PK\x05\x06" + b"\x00" * 18  # an empty zip's end record: a PNG+zip polyglot
    assert _refused(png(trailing=zip_tail), ".png") == "not a valid PNG: data after IEND"
    assert _refused(jpeg(trailing=b"<script>"), ".jpg") == "not a valid JPEG: data after EOI"
    assert _refused(webp_lossless() + b"\x00\x00", ".webp") == "not a valid WebP: data after the image"
    assert validate(webp_lossless() + b"\x00", ".webp").type == "webp"


def test_animated_webp_is_refused() -> None:
    assert _refused(webp_extended(animated=True), ".webp") == "not a valid WebP: animated"
    assert _refused(webp_extended(anim_chunk=True), ".webp") == "not a valid WebP: animated"


def test_oversize_dimensions() -> None:
    assert _refused(png(12_001, 1), ".png") == "not a valid PNG: 12001 × 1 is too large"
    assert _refused(png(8_000, 6_000), ".png") == "not a valid PNG: 8000 × 6000 is too large"
    assert validate(png(12_000, 3_000), ".png").width == 12_000
    assert _refused(jpeg(1, 20_000), ".jpg") == "not a valid JPEG: 1 × 20000 is too large"
    assert _refused(webp_extended(12_001, 2), ".webp") == "not a valid WebP: 12001 × 2 is too large"


def test_arithmetic_and_lossless_jpeg_are_refused() -> None:
    for sof in (0xC3, 0xC9, 0xCA, 0xCB):
        assert _refused(jpeg(sof=sof), ".jpg") == "not a valid JPEG: unsupported coding"


def test_jpeg_needs_one_frame_before_its_scan() -> None:
    data = jpeg()
    at = data.index(b"\xff\xc0")
    frame = data[at : at + 2 + struct.unpack(">H", data[at + 2 : at + 4])[0]]
    two_frames = data[:at] + frame + data[at:]
    assert _refused(two_frames, ".jpg") == "not a valid JPEG: more than one frame"
    no_eoi = jpeg()[:-2]
    assert _refused(no_eoi, ".jpg") == "not a valid JPEG: truncated"


def test_truncated_files() -> None:
    for data, suffix in ((png(), ".png"), (jpeg(), ".jpg"), (webp_lossless(), ".webp")):
        for cut in (len(data) // 2, len(data) - 1, 13):
            with pytest.raises(ImageError):
                validate(data[:cut], suffix)


def test_fuzzed_files_raise_nothing_but_image_error() -> None:
    rng = random.Random(16)
    seeds = [
        (png(5, 5, extra=(ztxt(b"k", b"text"),)), ".png"),
        (jpeg(sof=0xC2, scans=2), ".jpg"),
        (webp_lossless(), ".webp"),
        (webp_lossy(), ".webp"),
        (webp_extended(), ".webp"),
    ]
    for _ in range(3000):
        data, suffix = rng.choice(seeds)
        mutated = bytearray(data[: rng.randrange(len(data) + 1)])
        for _ in range(rng.randrange(4)):
            if mutated:
                mutated[rng.randrange(len(mutated))] = rng.randrange(256)
        try:
            validate(bytes(mutated), suffix)
        except ImageError:
            pass
        list(metadata_text(io.BytesIO(bytes(mutated))))  # never raises on a malformed file


def test_sniff() -> None:
    assert sniff(png()[:12]) == "png"
    assert sniff(jpeg()[:12]) == "jpeg"
    assert sniff(webp_lossless()[:12]) == "webp"
    assert sniff(b"PK\x03\x04" + b"\x00" * 8) is None


def test_metadata_text_reads_compressed_chunks_only() -> None:
    data = png(
        extra=(
            (b"tEXt", b"plain\x00in the raw bytes"),
            ztxt(b"Comment", b"from zTXt"),
            itxt(b"XML", b"from iTXt"),
            itxt(b"Raw", b"not compressed", compressed=False),
        )
    )
    assert list(metadata_text(io.BytesIO(data))) == [b"from zTXt", b"from iTXt"]
    assert list(metadata_text(io.BytesIO(jpeg()))) == []


def test_metadata_text_is_bounded() -> None:
    bomb = png(extra=(ztxt(b"k", b"\x00" * (2 * 1024 * 1024)),))
    with pytest.raises(TextTooLarge, match="more than 1 MB in one chunk"):
        list(metadata_text(io.BytesIO(bomb)))
    nine = tuple(ztxt(b"k", b"a" * (1024 * 1024)) for _ in range(9))
    with pytest.raises(TextTooLarge, match="metadata text expands to more than 8 MB"):
        list(metadata_text(io.BytesIO(png(extra=nine))))


class _Reads(io.BytesIO):
    """A file that notes the largest piece read from it."""

    largest = 0

    def read(self, size: int | None = -1) -> bytes:
        data = super().read(size)
        self.largest = max(self.largest, len(data))
        return data


def test_a_text_chunk_is_read_in_pieces() -> None:
    """A compressed text chunk is inflated a piece at a time, never read whole: a file that starts as a PNG is
    scanned as one whatever its suffix and size (a `.html`, a `.eval`), and a chunk may be as long as the file."""
    text = bytes(range(256)) * 3900 + b" the end"  # just under 1 MB, and stored: the stream is as long
    stored = zlib.compressobj(0)
    stream = stored.compress(text) + stored.flush()
    fh = _Reads(png(extra=((b"zTXt", b"k\x00\x00" + stream),)))
    assert list(metadata_text(fh)) == [text]
    assert fh.largest <= 64 * 1024
    # the zero bytes that end an iTXt chunk's language tag and translated keyword may be anywhere in it
    far = b"k\x00\x01\x00" + b"x" * 70_000 + b"\x00" + b"y" * 70_000 + b"\x00" + zlib.compress(b"far")
    assert list(metadata_text(io.BytesIO(png(extra=((b"iTXt", far),))))) == [b"far"]
    # 16 MB that is no zlib stream at all, and 16 MB of text stored plain, which is not read here
    for kind, head in ((b"zTXt", b"k\x00\x00"), (b"iTXt", b"k\x00\x00\x00\x00\x00")):
        fh = _Reads(png(extra=((kind, head + b"\x00" * (16 * 1024 * 1024)),)))
        assert b"".join(metadata_text(fh)) == b""
        assert fh.largest <= 64 * 1024


def test_broken_zlib_is_passed_over() -> None:
    broken = (b"zTXt", b"k\x00\x00" + zlib.compress(b"text")[:3] + b"\xff\xff")
    assert all(isinstance(text, bytes) for text in metadata_text(io.BytesIO(png(extra=(broken,)))))


def test_filetypes() -> None:
    assert filetypes.UPLOAD_SUFFIXES == (".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".md")
    assert filetypes.is_image("figures/A.PNG") and filetypes.is_markdown("writeup.md")
    assert not filetypes.is_image("a.gif") and not filetypes.is_image("a.svg")
