"""Trust on the researcher's machine (docs/specs/26-signed-requests.md §4, §5.2): the trust file, which keys
`cosmos keys trust` put there, and the `Verifier` a live run's plugin (spec 22) or a runner (spec 23) checks
each signed request with. Standard library at module level, so the plain CLI install imports it;
`cryptography` is needed only to verify a signature (the `inspect` and `runner` extras) and, when present, to
check a public key a second way.

The trust file is the root of rule R17 (spec 20): a key in it is one the machine's owner compared and
accepted. So it is read strictly and fails closed. A missing file means no trusted keys. A file that is a
symbolic link, is not a regular file, belongs to another user, can be read or written by group or others
(POSIX), cannot be parsed, has another schema, a field of the wrong type or an unknown one, or an entry whose
stored fingerprint is not the one its public key gives, means that nothing is trusted, and `TrustFile.reason`
says why in one line. Nothing falls back to trusting.

`{"schema": "cosmos.trust/1", "servers": {"<origin>": {"<login>": [{"fingerprint", "public_key", "alg",
"name", "trusted_at", "note"?}]}}}`: the origin as `origin_of` writes it, the login in lower case, the public
key as SPKI DER in base64url (exactly a P-256 key), `alg` -7, `trusted_at` RFC 3339 in whole seconds, and an
optional free-text `note` (spec 26 §11, question 2). At most 10 keys a login.

Changes (`trust`, `untrust`) are made under a lock file next to the trust file, read the file again under the
lock, and replace it atomically (a temporary file in the same directory, mode 0600 from creation, fsync,
rename), so two commands at once do not lose each other's change and a reader never sees half a file. A
refused file is never written over: the person fixes or removes it first.

No line here holds key material; fingerprints may be named.
"""

from __future__ import annotations

import contextlib
import errno
import heapq
import json
import os
import re
import secrets
import stat
import sys
import time
import unicodedata
from collections.abc import Callable, Iterable, Iterator, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from cosmos import signing

SCHEMA = "cosmos.trust/1"
FILE_NAME = "trusted_keys.json"
ENV = "COSMOS_TRUST_FILE"
MAX_FILE_BYTES = 1024 * 1024
MAX_KEYS = signing.MAX_KEYS
"""Keys trusted for one login on one server: as many as a person may hold (spec 26 §3.2), and as many as
`signing.verify_request` tries."""
MAX_NAME_CHARS = 100
MAX_NOTE_CHARS = 500
MAX_SEEN = 10_000
"""Request ids a `Verifier` remembers at once (each until it expires); a request that would need one more is
refused with `TOO_MANY`."""
TOO_MANY = "too many requests"
"""The one reason a `Verifier` gives beyond `signing.REASONS`: a valid request it has no room to remember."""
LOCK_SECONDS = 10.0
"""How long a change waits for another command's lock (where there is no `fcntl`)."""
DEFAULT_PORTS = {"http": 80, "https": 443}

P256_SPKI_PREFIX = bytes.fromhex("3059301306072a8648ce3d020106082a8648ce3d030107034200")
"""The fixed DER head of a P-256 public key in SPKI form: SEQUENCE, the id-ecPublicKey and prime256v1 OIDs,
and the BIT STRING of 66 bytes that holds the point. An uncompressed point (0x04, x, y) follows."""
P256_SPKI_BYTES = 91
_P = 2**256 - 2**224 + 2**192 + 2**96 - 1
_B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B

_LOGIN = re.compile(r"[a-z0-9](?:[a-z0-9-]{0,38})")
_LOOK_ALIKES = str.maketrans({"I": "1", "L": "1", "O": "0"})
_ENTRY_FIELDS = frozenset({"fingerprint", "public_key", "alg", "name", "trusted_at"})
_STRIPPED = frozenset({"Cc", "Cf", "Zl", "Zp", "Cs", "Co", "Cn"})

TRUST_HINT = "the change applies to runs and runners started from now on; ones already running keep theirs"
CRYPTOGRAPHY_MISSING = (
    "checking signed requests needs the cryptography package: install cosmos-evals[inspect] "
    "(or cosmos-evals[runner] for `cosmos runner`)"
)


class TrustError(Exception):
    """A trust-file operation that cannot be done, in one line that says why (never key material)."""


# --- where the file is, and what a server is --------------------------------------------------------------


