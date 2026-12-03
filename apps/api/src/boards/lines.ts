// What: the boards lane's way to post a B1 system line (PHASE3-SPEC B3a "Lines"): postBoardLine checks two rules and
// then calls chat/system-lines.ts postSystemLine. (1) The skip rule: a card's line is skipped when the same actor posted
// a line for that card in the last 60 s (read from the stored lines themselves, on the app clock). (2) The room's
// window: at most 10 board lines a minute per room (the bucket board.lines.room, boards/limits.ts, a sliding window that
// core/limits.ts sweep() keeps bounded). A line past either is dropped; the write it reports has already committed and
// card_events holds it whatever happens here.
// Why: a burst of card writes (an agent filing ten cards, a person archiving and restoring) would otherwise fill the
// room's chat with "card #n created"; the line is a courtesy, the history is card_events.
// How it works: called after the caller's commit, best-effort like postSystemLine (it never throws: a failure is logged
// through `log`). Assignment lines (B5, card.assigned) are outside both rules ("collapsed instead", the spec's rate
// table) and never count toward the skip rule here; B5 posts them straight through postSystemLine (boards/assignees.ts:
// at most one per card and assignee in ten minutes, decided under the board lock from card_events).
// How to tell it works: boards/cards.test.ts "the skip rule on a fake clock" (same actor and card within 60 s skipped,
// another actor not, the 11th line in a minute dropped, a minute later posted again; card_events complete).
// B4a (2026-12-03): the card.moved line (a move to another column) comes through here too.
// What makes it stale: a second API
// process (the window is per process; the skip rule reads rows, so it holds across processes).
import { and, eq, gt, ne, sql } from "drizzle-orm";
import type { Actor, StoredSystemLine } from "@commons/shared";
import { messages } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { limitKey, RateLimitError } from "../core/limits.js";
import { msOf } from "../core/clock.js";
import { postSystemLine, type LineLog } from "../chat/system-lines.js";
import { BOARD_LINES_ROOM } from "./limits.js";

/** How long one actor's line for one card holds off that actor's next line for the same card (PHASE3-SPEC B3a). */
export const CARD_LINE_SKIP_MS = 60_000;

/** Did `actor` post a line for `cardId` in this room within CARD_LINE_SKIP_MS of the app clock (assignments aside)? */
async function postedLately(ctx: Ctx, roomId: string, actor: Actor, cardId: string): Promise<boolean> {
  const since = new Date(msOf(ctx) - CARD_LINE_SKIP_MS); // the app clock's time, minus the window
  const [hit] = await ctx.db
    .select({ id: messages.id })
    .from(messages)
    .where(and(
      eq(messages.roomId, roomId),
      eq(messages.kind, "system"),
      eq(messages.authorType, actor.type),
      eq(messages.authorId, actor.id),
      sql`${messages.system}->>'cardId' = ${cardId}`,
      ne(sql`${messages.system}->>'kind'`, "card.assigned"),
      gt(messages.createdAt, since),
    ))
    .limit(1);
  return !!hit;
}

/** Post a board line unless the skip rule or the room's window drops it (see the header). Never throws. */
export async function postBoardLine(
  ctx: Ctx, line: { roomId: string; actor: Actor; system: StoredSystemLine }, log?: LineLog,
): Promise<void> {
  try {
    const cardId = line.system.cardId;
    if (cardId && (await postedLately(ctx, line.roomId, line.actor, cardId))) return;
    ctx.limits?.hit(BOARD_LINES_ROOM, limitKey({ room: line.roomId }));
  } catch (err) {
    if (err instanceof RateLimitError) return; // the room's window is full: the line is dropped, the write stands
    try {
      (log ?? console).error({ err, roomId: line.roomId }, "board line not posted");
    } catch {
      /* a logger that throws must not fail the caller either */
    }
    return;
  }
  await postSystemLine(ctx, line, log);
}
