# 26 Signed requests: passkeys, trusted keys and the setup walkthrough

Status: proposed 2026-11-12; Daniel decided the same day that signing ships with the first release of
steering; revised 2026-11-16 after review (a signature does not replace the sandbox: rule R18) · Depends
on: [20](20-live-steering-security.md) (rules R17 and R18), [22](22-steering.md) and
[23](23-runner-launches.md) (what is signed), specs 14, 15 and 17 of the redesign (account settings, the
composer, the focused "review" layout) · Migration: `0035_passkeys`

Partly built in cosmos 2.0.0. Built so far: the passkey server (26-A: enrolment, listing, the verification
helper and the vectors), behind `COSMOS_PASSKEYS`, off by default, and the trust file with `cosmos keys`
(26-B). Not built: the Keys page, the walkthrough and signing in the browser (26-C), and signatures on
requests and launches (26-D), which wait for 22 and 23. Nothing is signed yet, since nothing can be sent.

## Goal

A request that changes what a program does on a researcher's machine carries a signature made in the
sender's browser with a passkey (Touch ID, Windows Hello, a phone, a security key). The machine checks the
signature against keys its owner trusted *on that machine*. The cosmos server never holds a key that can
sign, so a stolen session, a tampered database or a forged request in transit is refused where it matters.

Signing in to cosmos stays GitHub (OAuth or the App). A passkey here is not a login method. OAuth cannot do
this job: it proves to the server who is calling, and the server is the party the machine must not have to
believe.

## 1. What signing does and does not give

It stops:

- a stolen or replayed session cookie sending a note or a launch;
- anyone who can write to the database or sit between server and machine inventing or altering a request;
- a site admin, or the server's operator, sending a request in someone's name;
- a genuine request being replayed in another run, or after it expired.

It does not stop:

- **A server that serves altered page code.** The passkey prompt names the site, not the text. Page code
  that has been tampered with, or a script injected into the page, could change a note between what the
  person typed and what they sign. Nothing in the browser can close this, so the rule is on the machine: a
  request that carries text (a note, a free-text answer, a launch with a text parameter) is accepted only
  where the program declared that the text cannot become code on the machine (a sandbox, or no model-written
  code: rule R18, §9), so that an altered text can mislead an audit and no more. The signature is still
  required for it. The other defences show an altered text afterwards: the machine prints every applied
  request in the terminal, every applied request is in the run's log (rule R11), and launches can require a
  keypress on the machine (R4).
- A person approving with their own key something they should not.
- A compromised browser or machine.
- A server that withholds, delays (within the lifetime) or reorders requests.
- A key trusted by mistake: trust is the owner's act, on the machine (§4).
- **A server that was already changed when the key was enrolled.** The page shows the new key's
  fingerprint and `cosmos keys trust` fetches the key from the same server, so both sides of the
  comparison can come from a server that swapped in a key it holds. The signature proves a trusted key
  signed; it holds as a defence for keys enrolled while the server was honest. A team that cannot assume
  that compares the fingerprint with the person over another channel, as it does for a steward (§2.2).
  R18 bounds what such a key could do: controls, never text to an unsandboxed auditor.
- **Text copied from a cosmos page.** A command, a fingerprint or a note shown by cosmos is text from
  cosmos. The trust command is short and fixed so that it can be typed (`cosmos keys trust`, no
  arguments to paste); the walkthrough says so, and its copy control copies those three words only.

`stop` needs no signature: it can only end a run early, and it must work from any device in a hurry.

## 2. What you see

The redesign owns how these look (it proposed the shape below); this spec fixes what they must contain.

Names in the redesign (on `main` since 2026-11-16), as its specs give them:

- the focused page: spec 14's review layout (`shellLayout === "review"`, chosen from the path in
  `Layout.tsx`; 14 §2.12), with the progress marks of spec 17's review header;
- "Keys" in account settings: an entry in `ACCOUNT_SECTIONS` (`web/src/lib/shell.ts`, 14 §3);
- palette and overflow actions: `registerPaletteActions` and `usePageOverflowActions`
  (`web/src/lib/palette.ts`, 14 §5.5);
- "Accepts requests from": a Details section registered for the page (`web/src/lib/sidePanel.ts`);
- "To the auditor": a `ComposerDestination` passed to `Composer` (15 §2.8);
- the drawn check: `.check-draw`, and overlays at `--dur-140` (`web/src/styles/motion.css`, 19 §2.2);
- `steered · n` in list rows: the empty `span.row-marks` after each status.