def config_dir() -> Path:
    """The directory of the CLI's `config.json`: the one `COSMOS_CONFIG` names, else
    `$XDG_CONFIG_HOME/cosmos`, else `~/.config/cosmos` (the same rule as `cosmos.cli.config_path`)."""
    if env := os.environ.get("COSMOS_CONFIG"):
        return Path(env).expanduser().parent
    base = os.environ.get("XDG_CONFIG_HOME") or Path.home() / ".config"
    return Path(base) / "cosmos"


def trust_path() -> Path:
    """`COSMOS_TRUST_FILE`, else `trusted_keys.json` next to the CLI's `config.json`
    (`~/.config/cosmos/trusted_keys.json` by default)."""
    if env := os.environ.get(ENV):
        return Path(env).expanduser()
    return config_dir() / FILE_NAME


def origin_of(url: str) -> str:
    """The origin of a cosmos URL as the trust file and a signed envelope write it: lower-case scheme and host,
    and the port only when it is not the scheme's default. Raises TrustError for anything that is not an
    http(s) URL with a plain host name."""
    try:
        parts = urlsplit(url.strip())
        port = parts.port
    except (ValueError, AttributeError):
        raise TrustError("not a server URL") from None
    scheme, host = parts.scheme.lower(), (parts.hostname or "").lower()
    if scheme not in DEFAULT_PORTS or not host:
        raise TrustError("not a server URL: it needs http:// or https:// and a host")
    origin = f"{scheme}://{host}"
    if port is not None and port != DEFAULT_PORTS[scheme]:
        origin += f":{port}"
    try:
        return signing.check_origin(origin)
    except signing.SigningError:
        raise TrustError("not a server URL cosmos can sign for (a plain host name is needed)") from None


def normal_login(login: Any) -> str:
    """A GitHub login in lower case; TrustError when it is not one."""
    if not isinstance(login, str) or not _LOGIN.fullmatch(login.strip().lower()):
        raise TrustError("not a GitHub login")
    return login.strip().lower()


def plain_text(text: Any, limit: int = MAX_NAME_CHARS) -> str:
    """Text from elsewhere (a key's name as the server sent it) made safe to print on one line: control,
    format (bidi overrides included), separator, surrogate and unassigned characters removed, NFC, at most
    `limit` characters."""
    if not isinstance(text, str):
        return ""
    kept = "".join(c for c in unicodedata.normalize("NFC", text) if unicodedata.category(c) not in _STRIPPED)
    return " ".join(kept.split())[:limit]


# --- public keys ------------------------------------------------------------------------------------------


def _on_curve(point: bytes) -> bool:
    x, y = int.from_bytes(point[:32], "big"), int.from_bytes(point[32:], "big")
    return x < _P and y < _P and (y * y - (x * x * x - 3 * x + _B)) % _P == 0


def check_public_key(spki: Any) -> bytes:
    """`spki` when it is exactly a P-256 public key in SPKI DER (91 bytes: the fixed head and an uncompressed
    point on the curve); TrustError otherwise. When `cryptography` is installed it must load the key as a
    P-256 key too."""
    if not isinstance(spki, bytes) or len(spki) != P256_SPKI_BYTES:
        raise TrustError("not a P-256 public key (SPKI DER of 91 bytes)")
    if not spki.startswith(P256_SPKI_PREFIX) or spki[len(P256_SPKI_PREFIX)] != 0x04:
        raise TrustError("not a P-256 public key (SPKI DER of 91 bytes)")
    if not _on_curve(spki[len(P256_SPKI_PREFIX) + 1 :]):
        raise TrustError("not a P-256 public key: the point is not on the curve")
    try:
        import cryptography  # noqa: F401
    except ImportError:
        return spki
    try:
        signing.load_es256_key(spki)
    except Exception:  # noqa: BLE001 - whatever cryptography raises, the key is not trusted
        raise TrustError("not a P-256 public key") from None
    return spki


def _b64url(text: Any, where: str) -> bytes:
    try:
        return signing.b64url_decode(text, P256_SPKI_BYTES, where)
    except signing.SigningError:
        raise TrustError(f"{where}: not base64url") from None


