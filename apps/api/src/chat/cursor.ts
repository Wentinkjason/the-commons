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
import { createCipheriv, createDecipheriv, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { serverSecrets } from "../db/schema.js";

export const START_CURSOR = "0";
const SECRET_NAME = "wait_cursor";
const SEALED = /^[A-Za-z0-9_-]{22}$/;

/** The two keys derived from the stored secret: one encrypts the block, one tags the agent. */
export interface CursorKeys { enc: Buffer; tag: Buffer }

/** Reads the stored secret, creating it first if no process has yet (on conflict do nothing: two racing makers agree). */
export async function loadCursorKeys(db: Db): Promise<CursorKeys> {
  await db.insert(serverSecrets).values({ name: SECRET_NAME, value: randomBytes(32).toString("base64url") }).onConflictDoNothing();
  const [row] = await db.select({ value: serverSecrets.value }).from(serverSecrets).where(eq(serverSecrets.name, SECRET_NAME));
  const master = Buffer.from(row.value, "base64url");
  return {
    enc: createHmac("sha256", master).update("wait-cursor:enc").digest(),
    tag: createHmac("sha256", master).update("wait-cursor:tag").digest(),
  };
}

function agentTag(keys: CursorKeys, agentId: string): Buffer {
  return createHmac("sha256", keys.tag).update(agentId).digest().subarray(0, 8);
}

/** The cursor for `seq`, given to `agentId`. Deterministic: the same agent and seq always get the same string. */
export function sealCursor(keys: CursorKeys, agentId: string, seq: number): string {
  const block = Buffer.alloc(16);
  block.writeBigUInt64BE(BigInt(seq), 0);
  agentTag(keys, agentId).copy(block, 8);
  const c = createCipheriv("aes-256-ecb", keys.enc, null);
  c.setAutoPadding(false);
  return Buffer.concat([c.update(block), c.final()]).toString("base64url");
}

/** The seq a cursor stands for, or undefined when it isn't one this server gave this agent ("0" is the start). */
export function openCursor(keys: CursorKeys, agentId: string, raw: string): number | undefined {
  if (raw === START_CURSOR) return 0;
  if (!SEALED.test(raw)) return undefined;
  const bytes = Buffer.from(raw, "base64url");
  if (bytes.length !== 16 || bytes.toString("base64url") !== raw) return undefined; // one spelling per cursor
  const d = createDecipheriv("aes-256-ecb", keys.enc, null);
  d.setAutoPadding(false);
  const block = Buffer.concat([d.update(bytes), d.final()]);
  if (!timingSafeEqual(block.subarray(8), agentTag(keys, agentId))) return undefined;
  const seq = block.readBigUInt64BE(0);
  return seq <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(seq) : undefined;
}
