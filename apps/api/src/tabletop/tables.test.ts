// What: SPACES-SPEC TT1's table shell through the app (in-memory PGlite, app.inject, no port): POST /tables makes a room
// of kind `table` with the maker as owner and its `tables` row in one transaction (a failing step stores nothing), with
// audit rows `room.create` and `table.create`, private unless asked; its refusals (signed out, an agent key, a blank or
// long name, bad characters, an unknown field, a bad visibility); GET /tables/:tid (any letter case, Crockford's I/L/O
// reading) and its one 404 for unknown, malformed, not-a-member and deleted; GET /rooms/:id/table for people and for an
// agent in the room whatever its scope (spec 2.2's rule 6 for table rooms), and its two 404s; rolls work at a table and
// nowhere else (the workspace and DM half is tabletop/dice.test.ts); a table room is still a room (invite, join when
// public, leave, members); roll lines already stored in a workspace room still read back.
// Why: a table is a room of kind `table`, so every room rule holds for it; these pin the doors TT1 adds.
// How to tell it works: `npm test -w apps/api -- tables`.
// TABLETOP-SPEC T2a (2026-12-04): the view carries the play state now (a new table: playing, empty, round 0, rev 1);
// the seats, GM and turns are tabletop/table.test.ts and its neighbours. DELETE /tables/:tid is not built (the room's).
// What makes it stale: T6's `starter`.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  DICE_AT_A_TABLE, NO_TABLE_YET, TABLE_NAME_PROBLEM, TABLE_NOT_FOUND, type CreatedAgentKey, type Room, type RoomSummary,
  type TableView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages, roomMembers, rooms, tables } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { mcpCall } from "../testing/mcp.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
