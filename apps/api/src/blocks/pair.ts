// What: the two seams every block and DM-request write shares (owner decisions 2026-12-04 items 7 and 8):
//   - lockPair(tx, a, b): one transaction-scoped advisory lock for an unordered pair of people (the two-key form, class
//     PAIR_LOCK, the second key hashtext of the sorted ids), the first thing a block, an unblock, a DM open past its
//     existing-DM check, and a request's accept or decline take. So a block and a request (or a DM's creation) for one
//     pair never interleave: a request can't land just after the block that should have hidden it, and two opens of
//     one pair queue.
//   - dmBlocked(db, roomId, actor): is `roomId` a DM whose other person has blocked `actor`? chat/service.ts asks it for
//     a post, an edit and a new reaction (before its transaction and again inside it, after the room lock: the block
//     takes the DM's room row FOR UPDATE after the pair lock, so a write in flight finishes first and one after sees the
//     row), and live/hub.ts drops a typing frame on it.
// Why its own file: dms/service.ts, dms/requests.ts, blocks/service.ts and chat/service.ts all need them, and none of
// those may import another in a circle.
// How to tell it works: blocks/blocks.test.ts (the DM refusals), core/lock-order.test.ts ("blocks and DM requests").
// What makes it stale: a DM of more than two people, or a second kind of pair relation (friends: FRIENDS-SPEC's
// FRIENDS_LOCK is per person; if it lands, these writes take its two locks instead, in its order).
import { sql } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import type { Tx } from "../core/common.js";

/** The class (first key) of the pair lock; the app's one-key advisory locks are 0x636d6e01..03 (another lock space). */
export const PAIR_LOCK = 0x636d6e04;

/** The pair's lock key text: the two ids, lower-cased and sorted (either order names one lock). */
export const pairKey = (a: string, b: string) => [a.toLowerCase(), b.toLowerCase()].sort().join("|");

export async function lockPair(tx: Tx, a: string, b: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(PAIR_LOCK))}, hashtext(${pairKey(a, b)}))`);
}

/**
 * Security review B-07 (2026-12-06): a count of block and unblock commits in this process. live/hub.ts caches dmBlocked
 * per person and room for TYPING_THROTTLE_MS and reads again when this moved, so a block or an unblock acts on the very
 * next typing frame (on this process; another process's cache runs out within the 3 seconds).
 */
let blockEpoch = 0;
export const blocksChanged = (): void => { blockEpoch++; };
export const blocksEpoch = (): number => blockEpoch;

/** Is `roomId` a direct message whose other person has blocked `actor` (a person; an agent is never in a DM)? */
export async function dmBlocked(db: Db | Tx, roomId: string, actor: Actor): Promise<boolean> {
  if (actor.type !== "user") return false;
  const res = await db.execute(sql`
    select exists (
      select 1 from rooms r
      join room_members m on m.room_id = r.id and m.member_type = 'user' and m.member_id <> ${actor.id}::uuid
      join user_blocks b on b.blocker_id = m.member_id and b.blocked_id = ${actor.id}::uuid
      where r.id = ${roomId}::uuid and coalesce(r.settings->'dm' = 'true'::jsonb, false)
    ) as blocked`);
  const rows = (res as unknown as { rows?: { blocked: boolean }[] }).rows ?? (res as unknown as { blocked: boolean }[]);
  return rows[0]?.blocked === true;
}
