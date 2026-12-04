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
// What makes it stale: TABLETOP-SPEC T2a (seats, GM, turns join TableView; DELETE /tables/:tid; `starter` in T6), a
// rename of rooms (the table's name is the room's), owner decision 6 changing.
import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import {
  NO_TABLE_YET, ROOM_NAME_MAX, TABLE_NAME_PROBLEM, TABLE_NOT_FOUND, TABLES_PEOPLE_ONLY, normalShortId, shortIdFromBytes,
  type Actor, type CreateTableRequest, type RoomVisibility, type TableView,
} from "@commons/shared";
import { roomMembers, rooms, tables } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, memberView, publish, requireMember, type Ctx, type RequestMeta } from "../core/common.js";
import { isBlankText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { kindOf, roomNameProblem, toVisibility } from "../rooms/service.js";

function toView(t: { shortId: string; createdAt: Date }, room: { id: string; name: string; visibility: string }): TableView {
  return {
    id: t.shortId, roomId: room.id, name: room.name,
    visibility: toVisibility(room.visibility as "private" | "invite" | "public"), createdAt: t.createdAt.toISOString(),
  };
}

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
    let table: { id: string; shortId: string; createdAt: Date } | undefined;
    for (let attempt = 0; attempt < 8 && !table; attempt++) {
      [table] = await tx
        .insert(tables)
        .values({ shortId: shortIdFromBytes(randomBytes(5)), roomId: room.id, createdBy: actor.id, createdAt: stamp(ctx) })
        .onConflictDoNothing({ target: tables.shortId })
        .returning({ id: tables.id, shortId: tables.shortId, createdAt: tables.createdAt });
    }
    if (!table) throw new Error("createTable: no free short id after 8 tries"); // 2^40 ids: never, short of a broken random source
    await audit(tx, ctx, actor, "room.create", meta, room.id, `room:${room.id}`);
    await audit(tx, ctx, actor, "table.create", meta, room.id, `table:${table.id}`);
    return { view: toView(table, room), joined: await memberView(tx, member), roomId: room.id };
  });
  // After commit, as createRoom: the maker's other tabs and devices subscribe the new room and list it.
  await publish(ctx, { event: "member.joined", roomId, data: joined, at: nowOf(ctx).toISOString() });
  return view;
}

/**
 * GET /tables/:tid. One query whatever the id names (the table, its live room and the caller's member row together), so
 * an unknown id, a deleted room and a room the caller isn't in are one answer in one read (the timing-twin rule).
 */
export async function getTable(ctx: Ctx, actor: Actor, rawTid: string): Promise<TableView> {
  const tid = normalShortId(rawTid);
  if (!tid) throw new HttpError(404, TABLE_NOT_FOUND);
  const [row] = await ctx.db
    .select({ shortId: tables.shortId, createdAt: tables.createdAt, roomId: rooms.id, name: rooms.name, visibility: rooms.visibility })
    .from(tables)
    .innerJoin(rooms, and(eq(rooms.id, tables.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    ))
    .where(eq(tables.shortId, tid))
    .limit(1);
  if (!row) throw new HttpError(404, TABLE_NOT_FOUND);
  return toView(row, { id: row.roomId, name: row.name, visibility: row.visibility });
}

/** GET /rooms/:id/table: the room rule first (404 Room not found), then 404 NO_TABLE_YET for a workspace room. */
export async function getRoomTable(ctx: Ctx, actor: Actor, roomId: string): Promise<TableView> {
  const { room } = await requireMember(ctx.db, canonId(roomId), actor);
  if (kindOf(room) !== "table") throw new HttpError(404, NO_TABLE_YET);
  const [t] = await ctx.db.select({ shortId: tables.shortId, createdAt: tables.createdAt }).from(tables).where(eq(tables.roomId, room.id)).limit(1);
  if (!t) throw new HttpError(404, NO_TABLE_YET); // a table room always has its row (one transaction); a guard only
  return toView(t, room);
}