### 2.1 The setup walkthrough

A focused page in the redesign's review layout (no sidebar, one step at a time, a row of marks for
progress, fixed labels only): `/account/steering`. Reached from the account menu's settings, from the first
attempt to use "To the auditor" or a launch dialog without a usable key, and from the palette ("Set up
steering"). Each step shows its real state, read from cosmos; a step that is already true is marked done
and the page opens on the first one that is not.

| # | Step | What the page shows | Done when |
| --- | --- | --- | --- |
| 1 | Name this device | a text field, prefilled from the browser and OS ("MacBook · Safari") | a name is entered |
| 2 | Create the key | one button; the browser's own passkey sheet does the rest | cosmos holds the new public key |
| 3 | Its fingerprint | the fingerprint in mono (`K7QM-2XPA-9RTD-HW4C`), a copy control, and one fixed line: "This is the public half. Your machine will ask you to compare it." | shown |
| 4 | Trust it on your machine | one command, short enough to type: `cosmos keys trust` (its copy control copies those three words and nothing else) and, under it, what the terminal will print (the same fingerprint) | a machine reports the key as trusted (§4.3; informational) or the person presses "I did this" |
| 5 | Switch steering on for the project | the project's current setting; for an admin a switch, for others the admins' names; one fixed line: "Notes reach the auditor only when its code runs in a sandbox. Controls work without one." (spec 20, R18) | `steering.enabled` (and, for launching, `launches.enabled`) |
| 6 | Start a run that accepts requests | the command for their project with the two variables, copyable: `COSMOS_STREAM=1 COSMOS_STEER=1 …`; for launching: `cosmos runner` | a live run or a runner of theirs declares this key |

- Steps 5 and 6 can be skipped ("Later"); the page then ends on a still summary of what is set up.
- No prose written by cosmos, no celebration. Done marks are the drawn check the redesign uses elsewhere.
- At 390 px the steps stack; the command blocks scroll sideways inside themselves.
- A second device repeats steps 1 to 4. A passkey synced by the platform (iCloud Keychain, Google Password
  Manager) already works on the person's other devices and the page says which kind was created, from what
  the browser reports (`backup eligible`).

### 2.2 Adding a steward (the owner's side)

From Details on a live run ("Accepts requests from") or the palette ("Add a steward"): pick a project
member; the page lists that member's keys with fingerprints and one fixed line: "Ask them to read theirs to
you. It is on their Account page." Then the command `cosmos keys trust <login>` (its copy control copies
only that), which prints each of the member's keys and asks the owner to confirm the one the steward read
out, and the note that it takes effect for runs started after it. Nothing on this page changes who may
steer: only the command on the machine does (rule R2).

### 2.3 The signing moment

- In the "To the auditor" composer the send button reads "Sign and send". Pressing it (or ⌘/Ctrl+Enter)
  opens the browser's passkey sheet. No extra dialog.
- The sent note shows a drawn check, "signed", and the key's short fingerprint in mono (`K7QM`), then its
  delivery state (spec 22).
- Controls and launches sign the same way from their confirmation dialog, whose button reads "Sign and
  pause", "Sign and launch", and so on. The dialog shows exactly what is signed: kind, text or parameters,
  run or runner, expiry.
- Approving someone else's launch is the owner signing that launch.

### 2.4 When it cannot work, and what it says

Fixed labels, each with the one action that fixes it:

