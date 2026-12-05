// What: TABLETOP-SPEC T2a "Leaving the room empties seats". dropMember(tx, ctx, by, seats) is called EXPLICITLY beside
// each releaseSeat call on main (boards/release.ts's five callers: leaveRoom in rooms/service.ts; removeRoomAgent,
// updateRoomAgent's block and updateRoomSettings' policy `off` in rooms/agents.ts; deleteAgent in agents/service.ts),
// right after it, in the same transaction: the member's seat, its turn entry and the game master's seat at the table in
// that room go, and its table_recap_seen row (T4). If the entry held the turn, the turn moves to the next entry that
// stays (past the last: round + 1; none left: the fight ends), and whoever holds it now gets the `table.turn` notice.
// After commit, announceDropped sends each changed table's `game.state` and the notices. Plus removeEntries, the turn
// order's one removal rule, which the routes (leave a seat, unseat, remove an NPC) use too.
// Why: a seat is a room member's; a member gone for good must not keep a seat, a turn or the GM seat (rule 4: leaving
// the room loses the seat). Not a generic delete hook: each exit names it, as each names releaseSeat. A soft room delete
// (rooms/delete.ts) is NOT an exit and never calls it: the members are parked and a restore brings the table back whole.
// Mute is not an exit either: a muted member keeps their seats (every table write of theirs is 403, core/access.ts).
// No line is posted for a turn an exit moved: a line's author must be a member of the room, and the leaver no longer
// is; the notice (people and agents: it ends an agent's wait) and `game.state` tell the table instead.
// LOCK ORDER (core/common.ts step 3d): every caller already holds the room FOR UPDATE (step 1), its agent and member rows
// (steps 2-3) and, through releaseSeat, the board rows (3b). dropMember then takes the tables rows of those rooms FOR
// UPDATE in one statement ordered by id (only table rooms have one), so two exits can't cross, and no table write of the
// room is in flight (each takes the room FOR KEY SHARE first). Nothing of steps 1-3 after it; the notification rows it
// writes are step-4 rows (their foreign keys land on users and agents rows: see "outside the chain").
// How to tell it works: tabletop/exits.test.ts (every exit; a soft delete and restore; mute keeps the seat),
// core/lock-order.test.ts ("a member leaving a table").
// What makes it stale: M1's removeMember and M3's suspend and ban (they call dropMember beside releaseSeat when they
// land, with their tests), T4 (the GM agent's unit_mentions rows on the table's docs go here too).
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Actor, SeatMember } from "@commons/shared";
import { rooms, tableRecapSeen, tables, tableSeats, tableTurns } from "../db/schema.js";
import type { Ctx, Tx } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { noticeTurn, settleTurns, type TurnSubject } from "../play/turn-notice.js";
import { loadState, partsOf, publishTable, type TableRow, type TurnRow } from "./view.js";
import { arenaExit } from "./arena-exit.js"; // HEX-ARENA-SPEC: a leaver's hero is out of a running arena

/** The table's turn subject for the play core's notices: kind `table.turn`, one row per member per table. */
export const tableTurnSubject = (t: Pick<TableRow, "id">): TurnSubject => ({ kind: "table.turn", subjectKey: "tableId", subjectId: t.id });

/** The member an entry is (a seat's), or undefined (an NPC's). */
export const entryMember = (e: TurnRow | undefined): SeatMember | undefined =>
  e?.kind === "seat" && e.memberType && e.memberId ? { type: e.memberType, id: e.memberId } : undefined;

/** What taking entries out of the order did to the turn. */
export interface Removal {
  /** The tables row's new turn fields when the turn moved (absent when it didn't). */
  patch?: Pick<TableRow, "turnEntryId" | "turnNumber" | "round">;
  /** The entry whose turn it now is, when the turn moved to one (null: the fight ended, nobody left). */
  holder?: TurnRow | null;
}

/**
 * Take the entries `gone` out of the table's order, in the caller's transaction (it holds the table row): their rows
 * go, the rest close up (positions 0..n-1). If one held the turn, the turn moves to the next entry that stays, in the
 * old order (past the last: the first, round + 1); with none left the fight ends (no turn). Either way the turn number
 * grows by one, so a stale END TURN is refused.
 */
export async function removeEntries(tx: Tx, table: TableRow, turns: readonly TurnRow[], gone: ReadonlySet<string>): Promise<Removal> {
  if (!gone.size) return {};
  await tx.delete(tableTurns).where(and(eq(tableTurns.tableId, table.id), inArray(tableTurns.id, [...gone])));
  const keep = turns.filter((e) => !gone.has(e.id));
  for (let i = 0; i < keep.length; i++) {
    if (keep[i].position !== i) await tx.update(tableTurns).set({ position: i }).where(eq(tableTurns.id, keep[i].id));
  }
  if (!table.turnEntryId || !gone.has(table.turnEntryId)) return {};
  const at = turns.findIndex((e) => e.id === table.turnEntryId);
  const after = turns.slice(at + 1).find((e) => !gone.has(e.id));
  const wrapped = after ? undefined : keep[0];
  const holder = after ?? wrapped ?? null;
  return {
    patch: { turnEntryId: holder?.id ?? null, turnNumber: table.turnNumber + 1, round: wrapped ? table.round + 1 : table.round },
    holder,
  };
}

