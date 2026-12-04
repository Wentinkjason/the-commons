// What: TABLETOP-SPEC T2a's table view (packages/shared TableView) and where it is built from: the `tables` row, its
// room (the table's name is the room's), its seats and its turn entries (partsOf, in their orders: seats as they sat,
// entries by position). publishTable sends `game.state` {roomId, data: TableView} to the room after a committed change,
// with the table's unit meta beside it (tableMeta), which the hub's "game." hook (tabletop/live.ts) asks for.
// Why: one builder for every answer and event, so REST, MCP and the socket show the same table; the view is the same
// for every reader in the room (nothing in it depends on who reads), so one event serves people and agents alike.
// How to tell it works: tabletop/table.test.ts (every answer's shape), tabletop/table-live.test.ts (the event).
// What makes it stale: T3 (a seat's sheetRev), T4 (the table's docs), T5 (the GM brief), a field added to TableView.
import { and, asc, eq, isNull } from "drizzle-orm";
import type { TableSeat, TableStatus, TableView, TurnEntry } from "@commons/shared";
import type { Db } from "../db/index.js";
import { rooms, tables, tableSeats, tableTurns } from "../db/schema.js";
import { publish, type Ctx, type Tx } from "../core/common.js";
import type { UnitVisibilityMeta } from "../core/access.js";
import { nowOf } from "../core/clock.js";

export type TableRow = typeof tables.$inferSelect;
export type SeatRow = typeof tableSeats.$inferSelect;
export type TurnRow = typeof tableTurns.$inferSelect;
/** What the view needs of the table's room. */
export interface TableRoom { id: string; name: string; visibility: string }
export interface TableState { table: TableRow; room: TableRoom; seats: SeatRow[]; turns: TurnRow[] }

/** The table's seats (in the order they sat) and its turn entries (first to last). */
export async function partsOf(db: Db | Tx, tableId: string): Promise<{ seats: SeatRow[]; turns: TurnRow[] }> {
  const seats = await db.select().from(tableSeats).where(eq(tableSeats.tableId, tableId))
    .orderBy(asc(tableSeats.joinedAt), asc(tableSeats.memberType), asc(tableSeats.memberId));
  const turns = await db.select().from(tableTurns).where(eq(tableTurns.tableId, tableId)).orderBy(asc(tableTurns.position), asc(tableTurns.id));
  return { seats, turns };
}

/** The whole state of one table whose room is not deleted, read without locks (after a commit), or null. */
export async function loadState(db: Db | Tx, tableId: string): Promise<TableState | null> {
  const [row] = await db
    .select({ table: tables, room: { id: rooms.id, name: rooms.name, visibility: rooms.visibility } })
    .from(tables)
    .innerJoin(rooms, and(eq(rooms.id, tables.roomId), isNull(rooms.deletedAt)))
    .where(eq(tables.id, tableId))
    .limit(1);
  return row ? { ...row, ...(await partsOf(db, tableId)) } : null;
}

const seatView = (s: SeatRow): TableSeat => ({
  member: { type: s.memberType, id: s.memberId }, characterName: s.characterName, seatedAt: s.joinedAt.toISOString(),
});

const entryView = (e: TurnRow): TurnEntry => ({
  id: e.id,
  kind: e.kind as TurnEntry["kind"],
  ...(e.memberType && e.memberId ? { member: { type: e.memberType, id: e.memberId } } : {}),
  ...(e.label !== null ? { label: e.label } : {}),
  modifier: e.modifier,
  ...(e.initiative !== null ? { initiative: e.initiative } : {}),
  ...(e.roll !== null ? { roll: e.roll } : {}),
});

/** The table as every reader in its room sees it (packages/shared TableView). */
export function toTableView(s: TableState): TableView {
  const t = s.table;
  const current = t.turnEntryId ? s.turns.find((e) => e.id === t.turnEntryId) : undefined;
  return {
    id: t.shortId,
    roomId: s.room.id,
    name: s.room.name,
    visibility: s.room.visibility === "public" ? "public" : "private",
    createdAt: t.createdAt.toISOString(),
    status: t.status as TableStatus,
    ...(t.gmType && t.gmId ? { gm: { type: t.gmType, id: t.gmId } } : {}),
    seats: s.seats.map(seatView),
    order: s.turns.map(entryView),
    round: t.round,
    ...(current ? { turn: { entryId: current.id, number: t.turnNumber } } : {}),
    rev: t.rev,
    lastPlayedAt: (t.lastPlayedAt ?? t.createdAt).toISOString(),
  };
}

/**
 * The table's unit meta (core/access.ts UnitVisibilityMeta): made when, by whom, and the agents a person addressed it
 * to (seated by someone else, or handed the GM seat by a person: rule 6's address). SPACES-SPEC 2.2 makes the view
 * visible to every agent member of a table room whatever its scope, so the hook (tabletop/live.ts) asks only that the
 * meta is there: a `game.state` published without it reaches no agent. T3's sheets will read `addressed` too.
 */
export function tableMeta(s: TableState): UnitVisibilityMeta {
  const addressed = s.seats
    .filter((x) => x.memberType === "agent" && !(x.seatedByType === "agent" && x.seatedById === x.memberId))
    .map((x) => `agent:${x.memberId}`);
  if (s.table.gmType === "agent" && s.table.gmId && s.table.gmAddressed) addressed.push(`agent:${s.table.gmId}`);
  return { createdAt: s.table.createdAt, creatorKey: `user:${s.table.createdBy}`, addressed: [...new Set(addressed)] };
}

/** After commit: `game.state` {TableView} to the table's room, with its meta. Best-effort, as every live event. */
export async function publishTable(ctx: Pick<Ctx, "bus" | "now">, s: TableState): Promise<void> {
  await publish(ctx, { event: "game.state", roomId: s.room.id, data: toTableView(s), at: nowOf(ctx).toISOString() }, tableMeta(s));
}
