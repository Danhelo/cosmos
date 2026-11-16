"""What the server's and the worker's logs leave out: no secret is logged (AGENTS.md).

- uvicorn's access and error logs show each request's path with its query string. `RedactSecrets` blanks the
  secret part of share tokens there (`cosmos.sharing.redact`: `/s/<token>`, `/api/shared/<token>/...`) and the
  value of a `code` query parameter: GitHub's redirect after creating the App from its manifest
  (`/api/setup/github-app/callback?code=`) carries a code that GitHub exchanges, for an hour and with no other
  credential, for the App's private key and secrets, and a callback that ends `denied`, `expired` or `failed`
  leaves it unspent. Sign-in's `/auth/callback?code=` is blanked the same way. A frame token
  (`/api/frames/cosf_…/`, docs/specs/16-reports.md 4.2) opens a run's report for hours to whoever holds it, so
  all of it after its prefix is blanked too.
- httpx logs every request's URL at INFO, the level `cosmos worker` logs at. A project's chat webhook URL is its
  secret (anyone holding it posts to the channel), so `quiet_http_clients` keeps httpx and httpcore to
  warnings.
"""

from __future__ import annotations

import logging
import re

from cosmos.sharing import redact as redact_share_tokens

CODE_PATTERN = re.compile(r"([?&]code=)[^&#\s\"']+", re.IGNORECASE)
FRAME_TOKEN_PATTERN = re.compile(r"(cosf_)[A-Za-z0-9_.-]+", re.IGNORECASE)
"""Anything that starts like a frame token, so one cut short or run on into other text is blanked too."""
HTTP_CLIENT_LOGGERS = ("httpx", "httpcore")


def redact(text: str) -> str:
    """`text` with share tokens, frame tokens and the values of `code` query parameters blanked."""
    return FRAME_TOKEN_PATTERN.sub(r"\1…", CODE_PATTERN.sub(r"\1…", redact_share_tokens(text)))


class RedactSecrets(logging.Filter):
    """Blanks share tokens, frame tokens and query-string codes in a log record's message and arguments
    (uvicorn's logs)."""

    def filter(self, record: logging.LogRecord) -> bool:
        if isinstance(record.msg, str):
            record.msg = redact(record.msg)
        if isinstance(record.args, tuple):
            record.args = tuple(redact(arg) if isinstance(arg, str) else arg for arg in record.args)
        return True


def redact_access_logs() -> None:
    """Install `RedactSecrets` on uvicorn's loggers (once per process)."""
    for name in ("uvicorn.access", "uvicorn.error"):
        logger = logging.getLogger(name)
        if not any(isinstance(f, RedactSecrets) for f in logger.filters):
            logger.addFilter(RedactSecrets())


def quiet_http_clients() -> None:
    """Let httpx and httpcore log warnings only: at INFO they log every request's URL, chat webhooks' too. An
    unset level counts as below, so a root logger set to INFO afterwards changes nothing."""
    for name in HTTP_CLIENT_LOGGERS:
        logger = logging.getLogger(name)
        if logger.level < logging.WARNING:
            logger.setLevel(logging.WARNING)