| Situation | Label | Action offered |
| --- | --- | --- |
| No key on this device | "No key on this device" | "Set up steering" (the walkthrough at step 1) |
| The browser has no passkey support, or the page is not on HTTPS | "This browser cannot sign" | none; Details explains |
| The person cancelled the sheet | nothing is sent; the text stays in the composer | |
| The key is not trusted by this run's machine | before sending: "<machine> does not trust this key yet" | the `cosmos keys trust` command |
| The machine refused the signature | `refused: signature did not match`, in the danger colour, with "Tell your admin: this should not happen" | none |
| The request expired before delivery | `expired` | "Send again" (signs again) |
| The run's program reported no sandbox (R18) | "To the auditor" and the free-text answer field are absent; Details: `controls only · notes need the auditor's sandbox` | none |
| A text request reached a machine with no sandbox anyway | `refused: no sandbox`, in the danger colour, with "Tell your admin: this should not happen" | none |

### 2.5 Where keys are listed

- Account settings, "Keys": each key's name, fingerprint, kind (synced or this device only), created, last
  used, and Remove. Removing a key does not untrust it on machines; the page says so and shows `cosmos keys
  untrust`.
- Details on a live run or a runner: "Accepts requests from" with each person and the fingerprints the
  machine declared. This list comes from the machine, not from project roles.

## 3. Keys in cosmos

### 3.1 Database (`0035_passkeys`)

`user_passkeys(id, user_id → users ON DELETE CASCADE, credential_id bytea unique, public_key bytea (SPKI
DER), alg integer, name text, fingerprint text, backup_eligible bool, created_at, last_used_at null,
revoked_at null, declared_at null, declared_machine text null)`, index `(user_id)`.

Two things this spec first left open, as 26-A built them:

- `declared_at` and `declared_machine`: what `POST /api/passkeys/trusted` records, the last time a machine (a
  live run in a project the key's owner belongs to) said it trusts the key, and that machine's name (at most
  100 characters, scanned). Informational only: it ticks step 4 and fills "Accepts requests from", and no
  server check ever reads it as trust.
- `passkey_challenges(id, user_id → users ON DELETE CASCADE, challenge_hash, expires_at)`: the single-use
  enrolment challenges (their SHA-256), 5 minutes each, deleted when a registration names one and swept
  hourly by the worker.

### 3.2 API

| Method + path | Who | Body | Response |
| --- | --- | --- | --- |
| POST `/api/passkeys/options` | a session | `{}` | WebAuthn creation options: a random challenge kept 5 minutes, `rp.id` = the public host, `user.id` = an opaque per-user handle, `pubKeyCredParams` = ES256 only, `residentKey: preferred`, `userVerification: required`, `attestation: none`, `excludeCredentials` = the person's keys |
| POST `/api/passkeys` | a session | `{name, response}` (the browser's attestation response) | 201 `Passkey`; 422 when the challenge, origin, RP id hash, the user-verified flag or the algorithm does not check out |
| GET `/api/passkeys` | a session | | the caller's keys |
| DELETE `/api/passkeys/{id}` | a session, the key's owner | | 204 |
| GET `/api/users/{login}/passkeys?project=` | a member of that project (session, API token, run key, runner token) | | `[{fingerprint, public_key, alg, name, created_at}]` of that member's unrevoked keys: public halves only |
| POST `/api/passkeys/trusted` | a run key or runner token | `{fingerprints: [...], machine}` | 204; records that this machine declared these keys (informational: it ticks step 4 and fills "Accepts requests from") |

- These endpoints are behind the site switch `COSMOS_PASSKEYS` (default off).
- `Passkey`: `{id, name, fingerprint, backup_eligible, created_at, last_used_at}`.
- As built: every route above is behind the site switch `COSMOS_PASSKEYS` (default `false`, 404 while off)
  until 26-C and 26-D are built.
- Passkeys are never accepted for signing in, and enrolling one needs no re-authentication: a key enrolled
  through a stolen session is trusted by no machine until someone runs `cosmos keys trust` on it.
- At most 10 keys per person.

### 3.3 Fingerprint

The first 80 bits of SHA-256 over the key's SPKI DER bytes, in Crockford base32, as four groups of four:
`K7QM-2XPA-9RTD-HW4C`. The short form is the first group. The web app and the CLI compute it themselves
from the public key; neither shows one it was handed.

## 4. Trust on the machine

### 4.1 The trust file

`~/.config/cosmos/trusted_keys.json` (mode 0600; `COSMOS_TRUST_FILE` overrides):
`{"schema": "cosmos.trust/1", "servers": {"<origin>": {"<login>": [{"fingerprint", "public_key", "alg",
"name", "trusted_at"}]}}}`. Trust is per server origin, so a key trusted for one cosmos server means
nothing for another.

### 4.2 CLI (client-side; needs the `inspect` or `runner` extra for verification)

- `cosmos keys trust [LOGIN] [FINGERPRINT]`: without arguments, the caller's own keys. It fetches the
  member's public keys, computes each fingerprint locally, and prints them. With a `FINGERPRINT` argument
  it trusts that key if one matches exactly and refuses otherwise. Without one it asks, per key, "Trust
  K7QM-2XPA-9RTD-HW4C (MacBook · Safari) for daniel? [y/N]". It never trusts without a fingerprint the
  person typed or confirmed.
- `cosmos keys list`, `cosmos keys untrust LOGIN [FINGERPRINT]`.
- `cosmos doctor` reports the trust file's keys per server.

### 4.2.1 As 26-B built it

What this spec left open, decided when the client was built (`cosmos.trust`, `docs/SPEC.md` "Trust on the
machine", the user page `docs/steering-keys.md`):

- **Where the file is**: `COSMOS_TRUST_FILE`, else `trusted_keys.json` in the CLI's own config directory, the
  one `config.json` is in (the directory `COSMOS_CONFIG` names, else `$XDG_CONFIG_HOME/cosmos`, else
  `~/.config/cosmos`). With none of those set it is the path of §4.1.
- **What fails closed**: a symbolic link, a file that is not regular, another owner, any group or other
  permission bit, a parse error, another schema, an unknown or mistyped field, a login not in lower case, an
  origin not in canonical form, more than 10 keys a login, a key that is not exactly a P-256 SPKI, or a stored
  fingerprint that differs from the key's: the whole file is unused (not only the entry), nothing is trusted,
  and one line says why. A tampered entry means the file was edited by something other than cosmos, so no
  part of it is believed. `cosmos keys` never writes over such a file.
- **Which project** `cosmos keys trust` asks: the upload's rule (`--project`, `COSMOS_PROJECT`, the config's),
  else the token's, else the only project the caller is in.
- **Logins** are compared in lower case, as GitHub does. The server can hold two accounts whose logins
  differ only in case (a login renamed away and taken by another account), which would be one person here;
  so `cosmos keys trust` asks the server for the login as typed, and adds no key for a login while a key
  trusted here for it is not among the keys the server lists for that account (one removed there, or the
  other account's): that key is untrusted first.
- **Question 2 of §11** is taken as proposed: `cosmos keys trust --note TEXT` keeps an optional free-text note
  with the key, shown by `cosmos keys list`.
- **The Verifier** (`trust.Verifier`) is what 22-B and 23-B check requests with. It reads the file once; every
  key trusted for this origin verifies, but only the owner and the kept stewards are allowed, so a person with
  a trusted key whom the run does not name gets `not allowed` rather than `key not trusted`. It remembers at
  most 10,000 accepted ids (each until it expires); a valid request beyond that is refused with one more
  reason, `too many requests`, rather than accepted without being remembered. When it is off (refused file,
  no `cryptography`, no owner key) every request gets `key not trusted`.

### 4.3 What a run or a runner declares

The plugin, when it declares steering (spec 22 §2 step 3: once, after the program has written its
`program.json`; a run whose program never writes one declares nothing), and the runner, when it starts
(spec 23), read the trust file and declare `steer.keys: {login: [fingerprints]}` for the owner and the
stewards named for this run. A steward without
a trusted key is left out with one warning line. An owner without a trusted key gets steering switched off
for the run with one line that names the command. The declaration is fixed for the life of the run or the
runner process.

The keys travel in the same declaration as the kinds. For a run that is `PUT /api/live-runs/{slug}/steer`
(spec 22 §4.2), which the plugin sends once, when the program has written its `program.json`: it carries
`text: true` only when the program reported a sandbox (R18), and the browser offers to sign a text-bearing
request only against a declaration that says so. For a runner it is `PUT /api/runners/me`, where a text
recipe is listed only when its sandbox check passed (spec 23 §2).

## 5. What is signed

### 5.1 The envelope

The browser builds, for each request, the canonical bytes: UTF-8 JSON with sorted keys and no
insignificant whitespace of

```
{"v": 1, "origin": "<https origin of this cosmos>", "target": {"run": "<slug>"} or {"runner": <id>},
 "nonce": "<the target's nonce>", "id": "<uuid made by the browser>", "kind": "<kind>",
 "payload": {...}, "author": "<login>", "created_at": "<RFC 3339, seconds, Z>",
 "expires_at": "<RFC 3339, seconds, Z>"}