@dataclass(frozen=True)
class PublicKey:
    """A public key as received (from the server's list of a member's keys), with the fingerprint computed
    here from its bytes. The server's own `fingerprint` field is never read."""

    public_key: bytes
    name: str
    alg: int = signing.ES256
    fingerprint: str = field(init=False)

    def __post_init__(self) -> None:
        check_public_key(self.public_key)
        if self.alg != signing.ES256:
            raise TrustError("not an ES256 key")
        object.__setattr__(self, "name", plain_text(self.name))
        object.__setattr__(self, "fingerprint", signing.fingerprint(self.public_key))

    @classmethod
    def from_server(cls, item: Any) -> PublicKey:
        """One item of `GET /api/users/{login}/passkeys`: `public_key` (base64url SPKI DER), `alg` and `name`.
        TrustError when it is not a P-256 key."""
        if not isinstance(item, Mapping):
            raise TrustError("not a key")
        alg = item.get("alg")
        if not isinstance(alg, int) or isinstance(alg, bool):
            raise TrustError("not an ES256 key")
        return cls(_b64url(item.get("public_key"), "public_key"), plain_text(item.get("name")), alg)


@dataclass(frozen=True)
class TrustedKey:
    """One key the machine's owner trusted for a login on a server."""

    fingerprint: str
    public_key: bytes
    name: str
    trusted_at: str
    alg: int = signing.ES256
    note: str | None = None

    def as_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {
            "fingerprint": self.fingerprint,
            "public_key": signing.b64url(self.public_key),
            "alg": self.alg,
            "name": self.name,
            "trusted_at": self.trusted_at,
        }
        if self.note is not None:
            out["note"] = self.note
        return out


Servers = dict[str, dict[str, list[TrustedKey]]]


@dataclass
class TrustFile:
    """The trust file as read: `state` is `missing` (no file: nothing trusted), `ok`, or `refused` (nothing
    trusted; `reason` says why in one line, naming the file)."""

    path: Path
    state: str
    servers: Servers = field(default_factory=dict)
    reason: str | None = None

    def keys_for(self, origin: str, login: str) -> list[TrustedKey]:
        """The keys trusted for `login` on the server at `origin` (none for another origin's)."""
        if self.state != "ok":
            return []
        try:
            return list(self.servers.get(origin_of(origin), {}).get(normal_login(login), []))
        except TrustError:
            return []

    def declared(self, origin: str, logins: Iterable[str]) -> dict[str, list[str]]:
        """`{login: [fingerprints]}` for each of `logins` with a key trusted on `origin` (spec 26 §4.3); a
        login without one is left out."""
        out: dict[str, list[str]] = {}
        for login in logins:
            keys = self.keys_for(origin, login)
            if keys:
                out[normal_login(login)] = [key.fingerprint for key in keys]
        return out

    def count(self) -> int:
        return sum(len(keys) for logins in self.servers.values() for keys in logins.values())


# --- reading ----------------------------------------------------------------------------------------------


class _Refused(Exception):
    pass


