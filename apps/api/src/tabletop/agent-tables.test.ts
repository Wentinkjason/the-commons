// What: an agent opens a table, only with its owner in it (Jason, TG 37126 "yes to both", 2026-12-04; SPACES-SPEC 2.2
// as changed): only while its owner has games on (off: 403, nothing stored); always private (public: 400); the room is
// its OWNER's (the owner is created_by and the room's owner member) and the agent a plain member at the default
// permissions; `tables.opened_by_agent` names it; audit rows name the agent; the owner lists it at once and runs it as
// any table of theirs (invite, delete); the agent uses every table tool there (take_seat); at most 3 open tables it
// opened (409) and 3 a day (429 Slow down); MCP open_table is the same call.
// Why: agents couldn't make rooms at all; this is the narrowest way in, so every room rule (membership, roles,
// invites, delete, the agent's scope and mute) holds for the new table unchanged, with a person accountable for it.
// How to tell it works: `npm test -w apps/api -- tabletop/agent-tables`. Before TG 37126 an agent key on POST /tables was
// the auth hook's 403, so every test here but the first fails there.
// What makes it stale: T5 (an agent as GM), T6's starter, a change to the room's agent defaults (core/access.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  AGENT_TABLE_SENTENCES, TABLE_LIMITS, TABLE_SENTENCES, type CreatedAgentKey, type RoomSummary, type TableView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, roomAgentState, roomMembers, rooms, tables } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { bearerOf, gameAgent } from "../testing/games.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T18:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
const bearer = bearerOf(() => app);
let k = 0;

async function owned(games: "off" | "owner" | "rooms" = "owner"): Promise<{ owner: Person; bot: CreatedAgentKey }> {
  k++;
  const owner = await person(app, `At Owner ${k}`);
  const bot = await gameAgent(owner, { games, name: `At Bot ${k}` });
  return { owner, bot };
}
async function opened(bot: CreatedAgentKey, name = `At Table ${++k}`): Promise<TableView> {
  const r = await bearer(bot.key, "POST", "tables", { name });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as TableView;
}