/** One member leaving one room (the shape boards/release.ts's releaseSeat takes too). */
export interface Leaving { roomId: string; member: Actor }
/** A table an exit changed: published after the caller's commit by announceDropped. */
export interface Dropped { tableId: string; notes: NotificationRow[] }

const isOne = (m: SeatMember) => (t: SeatMember | undefined) => !!t && t.type === m.type && t.id === m.id;

/**
 * In the caller's transaction, right after its releaseSeat (see the header). `by` is who caused it (the leaver, or whoever
 * removed them). Returns the tables that changed, for announceDropped after commit.
 */
export async function dropMember(tx: Tx, ctx: Ctx, by: Actor, leaving: readonly Leaving[]): Promise<Dropped[]> {
  if (!leaving.length) return [];
  // Only a table room has a table: a plain read of the rooms the caller already holds, so a workspace exit takes no
  // table lock at all.
  const roomIds = (await tx.select({ id: rooms.id }).from(rooms)
    .where(and(inArray(rooms.id, [...new Set(leaving.map((l) => l.roomId))]), eq(rooms.kind, "table")))).map((r) => r.id).sort();
  if (!roomIds.length) return [];
  // The table lock of every room's table, in id order, one statement (LOCK ORDER step 3d).
  const locked = await tx.select().from(tables).where(inArray(tables.roomId, roomIds)).orderBy(asc(tables.id)).for("update");
  const out: Dropped[] = [];
  for (const t of locked) {
    const who = leaving.filter((l) => l.roomId === t.roomId).map((l) => l.member);
    const mine = (m: SeatMember | undefined) => who.some((w) => isOne(w)(m));
    const byMember = or(...who.map((w) => and(eq(tableRecapSeen.memberType, w.type), eq(tableRecapSeen.memberId, w.id))));
    await tx.delete(tableRecapSeen).where(and(eq(tableRecapSeen.tableId, t.id), byMember)); // T4's rows: none before T4
    const { seats, turns, arena } = await partsOf(tx, t.id);
    const seatsGone = seats.filter((s) => mine({ type: s.memberType, id: s.memberId }));
    const entriesGone = new Set(turns.filter((e) => mine(entryMember(e))).map((e) => e.id));
    const gmGone = t.gmType && t.gmId ? mine({ type: t.gmType, id: t.gmId }) : false;
    if (!seatsGone.length && !entriesGone.size && !gmGone) continue;
    if (seatsGone.length) {
      await tx.delete(tableSeats).where(and(eq(tableSeats.tableId, t.id), or(...seatsGone.map((s) => and(
        eq(tableSeats.memberType, s.memberType), eq(tableSeats.memberId, s.memberId),
      )))));
    }
    const removal = await removeEntries(tx, t, turns, entriesGone);
    // HEX-ARENA-SPEC: their heroes are out of a running arena (a fight and an arena never run at once, so at most one of
    // the two moves the turn).
    const exit = await arenaExit(tx, ctx, t, arena, seatsGone.map((s) => ({ type: s.memberType, id: s.memberId })));
    const arenaTurn = exit?.delta ? t.turnNumber + exit.delta : undefined;
    await tx.update(tables).set({
      ...(removal.patch ?? {}),
      ...(arenaTurn !== undefined ? { turnNumber: arenaTurn } : {}),
      ...(gmGone ? { gmType: null, gmId: null, gmAddressed: false } : {}),
      rev: sql`${tables.rev} + 1`, updatedAt: stamp(ctx), lastPlayedAt: stamp(ctx),
    }).where(eq(tables.id, t.id));
    let notes: NotificationRow[] = [];
    if (removal.patch) {
      await settleTurns(tx, ctx, tableTurnSubject(t));
      const next = entryMember(removal.holder ?? undefined);
      if (next) notes = await noticeTurn(tx, ctx, by, next, tableTurnSubject(t), removal.patch.turnNumber);
    } else if (arenaTurn !== undefined) {
      await settleTurns(tx, ctx, tableTurnSubject(t));
      if (exit?.turnTo) notes = await noticeTurn(tx, ctx, by, exit.turnTo, tableTurnSubject(t), arenaTurn);
    }
    out.push({ tableId: t.id, notes });
  }
  return out;
}

/** After the caller's commit: each changed table's `game.state` and its notices. Best-effort, as every live event. */
export async function announceDropped(ctx: Ctx, dropped: readonly Dropped[]): Promise<void> {
  for (const d of dropped) {
    try {
      await publishCreated(ctx, d.notes);
      const s = await loadState(ctx.db, d.tableId);
      if (s) await publishTable(ctx, s);
    } catch {
      /* live delivery is best-effort: an open table page reads again on reconnect */
    }
  }
}
