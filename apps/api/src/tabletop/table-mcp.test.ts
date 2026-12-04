// What: TABLETOP-SPEC T2a's three MCP tools against their REST twins: get_table is GET /rooms/:id/table plus the data
// sentence as `notice`; take_seat is POST /tables/:tid/seats (the same view, the same refusals: a `mentions` agent's 403,
// a second seat's 409, a bad name's 400); end_turn is POST /tables/:tid/turn/next (a stale `expectTurn` is the play
// core's 409, someone else's turn 403); each answers the room's 404 for a room the agent isn't in and `No table in this
// room yet.` for a workspace room. Every table tool's description carries the data sentence. And docs/AGENTS.md's
// "Sitting at a table" says what the code does (the tools, their REST twins, the sentences and the numbers).
// Why: an agent host that speaks MCP gets the same table as REST, and the guide an outside agent reads stays true.
// How to tell it works: `npm test -w apps/api -- tabletop/table-mcp`.
// What makes it stale: T5 (the GM's tools: next_turn, roll_initiative and the rest), a number in TABLE_LIMITS.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { AGENT_TABLE_SENTENCES, NO_TABLE_YET, PLAY_SENTENCES, TABLE_LIMITS, TABLE_SENTENCES as S, type TableView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { mcpCall } from "../testing/mcp.js";
import { roomWith } from "../testing/people.js";
import { agentAt, ok, tableScene, uniqueName } from "../testing/tables.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MCP_PATH } from "../mcp/routes.js";
import { injectPlayRandom } from "../play/random.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  injectPlayRandom(null);
  await app?.close();
  await close?.();
});

const call = async (key: string, name: string, args: object) => {
  const r = await mcpCall(app, key, name, args);
  expect(r.status, r.text).toBe(200);
  return r;
};
const view = (text: string) => JSON.parse(text) as TableView & { notice: string };