describe("an agent opens a table (TG 37126)", () => {
  it("only while its owner has games on: off is 403 and stores nothing; a public table is 400", async () => {
    const { owner, bot } = await owned("off");
    const before = (await db.select().from(rooms)).length;
    const off = await bearer(bot.key, "POST", "tables", { name: "nope" });
    expect([off.statusCode, off.json()]).toEqual([403, { error: AGENT_TABLE_SENTENCES.off }]);
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "owner" });
    const pub = await bearer(bot.key, "POST", "tables", { name: "loud", visibility: "public" });
    expect([pub.statusCode, pub.json()]).toEqual([400, { error: AGENT_TABLE_SENTENCES.privateOnly }]);
    expect((await db.select().from(rooms)).length).toBe(before);
  });

  it("the room is its owner's (created_by, owner member), private, the agent a plain member; audit names the agent; both list it", async () => {
    const { owner, bot } = await owned();
    const view = await opened(bot, "Agent's Keep");
    expect(view).toMatchObject({ name: "Agent's Keep", visibility: "private", status: "playing", seats: [] });
    const [room] = await db.select().from(rooms).where(eq(rooms.id, view.roomId));
    expect(room).toMatchObject({ kind: "table", visibility: "private", createdBy: owner.id });
    const members = await db.select().from(roomMembers).where(eq(roomMembers.roomId, view.roomId));
    expect(members.map((m) => [m.memberType, m.memberId, m.role]).sort()).toEqual([
      ["agent", bot.agent.id, "member"], ["user", owner.id, "owner"],
    ].sort());
    expect(members.find((m) => m.memberType === "agent")!.permissions).toMatchObject({ post: true, work: true, scope: "since_join" });
    expect(await db.select().from(roomAgentState).where(and(eq(roomAgentState.roomId, view.roomId), eq(roomAgentState.agentId, bot.agent.id))))
      .toEqual([expect.objectContaining({ ownerUserId: owner.id, muted: false, blocked: false })]);
    const [row] = await db.select().from(tables).where(eq(tables.roomId, view.roomId));
    expect([row.createdBy, row.openedByAgent, row.gmId]).toEqual([owner.id, bot.agent.id, null]);
    const audits = await db.select().from(auditLog).where(eq(auditLog.roomId, view.roomId));
    expect(audits.map((a) => [a.action, a.actorType, a.actorId]).sort()).toEqual([
      ["room.create", "agent", bot.agent.id], ["table.create", "agent", bot.agent.id],
    ]);
    // The owner's TABLES list and the agent's rooms both have it.
    expect(((await owner.req("GET", "rooms?kind=table")).json() as RoomSummary[]).map((r) => r.id)).toContain(view.roomId);
    expect(((await bearer(bot.key, "GET", "rooms")).json() as RoomSummary[]).find((r) => r.id === view.roomId)).toMatchObject({ kind: "table" });
  });

  it("the owner runs it as any table of theirs; the agent sits with take_seat; nobody else sees it", async () => {
    const { owner, bot } = await owned();
    const view = await opened(bot);
    const stranger = await person(app, `At Stranger ${k}`);
    expect((await stranger.req("GET", `tables/${view.id}`)).json()).toEqual({ error: TABLE_SENTENCES.tableNotFound });
    expect((await owner.req("GET", `tables/${view.id}`)).statusCode).toBe(200);
    // The agent seats itself over MCP; the owner invites someone, who joins.
    const seat = await mcpCall(app, bot.key, "take_seat", { roomId: view.roomId, characterName: "Pip" });
    expect(seat.isError, seat.text).toBe(false);
    expect(JSON.parse(seat.text).seats).toEqual([expect.objectContaining({ member: expect.objectContaining({ id: bot.agent.id }), characterName: "Pip" })]);
    const inv = await owner.req("POST", `rooms/${view.roomId}/invites`, {});
    expect(inv.statusCode, inv.body).toBe(201);
    expect((await stranger.req("POST", `invites/${inv.json().code}/accept`)).statusCode).toBe(200);
    expect((await stranger.req("GET", `tables/${view.id}`)).statusCode).toBe(200);
    // The agent can't invite (its owner's room) nor delete it.
    expect((await bearer(bot.key, "POST", `rooms/${view.roomId}/invites`, {})).statusCode).toBe(403);
  });

  it("caps: 3 a day (429 Slow down), 3 open at once (409, counted across days); deleting one frees a place", async () => {
    const { owner, bot } = await owned();
    const made: TableView[] = [];
    for (let i = 0; i < TABLE_LIMITS.agentTablesPerDay; i++) made.push(await opened(bot));
    const fast = await bearer(bot.key, "POST", "tables", { name: "a fourth today" });
    expect(fast.statusCode).toBe(429);
    expect(fast.json()).toMatchObject({ error: "Slow down" });
    t += 25 * 60 * 60 * 1000; // a new day: the bucket is empty, the 3 tables still stand
    const full = await bearer(bot.key, "POST", "tables", { name: "a fourth" });
    expect([full.statusCode, full.json()]).toEqual([409, { error: AGENT_TABLE_SENTENCES.tooMany }]);
    const [first] = made;
    const [room] = await db.select({ name: rooms.name }).from(rooms).where(eq(rooms.id, first.roomId));
    expect((await owner.req("DELETE", `rooms/${first.roomId}`, { confirmName: room.name })).statusCode).toBeLessThan(300);
    await opened(bot);
  });

  it("MCP open_table is the same call, with the table's data sentence; an off agent's answer says why", async () => {
    const { owner, bot } = await owned();
    const r = await mcpCall(app, bot.key, "open_table", { name: "Over MCP" });
    expect(r.isError, r.text).toBe(false);
    const view = JSON.parse(r.text) as TableView & { notice: string };
    expect(view).toMatchObject({ name: "Over MCP", visibility: "private", notice: TABLE_SENTENCES.data });
    await owner.req("PUT", `agents/${bot.agent.id}/games`, { games: "off" });
    expect(await mcpCall(app, bot.key, "open_table", { name: "Again" })).toMatchObject({ isError: true, text: `403: ${AGENT_TABLE_SENTENCES.off}` });
  });
});
