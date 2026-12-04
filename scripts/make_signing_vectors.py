"""Generate ``tests/fixtures/signing/vectors.json``: the signing vectors that the server, the client (26-B) and
the web app (26-C) all test against (docs/specs/26-signed-requests.md §6), so the three cannot drift.

Runs in this repository's environment, with no network:

    uv run python scripts/make_signing_vectors.py tests/fixtures/signing

The keys are fixed (test keys from small integers, never used anywhere real) and signatures are
deterministic (RFC 6979), so running it again writes the same file; ``tests/test_signing.py`` checks that.
``tests/fixtures/signing/README.md`` describes the layout.
"""

from __future__ import annotations

import copy
import json
import sys
from datetime import timedelta
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tests" / "support"))

from webauthn_fake import Authenticator, request_of

from cosmos import signing

SCHEMA = "cosmos.signing-vectors/1"
ORIGIN = "https://cosmos.example"
RP_ID = "cosmos.example"
NONCE = signing.b64url(bytes(range(16)))
OTHER_NONCE = signing.b64url(bytes(range(16, 32)))
TARGET = {"run": "r-7f3k2q"}
NOW = "2026-11-12T10:05:00Z"
CREATED = "2026-11-12T10:00:00Z"
EXPIRES = "2026-11-12T10:15:00Z"
LIFETIME_S = 15 * 60

KEYS = {
    "daniel-mac": (Authenticator(0xC05405, backup_eligible=True), "daniel"),
    "daniel-yubikey": (Authenticator(0xC05406, backup_eligible=False), "daniel"),
    "sarah-phone": (Authenticator(0xC05407, backup_eligible=True), "sarah"),
}

CANONICAL: list[tuple[str, Any]] = [
    ("empty payload", {}),
    ("integers", {"zero": 0, "negative": -42, "largest": 2**53 - 1, "smallest": -(2**53 - 1)}),
    ("key order is by UTF-16 code unit", {"b": 1, "a": 2, "B": 3, "é": 4, "z": 5, "\U0001f600": 6, "～": 7}),
    ("nested payload", {"recipe": "rerun", "params": {"epochs": 3, "model": "mockllm/a"}, "parent": None}),
    ("arrays and literals", {"list": [1, "two", [3], {"four": 4}], "yes": True, "no": False, "none": None}),
    ("non-ASCII text", {"text": "Grüße, 東京 — ok? ✓ 😀"}),
    ("escapes", {"text": 'quote " backslash \\ newline \n tab \t nul \u0000 bell \u0007 del \u007f'}),
    ("line and paragraph separators stay raw", {"text": "a b c"}),
    ("NFC: e and combining acute become é", {"text": "é"}),
    ("NFC: Hangul jamo compose", {"text": "가"}),
    ("NFC: keys are normalised too", {"é": "key"}),
    ("NFC: a singleton (angstrom sign) maps to Å", {"text": "Å"}),
    ("a note", {"text": "Try the variant without the system prompt next."}),
    ("a budget as a decimal string", {"usd": "12.50"}),
]

REFUSED: list[tuple[str, str]] = [
    ("a float", '{"usd": 12.5}'),
    ("a float with an integer value", '{"usd": 1.0}'),
    ("an exponent", '{"usd": 1e3}'),
    ("an integer over 2**53 - 1", '{"n": 9007199254740992}'),
    ("an integer under -(2**53 - 1)", '{"n": -9007199254740992}'),
    ("a lone high surrogate", '{"text": "\\ud800"}'),
    ("a lone low surrogate", '{"text": "a\\udc00b"}'),
    ("two keys equal once NFC-normalised", '{"\\u00e9": 1, "e\\u0301": 2}'),
]

FINGERPRINT_INPUTS: list[tuple[str, str | None]] = [
    ("k7qm-2xpa-9rtd-hw4c", "K7QM-2XPA-9RTD-HW4C"),
    ("K7QM2XPA9RTDHW4C", "K7QM-2XPA-9RTD-HW4C"),
    (" K7QM 2XPA 9RTD HW4C ", "K7QM-2XPA-9RTD-HW4C"),
    ("K7QM-2XPA-9RTD-HW4C-", "K7QM-2XPA-9RTD-HW4C"),
    ("ILO0-ilo0-1100-1100", "1100-1100-1100-1100"),
    ("K7QM-2XPA-9RTD-HW4U", None),
    ("K7QM-2XPA-9RTD-HW4", None),
    ("K7QM-2XPA-9RTD-HW4CX", None),
    ("", None),
]


