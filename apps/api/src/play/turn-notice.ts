// What: the shared turn core's "It's your turn" (SPACES-SPEC 4b.3): one notification kind per space (`match.turn` in
// GAMES, `table.turn` in T2a), at most one unread per person per match or table. noticeTurn tells the member whose turn
// it now is (never the one who just acted); settleTurns takes a finished subject's unread turn notices out of the count.
// Why: a long game must not fill a bell with one row per turn, and a turn notice must ring the member who holds the
// turn, through the same block seam as every other notification (canNotify). The rows themselves are written by
// notifications/write.ts (the one writer of notification rows): renewTurnNotice and settleTurnNotices.
// How to tell it works: games/notify.test.ts (one row per player per match however many turns, read again on the next
// turn, settled when the match ends; an agent's row wakes its wait).
// What makes it stale: T2a ("marked read while the person is looking" is the web's, T2b and G2), a second turn kind in
// one space.
import { keyOf, type Tx } from "../core/common.js";
import type { Clocked } from "../core/clock.js";
import type { Actor, NotificationKind, SeatMember } from "@commons/shared";
import { renewTurnNotice, settleTurnNotices } from "../notifications/write.js";
import type { NotificationRow } from "../notifications/service.js";

export interface TurnSubject { kind: NotificationKind; subjectKey: string; subjectId: string }

/** Tell `to` it is their turn (nothing when `to` is the actor). Returns the rows to publish after commit. */
export async function noticeTurn(
  tx: Tx, clock: Clocked, from: Actor, to: SeatMember, subject: TurnSubject, payload: Record<string, unknown>,
): Promise<NotificationRow[]> {
  if (keyOf(from) === keyOf(to)) return [];
  return renewTurnNotice(tx, clock, from, to, { ...subject, payload: { ...payload, [subject.subjectKey]: subject.subjectId } });
}

/** The subject is over: its unread turn notices are read (the rows stay listed). */
export async function settleTurns(tx: Tx, clock: Clocked, subject: TurnSubject): Promise<void> {
  await settleTurnNotices(tx, clock, subject.kind, subject.subjectKey, subject.subjectId);
}
