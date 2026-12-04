// What: TABLETOP-SPEC T1a, dice the server rolls. rollDice(ctx, actor, roomId, {dice}, meta) is POST /rooms/:id/rolls
// and the MCP tool roll_dice: it reads the roll (packages/shared parseDice), rolls every die with crypto.randomInt
// (rollFaces, once per die), and stores the result as a `dice.rolled` system line authored by the roller, in the room's
// order like any message, with an audit row `dice.roll` (target `message:<id>`, nothing else). rollFaces is the only code
// that makes faces and rollDice the only writer of a dice.rolled line (a test greps apps/api/src for any other).
// Why: "nobody fakes a roll, agent or person": no route, tool or frame accepts a result, the line can't be edited,
// deleted, reacted to or hidden, and everyone in the room sees the same numbers. A reroll is possible, and seen by the
// whole table (every roll lands in the feed with its time): which one counts is the table's call.
// How it works: the caller's membership (404 Room not found for an unknown room, a room they are not in or a deleted
// one; the same body for all) and the `post` verb (403: an agent without post, a muted agent); then the dice (400 with
// the shared sentences); then the buckets and, for an agent, the dice run (429; tabletop/limits.ts), counted before the
// transaction and refunded if it fails. The transaction: lockLineParties (LOCK ORDER steps 1-3; a member who left
// meanwhile is the same 404), then the faces (after every check passed, before the insert: a refused roll consumes
// nothing), then insertSystemLine (the message-order lock, the insert) and the audit row. A roll lands whole or answers an
// error, never silently missing (unlike postSystemLine, which is best-effort after its caller's write). After commit:
// message.created (publishSystemLine), so people and agents get it by visibleSql (an agent sees it by its scope: its own
// always, `since_join` from joining, `mentions` only when named, which T1 rolls never do). DMs roll too.
// How to tell it works: tabletop/dice.test.ts (the route, MCP, buckets, the run, hide, the writer grep),
// tabletop/fairness.test.ts (rollFaces' spread), core/lock-order.test.ts, rooms/delete-doors.test.ts.
// SPACES-SPEC TT1 (2026-12-04, 2.1): only at a table. A room whose kind isn't `table` (DMs included) answers 409
// `Dice live at a table. Start one in TABLETOP.` after the membership 404 and before everything else; roll lines already
// stored in workspace rooms stay as they are (tabletop/tables.test.ts).
// TABLETOP-SPEC T2a (2026-12-04), decided: a roll carries no `tableId` and takes no table lock. Since TT1 a roll is made
// only in a table's own room (one table a room), so the room names the table; and a roll changes no table row, so it
// has nothing to serialise against the table's writes (a paused table still rolls, as the spec wants).
// 2026-12-04: the `post` verb is asked twice, before the transaction (the cheap refusal) and again inside it on the
// member row lockLineParties reads FOR SHARE, so a member muted or held to no-post a moment before the roll's
// transaction began is refused (403, the same words) instead of rolling (tabletop/dice-permission-race.test.ts).
// What makes it stale: T3 (`check` rolls built from a sheet: they read the seat's sheet, and may then take the table
// row FOR SHARE between lockLineParties and insertSystemLine), open question 4 (hidden GM rolls with a sealed proof).
import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import {
  DICE_AT_A_TABLE, ROLL_NOT_TEXT, ROLL_REQUIRED, normalDice, diceTotal, facesPerTerm, parseDice, type Actor, type DiceExpr, type MessageView,
} from "@commons/shared";
import { agents } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { ROOM_NOT_FOUND, audit, canonId, requireMember, type Ctx, type RequestMeta } from "../core/common.js";
import { assertCan } from "../core/access.js";
import { limitKey, type Slot } from "../core/limits.js";
import { msOf, nowOf } from "../core/clock.js";
import { kindOf } from "../rooms/service.js";
import { insertSystemLine, lockLineParties, publishSystemLine, systemLineOf } from "../chat/system-lines.js";
import {
  DICE_AGENT, DICE_AGENT_DAY, DICE_OWNER, DICE_OWNER_ROOM, DICE_PERSON, DICE_ROLLS_IN_A_ROW, DICE_ROOM_AGENT, diceRunsOf,
  trailingAgentRolls,
} from "./limits.js";

/**
 * Every die of the roll, one crypto.randomInt(1, sides + 1) each: one array per term, in order (advantage and
 * disadvantage roll their one d20 twice). The only code in the API that makes a face.
 */