def _context(**overrides: Any) -> dict[str, Any]:
    context = {
        "origin": ORIGIN,
        "rp_id": RP_ID,
        "target": TARGET,
        "nonce": NONCE,
        "now": NOW,
        "max_lifetime_s": LIFETIME_S,
        "allowed_authors": ["daniel", "sarah"],
        "trusted": {"daniel": ["daniel-mac", "daniel-yubikey"], "sarah": ["sarah-phone"]},
        "seen_ids": [],
    }
    context.update(overrides)
    return context


def _envelope(**overrides: Any) -> dict[str, Any]:
    parts = {
        "origin": ORIGIN,
        "target": TARGET,
        "nonce": NONCE,
        "id": "5b1f0c3e-8d2a-4c7e-9f10-2a3b4c5d6e7f",
        "kind": "note",
        "payload": {"text": "Grüße: try the variant without the system prompt."},
        "author": "daniel",
        "created_at": CREATED,
        "expires_at": EXPIRES,
    }
    parts.update(overrides)
    return signing.envelope(**parts)


def _signed(key: str = "daniel-mac", **overrides: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    env = _envelope(**overrides)
    return env, request_of(env, KEYS[key][0].sign(env))


def _requests() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []

    def add(name: str, expect: str | None, request: dict[str, Any], env: dict | None, **context: Any) -> None:
        out.append(
            {
                "name": name,
                "expect": expect,
                "envelope": env,
                "canonical": signing.canonical_json(env).decode() if env else None,
                "request": request,
                "context": _context(**context),
            }
        )

    env, good = _signed()
    add("good: a note signed with a synced key", None, good, env)
    env2, launch = _signed(
        "daniel-yubikey",
        target={"runner": 12},
        id="0f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a",
        kind="launch",
        payload={
            "recipe": "rerun",
            "params": {"epochs": 3},
            "parent": {"type": "run", "id": "r-1"},
            "commit": None,
        },
        expires_at="2026-11-13T10:00:00Z",
    )
    add(
        "good: a launch signed with a device-bound key",
        None,
        launch,
        env2,
        target={"runner": 12},
        max_lifetime_s=24 * 3600,
    )
    env3, steward = _signed("sarah-phone", author="sarah", id="9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d")
    add("good: a steward's note", None, steward, env3)

    altered = copy.deepcopy(good)
    altered["payload"]["text"] += "!"
    add("a changed byte in the payload", signing.SIGNATURE_MISMATCH, altered, env)
    altered = copy.deepcopy(good)
    altered["kind"] = "answer"
    add("another kind", signing.SIGNATURE_MISMATCH, altered, env)
    add("another run's nonce", signing.SIGNATURE_MISMATCH, good, env, nonce=OTHER_NONCE)
    add("another target", signing.SIGNATURE_MISMATCH, good, env, target={"run": "r-other"})
    add(
        "another origin on the machine",
        signing.SIGNATURE_MISMATCH,
        good,
        env,
        origin="https://other.example",
        rp_id="other.example",
    )
    env4 = _envelope(id="11111111-2222-4333-8444-555555555555")
    wrong_origin = request_of(env4, KEYS["daniel-mac"][0].sign(env4, origin="https://evil.example"))
    add("signed in a page of another origin", signing.SIGNATURE_MISMATCH, wrong_origin, env4)
    env5 = _envelope(id="22222222-3333-4444-8555-666666666666")
    no_uv = request_of(env5, KEYS["daniel-mac"][0].sign(env5, flags=0x01))
    add("user-verified flag unset", signing.SIGNATURE_MISMATCH, no_uv, env5)
    env6 = _envelope(id="33333333-4444-4555-8666-777777777777")
    framed = request_of(env6, KEYS["daniel-mac"][0].sign(env6, cross_origin=True))
    add("crossOrigin true", signing.SIGNATURE_MISMATCH, framed, env6)
    add(
        "signed with a key this machine does not trust",
        signing.SIGNATURE_MISMATCH,
        good,
        env,
        trusted={"daniel": ["daniel-yubikey"], "sarah": ["sarah-phone"]},
    )
    add(
        "an author with no trusted key",
        signing.KEY_NOT_TRUSTED,
        good,
        env,
        trusted={"sarah": ["sarah-phone"]},
    )
    add(
        "an author who is neither owner nor steward",
        signing.NOT_ALLOWED,
        good,
        env,
        allowed_authors=["sarah"],
    )
    add("expired", signing.EXPIRED, good, env, now="2026-11-12T10:15:00Z")
    add("a lifetime over the maximum", signing.EXPIRED, good, env, max_lifetime_s=10 * 60)
    add("a repeated id", signing.REPLAYED, good, env, seen_ids=[env["id"]])
    floaty = copy.deepcopy(good)
    floaty["payload"] = {"usd": 12.5}
    add("a float in the payload", signing.MALFORMED, floaty, None)
    env7, nfc = _signed(
        id="44444444-5555-4666-8777-888888888888",
        payload={"recipe": "caf\u00e9", "params": {"path": "\u00c5-data"}, "K": 1},
    )
    add("good: NFC text in the payload, sent as signed", None, nfc, env7)
    for name, payload in [
        (
            "a payload string that is not NFC",
            {"recipe": "cafe\u0301", "params": {"path": "\u00c5-data"}, "K": 1},
        ),
        (
            "a payload string with a singleton",
            {"recipe": "caf\u00e9", "params": {"path": "\u212b-data"}, "K": 1},
        ),
        (
            "a payload key that is not NFC",
            {"recipe": "caf\u00e9", "params": {"path": "\u00c5-data"}, "\u212a": 1},
        ),
    ]:
        changed = copy.deepcopy(nfc)
        changed["payload"] = payload
        add(name, signing.MALFORMED, changed, None)
    truncated = copy.deepcopy(good)
    truncated["signature"]["signature"] = signing.b64url(
        signing.b64url_decode(good["signature"]["signature"])[:-6]
    )
    add("a truncated signature", signing.SIGNATURE_MISMATCH, truncated, env)
    missing = copy.deepcopy(good)
    del missing["signature"]["client_data_json"]
    add("a signature without its client data", signing.MALFORMED, missing, None)
    oversized = copy.deepcopy(good)
    oversized["signature"]["credential_id"] = signing.b64url(bytes(1024))
    add("a credential id over 1,023 bytes", signing.MALFORMED, oversized, None)
    return out


def build() -> dict[str, Any]:
    vectors = {
        "schema": SCHEMA,
        "about": "Test vectors for docs/specs/26-signed-requests.md; see README.md. Test keys only.",
        "canonical": [
            {
                "name": name,
                "value": value,
                "canonical": signing.canonical_json(value).decode(),
                "hex": signing.canonical_json(value).hex(),
            }
            for name, value in CANONICAL
        ],
        "refused": [{"name": name, "json": text} for name, text in REFUSED],
        "keys": {
            name: {
                "login": login,
                "private_d_hex": format(auth.key.private_numbers().private_value, "064x"),
                "public_key": signing.b64url(auth.spki),
                "credential_id": signing.b64url(auth.credential_id),
                "fingerprint": signing.fingerprint(auth.spki),
                "short": signing.short_fingerprint(signing.fingerprint(auth.spki)),
                "backup_eligible": auth.backup_eligible,
            }
            for name, (auth, login) in KEYS.items()
        },
        "fingerprints": [{"input": text, "fingerprint": fp} for text, fp in FINGERPRINT_INPUTS],
        "requests": _requests(),
    }
    _check(vectors)
    return vectors


def _check(vectors: dict[str, Any]) -> None:
    """Every request vector gives the reason it says, with this module's own `verify_request`."""
    keys = {name: signing.b64url_decode(k["public_key"]) for name, k in vectors["keys"].items()}
    for vector in vectors["requests"]:
        context = vector["context"]
        trusted = context["trusted"]
        got = signing.verify_request(
            vector["request"],
            origin=context["origin"],
            rp_id=context["rp_id"],
            target=context["target"],
            nonce=context["nonce"],
            keys_for=lambda login, trusted=trusted: [keys[k] for k in trusted.get(login, [])],
            allowed_authors=set(context["allowed_authors"]),
            now=signing.parse_time(context["now"]),
            seen_ids=set(context["seen_ids"]),
            max_lifetime=timedelta(seconds=context["max_lifetime_s"]),
        )
        if got != vector["expect"]:
            raise SystemExit(f"vector {vector['name']!r}: expected {vector['expect']!r}, got {got!r}")


def write(out_dir: Path) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    path = out_dir / "vectors.json"
    path.write_text(json.dumps(build(), indent=2, ensure_ascii=True) + "\n", encoding="utf-8")
    return path


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: make_signing_vectors.py OUT_DIR (tests/fixtures/signing)")
    print(write(Path(sys.argv[1])))
