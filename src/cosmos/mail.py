"""Sending notification emails over SMTP (`COSMOS_SMTP_URL`, `COSMOS_MAIL_FROM`).

`smtps://user:password@host:465` talks TLS from the start; `smtp://user:password@host:587` upgrades with
STARTTLS, and refuses to send a password when the server does not offer it. The URL's password is never
logged or put in an error message.
"""

from __future__ import annotations

import re
import smtplib
import ssl
from collections.abc import Iterable
from dataclasses import dataclass, field
from email.message import EmailMessage
from email.utils import formatdate, make_msgid
from urllib.parse import unquote, urlsplit

from cosmos.config import Settings

TIMEOUT = 20
DEFAULT_PORTS = {"smtps": 465, "smtp": 587}
CONTROL = re.compile(r"[\x00-\x1f\x7f-\x9f\u2028\u2029]+")


class MailError(Exception):
    """The SMTP server could not be reached or refused the mail (never names the password)."""


@dataclass(frozen=True)
class SmtpServer:
    host: str
    port: int
    implicit_tls: bool
    username: str | None = None
    password: str | None = field(default=None, repr=False)


def parse_smtp_url(url: str) -> SmtpServer:
    """The server named by COSMOS_SMTP_URL; raises MailError (without the URL, which may hold a password)."""
    parts = urlsplit(url.strip())
    if parts.scheme not in DEFAULT_PORTS or not parts.hostname:
        raise MailError("COSMOS_SMTP_URL must look like smtps://user:password@host:465 or smtp://host:587")
    try:
        port = parts.port or DEFAULT_PORTS[parts.scheme]
    except ValueError:
        raise MailError("COSMOS_SMTP_URL has an invalid port") from None
    return SmtpServer(
        host=parts.hostname,
        port=port,
        implicit_tls=parts.scheme == "smtps",
        username=unquote(parts.username) if parts.username else None,
        password=unquote(parts.password) if parts.password else None,
    )


def header_text(text: str) -> str:
    """Text for a header on one line: control characters and line breaks (which would end the header, or
    make EmailMessage refuse it) become spaces."""
    return " ".join(CONTROL.sub(" ", text).split())


def message(settings: Settings, to: str, subject: str, body: str) -> EmailMessage:
    """A plain text email from MAIL_FROM. The subject may hold user text (a run name): it is put on one line."""
    mail = EmailMessage()
    mail["From"] = settings.mail_from
    mail["To"] = to
    mail["Subject"] = header_text(subject)
    mail["Date"] = formatdate(localtime=False)
    mail["Message-ID"] = make_msgid(domain=urlsplit(settings.public_url).hostname or "cosmos")
    mail["Auto-Submitted"] = "auto-generated"
    mail.set_content(body)
    return mail


def send(settings: Settings, mails: Iterable[EmailMessage]) -> int:
    """Send the mails over one connection; returns how many went out. Raises MailError."""
    mails = list(mails)
    if not mails:
        return 0
    server = parse_smtp_url(settings.smtp_url)
    context = ssl.create_default_context()
    try:
        if server.implicit_tls:
            client: smtplib.SMTP = smtplib.SMTP_SSL(
                server.host, server.port, timeout=TIMEOUT, context=context
            )
        else:
            client = smtplib.SMTP(server.host, server.port, timeout=TIMEOUT)
        with client:
            if not server.implicit_tls:
                client.ehlo()
                if client.has_extn("starttls"):
                    client.starttls(context=context)
                    client.ehlo()
                elif server.username:
                    raise MailError(f"{server.host} offers no STARTTLS; not sending the password in clear")
            if server.username:
                client.login(server.username, server.password or "")
            for mail in mails:
                client.send_message(mail)
    except (smtplib.SMTPException, OSError) as exc:
        raise MailError(
            f"sending mail through {server.host}:{server.port} failed: {type(exc).__name__}"
        ) from None
    return len(mails)