export function rollFaces(expr: DiceExpr): number[][] {
  return expr.terms.map((t) => Array.from({ length: facesPerTerm(expr, t) }, () => randomInt(1, t.sides + 1)));
}

/** The body's `dice`: required, text, a roll by the shared grammar (400 with its sentence otherwise). */
function diceOf(raw: unknown): DiceExpr {
  if (raw === undefined || raw === null) throw new HttpError(400, ROLL_REQUIRED);
  if (typeof raw !== "string") throw new HttpError(400, ROLL_NOT_TEXT);
  const parsed = parseDice(raw);
  if (!parsed.ok) throw new HttpError(400, parsed.error);
  return parsed.dice;
}

const NO_SLOT: Slot = { failed: (err) => { throw err; }, done: () => {} };

/**
 * One roll counted before it is made (tabletop/limits.ts): a person in dice.person, whose committed roll resets the
 * room's dice run; an agent in its own, its owner's and the room's buckets together (each checked before any is
 * counted) and in the dice run (the 21st in a row is "Waiting for a person"). A Ctx without limits counts nothing.
 */
async function reserveRoll(ctx: Ctx, actor: Actor, roomId: string): Promise<Slot> {
  const limits = ctx.limits;
  if (!limits) return NO_SLOT;
  const runs = diceRunsOf(limits, () => msOf(ctx));
  if (actor.type !== "agent") {
    const slot = limits.hit(DICE_PERSON, limitKey({ person: actor.id, room: roomId }));
    return { ...slot, done: () => runs.reset(roomId) };
  }
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const ownerId = row?.ownerId ?? actor.id; // a missing row can't roll (membership), but never share a bucket by accident
  if (runs.needsSeed(roomId)) runs.seed(roomId, await trailingAgentRolls(ctx.db, roomId, DICE_ROLLS_IN_A_ROW));
  runs.check(roomId);
  const slot = limits.take([
    { bucket: DICE_AGENT, key: limitKey({ agent: actor.id, room: roomId }) },
    { bucket: DICE_AGENT_DAY, key: limitKey({ agent: actor.id }) },
    { bucket: DICE_OWNER_ROOM, key: limitKey({ owner: ownerId, room: roomId }) },
    { bucket: DICE_ROOM_AGENT, key: limitKey({ room: roomId }) },
    { bucket: DICE_OWNER, key: limitKey({ owner: ownerId }) },
  ]);
  const undo = runs.count(roomId);
  return {
    failed: (err) => {
      undo();
      return slot.failed(err);
    },
    done: () => {},
  };
}

/**
 * POST /rooms/:id/rolls {dice} → 201 MessageView (the line), and MCP roll_dice. See the header for every answer.
 * Unknown body keys are the route's 400 (an MCP call's arguments are the tool's strict schema).
 */
export async function rollDice(
  ctx: Ctx, actor: Actor, roomId: string, input: { dice?: unknown }, meta: RequestMeta,
): Promise<MessageView> {
  const { room, member } = await requireMember(ctx.db, canonId(roomId), actor);
  // SPACES-SPEC TT1 (2.1): dice live at a table. After the room rule (an outsider learns nothing of the room's kind),
  // before the verb and the dice: a workspace room or a DM never rolls, whoever asks and whatever they write.
  if (kindOf(room) !== "table") throw new HttpError(409, DICE_AT_A_TABLE);
  await assertCan(ctx.db, member, "post", nowOf(ctx));
  const expr = diceOf(input?.dice);
  const dice = normalDice(expr);
  const slot = await reserveRoll(ctx, actor, room.id);
  let done: Awaited<ReturnType<typeof insertSystemLine>>;
  try {
    done = await ctx.db.transaction(async (tx) => {
      // `post` is asked again here, on the member row read under the room lock: a mute (or post taken away) that
      // committed after the check above is refused the same way, 403, before any face is rolled.
      const found = await lockLineParties(tx, room.id, actor, [], () => new HttpError(404, ROOM_NOT_FOUND), { verb: "post", now: nowOf(ctx) });
      const rolls = rollFaces(expr); // after every check, before the insert: a refused roll consumes nothing
      const total = diceTotal(expr, rolls)!;
      const system = systemLineOf({ kind: "dice.rolled", dice, rolls, total });
      const out = await insertSystemLine(tx, ctx, { roomId: room.id, actor, system }, found);
      await audit(tx, ctx, actor, "dice.roll", meta, room.id, `message:${out.row.id}`);
      return out;
    });
  } catch (err) {
    slot.failed(err);
    throw err;
  }
  slot.done();
  return publishSystemLine(ctx, actor, done.row, done.written);
}
