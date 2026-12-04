// What: SPACES-SPEC 2.3, every place on the API that lists rooms says which kind it wants (TT1). Counted: (1) GET /rooms
// (`?kind=workspace` is the web's WORK list, `?kind=table` TABLETOP's; no filter lists both, each row with its `kind`,
// which agents and MCP list_rooms keep; a bad kind is 400); (2) GET /rooms/public (BROWSE ROOMS and Home's WHAT'S HOT and
// NEW ROOMS ask nothing and get workspace rooms only, in both sorts; `?kind=table` is TABLETOP's PUBLIC TABLES, each row
// with its `tableId`); (3) a profile's ROOMS (workspace only; tables wait for the PLAY tab); (4) the admin numbers (rooms
// made, split by kind); (5) DMs stay workspace (a DM is in the workspace list, never the table list). The web's three
// (the room list's filter, the live re-read, Home's YOUR ROOMS) are apps/web tests (tables.test.ts there).
// Why: a table is a room (spec 1.1), so without these filters a table would show in WORK, BROWSE, Home and profiles.
// How to tell it works: `npm test -w apps/api -- kinds`.
// What makes it stale: a new place that lists rooms (add it here and to SPACES-SPEC 2.3), a third room kind.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey, PersonProfile, PublicRoomsPage, RoomSummary, SiteNumbers, TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { SiteNumbersCache } from "../beta/numbers.js";
import { mcpCall } from "../testing/mcp.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let clockMs = Date.now();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000),
    siteNumbers: new SiteNumbersCache({ now: () => clockMs }),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const ids = (rows: { id: string }[]) => rows.map((r) => r.id);

