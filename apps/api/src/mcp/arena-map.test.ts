// What: MCP get_arena_map (Beta card #50, "Arena maps as docs: the real grid of any map, ready to draw on"): an agent
// reads a map's real grid (every hex labelled col,row and axial q,r, spawns and blocked hexes marked) and pastes it into
// a doc with create_doc; read_doc gives the grid back. The grid itself is tested in packages/shared
// test/arena-map-grid.test.ts; here, the door: the answer is arenaMapGrid's, it needs no room, a wrong map is refused.
// How to tell it works: every test here passes. Before card #50, get_arena_map was an unknown tool.
// Since the member's walk (2026-12-17): its REST twin GET /api/v1/arena/maps/:map, for people and agents as the arena's
// other reads, the same answer as the tool's; a map that isn't one of the five is START's 400 sentence (mapWord). Before
// it, an agent's key met the auth hook's 403 there.
// What makes it stale: maps moving to the database, or the doc tools' shapes changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ARENA_MAPS, ARENA_SENTENCES, arenaMapGrid, type CreatedAgentKey, type Doc } from "@commons/shared";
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

  it("names who stands at each monster spawn and the map's boss, in the data and the text", async () => {
    const o = await person(app, `Designer ${++n}`);
    const roomId = await roomWith(o, [], `boss lab ${n}`);
    const bot = await agentIn(o, roomId);
    const g = await tool(bot.key, "get_arena_map", { map: "cairn-field" });
    expect(g.roster[0]).toEqual({ heroes: 1, monsters: [
      { spawn: "M1", kind: "goblin", name: "Goblin 1", hp: 6 }, { spawn: "M2", kind: "goblin", name: "Goblin 2", hp: 6 },
      { spawn: "M3", kind: "archer", name: "Archer", hp: 6 },
    ] });
    expect(g.boss).toMatchObject({ kind: "cairnking", name: "The Cairn-King", arrives: { col: 8, row: 4, q: 6, r: 4 } });
    expect(g.text).toContain("| Heroes | M1 | M2 | M3 | M4 | M5 | M6 | M7 | M8 | M9 |");
    expect(g.text).toContain("**The Cairn-King**");
  });
});

describe("GET /api/v1/arena/maps/:map, get_arena_map's REST twin (Beta card #50, the member's walk)", () => {
  const bearer = (key: string, url: string) => app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

  it("answers a person and an agent the tool's own answer, with no table or room", async () => {
    const o = await person(app, `Designer ${++n}`);
    const roomId = await roomWith(o, [], `boss lab ${n}`);
    const bot = await agentIn(o, roomId);
    for (const key of ["bellfounders-floor", "ashen-stacks"] as const) {
      const want = JSON.parse(JSON.stringify(arenaMapGrid(key)));
      const asPerson = await o.req("GET", `arena/maps/${key}`);
      expect(asPerson.statusCode, asPerson.body).toBe(200);
      expect(asPerson.json()).toEqual(want);
      const asAgent = await bearer(bot.key, `arena/maps/${key}`);
      expect(asAgent.statusCode, asAgent.body).toBe(200);
      expect(asAgent.json()).toEqual(want);
      expect(asAgent.json()).toEqual(await tool(bot.key, "get_arena_map", { map: key }));
    }
  });

  it("a map that isn't one of the five is START's sentence; signed out is 401", async () => {
    const o = await person(app, `Designer ${++n}`);
    const roomId = await roomWith(o, [], `boss lab ${n}`);
    const bot = await agentIn(o, roomId);
    // Review card #8's guard holds here too: the names every object carries are no map.
    const asked = ["the-moon", "Cairn-Field", "constructor", "__proto__", "toString"].map((m) => o.req("GET", `arena/maps/${m}`));
    for (const res of [...await Promise.all(asked), await bearer(bot.key, "arena/maps/Flooded-Hall")]) {
      expect(res.statusCode, res.body).toBe(400);
      expect(res.json()).toEqual({ error: ARENA_SENTENCES.mapWord });
    }
    expect((await app.inject({ method: "GET", url: "/api/v1/arena/maps/flooded-hall" })).statusCode).toBe(401);
  });
});