function bearer(key: string, method: "GET" | "POST", u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
async function makeTable(p: Person, name = unique("The Sunken Library"), visibility?: "private" | "public"): Promise<TableView> {
  const res = await p.req("POST", "tables", { name, ...(visibility ? { visibility } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as TableView;
}
async function agentIn(owner: Person, roomId: string, perms: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Table Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  const add = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  if (Object.keys(perms).length) expect((await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, perms)).statusCode).toBe(200);
  return a;
}

describe("POST /tables", () => {
  it("201 TableView: a room of kind table, the maker its owner, one tables row, private unless asked, two audit rows", async () => {
    const o = await person(app, unique("Maker"));
    const view = await makeTable(o, "  The Sunken Library  ");
    // TABLETOP-SPEC T2a (2026-12-04): the view carries the play state too; a new table is playing, empty, round 0, rev 1.
    expect(Object.keys(view).sort()).toEqual([
      "createdAt", "id", "lastPlayedAt", "name", "order", "rev", "roomId", "round", "seats", "status", "visibility",
    ]);
    expect(view).toMatchObject({ name: "The Sunken Library", visibility: "private", status: "playing", seats: [], order: [], round: 0, rev: 1 });
    expect(view.lastPlayedAt).toBe(view.createdAt);
    expect(view.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    const [room] = await db.select().from(rooms).where(eq(rooms.id, view.roomId));
    expect(room).toMatchObject({ kind: "table", name: "The Sunken Library", visibility: "private", dmKey: null, createdBy: o.id });
    expect(await db.select({ role: roomMembers.role, type: roomMembers.memberType }).from(roomMembers).where(eq(roomMembers.roomId, view.roomId)))
      .toEqual([{ role: "owner", type: "user" }]);
    const [t] = await db.select().from(tables).where(eq(tables.roomId, view.roomId));
    expect(t).toMatchObject({ shortId: view.id, createdBy: o.id });
    expect(t.createdAt.toISOString()).toBe(view.createdAt);
    const rows = await db.select({ action: auditLog.action, target: auditLog.target }).from(auditLog).where(eq(auditLog.roomId, view.roomId));
    expect(rows).toEqual([{ action: "room.create", target: `room:${view.roomId}` }, { action: "table.create", target: `table:${t.id}` }]);
    // The room as its member sees it: kind and table id ride on the room and its summary.
    const got = (await o.req("GET", `rooms/${view.roomId}`)).json() as Room;
    expect(got).toMatchObject({ kind: "table", tableId: view.id, myRole: "owner" });
    expect(((await o.req("GET", "rooms")).json() as RoomSummary[]).find((r) => r.id === view.roomId)).toMatchObject({ kind: "table", tableId: view.id });
    // Public when asked.
    expect((await makeTable(o, unique("Open Road"), "public")).visibility).toBe("public");
  });

  it("refuses: signed out 401, an agent key 403, blank or long names and bad characters 400, unknown fields 400; nothing stored", async () => {
    const o = await person(app, unique("Refused"));
    const before = (await db.select().from(rooms)).length;
    expect((await app.inject({ method: "POST", url: "/api/v1/tables", headers: { "x-commons": "1" }, payload: { name: "x" } })).statusCode).toBe(401);
    const room = await roomWith(o, [], unique("for the agent"));
    const a = await agentIn(o, room);
    expect((await bearer(a.key, "POST", "tables", { name: "agent table" })).statusCode).toBe(403);
    for (const name of ["", "   ", "x".repeat(81)]) {
      const res = await o.req("POST", "tables", { name });
      expect(res.statusCode, name).toBe(400);
      expect(res.json()).toEqual({ error: TABLE_NAME_PROBLEM });
    }
    expect((await o.req("POST", "tables", { name: "x".repeat(80) })).statusCode).toBe(201);
    const rtl = await o.req("POST", "tables", { name: "‮bad" });
    expect(rtl.statusCode).toBe(400);
    expect((await o.req("POST", "tables", {})).statusCode).toBe(400);
    expect((await o.req("POST", "tables", { name: "a", seats: 4 })).json()).toEqual({ error: "Unknown field: seats" });
    expect((await o.req("POST", "tables", { name: "a", visibility: "invite" })).statusCode).toBe(400);
    expect((await db.select().from(rooms)).length).toBe(before + 2); // the agent's workspace room and the 80-character table
  });

  it("one transaction: a tables insert that fails leaves no room, no member row and no audit row", async () => {
    const o = await person(app, unique("Atomic"));
    const before = { rooms: (await db.select().from(rooms)).length, audit: (await db.select().from(auditLog)).length };
    await db.execute(`create or replace function tt1_refuse() returns trigger language plpgsql as $$ begin raise exception 'no tables today'; end $$`);
    await db.execute(`create trigger tt1_refuse before insert on tables for each row execute function tt1_refuse()`);
    try {
      expect((await o.req("POST", "tables", { name: "never" })).statusCode).toBe(500);
    } finally {
      await db.execute(`drop trigger tt1_refuse on tables`);
      await db.execute(`drop function tt1_refuse()`);
    }
    expect((await db.select().from(rooms)).length).toBe(before.rooms);
    expect((await db.select().from(auditLog)).length).toBe(before.audit);
  });
});

describe("GET /tables/:tid and GET /rooms/:id/table", () => {
  it("a member reads it (any letter case, I/L/O read as 1/1/0); unknown, malformed, outsider and left are one 404", async () => {
    const o = await person(app, unique("Host"));
    const p = await person(app, unique("Player"));
    const stranger = await person(app, unique("Stranger"));
    const view = await makeTable(o);
    const inv = (await o.req("POST", `rooms/${view.roomId}/invites`, {})).json().code as string;
    expect((await p.req("POST", `invites/${inv}/accept`)).statusCode).toBe(200);
    expect((await p.req("GET", `tables/${view.id}`)).json()).toEqual(view);
    expect((await p.req("GET", `tables/${view.id.toLowerCase()}`)).json()).toEqual(view);
    expect((await p.req("GET", `rooms/${view.roomId}/table`)).json()).toEqual(view);
    const sameBody = async (who: Person, tid: string) => {
      const res = await who.req("GET", `tables/${encodeURIComponent(tid)}`);
      expect(res.statusCode, tid).toBe(404);
      expect(res.json(), tid).toEqual({ error: TABLE_NOT_FOUND });
    };
    await sameBody(stranger, view.id); // exists, not a member
    await sameBody(o, "ZZZZZZZZ"); // unknown
    await sameBody(o, "nope"); // malformed
    await sameBody(o, "UUUUUUUU"); // U is not Crockford
    // Leaving is losing the table.
    expect((await p.req("DELETE", `rooms/${view.roomId}/members/me`)).statusCode).toBe(204);
    await sameBody(p, view.id);
    expect((await p.req("GET", `rooms/${view.roomId}/table`)).json()).toEqual({ error: "Room not found" });
  });

  it("GET /rooms/:id/table in a workspace room: 404 No table in this room yet.; an outsider gets the room's 404", async () => {
    const o = await person(app, unique("Work"));
    const room = await roomWith(o, [], unique("plain room"));
    const res = await o.req("GET", `rooms/${room}/table`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: NO_TABLE_YET });
    const stranger = await person(app, unique("Outsider"));
    expect((await stranger.req("GET", `rooms/${room}/table`)).json()).toEqual({ error: "Room not found" });
  });

  it("an agent in the table's room reads the table view whatever its scope (spec 2.2 rule 6); an agent outside gets 404", async () => {
    const o = await person(app, unique("Owner"));
    const view = await makeTable(o);
    expect((await o.req("PATCH", `rooms/${view.roomId}/settings`, { agents: { maxPerOwner: 4 } })).statusCode).toBe(200);
    for (const scope of ["full", "since_join", "mentions"]) {
      const a = await agentIn(o, view.roomId, { scope });
      expect((await bearer(a.key, "GET", `tables/${view.id}`)).json(), scope).toEqual(view);
      expect((await bearer(a.key, "GET", `rooms/${view.roomId}/table`)).json(), scope).toEqual(view);
    }
    const elsewhere = await roomWith(o, [], unique("elsewhere"));
    const out = await agentIn(o, elsewhere);
    expect((await bearer(out.key, "GET", `tables/${view.id}`)).json()).toEqual({ error: TABLE_NOT_FOUND });
  });
});

describe("a table room is a room", () => {
  it("rolls work at a table (people, agents, MCP), and a roll line already stored in a workspace room still reads back", async () => {
    const o = await person(app, unique("Roller"));
    const view = await makeTable(o);
    const res = await o.req("POST", `rooms/${view.roomId}/rolls`, { dice: "2d6+3" });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().system).toMatchObject({ kind: "dice.rolled", dice: "2d6+3" });
    const a = await agentIn(o, view.roomId, { scope: "full" });
    expect((await bearer(a.key, "POST", `rooms/${view.roomId}/rolls`, { dice: "1d20" })).statusCode).toBe(201);
    expect(await mcpCall(app, a.key, "roll_dice", { roomId: view.roomId, dice: "1d4" })).toMatchObject({ isError: false });

    // A roll line from before TT1 (T1a let any room roll) in a workspace room: untouched, still read as a roll.
    const work = await roomWith(o, [], unique("old dice room"));
    const [line] = await db.insert(messages).values({
      roomId: work, authorType: "user", authorId: o.id, kind: "system", body: "rolled 1d20: 7 = 7",
      system: { kind: "dice.rolled", dice: "1d20", rolls: [[7]], total: 7 }, createdAt: new Date(),
    }).returning();
    const page = (await o.req("GET", `rooms/${work}/messages`)).json() as { messages: { id: string; system?: unknown }[] };
    expect(page.messages.find((m) => m.id === line.id)?.system).toMatchObject({ kind: "dice.rolled", total: 7 });
    expect((await o.req("POST", `rooms/${work}/rolls`, { dice: "1d20" })).json()).toEqual({ error: DICE_AT_A_TABLE });
  });

  it("invites, joining a public table, the member list and leaving work as in any room; the joiner's room says table", async () => {
    const o = await person(app, unique("Public Host"));
    const p = await person(app, unique("Joiner"));
    const view = await makeTable(o, unique("Open Road"), "public");
    const joined = await p.req("POST", `rooms/${view.roomId}/join`);
    expect(joined.statusCode, joined.body).toBe(200);
    expect(joined.json()).toMatchObject({ kind: "table", tableId: view.id, myRole: "member" });
    expect(((await o.req("GET", `rooms/${view.roomId}/members`)).json() as { id: string }[]).map((m) => m.id).sort()).toEqual([o.id, p.id].sort());
    expect((await p.req("DELETE", `rooms/${view.roomId}/members/me`)).statusCode).toBe(204);
    const still = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, view.roomId), eq(roomMembers.memberId, p.id)));
    expect(still).toEqual([]);
  });
});