/** Host H with: a private and a public workspace room, a private and a public table, and a DM with friend F (who is in all). */
async function world() {
  const h = await person(app, unique("Host"));
  const f = await person(app, unique("Friend"));
  const room = async (name: string, visibility: "private" | "public") => {
    const res = await h.req("POST", "rooms", { name, visibility });
    expect(res.statusCode, res.body).toBe(201);
    return res.json().id as string;
  };
  const table = async (name: string, visibility: "private" | "public") => {
    const res = await h.req("POST", "tables", { name, visibility });
    expect(res.statusCode, res.body).toBe(201);
    return res.json() as TableView;
  };
  const work = await room(unique("workroom"), "private");
  const square = await room(unique("square"), "public");
  const secret = await table(unique("Night Watch"), "private");
  const open = await table(unique("Open Road"), "public");
  for (const id of [work, square, secret.roomId, open.roomId]) {
    const code = (await h.req("POST", `rooms/${id}/invites`, {})).json().code as string;
    expect((await f.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
  }
  const dm = await h.req("POST", "dms", { userId: f.id });
  expect(dm.statusCode, dm.body).toBeLessThan(300);
  return { h, f, work, square, secret, open, dm: dm.json().id as string };
}

describe("every room list keeps the kinds apart (SPACES-SPEC 2.3)", () => {
  it("(1) GET /rooms: ?kind=workspace never has a table, ?kind=table never a workspace room or DM; none lists both with kind", async () => {
    const w = await world();
    for (const who of [w.h, w.f]) {
      const workspace = (await who.req("GET", "rooms?kind=workspace")).json() as RoomSummary[];
      expect(ids(workspace).sort()).toEqual([w.work, w.square, w.dm].sort());
      expect(workspace.every((r) => r.kind === "workspace" && r.tableId === undefined)).toBe(true);
      const tablesList = (await who.req("GET", "rooms?kind=table")).json() as RoomSummary[];
      expect(ids(tablesList).sort()).toEqual([w.secret.roomId, w.open.roomId].sort());
      expect(tablesList.map((r) => [r.kind, r.tableId]).sort()).toEqual([["table", w.secret.id], ["table", w.open.id]].sort());
      const all = (await who.req("GET", "rooms")).json() as RoomSummary[];
      expect(ids(all).sort()).toEqual([...ids(workspace), ...ids(tablesList)].sort());
      expect(all.find((r) => r.id === w.dm)).toMatchObject({ dm: true, kind: "workspace" }); // (5) a DM stays workspace
    }
    for (const bad of ["dm", "TABLE", ""]) expect((await w.h.req("GET", `rooms?kind=${bad}`)).statusCode, bad).toBe(400);
  });

  it("(1) an agent's GET /rooms and MCP list_rooms list both kinds, each with its kind; ?kind filters for agents too", async () => {
    const w = await world();
    const made = await w.h.req("POST", "agents", { name: unique("Lister") });
    const a = made.json() as CreatedAgentKey;
    for (const id of [w.work, w.secret.roomId]) expect((await w.h.req("POST", `rooms/${id}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    const rest = await app.inject({ method: "GET", url: "/api/v1/rooms", headers: { authorization: `Bearer ${a.key}` } });
    expect((rest.json() as RoomSummary[]).map((r) => [r.id, r.kind]).sort()).toEqual([[w.work, "workspace"], [w.secret.roomId, "table"]].sort());
    const one = await app.inject({ method: "GET", url: "/api/v1/rooms?kind=table", headers: { authorization: `Bearer ${a.key}` } });
    expect(ids(one.json())).toEqual([w.secret.roomId]);
    const tool = await mcpCall(app, a.key, "list_rooms");
    expect(tool.isError).toBe(false);
    const listed = JSON.parse(tool.text) as RoomSummary[] | { rooms: RoomSummary[] };
    const rows = Array.isArray(listed) ? listed : listed.rooms;
    expect(rows.map((r) => [r.id, r.kind]).sort()).toEqual([[w.work, "workspace"], [w.secret.roomId, "table"]].sort());
  });

  it("(2) GET /rooms/public: no kind (BROWSE, Home's WHAT'S HOT and NEW ROOMS) is workspace only in both sorts; kind=table is public tables with tableId", async () => {
    const w = await world();
    const stranger = await person(app, unique("Stranger"));
    for (const q of ["?limit=100", "?sort=active&limit=100", "?sort=new&limit=100", "?kind=workspace&limit=100"]) {
      const page = (await stranger.req("GET", `rooms/public${q}`)).json() as PublicRoomsPage;
      expect(ids(page.rooms), q).toContain(w.square);
      expect(ids(page.rooms), q).not.toContain(w.open.roomId);
      expect(ids(page.rooms), q).not.toContain(w.secret.roomId);
      expect(page.rooms.every((r) => r.tableId === undefined), q).toBe(true);
    }
    for (const q of ["?kind=table&limit=100", "?kind=table&sort=new&limit=100"]) {
      const page = (await stranger.req("GET", `rooms/public${q}`)).json() as PublicRoomsPage;
      expect(ids(page.rooms), q).toContain(w.open.roomId);
      expect(ids(page.rooms), q).not.toContain(w.square);
      expect(ids(page.rooms), q).not.toContain(w.secret.roomId); // private tables never list
      expect(page.rooms.find((r) => r.id === w.open.roomId)).toMatchObject({ tableId: w.open.id, joined: false });
    }
    expect((await stranger.req("GET", "rooms/public?kind=nope")).statusCode).toBe(400);
  });

  it("(3) a profile's ROOMS lists workspace rooms only (a shared or public table never shows there)", async () => {
    const w = await world();
    const page = (await w.f.req("GET", `users/${w.h.id}/profile`)).json() as PersonProfile;
    const listed = page.rooms.map((r) => r.id);
    expect(listed).toContain(w.work);
    expect(listed).toContain(w.square);
    expect(listed).not.toContain(w.secret.roomId);
    expect(listed).not.toContain(w.open.roomId);
    expect(listed).not.toContain(w.dm);
  });

  it("(4) the admin numbers split rooms made by kind: rooms counts workspace rooms, tables counts tables", async () => {
    const admin = await person(app, unique("Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const read = async () => {
      clockMs += 120_000; // past the answer cache
      const res = await admin.req("GET", "admin/numbers");
      expect(res.statusCode, res.body).toBe(200);
      return res.json() as SiteNumbers;
    };
    const made = (d: SiteNumbers["rooms"]) => d.madePerDay.reduce((s, x) => s + x.count, 0);
    const before = await read();
    await world(); // 2 workspace rooms (1 public), 2 tables (1 public), 1 DM
    const after = await read();
    expect(after.rooms.live - before.rooms.live).toBe(2);
    expect(after.rooms.public - before.rooms.public).toBe(1);
    expect(made(after.rooms) - made(before.rooms)).toBe(2);
    expect(after.tables.live - before.tables.live).toBe(2);
    expect(after.tables.public - before.tables.public).toBe(1);
    expect(after.tables.private - before.tables.private).toBe(1);
    expect(made(after.tables) - made(before.tables)).toBe(2);
    expect(after.dms.total - before.dms.total).toBe(1);
  });
});