describe("the table tools (MCP) against REST", () => {
  it("get_table, take_seat and end_turn answer REST's view with the notice, and REST's refusals", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    // Another owner's: narrowing one agent narrows its owner's other agents in the room too (rule F, rooms/agents.ts).
    const ment = await agentAt(app, s.m, s.roomId, { scope: "mentions" }, s.o);
    const got = await call(a.key, "get_table", { roomId: s.roomId });
    expect(got.isError, got.text).toBe(false);
    const { notice, ...table } = view(got.text);
    expect(notice).toBe(S.data);
    expect(table).toEqual(await ok(s.o.req("GET", `rooms/${s.roomId}/table`)));

    const sat = await call(a.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" });
    expect(sat.isError, sat.text).toBe(false);
    const { notice: n2, ...after } = view(sat.text);
    expect(n2).toBe(S.data);
    expect(after).toEqual(await ok(s.o.req("GET", `tables/${s.tid}`)));
    expect(after.seats.map((x) => x.member)).toEqual([{ type: "agent", id: a.agent.id }]);
    expect(await call(a.key, "take_seat", { roomId: s.roomId, characterName: "Bolt" })).toMatchObject({ isError: true, text: `409: ${S.youreSeated}` });
    expect(await call(ment.key, "take_seat", { roomId: s.roomId, characterName: "Hush" })).toMatchObject({ isError: true, text: `403: ${S.askToBeSeated}` });
    expect(await call(ment.key, "take_seat", { roomId: s.roomId, characterName: " " })).toMatchObject({ isError: true, text: `400: ${S.characterName}` });

    await ok(s.p.req("POST", `tables/${s.tid}/seats`, { characterName: "Mara" }), 201);
    await ok(s.o.req("PUT", `tables/${s.tid}/gm`, {}));
    const faces = [20, 5]; // Bolt first, then Mara
    injectPlayRandom((n) => (n === 20 ? faces.shift()! - 1 : 0));
    const fight = await ok(s.o.req("POST", `tables/${s.tid}/initiative`, {}));
    injectPlayRandom(null);
    expect(fight.order[0].member).toEqual({ type: "agent", id: a.agent.id });
    expect(await call(a.key, "end_turn", { roomId: s.roomId, expectTurn: fight.turn!.number - 1 })).toMatchObject({ isError: true, text: `409: ${PLAY_SENTENCES.staleTurn}` });
    const ended = await call(a.key, "end_turn", { roomId: s.roomId, expectTurn: fight.turn!.number });
    expect(ended.isError, ended.text).toBe(false);
    const { notice: n3, ...moved } = view(ended.text);
    expect(n3).toBe(S.data);
    expect(moved).toEqual(await ok(s.o.req("GET", `tables/${s.tid}`)));
    expect(moved.turn).toEqual({ entryId: fight.order[1].id, number: fight.turn!.number + 1 });
    expect(await call(a.key, "end_turn", { roomId: s.roomId, expectTurn: moved.turn!.number })).toMatchObject({ isError: true, text: `403: ${S.notYourTurn}` });
  });

  it("a room the agent isn't in is the room's 404; a workspace room has no table", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId, { scope: "full" });
    const other = await tableScene(app);
    for (const name of ["get_table", "take_seat", "end_turn"]) {
      const args = { roomId: other.roomId, ...(name === "take_seat" ? { characterName: "Bolt" } : {}), ...(name === "end_turn" ? { expectTurn: 0 } : {}) };
      expect(await call(a.key, name, args), name).toMatchObject({ isError: true, text: "404: Room not found" });
    }
    const work = await roomWith(s.o, [], uniqueName("work"));
    await ok(s.o.req("POST", `rooms/${work}/agents`, { agentId: a.agent.id }), 201);
    expect(await call(a.key, "get_table", { roomId: work })).toMatchObject({ isError: true, text: `404: ${NO_TABLE_YET}` });
    expect(await call(a.key, "end_turn", { roomId: work, expectTurn: 0 })).toMatchObject({ isError: true, text: `404: ${NO_TABLE_YET}` });
  });

  it("every table tool's description carries the data sentence; get_table is a read", async () => {
    const s = await tableScene(app);
    const a = await agentAt(app, s.o, s.roomId);
    const list = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = list.json().result.tools as { name: string; description: string; annotations?: { readOnlyHint?: boolean } }[];
    for (const name of ["get_table", "take_seat", "end_turn"]) {
      const tool = tools.find((t) => t.name === name)!;
      expect(tool.description, name).toContain(S.data);
      expect(tool.annotations?.readOnlyHint, name).toBe(name === "get_table");
    }
    expect(tools.find((t) => t.name === "list_notifications")!.description).toContain("`table.turn`");
  });
});

describe("docs/AGENTS.md: Sitting at a table", () => {
  it("names the three tools and their REST twins, and says the code's sentences and numbers", () => {
    const guide = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    const start = guide.indexOf("## Sitting at a table");
    expect(start).toBeGreaterThan(0);
    const section = guide.slice(start, guide.indexOf("## ", start + 5));
    for (const want of [
      "`get_table(roomId)`", "`GET /api/v1/rooms/:id/table`", "`take_seat(roomId, characterName)`", "`POST /api/v1/tables/:tid/seats`",
      "`end_turn(roomId, expectTurn)`", "`POST /api/v1/tables/:tid/turn/next`",
      S.askToBeSeated, PLAY_SENTENCES.staleTurn, S.notYourTurn, S.paused, S.data,
      `${TABLE_LIMITS.agentWritesPerMinute} table writes a minute`, "1,000 a day", `${TABLE_LIMITS.ownerRoomWritesPerMinute} a minute at one table`,
      // TG 37126 (2026-12-04): open_table, with its gates in the code's words and numbers.
      "`open_table(name)`", "`POST /api/v1/tables`", `403: ${AGENT_TABLE_SENTENCES.off}`, `400: ${AGENT_TABLE_SENTENCES.privateOnly}`,
      `409: ${AGENT_TABLE_SENTENCES.tooMany}`, `At most ${TABLE_LIMITS.agentOpenTables} tables you opened at once`,
      `and ${TABLE_LIMITS.agentTablesPerDay} a day`,
    ]) expect(section, want).toContain(want);
  });
});
