# Signing vectors

`vectors.json` holds the test vectors of signed requests (docs/specs/26-signed-requests.md §5, §6, §7). The
server and the client test `cosmos.signing` against it (`tests/test_signing.py`, and the client's tests of
26-B), and the web app tests `web/src/lib/passkeys.ts` against it (26-C), so the three implementations
cannot drift.

Written by [`scripts/make_signing_vectors.py`](../../../scripts/make_signing_vectors.py), with no network:

```bash
uv run python scripts/make_signing_vectors.py tests/fixtures/signing
```

The keys are test keys made from small fixed integers and the signatures are deterministic (RFC 6979), so the
script writes the same file every time; `tests/test_signing.py` fails when the file is not what the script
writes. The script also checks every request vector against `cosmos.signing.verify_request` before writing.
The file is ASCII JSON: every non-ASCII character is a `\uXXXX` escape, so an editor cannot normalise it.

## Layout

`{"schema": "cosmos.signing-vectors/1", "about", "canonical", "refused", "keys", "fingerprints", "requests"}`

- `canonical`: `[{name, value, canonical, hex}]`. `canonical_json(value)` must give exactly the UTF-8 bytes
  `hex` (`canonical` is the same bytes as text). The cases cover the empty object, integers at ±(2**53 - 1),
  key order by UTF-16 code unit (a key above U+FFFF sorts before U+FF5E), nesting, arrays and literals,
  non-ASCII text, the escapes JSON requires (and nothing else: U+007F, U+2028 and U+2029 stay raw), and NFC
  normalisation of values and keys (including a singleton and Hangul composition).
- `refused`: `[{name, json}]`. Parsing `json` gives a value `canonical_json` must refuse: a float (also
  `1.0` and `1e3`, where the JSON text is what tells: a parser that cannot tell `1.0` from `1` checks the
  text), an integer beyond ±(2**53 - 1), a lone surrogate, two keys equal once NFC-normalised.
- `keys`: `{name: {login, private_d_hex, public_key, credential_id, fingerprint, short, backup_eligible}}`.
  `public_key` is the SPKI DER in base64url (no padding); `fingerprint(public_key)` must give `fingerprint`,
  and its first group is `short`. `private_d_hex` is the P-256 private scalar, for tests that sign (the web
  app's mock mode signs with a fixed test key, §7). These keys are for tests only.
- `fingerprints`: `[{input, fingerprint}]`. Reading `input` as a person typed it gives `fingerprint`, or
  `null` when it is not a fingerprint (case-insensitive, dashes and spaces optional, I and L read as 1, O as
  0; U is not in Crockford's alphabet).
- `requests`: `[{name, expect, envelope, canonical, request, context}]`. `request` is what a machine
  receives: `id`, `kind`, `payload`, `author`, `created_at`, `expires_at` and `signature` (`credential_id`,
  `authenticator_data`, `client_data_json`, `signature`, base64url). `context` is the machine's own side:
  `origin`, `rp_id`, `target`, `nonce`, `now`, `max_lifetime_s`, `allowed_authors`, `trusted` (`{login:
  [names in keys]}`, the keys its trust file holds) and `seen_ids`. Verifying `request` in `context` must
  give `expect`: `null` (accepted) or one of `signature did not match`, `key not trusted`, `expired`,
  `replayed`, `not allowed`, `malformed`. A payload string or key that is not already NFC is `malformed`
  even when its normalised form was signed: the browser sends the NFC text it signed. `envelope` and `canonical` are what was signed (`null` when the
  request cannot be read).
