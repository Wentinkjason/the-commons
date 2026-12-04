// What: SPACES-SPEC TT1 (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.1, 2.1-2.3), the TABLETOP
// space's contract: a room's kind (`workspace` or `table`), the table view and its create request, the sentences the
// API answers with, and the pure rules every room list uses to keep the kinds apart (`roomsOfKind`, `tableHref`).
// Why: the owner wants the workspace to stay the workspace and play to have its own space (TG 36902/36904); a table is
// a room of kind `table` (so every room rule holds), and the cost is that every place that lists rooms must say which
// kind it wants. One function here is what the web's lists filter through, so "a workspace list never shows a table"
// is one rule with one test.
// How to tell it works: `npm test -w packages/shared` (test/tables.test.ts); the API's tabletop/tables.test.ts; the
// browser check apps/web/e2e/tabletop.mjs.
// What makes it stale: TABLETOP-SPEC T2a (seats, the GM seat, turns and rounds join TableView), a third room kind (add
// it to ROOM_KINDS and to the rooms_kind CHECK in apps/api/src/db/schema.ts), owner decision 6 changing (one table a
// room is structural now).
// (Type-only import from ./index.js: index re-exports this file, and a value import would make a cycle.)
import type { RoomVisibility } from "./index.js";

/** The kinds a room can be (rooms.kind). Every room made before TT1, every POST /rooms room and every DM is `workspace`. */
export const ROOM_KINDS = ["workspace", "table"] as const;
export type RoomKind = (typeof ROOM_KINDS)[number];
export const isRoomKind = (v: unknown): v is RoomKind => typeof v === "string" && (ROOM_KINDS as readonly string[]).includes(v);

/**
 * GET /api/v1/tables/:tid, GET /api/v1/rooms/:id/table, POST /api/v1/tables (201). `id` is the table's short id (8
 * Crockford characters, its address `/tabletop/:id`); `name` is its room's name (one place to rename). TT1's table is an
 * empty shell: TABLETOP-SPEC T2a adds seats, the GM seat, the turn order and the round.
 */
export interface TableView {
  id: string;
  roomId: string;
  name: string;
  visibility: RoomVisibility;
  createdAt: string;
}

/** POST /api/v1/tables. People only. A table is private unless the request says public (as a room is). */
export interface CreateTableRequest { name: string; visibility?: RoomVisibility }

export const TABLE_NOT_FOUND = "Table not found";
export const NO_TABLE_YET = "No table in this room yet.";
/** POST /rooms/:id/rolls and MCP roll_dice in a room whose kind isn't `table` (DMs included): SPACES-SPEC 2.1. */
export const DICE_AT_A_TABLE = "Dice live at a table. Start one in TABLETOP.";
export const TABLE_NAME_PROBLEM = "Name the table (1 to 80 characters).";
export const TABLES_PEOPLE_ONLY = "Only people start tables";
/** MCP roll_dice's added sentence (SPACES-SPEC 2.1). */
export const ROLL_ONLY_AT_A_TABLE = "Only at a table (a TABLETOP room).";

/** A room's kind, reading a missing one as `workspace` (a list from before TT1 has none; every room then was one). */
export const roomKindOf = (r: { kind?: RoomKind }): RoomKind => r.kind ?? "workspace";

/** The rooms of one kind, in the list's order. Every room list on the web filters through this (spec 2.3). */
export function roomsOfKind<R extends { kind?: RoomKind }>(rooms: readonly R[], kind: RoomKind): R[] {
  return rooms.filter((r) => roomKindOf(r) === kind);
}

/** A table room's page (`/tabletop/:tid`), or undefined for a workspace room or a table room without its id. */
export function tableHref(r: { kind?: RoomKind; tableId?: string }): string | undefined {
  return roomKindOf(r) === "table" && r.tableId ? `/tabletop/${r.tableId}` : undefined;
}
