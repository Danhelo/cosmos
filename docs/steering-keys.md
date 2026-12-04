# Steering keys: which passkeys your machine trusts

When you steer a live run (a note to the auditor, a pause, a budget raise) or launch a run on someone's
runner, your browser signs the request with a passkey: Touch ID, Windows Hello, your phone or a security key.
The program on the researcher's machine checks that signature itself before it does anything. It accepts only
keys that the machine's owner said, on that machine, they trust. This page is about that list and the three
commands that change it. The details are in [spec 26](specs/26-signed-requests.md). The server serves
passkeys only with `COSMOS_PASSKEYS=true` (off by default, until the web app can enrol a key); while they are
off, `cosmos keys trust` stops with the server's 404.

Steering a run and launching one from cosmos are not built yet ([spec 22](specs/22-steering.md) and
[spec 23](specs/23-runner-launches.md)): today the trusted keys are kept ready for them, and nothing checks them.

## Why you compare a fingerprint

The cosmos server keeps everyone's public keys, and `cosmos keys trust` fetches them from it. But the whole
point of signing is that the machine does not have to believe the server: someone who broke into the server,
or the database, could hand your machine their own key under your name. So the command does not take the
server's word for which key is yours. It computes each key's fingerprint itself, from the key's bytes, and
asks you to compare it with the one your browser shows:

```
K7QM-2XPA-9RTD-HW4C
```

You see your own key's fingerprint on your Account page, under Keys, right after you create it. For a
colleague's key (a steward), ask them to read theirs to you from their Account page, on a call or in person,
not through a message the server carries. If the fingerprints match, the key is the one that person made. If
they do not, do not trust it, and tell your admin.

Only the whole fingerprint counts. The short form (`K7QM`) that cosmos shows next to signed notes is for
recognising a key, not for trusting one, so the command refuses it, and any other part of a fingerprint.

## The commands

```bash
cosmos keys trust                      # your own keys: shows each fingerprint and asks, one by one
cosmos keys trust sarah K7QM-2XPA-9RTD-HW4C   # a steward's key, by the fingerprint they read to you
cosmos keys list                       # every key this machine trusts, per server and person
cosmos keys untrust sarah              # stop trusting all of sarah's keys (or name one fingerprint)
```

- `cosmos keys trust` uses the server, token and project of `cosmos login` (or `--url`, `--token`,
  `--project`). Without a fingerprint it asks `Trust K7QM-2XPA-9RTD-HW4C (MacBook · Safari) for daniel? [y/N]`
  for each key, and it only asks on a terminal. There is no option that answers yes for you, on purpose.
- `--note "read to me on a call, 12 Nov"` keeps a note of how you checked the key next to it.
- Upper or lower case, dashes or spaces, and the look-alike letters I, L (read as 1) and O (read as 0) do not
  matter when you type a fingerprint: `cosmos keys trust sarah k7qm 2xpa 9rtd hw4c` works without quotes.
- `cosmos doctor` shows where the trust file is, whether it is in use, and the fingerprints it trusts.

## When a change takes effect

A live run or a runner reads the trust file once, when it starts. So:

- a key you trust now is accepted by runs and runners you start from now on, not by ones already running;
- a key you untrust is still accepted by runs and runners that were already running, until they end. To cut
  a key off at once, stop the run (or the runner) and start it again.

Removing a key on your Account page does not untrust it on any machine; `cosmos keys untrust` does.
`cosmos keys trust` reminds you: it adds no new key for a person while this machine still trusts a key of
theirs that the server no longer lists, and names the key to untrust first.

## The trust file

It lives at `~/.config/cosmos/trusted_keys.json`, next to the `config.json` that `cosmos login` writes
(`COSMOS_TRUST_FILE` names another path). Trust is per server: a key trusted for one cosmos server means
nothing for another.

The file is the root of everything signing promises, so it is read strictly. If it is a symbolic link,
belongs to another user, can be read or written by anyone but you (`chmod 600` fixes that, after you check
its keys), cannot be read, or has been edited into anything cosmos did not write, then no key is trusted at
all, and every command and every run says why in one line. Nothing falls back to trusting. Fix the file, or
remove it and trust your keys again.

## What a run says when it starts

- No key of yours is trusted for this server: steering (or launching) is off for that run, and the line names
  `cosmos keys trust`.
- A steward you named has no trusted key: they are left out, with one warning line; the run goes on with the
  others.
- `cryptography` is missing: checking signatures needs it. Install `cosmos-evals[inspect]` for live runs, or
  `cosmos-evals[runner]` for `cosmos runner`. `cosmos keys` itself works without it.
