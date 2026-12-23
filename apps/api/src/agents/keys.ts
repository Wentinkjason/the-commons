// What: agent API keys (PHASE2-SPEC A1a "Key"): make one, hash it, find the agent a presented key belongs to.
// Why: a key is the agent's whole identity outside the browser, so the database never holds it. A key is
// "cmn_" + 12 hex + "_" + 43 base64url chars (6 + 32 random bytes); "cmn_<12 hex>" is the unique lookup prefix and
// key_hash is SHA-256 of the whole key. 256 random bits need no slow hash (argon2 guards guessable passwords; nobody
// guesses 2^256), and the hash comparison is timingSafeEqual.
// How to tell it works: agents/agents.test.ts ("DB holds only the hash", "rotate: old key dead") and A1b's auth tests.
// Key expiry (2026-12-22, an outside security review): an owner may give a key a lifetime when it is made
// (KEY_LIFETIME_DAYS: 30, 90 or 365 days; none = never, the default and every older key). `keyExpired` and
// `keyLiveSql` are the one reading of "this key still works" for code and for SQL; agents/auth.ts refuses an expired
// key on every door, and the webhook queue and sender treat it as no key. agents/key-expiry.test.ts.
// What makes it stale: a second key per agent or grace rotation (Phase 3), or a change to the key shape
// (then AGENT_KEY_PATTERN in packages/shared changes with it).
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { eq, inArray, sql, type SQL } from "drizzle-orm";
import { AGENT_KEY_PATTERN, KEY_LIFETIME_DAYS, type KeyLifetimeDays } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents } from "../db/schema.js";

export type AgentRow = typeof agents.$inferSelect;

const DAY_MS = 24 * 60 * 60 * 1000;

/** A key's end for a lifetime chosen at `fromMs` (the app clock's), or null for never (absent or null). */
export function keyExpiryFrom(fromMs: number, days: KeyLifetimeDays | null | undefined): Date | null {
  if (days === undefined || days === null) return null;
  if (!(KEY_LIFETIME_DAYS as readonly number[]).includes(days)) throw new Error(`not a key lifetime: ${days}`);
  return new Date(fromMs + days * DAY_MS);
}

/**
 * A key's end as a row value: the ISO text cast in SQL. Not stampAt (core/clock.ts): that keeps row stamps in order by
 * counting runs, and a time weeks ahead would start a run there and let the next real stamp sort before the last one.
 */
export const endSql = (at: Date): SQL => sql`${at.toISOString()}::timestamptz`;

/** True once a key with an end has reached it (at `nowMs`, the app clock's). A key with no end never expires. */
export const keyExpired = (row: Pick<AgentRow, "keyExpiresAt">, nowMs: number): boolean =>
  row.keyExpiresAt != null && row.keyExpiresAt.getTime() <= nowMs;

/**
 * Every key column as "no key": what revoke, delete and a key in a URL write. Since key expiry (2026-12-22) the end and
 * its notice too, so a later key never inherits them.
 */
export const NO_KEY_COLUMNS = {
  keyHash: null, keyPrefix: null, keyCreatedAt: null, keyLastUsedAt: null, keyLastUsedIp: null, keyExpiresAt: null, keyExpiryNoticeAt: null,
} as const;

/**
 * A key exists and has reached its end. What MCP OAuth reads (2026-12-22): an agent's app sign-ins stop with its key, and an
 * agent with no key or no end is untouched (a revoke already ended its grants).
 */
export const keyEnded = (row: Pick<AgentRow, "keyHash" | "keyExpiresAt">, nowMs: number): boolean =>
  row.keyHash != null && keyExpired(row, nowMs);

/** SQL twin of "has a key that works at `nowMs`": a key hash, and no end or an end still ahead. */
export const keyLiveSql = (nowMs: number): SQL<boolean> =>
  sql<boolean>`(${agents.keyHash} is not null and (${agents.keyExpiresAt} is null or ${agents.keyExpiresAt} > ${new Date(nowMs).toISOString()}::timestamptz))`;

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
