// What: agent API keys (PHASE2-SPEC A1a "Key"): make one, hash it, find the agent a presented key belongs to.
// Why: a key is the agent's whole identity outside the browser, so the database never holds it. A key is
// "cmn_" + 12 hex + "_" + 43 base64url chars (6 + 32 random bytes); "cmn_<12 hex>" is the unique lookup prefix and
// key_hash is SHA-256 of the whole key. 256 random bits need no slow hash (argon2 guards guessable passwords; nobody
// guesses 2^256), and the hash comparison is timingSafeEqual.
// How to tell it works: agents/agents.test.ts ("DB holds only the hash", "rotate: old key dead") and A1b's auth tests.
// What makes it stale: a second key per agent, grace rotation or expiry (all Phase 3), or a change to the key shape
// (then AGENT_KEY_PATTERN in packages/shared changes with it).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq, inArray } from "drizzle-orm";
import { AGENT_KEY_PATTERN } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents } from "../db/schema.js";

export type AgentRow = typeof agents.$inferSelect;

/** "cmn_" + 12 hex: the part of a key stored in clear (unique index), to find the row without scanning hashes. */
export const KEY_PREFIX_LENGTH = 16;

export const hashKey = (key: string) => createHash("sha256").update(key, "utf8").digest("hex");

export function newKey(): { key: string; prefix: string; hash: string } {
  const prefix = `cmn_${randomBytes(6).toString("hex")}`;
  const key = `${prefix}_${randomBytes(32).toString("base64url")}`; // 32 bytes -> exactly 43 base64url chars
  return { key, prefix, hash: hashKey(key) };
}

export const looksLikeKey = (s: string) => AGENT_KEY_PATTERN.test(s);

/**
 * The agent row this key belongs to, or null (malformed, unknown prefix, wrong secret, revoked or deleted: the key
 * columns are nulled then). Status is the caller's to check: A1b answers 403 for a suspended agent, 401 otherwise.
 */
export async function findAgentByKey(db: Db, key: string): Promise<AgentRow | null> {
  if (!looksLikeKey(key)) return null;
  const [row] = await db.select().from(agents).where(eq(agents.keyPrefix, key.slice(0, KEY_PREFIX_LENGTH))).limit(1);
  return row && keyMatches(row, key) ? row : null;
}

/**
 * findAgentByKey, plus whose prefix it was when the secret was wrong (A5b's agent.auth.failed counts "a wrong secret on
 * a real prefix"). A revoked or deleted agent's prefix is nulled, so it is no one's.
 */
export async function lookupKey(db: Db, key: string): Promise<{ row: AgentRow | null; prefixOf: string | null }> {
  if (!looksLikeKey(key)) return { row: null, prefixOf: null };
  const [row] = await db.select().from(agents).where(eq(agents.keyPrefix, key.slice(0, KEY_PREFIX_LENGTH))).limit(1);
  if (!row) return { row: null, prefixOf: null };
  return keyMatches(row, key) ? { row, prefixOf: null } : { row: null, prefixOf: row.id };
}

function keyMatches(row: AgentRow, key: string): boolean {
  if (!row.keyHash) return false;
  const want = Buffer.from(row.keyHash, "hex");
  const got = Buffer.from(hashKey(key), "hex");
  return want.length === got.length && timingSafeEqual(want, got);
}

/**
 * Every live key among `keys`, with its agent, in ONE query however many there are (repair: the key-in-URL check ran
 * one unauthenticated read per key-shaped token in the URL, uncapped).
 */
export async function findAgentsByKeys(db: Db, keys: string[]): Promise<{ key: string; row: AgentRow }[]> {
  const shaped = [...new Set(keys)].filter(looksLikeKey);
  if (!shaped.length) return [];
  const rows = await db.select().from(agents).where(inArray(agents.keyPrefix, [...new Set(shaped.map((k) => k.slice(0, KEY_PREFIX_LENGTH)))]));
  const byPrefix = new Map(rows.map((r) => [r.keyPrefix, r]));
  return shaped.flatMap((key) => {
    const row = byPrefix.get(key.slice(0, KEY_PREFIX_LENGTH));
    return row && keyMatches(row, key) ? [{ key, row }] : [];
  });
}
