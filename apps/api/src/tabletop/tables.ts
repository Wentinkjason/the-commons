// What: SPACES-SPEC TT1 (research folder `people-and-agents-platform/SPACES-SPEC.md` 1.1, 2.2), a TABLETOP table's
// shell. createTable is POST /tables {name, visibility?}: ONE transaction makes the room (kind `table`, the name as the
// room's name, private unless `public`), the maker as its owner, and the `tables` row with its short id; audit
// `room.create` and `table.create`; after commit the maker's `member.joined`, as POST /rooms does (so every open tab
// subscribes the new room). getTable is GET /tables/:tid (the short id), getRoomTable GET /rooms/:id/table.
// Why: a table is a room of kind `table`, so every room rule (membership, roles, invites, agent scopes and mute, the live
// hub, soft delete and restore) holds for it unchanged; TABLETOP-SPEC T2a builds seats and turns on this shell.
// Agents read the table view of a table room they are a member of, whatever their scope (spec 2.2's changed rule 6:
// the view is current state, not history).
// Changed 2026-12-04 (Jason, TG 37126; SPACES-SPEC 2.2): an AGENT may open a table, only with its owner in it. The
// narrowest path, so no access rule needs a new case: the room is its OWNER's (the owner is `created_by`, the room's
// owner member, accountable, and the one who invites, opens it to everyone or deletes it), always private (a public
// one is 400 privateOnly), and the agent joins as a plain member with the default permissions, exactly as if its owner
// had brought it in (a room_agent_state row, `since_join`, which reaches everything in a room it joined at its making).
// It is not the game master (no agent holds that seat until T5) and not seated (take_seat, with a character's name).
// `tables.opened_by_agent` names it, for its cap. Gates: its owner's games setting not off (403 off: the same switch
// that lets it challenge; one switch for "my agent may start games"), 3 tables it opened whose rooms still exist
// (409 tooMany, counted under its owner's users row lock, as an agent's challenge), 3 a day (bucket table.open.agent).
// Audit rows name the agent as actor; after commit both member.joined events go out (the owner's tabs list and
// subscribe the room at once: that is how the owner hears of it) and agent.access, as an add does.
// How it answers: 401 signed out (the auth hook); 400 TABLE_NAME_PROBLEM (blank or past 80), the room name's character
// refusals, `Unknown field: <key>`;
// GET /tables/:tid: 404 `Table not found`, one body and one query for an unknown or malformed id, a table whose room is
// deleted, and a table in a room the caller isn't in; GET /rooms/:id/table: 404 `Room not found` (the room rule), 404
// `No table in this room yet.` for a workspace room.
// How to tell it works: tabletop/tables.test.ts (every answer above, the room's kind, one transaction), tabletop/
// kinds.test.ts (every room list keeps the kinds apart), tabletop/agent-tables.test.ts (TG 37126), rooms/delete-doors
// .test.ts (a deleted table room), core/route-table.test.ts.
// TABLETOP-SPEC T2a (2026-12-04): every answer here is the whole TableView (tabletop/view.ts: status, seats, the GM seat,
// the turn order); the two reads are tabletop/service.ts readTable (the same one query for GET /tables/:tid, the same
// two 404s for GET /rooms/:id/table). A new table starts `playing`, empty, round 0, rev 1. DELETE /tables/:tid is not
// built: a table lives and goes with its room (the room's delete, restore and purge), one table a room being structural.
// What makes it stale: T6's `starter`, a rename of rooms (the table's name is the room's), owner decision 6 changing,
// T5 (an agent holding the GM seat: an agent's own table could seat it there).
import { randomBytes } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  AGENT_TABLE_SENTENCES, NEW_MEMBER_NOTIFY, ROOM_NAME_MAX, TABLE_LIMITS, TABLE_NAME_PROBLEM, shortIdFromBytes,
  type Actor, type CreateTableRequest, type RoomMember, type RoomVisibility, type TableView,
} from "@commons/shared";
import { agents, roomAgentState, roomMembers, rooms, tables, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { announceAgentAccess, audit, memberView, publish, type Ctx, type RequestMeta } from "../core/common.js";
import { DEFAULT_AGENT_PERMISSIONS, toPermissionsJson } from "../core/access.js";
import { limitKey, reservePersonWrite, type Slot } from "../core/limits.js";
import { isBlankText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { roomNameProblem } from "../rooms/service.js";
import { readTable } from "./service.js";
import { TABLE_OPEN_AGENT } from "./limits.js";
import { toTableView, type TableRow } from "./view.js";

/** POST /tables. See the header. */
export async function createTable(ctx: Ctx, actor: Actor, input: CreateTableRequest, meta: RequestMeta): Promise<TableView> {
  // TG 37126: an agent opens one only while its owner has games on, and only a private one.
  let opener: { id: string; ownerUserId: string } | undefined;
  if (actor.type === "agent") {
    const [a] = await ctx.db.select({ id: agents.id, ownerUserId: agents.ownerUserId, status: agents.status, games: agents.games })
      .from(agents).where(eq(agents.id, actor.id)).limit(1);
    if (!a || a.status !== "active" || a.games === "off") throw new HttpError(403, AGENT_TABLE_SENTENCES.off);
    if (input.visibility !== undefined && input.visibility !== "private") throw new HttpError(400, AGENT_TABLE_SENTENCES.privateOnly);
    opener = { id: a.id, ownerUserId: a.ownerUserId };
  }
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (isBlankText(name) || name.length > ROOM_NAME_MAX) throw new HttpError(400, TABLE_NAME_PROBLEM);
  const badChars = roomNameProblem(name);
  if (badChars) throw new HttpError(400, badChars);
  const visibility: RoomVisibility = !opener && input.visibility === "public" ? "public" : "private";
  // The room's owner: the maker, or the agent's owner (the person accountable for it).
  const owner = opener ? opener.ownerUserId : actor.id;
  // Decision 9 (2026-12-04): a person's table is a new room, counted with their POST /rooms (PERSON_LIMITS.roomsPerHour).
  const slot: Slot | undefined = opener ? ctx.limits.hit(TABLE_OPEN_AGENT, limitKey({ agent: opener.id })) : reservePersonWrite(ctx, actor, "rooms");
  let made: { view: TableView; joined: RoomMember[]; roomId: string };
  try {
    made = await ctx.db.transaction(async (tx) => {
      if (opener) {
        // The cap, counted alone under the owner's users row (as an agent's challenge), then the agent read again FOR
        // SHARE so a delete, suspend or games-off that committed meanwhile counts, and one in flight waits for this.
        await tx.select({ id: users.id }).from(users).where(eq(users.id, owner)).for("update");
        const [still] = await tx.select({ status: agents.status, games: agents.games }).from(agents).where(eq(agents.id, opener.id)).for("share");
        if (!still || still.status !== "active" || still.games === "off") throw new HttpError(403, AGENT_TABLE_SENTENCES.off);
        const [{ n }] = await tx.select({ n: sql<number>`count(*)::int`.mapWith(Number) }).from(tables)
          .innerJoin(rooms, eq(rooms.id, tables.roomId))
          .where(and(eq(tables.openedByAgent, opener.id), isNull(rooms.deletedAt)));
        if (n >= TABLE_LIMITS.agentOpenTables) throw new HttpError(409, AGENT_TABLE_SENTENCES.tooMany);
      }
      const [room] = await tx
        .insert(rooms)
        .values({ name, visibility, createdBy: owner, createdAt: stamp(ctx), kind: "table" })
        .returning();
      const [member] = await tx
        .insert(roomMembers)
        .values({ roomId: room.id, memberType: "user", memberId: owner, role: "owner", joinedAt: stamp(ctx) })
        .returning();
      const members = [member];
      if (opener) {
        // As addAgentToRoom with no state here yet: its own row at the defaults, then its member row.
        await tx.insert(roomAgentState).values({
          roomId: room.id, agentId: opener.id, ownerUserId: owner, ...DEFAULT_AGENT_PERMISSIONS, setBy: null, at: stamp(ctx),
        });
        const [agentMember] = await tx
          .insert(roomMembers)
          .values({
            roomId: room.id, memberType: "agent", memberId: opener.id, role: "member",
            permissions: toPermissionsJson(DEFAULT_AGENT_PERMISSIONS), joinedAt: stamp(ctx),
            notify: NEW_MEMBER_NOTIFY.agent, // beta card #20 (2026-12-07): a new agent member starts at `mentions`
          })
          .returning();
        members.push(agentMember);
      }
      let table: TableRow | undefined;
      const made = stamp(ctx);
      for (let attempt = 0; attempt < 8 && !table; attempt++) {
        [table] = await tx
          .insert(tables)
          .values({
            shortId: shortIdFromBytes(randomBytes(5)), roomId: room.id, createdBy: owner, createdAt: made,
            // T2a: a new table's last change is its making. One stamp for all three (2026-12-04): stamp() hands out a new
            // microsecond per call, so three calls could straddle a millisecond and lastPlayedAt read back 1 ms after
            // createdAt (tables.test.ts "201 TableView" failed once under the full suite, ship 29's gates).
            updatedAt: made, lastPlayedAt: made,
            ...(opener ? { openedByAgent: opener.id } : {}),
          })
          .onConflictDoNothing({ target: tables.shortId })
          .returning();
      }
      if (!table) throw new Error("createTable: no free short id after 8 tries"); // 2^40 ids: never, short of a broken random source
      await audit(tx, ctx, actor, "room.create", meta, room.id, `room:${room.id}`);
      await audit(tx, ctx, actor, "table.create", meta, room.id, `table:${table.id}`);
      const view = toTableView({ table, room: { id: room.id, name: room.name, visibility: room.visibility }, seats: [], turns: [], arena: null });
      const joined: RoomMember[] = [];
      for (const m of members) joined.push(await memberView(tx, m));
      return { view, joined, roomId: room.id };
    });
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
  // After commit, as createRoom: the owner's tabs and devices subscribe the new room and list it (for an agent's table,
  // that is how its owner sees it at once); the agent's join is announced as an add's is.
  for (const data of made.joined) {
    await publish(ctx, { event: "member.joined", roomId: made.roomId, data, at: nowOf(ctx).toISOString() });
  }
  if (opener) await announceAgentAccess(ctx, opener.id, "membership", made.roomId);
  return made.view;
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
