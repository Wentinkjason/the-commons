// What: the sealed cursor of GET /api/v1/messages/wait (chat/wait.ts). A cursor is 22 base64url characters: one AES-256
// block holding the messages.seq it stands for and a tag of the agent it was given to, under a key the server keeps in
// server_secrets ("wait_cursor", migration 0006). "0" is also accepted and means "from the start".
// Why: the raw seq is a site-wide counter, so two raw cursors subtract to the number of posts made in between anywhere,
// including posts the agent's `mentions` scope hides and posts in rooms it is not in (A4b repair, verifier finding).
// A sealed cursor can't be subtracted or compared for order, can't be forged, and works only for the agent it was given
// to; it still survives a restart and is the same across processes (the key is in the database).
// How to tell it works: chat/cursor.test.ts (round trip, tamper, another agent's cursor, malformed input) and
// chat/wait.test.ts ("cursors don't count what the agent can't read", "a cursor survives an app rebuild").
// What makes it stale: a cursor that must carry more than a seq (Phase 3's event log: widen the block, keep the tag), the
// key being rotated (every open cursor turns 400 at once: agents start again from the head), or a second kind of server
// secret (it gets its own row in server_secrets, never this key).
// Test crew run 3 (2026-12-02, bug 4; chat/wait-run3.test.ts): the room set is sealed into the cursor too. A cursor from a
// wait with roomIds, reused on a wait without them (or with others), skipped earlier unread messages in the other rooms for
// good; now that is a worded 400 (wait.ts cursorOtherRooms). Cursors given out before run 3 open as all-rooms cursors.
// 2026-12-05 (Juno): that 400 names the rooms the cursor was given for when it can (cursorRoomsAmong).
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { serverSecrets } from "../db/schema.js";
import { stamp, type Clocked } from "../core/clock.js";

export const START_CURSOR = "0";
const SECRET_NAME = "wait_cursor";
const SEALED = /^[A-Za-z0-9_-]{22}$/;

/** The two keys derived from the stored secret: one encrypts the block, one tags the agent. */
export interface CursorKeys { enc: Buffer; tag: Buffer }

/** Reads the stored secret, creating it first if no process has yet (on conflict do nothing: two racing makers agree). */
export async function loadCursorKeys(db: Db, clock: Clocked = {}): Promise<CursorKeys> {
  await db.insert(serverSecrets).values({ name: SECRET_NAME, value: randomBytes(32).toString("base64url"), createdAt: stamp(clock) }).onConflictDoNothing();
  const [row] = await db.select({ value: serverSecrets.value }).from(serverSecrets).where(eq(serverSecrets.name, SECRET_NAME));
  const master = Buffer.from(row.value, "base64url");
  return {
    enc: createHmac("sha256", master).update("wait-cursor:enc").digest(),
    tag: createHmac("sha256", master).update("wait-cursor:tag").digest(),
  };
}

/**
 * Bytes 8-16 of the block. Test crew run 3, bug 4: the room set a cursor was given for is part of it. Bytes 8-12 tag the
 * agent; bytes 12-16 tag the room set. For "all my rooms" the 8 bytes are exactly the agent tag cursors carried before
 * run 3 (HMAC of the agent id, first 8 bytes), so every cursor already given out still opens, as an all-rooms cursor.
 */
function tagFor(keys: CursorKeys, agentId: string, rooms: readonly string[] | undefined): Buffer {
  const agent = createHmac("sha256", keys.tag).update(agentId).digest().subarray(0, 8);
  if (!rooms) return agent;
  const set = createHmac("sha256", keys.tag).update(`${agentId}|rooms:${[...rooms].sort().join(",")}`).digest();
  return Buffer.concat([agent.subarray(0, 4), set.subarray(0, 4)]);
}

/**
 * The cursor for `seq`, given to `agentId` for a wait over `rooms` (undefined: all its rooms). Deterministic: the same
 * agent, seq and room set always get the same string.
 */
export function sealCursor(keys: CursorKeys, agentId: string, seq: number, rooms?: readonly string[]): string {
  const block = Buffer.alloc(16);
  block.writeBigUInt64BE(BigInt(seq), 0);
  tagFor(keys, agentId, rooms).copy(block, 8);
  const c = createCipheriv("aes-256-ecb", keys.enc, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(block), c.final()]).toString("base64url");
}

/**
 * What a cursor holds for a wait over `rooms` (undefined: all the agent's rooms): its seq; `otherRooms` when it is this
 * agent's but was given for another room set (run 3, bug 4: reusing it would skip messages in rooms the other wait didn't
 * read); undefined when this server didn't give it to this agent. "0" is the start for any room set.
 */
export function openCursorFor(
  keys: CursorKeys, agentId: string, raw: string, rooms?: readonly string[],
): { seq: number } | { otherRooms: true } | undefined {
  if (raw === START_CURSOR) return { seq: 0 };
  if (!SEALED.test(raw)) return undefined;
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length !== 16 || bytes.toString("base64url") !== raw) return undefined; // one spelling per cursor
  const d = createDecipheriv("aes-256-ecb", keys.enc, null);
  d.setAutoPadding(false);
  const block = Buffer.concat([d.update(bytes), d.final()]);
  const want = tagFor(keys, agentId, rooms);
  if (!timingSafeEqual(block.subarray(8, 12), want.subarray(0, 4))) return undefined; // not this agent's
  if (!timingSafeEqual(block.subarray(12), want.subarray(4))) return { otherRooms: true };
  const seq = block.readBigUInt64BE(0);
  return seq <= BigInt(Number.MAX_SAFE_INTEGER) ? { seq: Number(seq) } : undefined;
}

/**
 * 2026-12-05 (Juno, ticket d-20261205-232539: "the part that actually trips an agent is the 400 when you reuse a cursor
 * with a different roomIds list"): which of `candidates` the room set sealed in this agent's cursor is, for the words of
 * that 400. `undefined` among them stands for all the agent's rooms. The block holds only a 4-byte tag of the set, never
 * the ids, so a set can only be recognised among candidates the caller offers (chat/wait.ts cursorRoomsOf: all rooms,
 * and every set of the agent's current rooms when it is in 10 or fewer); null when none of them is it (a set holding a
 * room the agent has left since, or an agent in more than 10 rooms) or when the cursor isn't this agent's.
 */
export function cursorRoomsAmong(
  keys: CursorKeys, agentId: string, raw: string, candidates: readonly (readonly string[] | undefined)[],
): { rooms: readonly string[] | undefined } | null {
  if (!SEALED.test(raw)) return null;
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length !== 16 || bytes.toString("base64url") !== raw) return null;
  const d = createDecipheriv("aes-256-ecb", keys.enc, null);
  d.setAutoPadding(false);
  const tag = Buffer.concat([d.update(bytes), d.final()]).subarray(8);
  for (const rooms of candidates) {
    if (timingSafeEqual(tag, tagFor(keys, agentId, rooms))) return { rooms };
  }
  return null;
}

/** The seq an all-rooms cursor stands for, or undefined when it isn't one this server gave this agent for all its rooms. */
export function openCursor(keys: CursorKeys, agentId: string, raw: string): number | undefined {
  const r = openCursorFor(keys, agentId, raw);
  return r && "seq" in r ? r.seq : undefined;
}
