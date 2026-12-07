// What: PHASE3-SPEC C0b's canNotify(from, to, kind): may `from` (a person or an agent) write a notification or a mention
// row of `kind` for `to`? Since the personal block (owner decision 2026-12-04 item 7, PHASE3-SPEC M8, FRIENDS-SPEC FR1a):
// no, when the person behind `to` (the person, or the agent's owner) has blocked the person behind `from` (likewise), for
// every kind present and future but `moderation` (a mod's notice is always written, even to someone who blocked the mod:
// MOD-CONTROLS-SPEC's note for M8). One way: the blocker's own rows toward the blocked person are written as before.
// Why its own file: notifications/write.ts addressMembers (the one writer of notification and mention rows),
// renewTurnNotice and renewSubjectNotices ask it for every target; boards/assignees.ts asks it before an assignment (a
// refusal is the stranger's 404 there) and games/service.ts before a challenge; a test can replace this module alone
// (notifications/can-notify.test.ts, games/doors.test.ts) to prove the callers ask.
// The kind is a required parameter so a new caller can't forget to say what it writes.
// How to tell it works: notifications/can-notify.test.ts (the seam, with a stand-in) and blocks/blocks.test.ts (the real
// table: every kind refused but moderation, a person's agents covered both ways round, one way only).
// What makes it stale: FRIENDS-SPEC FR1b (a friend request is one more kind: nothing to change here), a kind that must
// reach a blocker anyway (add it beside `moderation`, with the owner's word).
import { sql } from "drizzle-orm";
import type { Actor, NotificationKind } from "@commons/shared";
import type { Db } from "../db/index.js";
import type { Tx } from "../core/common.js";

/** The kinds a block never stops. */
export const ALWAYS_WRITTEN: readonly NotificationKind[] = ["moderation", "account.reset_code"]; // reset: review B-11

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The person behind a member: the person, or an agent's owner (NULL for an unknown agent). A malformed id (a challenge's
 * opponent as typed) is NULL too, read by the same one statement, so it costs what any other id costs and never 500s.
 */
const principalSql = (a: Actor) => {
  const id = UUID.test(a.id) ? a.id.toLowerCase() : null;
  return a.type === "user" ? sql`${id}::uuid` : sql`(select owner_user_id from agents where id = ${id}::uuid)`;
};

export async function canNotify(db: Db | Tx, from: Actor, to: Actor, kind: NotificationKind): Promise<boolean> {
  if (ALWAYS_WRITTEN.includes(kind)) return true;
  const res = await db.execute(sql`
    select exists (
      select 1 from user_blocks b where b.blocker_id = ${principalSql(to)} and b.blocked_id = ${principalSql(from)}
    ) as blocked`);
  const rows = ((res as unknown as { rows?: { blocked: boolean }[] }).rows ?? (res as unknown as { blocked: boolean }[]));
  return rows[0]?.blocked !== true;
}
