// What: SPACES-SPEC TT1 (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.1, 2.2), a TABLETOP table's
// shell. createTable is POST /tables {name, visibility?}: ONE transaction makes the room (kind `table`, the name as the
// room's name, private unless `public`), the maker as its owner, and the `tables` row with its short id; audit
// `room.create` and `table.create`; after commit the maker's `member.joined`, as POST /rooms does (so every open tab
// subscribes the new room). getTable is GET /tables/:tid (the short id), getRoomTable GET /rooms/:id/table.
// Why: a table is a room of kind `table`, so every room rule (membership, roles, invites, agent scopes and mute, the live
// hub, soft delete and restore) holds for it unchanged; TABLETOP-SPEC T2a builds seats and turns on this shell.
// People only start tables (T2a: "Agents don't start tables"); agents read the table view of a table room they are a
// member of, whatever their scope (spec 2.2's changed rule 6: the view is current state, not history).
// How it answers: 401 signed out (the auth hook); 403 for an agent key on POST (default deny; TABLES_PEOPLE_ONLY behind
// it); 400 TABLE_NAME_PROBLEM (blank or past 80), the room name's character refusals, `Unknown field: <key>`;
// GET /tables/:tid: 404 `Table not found`, one body and one query for an unknown or malformed id, a table whose room is
// deleted, and a table in a room the caller isn't in; GET /rooms/:id/table: 404 `Room not found` (the room rule), 404
// `No table in this room yet.` for a workspace room.
// How to tell it works: tabletop/tables.test.ts (every answer above, the room's kind, one transaction), tabletop/
// kinds.test.ts (every room list keeps the kinds apart), rooms/delete-doors.test.ts (a deleted table room), core/
// route-table.test.ts.
// TABLETOP-SPEC T2a (2026-12-04): every answer here is the whole TableView (tabletop/view.ts: status, seats, the GM seat,
// the turn order); the two reads are tabletop/service.ts readTable (the same one query for GET /tables/:tid, the same
// two 404s for GET /rooms/:id/table). A new table starts `playing`, empty, round 0, rev 1. DELETE /tables/:tid is not
// built: a table lives and goes with its room (the room's delete, restore and purge), one table a room being structural.
// What makes it stale: T6's `starter`, a rename of rooms (the table's name is the room's), owner decision 6 changing.
import { randomBytes } from "node:crypto";
import {
  ROOM_NAME_MAX, TABLE_NAME_PROBLEM, TABLES_PEOPLE_ONLY, shortIdFromBytes,
  type Actor, type CreateTableRequest, type RoomVisibility, type TableView,
} from "@commons/shared";
import { roomMembers, rooms, tables } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, memberView, publish, type Ctx, type RequestMeta } from "../core/common.js";
import { isBlankText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { roomNameProblem } from "../rooms/service.js";
import { readTable } from "./service.js";
import { toTableView, type TableRow } from "./view.js";

/** POST /tables. See the header. */
export async function createTable(ctx: Ctx, actor: Actor, input: CreateTableRequest, meta: RequestMeta): Promise<TableView> {
  if (actor.type !== "user") throw new HttpError(403, TABLES_PEOPLE_ONLY); // the auth hook's default deny answers first
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (isBlankText(name) || name.length > ROOM_NAME_MAX) throw new HttpError(400, TABLE_NAME_PROBLEM);
  const badChars = roomNameProblem(name);
  if (badChars) throw new HttpError(400, badChars);
  const visibility: RoomVisibility = input.visibility === "public" ? "public" : "private";
  const { view, joined, roomId } = await ctx.db.transaction(async (tx) => {
    const [room] = await tx
      .insert(rooms)
      .values({ name, visibility, createdBy: actor.id, createdAt: stamp(ctx), kind: "table" })
      .returning();
    const [member] = await tx
      .insert(roomMembers)
      .values({ roomId: room.id, memberType: actor.type, memberId: actor.id, role: "owner", joinedAt: stamp(ctx) })
      .returning();
    let table: TableRow | undefined;
    for (let attempt = 0; attempt < 8 && !table; attempt++) {
      [table] = await tx
        .insert(tables)
        .values({
          shortId: shortIdFromBytes(randomBytes(5)), roomId: room.id, createdBy: actor.id, createdAt: stamp(ctx),
          updatedAt: stamp(ctx), lastPlayedAt: stamp(ctx), // T2a: a new table's last change is its making
        })
        .onConflictDoNothing({ target: tables.shortId })
        .returning();
    }
    if (!table) throw new Error("createTable: no free short id after 8 tries"); // 2^40 ids: never, short of a broken random source
    await audit(tx, ctx, actor, "room.create", meta, room.id, `room:${room.id}`);
    await audit(tx, ctx, actor, "table.create", meta, room.id, `table:${table.id}`);
    const view = toTableView({ table, room: { id: room.id, name: room.name, visibility: room.visibility }, seats: [], turns: [] });
    return { view, joined: await memberView(tx, member), roomId: room.id };
  });
  // After commit, as createRoom: the maker's other tabs and devices subscribe the new room and list it.
  await publish(ctx, { event: "member.joined", roomId, data: joined, at: nowOf(ctx).toISOString() });
  return view;
}

/**
 * GET /tables/:tid. One query whatever the id names (the table, its live room and the caller's member row together), so
 * an unknown id, a deleted room and a room the caller isn't in are one answer in one read (the timing-twin rule); the
 * seats and the turn order are read only after it found the table.
 */
export async function getTable(ctx: Ctx, actor: Actor, rawTid: string): Promise<TableView> {
  return readTable(ctx, actor, { tid: rawTid });
}

/** GET /rooms/:id/table: the room rule first (404 Room not found), then 404 NO_TABLE_YET for a workspace room. */
export async function getRoomTable(ctx: Ctx, actor: Actor, roomId: string): Promise<TableView> {
  return readTable(ctx, actor, { roomId });
}
