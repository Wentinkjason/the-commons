// What: SPACES-SPEC TT1's web rules as plain functions (no React): whether a room gets dice (`diceShown`: a table room,
// never a DM or a workspace room), where an address of a table room goes (`tableRedirect`: `/r/<id>[/...]` of a table
// is always its `/tabletop/<tid>`, spec 2.2), finding a table room by its short id (`tableRoomOf`), the shell's room
// lists read per kind (`loadRoomLists`: GET /rooms?kind=workspace, then ?kind=table, one list with both, each row
// carrying its kind), and the room WORK may remember (`rememberable`).
// Why: "a workspace list must never show a table and vice versa"; every view takes its rows through roomsOfKind
// (packages/shared tables.ts) and these, so the rule is tested once (tabletop-rules.test.ts) and the browser check
// (e2e/tabletop.mjs) sees it on screen.
// How to tell it works: `npm test -w apps/web` (tabletop-rules.test.ts).
// What makes it stale: T2a (the turn strip, YOUR TURN), a third room kind.
import { normalShortId, roomKindOf, roomsOfKind, type RoomKind, type RoomSummary } from "@commons/shared";
import type { CommonsApi } from "../api/client";

/** Dice in the composer: only at a table (SPACES-SPEC 2.1). A DM is never a table. */
export function diceShown(room: { kind?: RoomKind; dm?: boolean }): boolean {
  return roomKindOf(room) === "table" && !room.dm;
}

/** A table room's workspace address (`/r/<id>`, `/r/<id>/board...`) goes to its table page; anything else stays. */
export function tableRedirect(pathname: string, room: { id: string; kind?: RoomKind; tableId?: string } | undefined): string | undefined {
  if (!room || roomKindOf(room) !== "table" || !room.tableId) return undefined;
  return pathname === `/r/${room.id}` || pathname.startsWith(`/r/${room.id}/`) ? `/tabletop/${room.tableId}` : undefined;
}

/** The table room whose short id this is (any case, Crockford's reading), from the shell's list. */
export function tableRoomOf<R extends RoomSummary>(rooms: readonly R[] | undefined, tid: string | undefined): R | undefined {
  const id = normalShortId(tid);
  if (!id || !rooms) return undefined;
  return roomsOfKind(rooms, "table").find((r) => r.tableId === id);
}

/**
 * The shell's rooms, read per kind (spec 2.3: WORK's list asks `?kind=workspace`, TABLETOP's `?kind=table`): one list,
 * workspace rooms first, every row saying its kind. Views split it with roomsOfKind, never by position.
 */
export async function loadRoomLists(api: Pick<CommonsApi, "listRooms">): Promise<RoomSummary[]> {
  const [work, tables] = await Promise.all([api.listRooms("workspace"), api.listRooms("table")]);
  return [...roomsOfKind(work, "workspace"), ...roomsOfKind(tables, "table")];
}

/** WORK's "last room" (spine-state.ts) remembers workspace rooms only: a table page is TABLES', never WORK's. */
export function rememberable(pathname: string, room: { kind?: RoomKind } | undefined): boolean {
  return !!room && roomKindOf(room) === "workspace" && pathname.startsWith("/r/");
}