def _no_duplicates(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in pairs:
        if key in out:
            raise _Refused("a key appears twice in one object")
        out[key] = value
    return out


def _read_bytes(path: Path) -> bytes | None:
    """The file's bytes, None when it does not exist; _Refused when it must not be trusted."""
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    try:
        if stat.S_ISLNK(os.lstat(path).st_mode):
            raise _Refused("it is a symbolic link; trust only a regular file")
        fd = os.open(path, flags)
    except FileNotFoundError:
        return None
    except OSError as exc:
        if exc.errno == errno.ELOOP:
            raise _Refused("it is a symbolic link; trust only a regular file") from None
        raise _Refused(f"cannot be read ({exc.strerror or exc.__class__.__name__})") from None
    info = os.fstat(fd)
    if not stat.S_ISREG(info.st_mode):
        os.close(fd)
        raise _Refused("it is not a regular file")
    with os.fdopen(fd, "rb") as fh:
        if os.name == "posix":
            if info.st_uid != os.getuid():
                raise _Refused(f"it belongs to another user (uid {info.st_uid}); it must be yours")
            if info.st_mode & 0o077:
                raise _Refused(
                    f"group or others can read or write it (mode {info.st_mode & 0o777:o}): "
                    f"chmod 600 it after checking its keys"
                )
        if info.st_size > MAX_FILE_BYTES:
            raise _Refused(f"it is larger than {MAX_FILE_BYTES} bytes")
        data = fh.read(MAX_FILE_BYTES + 1)
    if len(data) > MAX_FILE_BYTES:
        raise _Refused(f"it is larger than {MAX_FILE_BYTES} bytes")
    return data


def _string(value: Any, where: str, limit: int) -> str:
    if not isinstance(value, str) or len(value) > limit:
        raise _Refused(f"{where}: not a string of at most {limit} characters")
    return value


def _entry(value: Any, where: str) -> TrustedKey:
    if not isinstance(value, dict):
        raise _Refused(f"{where}: not an object")
    keys = set(value)
    if not _ENTRY_FIELDS <= keys or keys - _ENTRY_FIELDS - {"note"}:
        raise _Refused(f"{where}: not exactly the fields {', '.join(sorted(_ENTRY_FIELDS))} (and note)")
    stored = _string(value["fingerprint"], f"{where}.fingerprint", 19)
    try:
        public_key = check_public_key(_b64url(value["public_key"], f"{where}.public_key"))
    except TrustError as exc:
        raise _Refused(f"{where}.public_key: {exc}") from None
    computed = signing.fingerprint(public_key)
    if stored != computed:
        raise _Refused(
            f"{where}: the stored fingerprint {plain_text(stored, 19)} is not the key's ({computed})"
        )
    alg = value["alg"]
    if alg != signing.ES256 or isinstance(alg, bool):
        raise _Refused(f"{where}.alg: not -7 (ES256)")
    name = _string(value["name"], f"{where}.name", MAX_NAME_CHARS)
    trusted_at = _string(value["trusted_at"], f"{where}.trusted_at", 20)
    try:
        signing.parse_time(trusted_at)
    except signing.SigningError:
        raise _Refused(f"{where}.trusted_at: not an RFC 3339 time in whole seconds with Z") from None
    note = value.get("note")
    if note is not None:
        note = _string(note, f"{where}.note", MAX_NOTE_CHARS)
    return TrustedKey(computed, public_key, plain_text(name), trusted_at, signing.ES256, note)


def _parse(data: bytes) -> Servers:
    try:
        doc = json.loads(data.decode("utf-8"), object_pairs_hook=_no_duplicates)
    except _Refused:
        raise
    except (UnicodeDecodeError, ValueError, RecursionError):
        raise _Refused("it is not JSON") from None
    if not isinstance(doc, dict):
        raise _Refused("it is not a JSON object")
    if doc.get("schema") != SCHEMA:
        raise _Refused(f'its schema is not "{SCHEMA}"')
    if set(doc) != {"schema", "servers"} or not isinstance(doc["servers"], dict):
        raise _Refused('it is not exactly {"schema", "servers": {...}}')
    servers: Servers = {}
    for origin, logins in doc["servers"].items():
        try:
            if origin_of(origin) != origin:
                raise TrustError("not written as an origin")
        except TrustError:
            raise _Refused(f"{plain_text(origin, 80)!r} is not a server origin") from None
        if not isinstance(logins, dict):
            raise _Refused(f"{origin}: not an object of logins")
        servers[origin] = {}
        for login, entries in logins.items():
            if not isinstance(login, str) or not _LOGIN.fullmatch(login):
                raise _Refused(f"{origin}: {plain_text(login, 40)!r} is not a lower-case GitHub login")
            where = f"{origin} {login}"
            if not isinstance(entries, list) or len(entries) > MAX_KEYS:
                raise _Refused(f"{where}: not a list of at most {MAX_KEYS} keys")
            keys = [_entry(item, f"{where}[{i}]") for i, item in enumerate(entries)]
            if len({key.fingerprint for key in keys}) != len(keys):
                raise _Refused(f"{where}: the same key twice")
            servers[origin][login] = keys
    return servers


def load(path: Path | None = None) -> TrustFile:
    """Read the trust file strictly (the module docstring says what is refused). Never raises: a refused
    file is a `TrustFile` with state `refused`, no keys and the reason."""
    path = path or trust_path()
    try:
        data = _read_bytes(path)
        if data is None:
            return TrustFile(path, "missing")
        return TrustFile(path, "ok", _parse(data))
    except _Refused as exc:
        return TrustFile(path, "refused", reason=f"{path} is not used, so no key is trusted: {exc}")
    except Exception as exc:  # noqa: BLE001 - fail closed on anything unforeseen
        return TrustFile(
            path, "refused", reason=f"{path} is not used, so no key is trusted: {exc.__class__.__name__}"
        )


def keys_for(origin: str, login: str, path: Path | None = None) -> list[TrustedKey]:
    """The keys trusted for `login` on `origin`, read now."""
    return load(path).keys_for(origin, login)


def declared(origin: str, logins: Iterable[str], path: Path | None = None) -> dict[str, list[str]]:
    """`{login: [fingerprints]}` of `logins` that have a key trusted on `origin`, read now (spec 26 §4.3)."""
    return load(path).declared(origin, logins)


# --- writing ----------------------------------------------------------------------------------------------


@contextlib.contextmanager
def _locked(path: Path) -> Iterator[None]:
    """An exclusive lock on `<trust file>.lock` (created 0600 next to it) while the block runs."""
    path.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    lock = path.with_name(path.name + ".lock")
    try:
        import fcntl
    except ImportError:  # Windows: a lock file made exclusively, removed afterwards
        deadline = time.monotonic() + LOCK_SECONDS
        while True:
            try:
                fd = os.open(lock, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                break
            except FileExistsError:
                if time.monotonic() > deadline:
                    raise TrustError(f"{lock} is held by another command; remove it if none runs") from None
                time.sleep(0.05)
        try:
            yield
        finally:
            os.close(fd)
            with contextlib.suppress(OSError):
                os.unlink(lock)
        return
    try:
        fd = os.open(lock, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0), 0o600)
    except OSError as exc:
        raise TrustError(f"cannot lock {path}: {exc.strerror or exc.__class__.__name__}") from None
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        yield
    finally:
        os.close(fd)  # closing releases the lock


def _write(path: Path, servers: Servers) -> None:
    """Replace the trust file atomically: a new file in the same directory, 0600 from creation, fsync,
    rename, then fsync the directory."""
    doc = {
        "schema": SCHEMA,
        "servers": {
            origin: {login: [key.as_json() for key in keys] for login, keys in sorted(logins.items()) if keys}
            for origin, logins in sorted(servers.items())
            if any(logins.values())
        },
    }
    data = (json.dumps(doc, indent=2, ensure_ascii=False) + "\n").encode("utf-8")
    tmp = path.with_name(f".{path.name}.{secrets.token_hex(8)}.tmp")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_NOFOLLOW", 0), 0o600)
    try:
        with os.fdopen(fd, "wb") as fh:
            if hasattr(os, "fchmod"):
                os.fchmod(fh.fileno(), 0o600)
            fh.write(data)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(tmp, path)
    except BaseException:
        with contextlib.suppress(OSError):
            os.unlink(tmp)
        raise
    if os.name == "posix":
        with contextlib.suppress(OSError):
            dir_fd = os.open(path.parent, os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)


def _current(path: Path) -> Servers:
    found = load(path)
    if found.state == "refused":
        raise TrustError(f"{found.reason}; fix or remove it first (nothing was changed)")
    return {
        origin: {login: list(keys) for login, keys in logins.items()}
        for origin, logins in found.servers.items()
    }


def _now() -> str:
    return signing.rfc3339(datetime.now(UTC))


def trust(
    origin: str, login: str, key: PublicKey, note: str | None = None, path: Path | None = None
) -> tuple[TrustedKey, bool]:
    """Trust `key` for `login` on `origin`: `(the entry, True)` when it was added, `(the entry already
    there, False)` when it was trusted before. TrustError when the file is refused or the login already has
    `MAX_KEYS` keys. The fingerprint stored is computed here from the key's bytes."""
    if not isinstance(key, PublicKey):
        raise TrustError("not a public key")
    origin, login, path = origin_of(origin), normal_login(login), path or trust_path()
    fingerprint = signing.fingerprint(check_public_key(key.public_key))
    note = (plain_text(note, MAX_NOTE_CHARS) or None) if note is not None else None
    with _locked(path):
        servers = _current(path)
        keys = servers.setdefault(origin, {}).setdefault(login, [])
        for existing in keys:
            if existing.fingerprint == fingerprint:
                return existing, False
        if len(keys) >= MAX_KEYS:
            raise TrustError(f"{login} already has {MAX_KEYS} keys trusted on {origin}; untrust one first")
        entry = TrustedKey(fingerprint, key.public_key, plain_text(key.name), _now(), signing.ES256, note)
        keys.append(entry)
        _write(path, servers)
    return entry, True


def untrust(
    origin: str, login: str, fingerprint: str | None = None, path: Path | None = None
) -> list[TrustedKey]:
    """Stop trusting `login`'s key with `fingerprint` on `origin`, or all of `login`'s keys there without
    one. Returns the entries removed (none: nothing changed). TrustError when the file is refused or
    `fingerprint` is not a whole fingerprint."""
    origin, login, path = origin_of(origin), normal_login(login), path or trust_path()
    wanted = None
    if fingerprint is not None:
        try:
            wanted = signing.parse_fingerprint(fingerprint)
        except signing.SigningError:
            raise TrustError(whole_fingerprint_needed(fingerprint)) from None
    with _locked(path):
        servers = _current(path)
        keys = servers.get(origin, {}).get(login, [])
        removed = [key for key in keys if wanted is None or key.fingerprint == wanted]
        if removed:
            servers[origin][login] = [key for key in keys if key not in removed]
            _write(path, servers)
    return removed


def whole_fingerprint_needed(text: Any) -> str:
    """The line that refuses a fingerprint as typed: a prefix or the short form names it, since a key is
    trusted only by its whole fingerprint."""
    chars = re.sub(r"[\s-]", "", text if isinstance(text, str) else "").upper().translate(_LOOK_ALIKES)
    if chars and len(chars) < 16 and re.fullmatch(r"[0-9A-HJKMNP-TV-Z]+", chars):
        return (
            "the whole fingerprint is needed (16 characters, as in K7QM-2XPA-9RTD-HW4C): "
            "a prefix or the short form is not enough"
        )
    return "not a fingerprint: 16 characters of Crockford base32 in four groups, as in K7QM-2XPA-9RTD-HW4C"


# --- verification on the machine --------------------------------------------------------------------------


class _Logins:
    """A set of logins that ignores case, as GitHub does."""

    def __init__(self, logins: Iterable[str]) -> None:
        self._logins = frozenset(logins)

    def __contains__(self, login: object) -> bool:
        return isinstance(login, str) and login.lower() in self._logins


def _stderr(line: str) -> None:
    print(f"cosmos: {line}", file=sys.stderr, flush=True)


def _cryptography_missing() -> bool:
    try:
        import cryptography.hazmat.primitives.asymmetric.ec  # noqa: F401
    except ImportError:
        return True
    return False


class Verifier:
    """The machine's check of signed requests (spec 26 §5.2) for one live run or one runner process.

    Made once at start from the machine's own configuration: `origin` (the cosmos URL, `COSMOS_URL`),
    `target` (`{"run": slug}` or `{"runner": id}`), `owner` and `stewards` (logins; a runner has none),
    `max_lifetime` and `nonce` (16 random bytes in base64url, made here when not given). It reads the trust
    file once, here: the keys it trusts are fixed for its life. A key trusted later applies from the next run
    or runner; a key untrusted later still applies until this one ends.

    - `declared()` is what the run or runner declares (`steer.keys`, spec 26 §4.3): `{login: [fingerprints]}`
      of the owner and the stewards with a trusted key. A steward without one is left out, with one warning
      line for all of them. An owner without one turns signed requests off (`off` holds the line, which
      names the command to run), as do a refused trust file and a missing `cryptography`; `declared()` is
      then empty and every request is refused with `key not trusted`.
    - `check(request)` is None when the request may be applied (the declaration's other limits, step 7, are
      the caller's) or the reason it is refused: one of `signing.REASONS` (`not allowed` for a person with a
      key trusted here whom this run does not name), or `TOO_MANY` when it is valid but
      `max_seen` ids are already remembered. It never raises. It verifies with this Verifier's own origin,
      target and nonce, never the request's, and only ever with this origin's keys. It remembers each
      accepted id until the request expires, so a repeat is `replayed`.

    It is only given kinds that must be signed: `stop` and the other unsigned kinds of §5.4 never reach it,
    and a request without a signature is refused.

    Every line (`off`, `warnings`) also goes to `say` (default: stderr, prefixed `cosmos:`)."""

    def __init__(
        self,
        origin: str,
        target: Mapping[str, Any],
        *,
        owner: str,
        stewards: Iterable[str] = (),
        max_lifetime: timedelta,
        nonce: str | None = None,
        path: Path | None = None,
        max_seen: int = MAX_SEEN,
        say: Callable[[str], None] | None = _stderr,
        clock: Callable[[], datetime] | None = None,
    ) -> None:
        self.origin = origin_of(origin)
        try:
            self.target = signing.check_target(target)
            self.nonce = signing.check_nonce(
                nonce if nonce is not None else signing.b64url(secrets.token_bytes(16))
            )
        except signing.SigningError as exc:
            raise TrustError(str(exc)) from None
        if not isinstance(max_lifetime, timedelta) or max_lifetime <= timedelta(0):
            raise TrustError("max_lifetime: not a positive duration")
        if not isinstance(max_seen, int) or max_seen < 1:
            raise TrustError("max_seen: not a positive number")
        self.owner = normal_login(owner)
        wanted = []
        for login in stewards:
            login = normal_login(login)
            if login != self.owner and login not in wanted:
                wanted.append(login)
        self.max_lifetime = max_lifetime
        self.max_seen = max_seen
        self._say = say
        self._clock = clock or (lambda: datetime.now(UTC))
        self._seen: dict[str, datetime] = {}
        self._expiries: list[tuple[datetime, str]] = []
        self.off: str | None = None
        self.warnings: list[str] = []
        self.stewards: tuple[str, ...] = ()
        self._keys: dict[str, list[bytes]] = {}
        self._allowed = _Logins(())

        found = load(path)
        self.trust_file = found.path
        if found.state == "refused":
            self._turn_off(found.reason or f"{found.path} is refused")
            return
        if _cryptography_missing():
            self._turn_off(CRYPTOGRAPHY_MISSING)
            return
        owner_keys = found.keys_for(self.origin, self.owner)
        if not owner_keys:
            self._turn_off(
                f"{self.owner} has no key trusted for {self.origin} on this machine: run "
                f"`cosmos keys trust` as {self.owner}, then start again"
            )
            return
        # Every key trusted on this origin verifies (so a person the run does not name is told `not allowed`);
        # only the owner and the named stewards are allowed and declared.
        self._keys = {
            login: [key.public_key for key in keys]
            for login, keys in found.servers.get(self.origin, {}).items()
            if keys
        }
        kept = [login for login in wanted if login in self._keys]
        left_out = [login for login in wanted if login not in self._keys]
        self.stewards = tuple(kept)
        if left_out:
            commands = "; ".join(f"`cosmos keys trust {login} <fingerprint>`" for login in left_out)
            self._warn(
                f"steward(s) {', '.join(left_out)} left out: no key trusted for them on {self.origin} "
                f"on this machine ({commands})"
            )
        self._allowed = _Logins((self.owner, *kept))

    def _turn_off(self, why: str) -> None:
        self.off = f"signed requests are off: {why}"
        self._keys = {}
        self._allowed = _Logins(())
        if self._say:
            self._say(self.off)

    def _warn(self, line: str) -> None:
        self.warnings.append(line)
        if self._say:
            self._say(line)

    def declared(self) -> dict[str, list[str]]:
        """`{login: [fingerprints]}` this run or runner declares; empty when signed requests are off."""
        if self.off is not None:
            return {}
        logins = (self.owner, *self.stewards)
        return {login: [signing.fingerprint(key) for key in self._keys[login]] for login in logins}

    def _keys_for(self, author: str) -> list[bytes]:
        return list(self._keys.get(author.lower(), ())) if isinstance(author, str) else []

    def _forget(self, now: datetime) -> None:
        while self._expiries and self._expiries[0][0] <= now:
            expires, request_id = heapq.heappop(self._expiries)
            if self._seen.get(request_id) == expires:
                del self._seen[request_id]

    def check(self, request: Any, now: datetime | None = None) -> str | None:
        """None when `request` may be applied, else the reason it is refused (the class docstring)."""
        try:
            if self.off is not None or not self._keys:
                return signing.KEY_NOT_TRUSTED
            now = now or self._clock()
            self._forget(now)
            reason = signing.verify_request(
                request,
                origin=self.origin,
                target=self.target,
                nonce=self.nonce,
                keys_for=self._keys_for,
                allowed_authors=self._allowed,
                now=now,
                seen_ids=self._seen,
                max_lifetime=self.max_lifetime,
            )
            if reason is not None:
                return reason
            if len(self._seen) >= self.max_seen:
                return TOO_MANY
            request_id = request["id"]
            expires = signing.parse_time(request["expires_at"])
            self._seen[request_id] = expires
            heapq.heappush(self._expiries, (expires, request_id))
            return None
        except Exception:  # noqa: BLE001 - never raises on what was sent
            return signing.MALFORMED
