// What: WEBHOOK-SPEC section 8's seal.test.ts: a round trip; another agent's id as associated data fails; the stored value
// never contains the secret's base64; and the sealing key from the environment (the 12/4 correction: infra/.env).
import { describe, expect, it } from "vitest";
import { randomBytes } from "node:crypto";
import { seal, sealKeyFromEnv, SEAL_KEY_SHAPE, unseal } from "./seal.js";
import { newSecret } from "./sign.js";

const A = "5b0e9f62-3c1d-4a8e-9b7f-2d6c0a1e4f83";
const B = "6c1fa073-4d2e-4b9f-8c80-3e7d1b2f5a94";

describe("the sealed secret (WEBHOOK-SPEC 2)", () => {
  it("round trip; another agent's id, another key or one changed character doesn't open", () => {
    const key = randomBytes(32);
    const secret = newSecret();
    const sealed = seal(key, A, secret);
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(unseal(key, A, sealed)).toBe(secret);
    expect(unseal(key, A.toUpperCase(), sealed)).toBe(secret); // the id's case never matters
    expect(() => unseal(key, B, sealed)).toThrow();
    expect(() => unseal(randomBytes(32), A, sealed)).toThrow();
    const flipped = sealed.slice(0, -2) + (sealed.at(-2) === "A" ? "B" : "A") + sealed.at(-1);
    expect(() => unseal(key, A, flipped)).toThrow();
    expect(() => unseal(key, A, secret)).toThrow(); // not a sealed value at all
    expect(seal(key, A, secret)).not.toBe(sealed); // a new nonce every time
  });

  it("the stored value never contains the secret, its base64 part or its raw bytes", () => {
    const key = randomBytes(32);
    for (let i = 0; i < 20; i++) {
      const secret = newSecret();
      const sealed = seal(key, A, secret);
      expect(sealed).not.toContain(secret.slice(6));
      expect(sealed).not.toContain(secret.slice(6, 20));
      expect(Buffer.from(sealed.slice(3), "base64url").includes(Buffer.from(secret.slice(6), "base64"))).toBe(false);
    }
  });

  it("WEBHOOK_SEAL_KEY: unset or empty is off; 64 hex is the key; anything else stops the server", () => {
    expect(sealKeyFromEnv(undefined)).toBeUndefined();
    expect(sealKeyFromEnv("  ")).toBeUndefined();
    const hex = randomBytes(32).toString("hex");
    expect(sealKeyFromEnv(hex)).toEqual(Buffer.from(hex, "hex"));
    expect(sealKeyFromEnv(` ${hex.toUpperCase()}\n`)).toEqual(Buffer.from(hex, "hex"));
    for (const bad of [hex.slice(1), `${hex}0`, randomBytes(32).toString("base64"), "changeme", `${hex.slice(0, 63)}g`]) {
      expect(() => sealKeyFromEnv(bad), bad).toThrow(SEAL_KEY_SHAPE);
    }
  });
});
