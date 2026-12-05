// What: the webhook secret at rest (WEBHOOK-SPEC 2, as corrected 12/4 14:29: the sealing key lives in infra/.env, not in
// the database). seal(key, agentId, secret) -> "v1." + base64url(12-byte nonce, ciphertext, 16-byte tag) under
// AES-256-GCM with `agent:<id>` as associated data; unseal() reverses it and throws on anything that doesn't open.
// sealKeyFromEnv reads WEBHOOK_SEAL_KEY (64 hex characters: `openssl rand -hex 32`).
// Why: the server must hold the secret itself (a hash can't sign), so it is kept sealed: a copy of the database alone
// (a dump, a leaked backup) gives no secret, and a sealed value copied onto another agent's row doesn't open there.
// Fail closed: without a key the server keeps no secret and sends nothing (webhooks/service.ts answers 503 on set,
// rotate and TEST; the sender doesn't start). A key that can't be read stops the server at start (server.ts).
// How to tell it works: webhooks/seal.test.ts.
// What makes it stale: rotating the sealing key (every stored secret then fails to open: the attempt fails `secret`
// and the owner's ROTATE SECRET seals a new one; a re-seal tool would need both keys), or a second sealing scheme
// (the "v1." prefix leaves room for it).
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

export const SEAL_KEY_ENV = "WEBHOOK_SEAL_KEY";
export const SEAL_KEY_SHAPE = `${SEAL_KEY_ENV} must be 64 hex characters (make one with: openssl rand -hex 32)`;
const PREFIX = "v1.";
const NONCE = 12;
const TAG = 16;

/** The 32-byte key from the environment's value: undefined when unset or empty (webhooks off); throws when malformed. */
export function sealKeyFromEnv(value: string | undefined): Buffer | undefined {
  if (value === undefined || value.trim() === "") return undefined;
  const v = value.trim();
  if (!/^[0-9a-fA-F]{64}$/.test(v)) throw new Error(SEAL_KEY_SHAPE);
  return Buffer.from(v, "hex");
}

const aad = (agentId: string) => Buffer.from(`agent:${agentId.toLowerCase()}`, "utf8");

export function seal(key: Buffer, agentId: string, secret: string): string {
  if (key.length !== 32) throw new Error("seal: the key must be 32 bytes");
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", key, nonce);
  c.setAAD(aad(agentId));
  const body = Buffer.concat([c.update(secret, "utf8"), c.final()]);
  return PREFIX + Buffer.concat([nonce, body, c.getAuthTag()]).toString("base64url");
}

/** The secret, or a throw: wrong key, another agent's value, a changed byte, or not a "v1." value at all. */
export function unseal(key: Buffer, agentId: string, sealed: string): string {
  if (key.length !== 32) throw new Error("unseal: the key must be 32 bytes");
  if (!sealed.startsWith(PREFIX)) throw new Error("unseal: not a sealed value");
  const raw = Buffer.from(sealed.slice(PREFIX.length), "base64url");
  if (raw.length < NONCE + TAG + 1) throw new Error("unseal: too short");
  const d = createDecipheriv("aes-256-gcm", key, raw.subarray(0, NONCE));
  d.setAAD(aad(agentId));
  d.setAuthTag(raw.subarray(raw.length - TAG));
  return Buffer.concat([d.update(raw.subarray(NONCE, raw.length - TAG)), d.final()]).toString("utf8");
}
