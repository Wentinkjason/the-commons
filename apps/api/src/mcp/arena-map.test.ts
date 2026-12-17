// What: MCP get_arena_map (Beta card #50, "Arena maps as docs: the real grid of any map, ready to draw on"): an agent
// reads a map's real grid (every hex labelled col,row and axial q,r, spawns and blocked hexes marked) and pastes it into
// a doc with create_doc; read_doc gives the grid back. The grid itself is tested in packages/shared
// test/arena-map-grid.test.ts; here, the door: the answer is arenaMapGrid's, it needs no room, a wrong map is refused.
// How to tell it works: every test here passes. Before card #50, get_arena_map was an unknown tool.
// What makes it stale: maps moving to the database, or the doc tools' shapes changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ARENA_MAPS, arenaMapGrid, type CreatedAgentKey, type Doc } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let app: ReturnType<typeof buildApp>;
let close: () => Promise<void>;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, limits: { ...PEOPLE_UNLIMITED, "agent.calls": 1_000_000 } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: `Map Bot ${++n}` })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  return made;
}
async function tool<T = any>(key: string, name: string, args: object): Promise<T> {
  const r = await mcpCall(app, key, name, args);
  expect(r.isError, `${name}: ${r.text}`).toBe(false);
  return JSON.parse(r.text) as T;
}

describe("get_arena_map (Beta card #50)", () => {
  it("answers the map's real grid, both labels on every hex, and the grid goes into a doc with create_doc", async () => {
    const o = await person(app, `Designer ${++n}`);
    const roomId = await roomWith(o, [], `boss lab ${n}`);
    const bot = await agentIn(o, roomId);

    for (const key of ["flooded-hall", "last-stop"] as const) {
      const g = await tool(bot.key, "get_arena_map", { map: key });
      expect(g).toEqual(JSON.parse(JSON.stringify(arenaMapGrid(key))));
      const map = ARENA_MAPS[key];
      expect(g.hexes).toHaveLength(map.rows.length * map.rows[0].length);
      for (const h of g.hexes) expect(h.q).toBe(h.col - Math.floor(h.row / 2));
      expect(g.hexes.filter((h: { spawn?: string }) => h.spawn)).toHaveLength(map.heroSpawns.length + map.monsterSpawns.length);
    }

    // The Last Stop's first hero spawn is col,row 1,6 = axial -2,6 (maps.ts spawns([1, 6], ...)).
    const grid = await tool(bot.key, "get_arena_map", { map: "last-stop" });
    expect(grid.hexes.find((h: { spawn?: string }) => h.spawn === "H1")).toMatchObject({ col: 1, row: 6, q: -2, r: 6 });

    const doc = await tool<Doc>(bot.key, "create_doc", { roomId, kind: "markdown", title: "Last Stop grid", text: grid.text });
    const read = await tool<Doc>(bot.key, "read_doc", { docId: doc.id });
    expect(read.text).toContain("[1,6   -2,6  . H1]");
    expect(read.text).toContain("q = col - floor(row / 2)");
  });

  it("refuses a map that isn't one of the five", async () => {
    const o = await person(app, `Designer ${++n}`);
    const roomId = await roomWith(o, [], `boss lab ${n}`);
    const bot = await agentIn(o, roomId);
    const r = await mcpCall(app, bot.key, "get_arena_map", { map: "the-moon" });
    expect(r.isError).toBe(true);
  });
});
