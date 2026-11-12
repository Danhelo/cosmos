import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { MemberPasskey, Passkey, PasskeyCreationOptions } from "../api";
import { mockRequest } from "./server";

const VECTORS = JSON.parse(
  readFileSync(join(__dirname, "..", "..", "..", "tests", "fixtures", "signing", "vectors.json"), "utf-8"),
) as { keys: Record<string, { fingerprint: string; public_key: string }> };

describe("mock passkeys", () => {
  it("answers the endpoints of spec 26 §3.2 with the vectors' test keys", async () => {
    const options = await mockRequest<PasskeyCreationOptions>("POST", "/api/passkeys/options", {});
    expect(options.pubKeyCredParams).toEqual([{ type: "public-key", alg: -7 }]);
    expect(options.attestation).toBe("none");
    const made = await mockRequest<Passkey>("POST", "/api/passkeys", { name: "YubiKey", response: { type: "public-key" } });
    const listed = await mockRequest<{ items: Passkey[] }>("GET", "/api/passkeys");
    expect(listed.items.map((k) => k.id)).toContain(made.id);
    const known = new Map(Object.values(VECTORS.keys).map((k) => [k.public_key, k.fingerprint]));
    const members = await mockRequest<{ items: MemberPasskey[] }>("GET", "/api/users/danhelo/passkeys?project=ma-auto-evals");
    expect(members.items.length).toBeGreaterThan(0);
    for (const key of members.items) expect(known.get(key.public_key)).toBe(key.fingerprint);
    await mockRequest("DELETE", `/api/passkeys/${made.id}`);
    expect((await mockRequest<{ items: Passkey[] }>("GET", "/api/passkeys")).items.map((k) => k.id)).not.toContain(made.id);
    await expect(mockRequest("GET", "/api/users/mira-k/passkeys?project=ma-auto-evals")).rejects.toMatchObject({ status: 404 });
    await expect(mockRequest("POST", "/api/passkeys/trusted", { fingerprints: [], machine: "m" })).rejects.toMatchObject({ status: 401 });
  });
});
