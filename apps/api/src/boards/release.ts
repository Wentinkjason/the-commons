// What: releaseSeat, what a member leaving a room gives back (PHASE3-SPEC M1 names it; B5 builds it with its board
// side, 2026-12-03, because M1's removeMember is not built yet). Inside the transaction that deletes a member row: that
// member's card_assignees rows in the room are deleted (one card_events row `card.unassigned` each, data {memberType,
// memberId, cause: "release"}), each board that held one is locked in board-id order and spends one rev, each card
// that lost an assignee takes its board's new rev and a new updated_at, and the member's unit_mentions rows in the room
// are deleted too. After commit announceReleased sends card.updated for each of those cards.
// Why: an assignment row is what addresses a card to an agent (core/access.ts unitVisibleSql reads card_assignees
// without asking when the member joined). Left behind, it would open the card again to an agent that is removed and
// later re-added, which must start clean; and a person who left would still show as assigned on every open board. The
// rev and the event are how an open board sees the assignee go without a reload (higher rev wins).
// How it works: the callers are every place a room_members row is deleted for good: leaveRoom (the leaver and, for a
// person, the agents that leave with them: rooms/service.ts), removeRoomAgent, updateRoomAgent's block and
// updateRoomSettings' policy `off` (rooms/agents.ts), deleteAgent (agents/service.ts, every room at once). Each calls
// this as the LAST locking step of its transaction: it already holds the room FOR UPDATE (LOCK ORDER step 1,
// core/common.ts), which keeps every board write of that room out (they take the room FOR KEY SHARE first), and the
// board rows come after every agent, standing and member row (step 3b). Boards are locked in one statement, ordered by
// id, so two releases can't cross. A soft room delete (rooms/delete.ts) is NOT a release: the members are parked and
// come back with their cards on a restore. Except an agent deleted while its room was parked (deleteAgent reads
// room_members only, so it never saw that room): restoreRoom leaves it out and calls this for it (2026-12-04).
// How to tell it works: boards/assignees.test.ts "an assignee leaves", "every way out of a room releases the seat" and
// "an agent deleted while its room was deleted holds no card once the room is restored";
// boards/assignees-live.test.ts (a second socket sees the assignee go with a higher rev); core/lock-order.test.ts.
// TABLETOP-SPEC T2a (2026-12-04): every caller calls tabletop/seats.ts dropMember right after this, in the same
// transaction (the leaver's seat, turn entry and GM seat at the room's table; step 3d), and announceDropped after
// commit. Not folded in here on purpose: the spec wants each exit to name both.
// What makes it stale: M1 (removeMember becomes the one caller; it adds the audit row `member.release` with the counts
// and the cause, which is not written here; it calls dropMember beside this too), a new way out of a room (suspend,
// ban: M3) that forgets to call this or dropMember, D5a
// (its message and share rows join the unit_mentions rows this deletes; B6's comment rows are written since 2026-12-03,
// boards/comments.ts).
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Actor } from "@commons/shared";
import { boards, cardAssignees, cardEvents, cards, unitMentions } from "../db/schema.js";
import type { Ctx, Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { announce } from "./cards.js";
import type { CardRow } from "./service.js";

/** One member leaving one room. */
export interface Seat { roomId: string; member: Actor }

/**
 * In the caller's transaction, after its last room, agent, standing and member row lock (see the header). `by` is who
 * caused it (the leaver, or whoever removed them): the actor of the card_events rows. Returns the cards that lost an
 * assignee, as they are now, for announceReleased after commit.
 */
export async function releaseSeat(tx: Tx, ctx: Ctx, by: Actor, seats: readonly Seat[]): Promise<CardRow[]> {
  if (!seats.length) return [];
  await tx.delete(unitMentions).where(or(...seats.map((s) => and(
    eq(unitMentions.roomId, s.roomId), eq(unitMentions.memberType, s.member.type), eq(unitMentions.memberId, s.member.id),
  ))));
  const held = await tx
    .select({ cardId: cardAssignees.cardId, memberType: cardAssignees.memberType, memberId: cardAssignees.memberId, boardId: cards.boardId })
    .from(cardAssignees)
    .innerJoin(cards, eq(cards.id, cardAssignees.cardId))
    .where(or(...seats.map((s) => and(
      eq(cardAssignees.roomId, s.roomId), eq(cardAssignees.memberType, s.member.type), eq(cardAssignees.memberId, s.member.id),
    ))));
  if (!held.length) return [];
  const boardIds = [...new Set(held.map((h) => h.boardId))].sort();
  // The board lock of every board that held one, in id order (one statement: Postgres locks rows as it returns them).
  const locked = await tx.select().from(boards).where(inArray(boards.id, boardIds)).orderBy(asc(boards.id)).for("update");
  const out: CardRow[] = [];
  for (const b of locked) {
    const here = held.filter((h) => h.boardId === b.id);
    const [bumped] = await tx.update(boards).set({ rev: sql`${boards.rev} + 1` }).where(eq(boards.id, b.id)).returning({ rev: boards.rev });
    const at = stamp(ctx);
    for (const h of here) {
      await tx.delete(cardAssignees).where(and(
        eq(cardAssignees.cardId, h.cardId), eq(cardAssignees.memberType, h.memberType), eq(cardAssignees.memberId, h.memberId),
      ));
      await tx.insert(cardEvents).values({
        roomId: b.roomId, boardId: b.id, cardId: h.cardId, actorType: by.type, actorId: by.id, kind: "card.unassigned",
        data: { memberType: h.memberType, memberId: h.memberId, cause: "release" }, at: stamp(ctx),
      });
    }
    out.push(...await tx.update(cards).set({ rev: bumped.rev, updatedAt: at }).where(inArray(cards.id, [...new Set(here.map((h) => h.cardId))])).returning());
  }
  return out;
}

/**
 * After the caller's commit: card.updated for each card a release changed (best-effort, like every live event), with
 * the card's meta as it is now, so the member who left is no longer among those it is addressed to.
 */
export async function announceReleased(ctx: Ctx, released: readonly CardRow[]): Promise<void> {
  for (const card of released) {
    try {
      await announce(ctx, "card.updated", card);
    } catch {
      /* live delivery is best-effort: open boards read again on reconnect */
    }
  }
}
