// Passkeys in mock mode (docs/specs/26-signed-requests.md §3.2): the six endpoints, shaped like the server's.
// The keys are the test keys of tests/fixtures/signing/vectors.json, so their fingerprints are the ones the
// vectors give. Enrolment takes any response: mock mode has no authenticator to check.
import { ApiError, type MemberPasskey, type Passkey, type PasskeyCreationOptions } from "../api";
import * as fx from "./fixtures";

const MAX_KEYS = 10;
const ago = (hours: number) => new Date(Date.now() - hours * 3600_000).toISOString();

function fail(status: number, message: string): never {
  throw new ApiError(status, message);
}

interface MockKey extends Passkey {
  login: string;
  public_key: string;
  revoked: boolean;
}

/** Public keys of the vectors' test keys (SPKI DER, base64url), with their fingerprints. */
const TEST_KEYS = [
  {
    fingerprint: "XR68-YZ32-P5S7-87VV",
    public_key:
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEw9cDwmnq-Z9Mt19f6HTNFjt_r1T3-tj4iuOkp-4KEeDo98SYAja-D0ANgz3fN8qQtTSdNcpiIJaUx-skSCM4Vw",
  },
  {
    fingerprint: "A82G-TMAB-X08V-MS64",
    public_key:
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEk2e7IdYIprF2GQsO2jYoilTZs-NTe1-0t4zbhEqm0i_029D0vxi2ROUUB01EV7NunxS9pzka49BFtVHm3c-TdQ",
  },
  {
    fingerprint: "NGKT-4KA5-GB44-5C6R",
    public_key:
      "MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEc8LHpRJzQnbqZeGGxYj6Lfkv6Pt4GQRzMFO9j5TMhljMLynKUXv14fsoMWE7QC-t8TQQncU5DnSggKYocKTUoA",
  },
];

let nextId = 1;
const keys: MockKey[] = [
  { id: nextId++, login: fx.ME.login, name: "MacBook · Safari", ...TEST_KEYS[0]!, backup_eligible: true, created_at: ago(240), last_used_at: ago(3), revoked: false },
  { id: nextId++, login: "wlanderson0", name: "Pixel · Chrome", ...TEST_KEYS[2]!, backup_eligible: true, created_at: ago(120), last_used_at: null, revoked: false },
];

const shown = ({ id, name, fingerprint, backup_eligible, created_at, last_used_at }: MockKey): Passkey => ({ id, name, fingerprint, backup_eligible, created_at, last_used_at });
const mine = () => keys.filter((k) => k.login === fx.ME.login && !k.revoked);

function isMember(login: string, project: string): boolean {
  const user = fx.adminUsers.find((u) => u.login.toLowerCase() === login.toLowerCase());
  return !!user && !user.disabled && (user.role === "site_admin" || (user.projects ?? []).some((p) => p.slug === project));
}

export function options(): PasskeyCreationOptions {
  if (mine().length >= MAX_KEYS) fail(422, `at most ${MAX_KEYS} keys a person: remove one first`);
  return {
    challenge: "bW9jay1jaGFsbGVuZ2UtMzItYnl0ZXMtbG9uZy4uLi4",
    rp: { id: "localhost", name: "cosmos" },
    user: { id: "bW9jay11c2VyLWhhbmRsZS0zMi1ieXRlcy1sb25nLi4", name: fx.ME.login, displayName: fx.ME.name ?? fx.ME.login },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }],
    timeout: 300_000,
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
    attestation: "none",
    excludeCredentials: [],
  };
}

export function create(body: { name?: string; response?: unknown }): Passkey {
  const name = (body.name ?? "").trim();
  if (!name || name.length > 100) fail(422, "name: 1 to 100 characters");
  if (!body.response || typeof body.response !== "object") fail(422, "passkey refused: response: not a registration response");
  if (mine().length >= MAX_KEYS) fail(422, `at most ${MAX_KEYS} keys a person: remove one first`);
  const key = TEST_KEYS[1]!;
  const row: MockKey = { id: nextId++, login: fx.ME.login, name, ...key, backup_eligible: false, created_at: new Date().toISOString(), last_used_at: null, revoked: false };
  keys.push(row);
  return shown(row);
}

export function list(): { items: Passkey[] } {
  return { items: mine().map(shown) };
}

export function remove(id: string): void {
  const row = mine().find((k) => k.id === Number(id)) ?? fail(404, "passkey not found");
  row.revoked = true;
}

export function members(login: string, query: URLSearchParams): { items: MemberPasskey[] } {
  const project = query.get("project") ?? fail(422, "project: required");
  if (!isMember(fx.ME.login, project)) fail(404, "project not found");
  if (!isMember(login, project)) fail(404, "not a member of this project");
  return {
    items: keys
      .filter((k) => k.login.toLowerCase() === login.toLowerCase() && !k.revoked)
      .map(({ fingerprint, public_key, name, created_at }) => ({ fingerprint, public_key, alg: -7, name, created_at })),
  };
}

export function trusted(): never {
  fail(401, "a live run's endpoints need its run key (missing, unknown or expired)");
}