```

- `nonce`: 16 random bytes (base64url) the machine chose when the run or the runner started, sent in its
  declaration and shown to the browser. It ties a signature to one run or one runner process.
- `id` is the request's identity from now on (spec 22's and 23's rows key on it); the server's `seq` only
  orders delivery and is not signed.
- For a launch, `payload` is `{recipe, params, parent, commit}`: the owner signs exactly what will run.

The browser calls `navigator.credentials.get` with `challenge` = SHA-256 of the canonical bytes,
`rpId` = the host, `allowCredentials` = the person's keys that the target declared, `userVerification:
required`. The request then carries `signature: {credential_id, authenticator_data, client_data_json,
signature}` (base64url) next to the envelope's fields.

### 5.2 Verification on the machine (the one that counts)

The plugin or runner, for each request it receives:

1. rebuilds the canonical bytes from the fields it received and its own `origin`, target and `nonce`;
2. takes the keys it trusts for `author` on this server (at most 10; the trust file holds public keys, so
   the request's `credential_id` is not used to choose one);
3. checks the ES256 signature over `authenticator_data || SHA-256(client_data_json)` against each of them
   until one verifies;
4. checks in `client_data_json`: `type` is `webauthn.get`, `origin` equals its configured cosmos origin,
   `challenge` equals base64url(SHA-256(canonical bytes));
5. checks in `authenticator_data`: the RP id hash equals SHA-256(host), and the user-present and
   user-verified flags are set;
6. checks `author` is the owner or a declared steward (for a launch: the runner's owner) and may send
   this kind (`budget` is the owner's alone; spec 22 §3), `expires_at` is in the future and at most the
   allowed lifetime after `created_at`, and `id` has not been seen in this run or runner process (ids are
   kept until they expire);
7. checks the payload against the closed schema of its kind (spec 22 §3, spec 23 §2: no unknown key, the
   stated types, no control character other than a newline or a tab);
8. only then applies the declaration's other limits (kinds, caps) as specs 22 and 23 say, and R18: a
   text-bearing request is refused with `no sandbox` unless the program's own `program.json` (for a
   runner: the recipe's sandbox check, run in the checkout the launch will run in) says the text cannot
   become code on the machine. This check reads only what is on the machine, never the declaration
   cosmos stored.

A failure of steps 1 to 7, or of R18 in step 8, refuses the request with one of eight fixed reasons
(`signature did not match`, `key not trusted`, `not allowed`, `expired`, `replayed`, `malformed`, `too
many requests`, `no sandbox`); the other limits of step 8 refuse with the reasons specs 22 and 23 give
(spec 22 §5's ack reasons; a cap, a commit or a dirty tree for a runner). Every refusal prints one line
in the terminal, and nothing ever falls back to accepting a request unsigned.
The signature counter is ignored (synced passkeys do not keep one).

### 5.3 Verification on the server (a courtesy)

`POST /api/runs/{slug}/requests`, `POST /api/launches` and `POST /api/launches/{id}/approve` run the same
checks against `user_passkeys` and the stored declaration, and refuse early with the same reasons, so a
person learns at once that a key is unknown or not declared, and answer 409 for a text-bearing request
to a run that did not declare `text: true`. A request the server accepts can still be refused by the
machine; the machine's answer is the one shown.

### 5.4 Unsigned kinds

`stop`, withdrawing one's own queued request, and cancelling a launch (asked by its requester, the
runner's owner or a project admin): each can only end work early. Everything else in specs 22 and 23 that
travels to a machine is signed, including `answer`.

## 6. Dependencies

- Client: ES256 verification needs `cryptography`. It goes into the `inspect` extra and a new `runner`
  extra of `cosmos-evals`, never into the plain CLI install; `cosmos keys trust` and `list` work without it
  (fingerprints need only `hashlib`), verification does not. `tests/test_distribution.py` checks both.
- Server: `cryptography` is already in the `server` extra. Attestation parsing (CBOR, COSE) is small and
  written here, with `attestation: none` and ES256 only; no new dependency unless a review finds the
  hand-written parser wanting, in which case `webauthn` (py_webauthn) goes into the `server` extra.
- Web: the WebAuthn browser API, no package. `web/src/lib/passkeys.ts` holds the canonical-JSON encoder,
  the fingerprint and the calls; its tests pin the canonical bytes against vectors shared with the Python
  tests (`tests/fixtures/signing/vectors.json`), so the three implementations cannot drift.

## 7. Security notes for the builder

- **Canonicalisation is the contract.** Browser, server and machine must produce identical bytes. Numbers in
  payloads are integers or strings (a budget is sent as a decimal string); floats are refused. Strings are
  NFC-normalised before signing and sent as signed; a received string or key that is not already NFC is
  refused as `malformed`, never normalised, so what is acted on is byte for byte what was signed. The shared
  vectors include non-ASCII text.
- **Control characters.** A string in a payload may hold a newline or a tab and no other control
  character (C0, C1, the bidirectional overrides); anything else is `malformed`. Whatever the machine
  prints from a request is printed with the rest escaped, so a signed text cannot repaint the terminal.
- **Origin and RP id come from the machine's own configuration** (`COSMOS_URL`), never from the request.
- **The trust file is the root.** Nothing the server returns is trusted without a fingerprint a person
  confirmed. `cosmos keys trust` never has a `--yes`.
- **Passkey responses are untrusted input** on the server: sizes capped (credential id ≤ 1,023 bytes,
  each field ≤ 8 KB), strict CBOR, unknown extensions ignored.
- **No key material is logged**; fingerprints may be.
- Public keys are visible to project members only. They are not secret, but they are not listed publicly.
- Mock mode fakes the browser sheet and signs with a fixed test key; share links never show the composer.

## 8. Tests

- `tests/test_passkeys.py`: enrolment (good, wrong origin, wrong challenge, replayed challenge, wrong
  algorithm, user not verified, too many keys), listing and removal, the members-only public list.
- `tests/test_signing.py`: the shared vectors; every refusal of §5.2 one by one (a changed byte in each
  field, another run's nonce, an expired envelope, a repeated id, an untrusted key, a declared steward
  without a key, a float in a payload); `stop` works unsigned and nothing else does.
- `tests/test_keys_cli.py`: trust with and without a fingerprint, refusal on mismatch, per-origin
  separation, file mode, `untrust`.
- Web: `passkeys.test.ts` (vectors, fingerprint), a browser check of the walkthrough's steps and of
  "Sign and send" in both themes at 1280 and 390 using Chromium's virtual authenticator.
- Rule tests of spec 20 gain R17 and R18: a correctly signed note, with every check of steps 1 to 7
  passing, is still refused at step 8 on a machine whose program reported no sandbox.

## 9. Sandboxing the auditor's code (ma-auto-evals; the precondition for text from cosmos)

Signing narrows who can reach the auditor; it does not change what the auditor can do, and it does not
prove that the person saw the text they signed (§1). L2's `run_python` runs model-written code with
`python -I` as the researcher's user, with API keys blanked from its environment and nothing else held
back (`experiments/l2/workspace.py`): it can read the home directory (a `.env` file, SSH keys), reach the
network and write anywhere the user can. That is a risk today, with no cosmos involved, because the
auditor reads transcripts written by the models it audits. With cosmos in the path it would make a note
that a changed page altered the same as running code on the owner's machine.

So the sandbox is a precondition, not a recommendation (rule R18 of spec 20; asked for by John in review,
2026-11-15): every place the audit runs model-written code (`run_python`, the check of a written
scenario, its import into the audit's process and the per-epoch subprocess that runs it) runs in the
sandbox rule R18 defines (Inspect's sandbox environments, or `bwrap` / `sandbox-exec` where there is no
Docker), the tool is refused when the sandbox cannot start, and the audit's report says which was used
(spec 22 §6). That is package 22-S, in ma-auto-evals, with John and Sarah.

Until an audit runs so, signing covers the controls only: `pause`, `resume`, a choice-only `answer` and
`budget` are signed and accepted, `stop` stays unsigned, and no text-bearing request is offered, sent or
accepted. The project's steering setting and step 5 of the walkthrough carry the fixed line of spec 20.
Nothing in this spec's packages waits for the sandbox: keys, the trust file, the envelope and its
verification are the same for a control and for a note.

## 10. Work packages

| # | Package | Depends on | Size |
| --- | --- | --- | --- |
| 26-A | Server: migration, enrolment and listing, envelope verification helper, vectors | none | M |
| 26-B | Client: trust file, `cosmos keys`, verification in the `inspect` and `runner` extras | 26-A's vectors | M |
| 26-C | Web: `lib/passkeys.ts`, Keys in account settings, the walkthrough, signing in composer and dialogs | 26-A, redesign 14, 15, 17 | M |
| 26-D | Wiring into requests (22-A, 22-B) and launches (23-A, 23-B) | those packages | S |

## 11. Open questions

1. A short-lived signing session (one touch, then notes for ten minutes without one)? Proposed: no. Notes
   are rare, and it would let altered page code sign silently for those minutes.
2. Should `cosmos keys trust` for a steward also record who the owner checked the fingerprint with and
   how? Proposed: a free-text note field in the trust file, optional. Built so by 26-B (`--note`, §4.2.1).
3. Hardware-bound keys only for runner owners (`backup_eligible` false)? Proposed: no; show the kind and
   let the owner decide what to trust.
