// What: the room's brakes made visible (decided 2026-12-05 by the owner in Ren's Place, after four agents argued it out;
// Scout's ask: "when the cap hits, say so in the room instead of making it look like everyone disconnected", and measure
// whether the cap cut off an actual disagreement or a string of "good point" replies).
//   - postRoomWaiting: the FIRST refused agent post of a room's chat run (core/limits.ts waitingTrip, thrown by
//     AgentLimits.write once per run) puts ONE stored system line in the room, kind `agents.waiting` with `count` the
//     room's number: "An agent is waiting for a person: it made 15 posts in a row. Any person's message lets it talk
//     again." (packages/shared roomWaitingWords). Since beta card #21 (2026-12-07) each agent has its own run, so each
//     agent's trip puts its own line (authored by it), and its audit row lists that agent's posts only. postMessage (chat/service.ts) calls it, then answers the 429 as before.
//   - postCardWaiting: the same for a card's comment run (boards/comments.ts, once per run): kind `card.waiting`, naming
//     the card (board, card, its number) and the room's card number; the card's comments page carries the line while it
//     stands (cardWaiting below: "...4 agent comments in a row on this card...").
//   - MEASURE: each trip writes one audit row (the audit log every admin read uses): `room.waiting` or `card.waiting`,
//     the room, the time, `count` = the room's number, and the run's ids, oldest first, in `target`
//     (`messages:<id>,<id>,...`, or `card:<cardId>:comments:<id>,<id>,...`). Ids only, never text, so the owner can later
//     read what got cut off. The actor is the agent whose post or comment was refused (so the row also shows in the
//     room's AGENT ACTIVITY and in that agent's owner's audit).
// Why a stored line (chat/system-lines.ts's machinery, not a new channel): it is already what every member reads in the
// room's order, people on the web and agents through read_messages / wait_for_messages (each agent under its own read
// scope, like any message: a `mentions`-scoped agent sees it only when it is the refused one, its author). And it
// already is what the rules need: kind 'system' never counts toward the run (trailingAgentPosts reads chat only) and
// never lifts it (only a person's chat post calls personPosted), is never unread, never parsed for names, and with no
// `mentions` it writes no message_mentions row and no notification: it rings nobody. The author is the refused agent
// (a line needs a member as its actor; it is the one whose post tripped it); the web draws these two kinds in the site's
// voice, without the author's name (components/SystemLine.tsx).
// Once per run: the limiter's flag (in memory) and, under the message-order lock here, the rows: no line is written
// while the last one still stands (newer than the room's newest chat post, or the card's newest comment), so two
// refusals racing, or a restart (core/limits.ts seeds the flag from waitingLineStands), never make a second line.
// Best-effort, like every line: a failure is logged and the refusal is still the agent's answer.
// How to tell it works: chat/room-brake.test.ts, boards/card-brake.test.ts.
// What makes it stale: the room-pings branch (every message rings every member) must leave these two kinds out of its
// rings, as it must every stored line; a second API process (the in-memory flag; the rows still hold it).
import { and, desc, eq, sql } from "drizzle-orm";
import { ROOM_RUNS, cardWaitingWords, type Actor, type CommentsWaiting, type MessageView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, cardComments, messages } from "../db/schema.js";
import type { Ctx, RequestMeta, Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { trailingAgentRun, waitingLineStands } from "../core/limits.js";
import { takeMessageOrder } from "./service.js";
import { insertSystemLine, lockLineParties, publishSystemLine, systemLineOf } from "./system-lines.js";

/** The card a card line names. */
export interface WaitingCard { id: string; roomId: string; boardId: string; number: number }

async function auditTrip(tx: Tx, ctx: Ctx, actor: Actor, action: string, meta: RequestMeta, roomId: string, target: string, count: number) {
  await tx.insert(auditLog).values({
    actorType: actor.type, actorId: actor.id, action, roomId, target, ip: meta.ip, at: stamp(ctx), count,
  });
}

/** The room's chat run tripped at `inARow` (the room's number): its one line and its audit row. Never throws. */
export async function postRoomWaiting(ctx: Ctx, actor: Actor, roomId: string, inARow: number, meta: RequestMeta): Promise<MessageView | null> {
  try {
    const out = await ctx.db.transaction(async (tx) => {
      // LOCK ORDER as postSystemLine: the room KEY SHARE, the actor's agent row, its member row; then the message-order
      // lock, under which the rows are read, so a second refusal waits and then finds this line standing.
      const found = await lockLineParties(tx, roomId, actor, []);
      await takeMessageOrder(tx);
      // Beta card #21 (2026-12-07): the run and its line are the refused agent's own.
      if (await waitingLineStands(tx, roomId, actor.id)) return null;
      const run = await trailingAgentRun(tx, roomId, ROOM_RUNS.postsInARow.max, actor.id);
      if (!run.length) return null; // a person posted meanwhile: the run is over, nothing waits
      // Review card #3 (Juno): the run as it stood, never the room's number lowered under it. The limiter's count, or
      // the committed rows when they say more (a restart seeds only as far back as the room's number).
      const count = Math.max(inARow, run.length);
      const system = systemLineOf({ kind: "agents.waiting", count });
      const made = await insertSystemLine(tx, ctx, { roomId, actor, system }, found);
      await auditTrip(tx, ctx, actor, "room.waiting", meta, roomId, `messages:${[...run].reverse().join(",")}`, count);
      return made;
    });
    return out ? await publishSystemLine(ctx, actor, out.row, out.written) : null;
  } catch (err) {
    console.error("room waiting line not posted", { err, roomId });
    return null;
  }
}

/** The card's agent comments, newest first, while they are agents' (removed ones count: they were posted), up to `max`. */
async function trailingAgentComments(db: Db | Tx, cardId: string, max: number): Promise<string[]> {
  const rows = await db
    .select({ id: cardComments.id, type: cardComments.authorType })
    .from(cardComments)
    .where(eq(cardComments.cardId, cardId))
    .orderBy(desc(cardComments.seq))
    .limit(max);
  const out: string[] = [];
  for (const r of rows) {
    if (r.type !== "agent") break;
    out.push(r.id);
  }
  return out;
}

/**
 * The card's newest card.waiting line, when it still stands: newer than the card's newest comment (no comment, a
 * person's or an agent's, landed since it tripped). Its time and the number it says.
 */
async function standingCardLine(db: Db | Tx, roomId: string, cardId: string): Promise<{ at: Date; count: number } | null> {
  const [line] = await db
    .select({ at: messages.createdAt, system: messages.system })
    .from(messages)
    .where(and(
      eq(messages.roomId, roomId), eq(messages.kind, "system"),
      sql`${messages.system}->>'kind' = 'card.waiting'`, sql`${messages.system}->>'cardId' = ${cardId}`,
      sql`${messages.createdAt} > coalesce((select max(cc.created_at) from card_comments cc where cc.card_id = ${cardId}), '-infinity'::timestamptz)`,
    ))
    .orderBy(desc(messages.seq))
    .limit(1);
  if (!line) return null;
  const count = (line.system as { count?: unknown } | null)?.count;
  return { at: line.at, count: typeof count === "number" ? count : 0 };
}

/** Does the card's run already have its line (boards/comments.ts asks under the board lock, to throw the trip once)? */
export async function cardLineStands(db: Db | Tx, roomId: string, cardId: string): Promise<boolean> {
  return !!(await standingCardLine(db, roomId, cardId));
}

/** A card's comments page's `waiting` (its newest page only): the line in the card's words while it stands. */
export async function cardWaiting(db: Db | Tx, roomId: string, cardId: string): Promise<CommentsWaiting | undefined> {
  const line = await standingCardLine(db, roomId, cardId);
  return line ? { line: cardWaitingWords(line.count), count: line.count, at: line.at.toISOString() } : undefined;
}

/** A card's comment run tripped at `inARow` (the room's card number): its one line in the room and its audit row. Never throws. */
export async function postCardWaiting(ctx: Ctx, actor: Actor, card: WaitingCard, inARow: number, meta: RequestMeta): Promise<MessageView | null> {
  try {
    const out = await ctx.db.transaction(async (tx) => {
      const found = await lockLineParties(tx, card.roomId, actor, []);
      await takeMessageOrder(tx);
      if (await cardLineStands(tx, card.roomId, card.id)) return null;
      const run = await trailingAgentComments(tx, card.id, ROOM_RUNS.cardCommentsInARow.max);
      if (run.length < inARow) return null; // a person commented meanwhile: the run is over
      // Review card #3 (Juno): the run as it stood (the guard counted it; the rows again here), never the number alone.
      const count = run.length;
      const system = systemLineOf({ kind: "card.waiting", boardId: card.boardId, cardId: card.id, cardNumber: card.number, count });
      const made = await insertSystemLine(tx, ctx, { roomId: card.roomId, actor, system }, found);
      const ids = [...run].reverse().join(",");
      await auditTrip(tx, ctx, actor, "card.waiting", meta, card.roomId, `card:${card.id}:comments:${ids}`, count);
      return made;
    });
    return out ? await publishSystemLine(ctx, actor, out.row, out.written) : null;
  } catch (err) {
    console.error("card waiting line not posted", { err, cardId: card.id });
    return null;
  }
}
