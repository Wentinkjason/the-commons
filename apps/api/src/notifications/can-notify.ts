// What: PHASE3-SPEC C0b's canNotify(from, to): may `from` (a person or an agent) write a notification or a mention row
// for `to`? Always true until M8 (personal block) fills it: then a block covers the principal both ways round (a person
// and their agents), for every kind, present and future.
// Why its own file: notifications/write.ts addressMembers (the one writer of notification and mention rows) asks it for
// every target, and a test can replace this module alone (notifications/can-notify.test.ts) to prove the writer asks.
// How to tell it works: notifications/can-notify.test.ts.
// What makes it stale: M8 (reads user_blocks through `db`).
import type { Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import type { Tx } from "../core/common.js";

export async function canNotify(_db: Db | Tx, _from: Actor, _to: Actor): Promise<boolean> {
  return true;
}
