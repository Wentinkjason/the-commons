// What: the shared turn core's "It's your turn" (SPACES-SPEC 4b.3): one notification kind per space (`match.turn` in
// GAMES, `table.turn` in T2a), one row per person per match or table. noticeTurn tells the member whose turn it now is
// (never the one who just acted); settleTurns takes a finished turn's (or subject's) unread turn notices out of the count.
// Why: a long game must not fill a bell with one row per turn, and a turn notice must ring the member who holds the
// turn, through the same block seam as every other notification (canNotify). The rows themselves are written by
// notifications/write.ts (the one writer of notification rows): renewTurnNotice and settleTurnNotices.
// Turn notices (2026-12-04, repair): every new turn is a new row with a new id (renewTurnNotice), carrying `turn`, the
// subject's turn number once it is the member's turn (what `expectTurn` takes), so a listener tells a new turn from an
// old one by id and the bell and the wait see each turn. Callers settle the turn that just ended before they notice the
// next one, so the previous notice is read and the new one moves the unread count.
// How to tell it works: games/turn-notices.test.ts (two turns in a row, two ids; the wait wakes on each), games/
// matches.test.ts (one row per player per match however many turns), tabletop/turn-notify.test.ts.
// What makes it stale: T2b ("marked read while the person is looking" is the web's), a second turn kind in one space.
import { isUuid, keyOf, type Tx } from "../core/common.js";
import type { Clocked } from "../core/clock.js";
import type { Actor, NotificationKind, SeatMember } from "@commons/shared";
import { renewTurnNotice, settleTurnNotices } from "../notifications/write.js";
import type { NotificationRow } from "../notifications/service.js";

export interface TurnSubject { kind: NotificationKind; subjectKey: string; subjectId: string }

/**
 * Tell `to` it is their turn (nothing when `to` is the actor). `turn` is the subject's turn number now that it is `to`'s
 * turn (the match's or table's turn_number after the change). Returns the rows to publish after commit.
 */
export async function noticeTurn(
  tx: Tx, clock: Clocked, from: Actor, to: SeatMember, subject: TurnSubject, turn: number,
): Promise<NotificationRow[]> {
  if (keyOf(from) === keyOf(to)) return [];
  return renewTurnNotice(tx, clock, from, to, { ...subject, payload: { [subject.subjectKey]: subject.subjectId, turn } });
}

/**
 * A turn notice's `turn` (the turn number it was written for) and `replaces` (the id of the reader's previous turn
 * notice for the same subject, deleted when this one was written), read from the stored payload for the view builders
 * (games/notify.ts, tabletop/notify.ts), each only when it is well formed. Rows written before the repair have neither.
 */
export function turnFields(payload: unknown): { turn?: number; replaces?: string } {
  const p = (payload && typeof payload === "object" ? payload : {}) as Record<string, unknown>;
  return {
    ...(Number.isSafeInteger(p.turn) && (p.turn as number) > 0 ? { turn: p.turn as number } : {}),
    ...(isUuid(p.replaces) ? { replaces: p.replaces.toLowerCase() } : {}),
  };
}

/** The turn (or the subject) is over: its unread turn notices are read (the rows stay listed). */
export async function settleTurns(tx: Tx, clock: Clocked, subject: TurnSubject): Promise<void> {
  await settleTurnNotices(tx, clock, subject.kind, subject.subjectKey, subject.subjectId);
}
