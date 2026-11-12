"""Which files a run may hold: the suffixes cosmos takes, their kinds, media types and limits
(docs/specs/16-reports.md, 4.1).

Shared by the server (`/healthz` says which suffixes it takes, the upload API checks them) and the CLI.
Standard library only.
"""

from __future__ import annotations

from pathlib import PurePosixPath

UPLOAD_SUFFIXES = (".eval", ".json", ".html", ".png", ".jpg", ".jpeg", ".webp", ".md")
"""The suffixes this server takes, in the order `/healthz` lists them."""
OLDER_SERVER_SUFFIXES = (".eval", ".json", ".html")
"""What a server whose `/healthz` has no `uploads` takes."""

IMAGE_SUFFIXES = {".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg", ".webp": "webp"}
"""An image's suffix and the type its bytes must have (`cosmos.images`)."""
MARKDOWN_SUFFIXES = (".md",)

IMAGE_TYPES = {"png": "image/png", "jpeg": "image/jpeg", "webp": "image/webp"}
"""The media type of each image type, as the bytes say it (`blobs.image_type`), never the suffix."""
MARKDOWN_TYPE = "text/markdown; charset=utf-8"

CONTENT_TYPES = {
    ".eval": "application/zip",
    ".json": "application/json",
    ".html": "text/html",
    ".md": MARKDOWN_TYPE,
}
"""A blob's `content_type` at upload, by suffix. An image's is set when it is validated (`IMAGE_TYPES`)."""

MEDIA_TYPES = {
    "report": "text/html; charset=utf-8",
    "eval": "application/zip",
    "results": "application/json",
    "findings": "application/json",
    "manifest": "application/json",
    "markdown": "text/plain; charset=utf-8",
}
"""What the files endpoint serves each kind as; an `image` is served as its blob's sniffed type. Markdown is
plain text, so a file opened directly is shown as text and never as HTML."""

MB = 1024 * 1024
MAX_IMAGE_BYTES = 10 * MB
MAX_MARKDOWN_BYTES = 1 * MB
MAX_IMAGES = 400
"""Images per run."""
MAX_MARKDOWN = 50
"""Markdown files per run."""


def suffix(path: str) -> str:
    return PurePosixPath(path).suffix.lower()


def is_image(path: str) -> bool:
    return suffix(path) in IMAGE_SUFFIXES


def is_markdown(path: str) -> bool:
    return suffix(path) in MARKDOWN_SUFFIXES
