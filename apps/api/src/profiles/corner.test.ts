// Integration coverage for a visitor-safe projection, using the real HTTP entry points and DB.
import { afterAll, beforeAll, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

let db: PGlite;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  db = new PGlite();
  const testDb = drizzle(db, { schema });
  await migrate(testDb, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  app = buildApp({ db: testDb as unknown as Db, limits: PEOPLE_UNLIMITED });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await db?.close();
});

const base = { template: "library", accent: "teal", shelves: ["projects", "writings", "games", "agents", "rooms"] };
const read = (viewer: Person, owner: Person) => viewer.req("GET", `users/${owner.id}/corner`);
const save = (owner: Person, baseVersion: number, pins: { type: string; id: string }[]) =>
  owner.req("PUT", "me/corner", { baseVersion, layout: { ...base, pins } });

it("shows only eligible pins even to a mutual room or match participant after permission changes and a fresh request", async () => {
  const owner = await person(app, "Corner Owner");
  const participant = await person(app, "Private Opponent");
  const outsider = await person(app, "Corner Visitor");
  const room = await roomWith(owner, [participant], "Sensitive workshop title");
  expect((await owner.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
  expect((await owner.req("PATCH", `rooms/${room}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
  const invited = await owner.req("POST", "matches", { game: "chess", opponent: { type: "user", id: participant.id }, visibility: "public" });
  expect(invited.statusCode, invited.body).toBe(201);
  const match = invited.json().id as string;
  expect((await participant.req("POST", `matches/${match}/accept`)).statusCode).toBe(200);
  const pins = [{ type: "room", id: room }, { type: "match", id: match }];
  const written = await save(owner, 0, pins);
  expect(written.statusCode, written.body).toBe(200);

  const visible = await read(outsider, owner);
  expect(visible.statusCode, visible.body).toBe(200);
  expect(visible.headers["cache-control"]).toContain("no-store");
  expect(visible.json().pins).toEqual([
    { type: "room", id: room, title: "Sensitive workshop title" },
    { type: "match", id: match, title: "Chess match" },
  ]);
  expect(visible.json().editor).toBeUndefined();

  expect((await owner.req("PATCH", `rooms/${room}`, { visibility: "private", confirm: true })).statusCode).toBe(200);
  expect((await owner.req("PATCH", `matches/${match}`, { visibility: "players" })).statusCode).toBe(200);
  expect((await participant.req("GET", `matches/${match}`)).statusCode).toBe(200); // source still allows the participant
  for (const viewer of [participant, outsider]) {
    const current = await read(viewer, owner);
    expect(current.statusCode, current.body).toBe(200);
    expect(current.json().pins).toEqual([]);
    expect(current.json()).not.toHaveProperty("pinCount");
    expect(current.json()).not.toHaveProperty("thumbnail");
    expect(current.body).not.toContain("Sensitive workshop title");
    expect(current.body).not.toContain(room);
    expect(current.body).not.toContain(match);
  }

  // The old configuration may be retained as owner-only references, but re-saving it cannot resurrect visitor content.
  expect((await save(owner, 1, pins)).statusCode).toBe(200);
  expect((await read(outsider, owner)).json().pins).toEqual([]);
  expect((await read(owner, owner)).json().editor.layout.pins).toEqual(pins);
});

it("does not disclose a visible Corner to a blocked viewer in either direction", async () => {
  const a = await person(app, "Blocked Corner Owner");
  const b = await person(app, "Blocked Corner Visitor");
  await roomWith(a, [b], "Shared but blocked");
  expect((await a.req("PATCH", "me", { profileVisibility: "everyone" })).statusCode).toBe(200);
  expect((await save(a, 0, [])).statusCode).toBe(200);
  expect((await read(b, a)).statusCode).toBe(200);

  expect((await b.req("PUT", `blocks/${a.id}`)).statusCode).toBeLessThan(300);
  const blockedByViewer = await read(b, a);
  const unknown = await b.req("GET", `users/${crypto.randomUUID()}/corner`);
  expect(blockedByViewer.statusCode).toBe(404);
  expect(blockedByViewer.body).toBe(unknown.body);
  expect((await b.req("DELETE", `blocks/${a.id}`)).statusCode).toBeLessThan(300);
  expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBeLessThan(300);
  expect((await read(b, a)).body).toBe(unknown.body);
});

it("makes preview a non-writing owner operation and rejects stale writes, raw style codes and audience changes", async () => {
  const a = await person(app, "Layout Editor");
  const view = (await read(a, a)).json();
  expect(view.editor.version).toBe(0);
  const preview = await a.req("POST", "me/corner/preview", { layout: { ...base, pins: [] } });
  expect(preview.statusCode, preview.body).toBe(200);
  expect(preview.json().template).toBe("library");
  expect((await read(a, a)).json().editor.version).toBe(0);
  const draft = await save(a, 0, []);
  expect(draft.statusCode, draft.body).toBe(200);
  expect((await save(a, 0, [])).statusCode).toBe(409);
  const unsafe = await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...base, pins: [], css: "invalid extra field", audience: "everyone" } });
  expect(unsafe.statusCode).toBe(400);
  expect((await read(a, a)).json().editor.version).toBe(1);
  const agent = (await a.req("POST", "agents", { name: "No Publish" })).json();
  const writeByKey = await app.inject({
    method: "PUT", url: "/api/v1/me/corner", headers: { authorization: `Bearer ${agent.key}` },
    payload: { baseVersion: 1, layout: { ...base, pins: [] } },
  });
  expect(writeByKey.statusCode).toBe(403);
});

it("retains five past looks and restores only a draft whose pins use current privacy", async () => {
  const a = await person(app, "Look Keeper");
  const b = await person(app, "Look Visitor");
  const room = await roomWith(a, [b], "Old room caption");
  await a.req("PATCH", "me", { profileVisibility: "everyone" });
  expect((await a.req("PATCH", `rooms/${room}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
  for (let n = 0; n < 7; n++) {
    expect((await save(a, n, n === 1 ? [{ type: "room", id: room }] : [])).statusCode).toBe(200);
  }
  const list = await a.req("GET", "me/corner/history");
  expect(list.statusCode, list.body).toBe(200);
  expect(list.headers["cache-control"]).toContain("no-store");
  expect(list.json().looks.map((look: { version: number }) => look.version)).toEqual([6, 5, 4, 3, 2]);
  expect(list.body).not.toContain(room);
  expect((await b.req("GET", "me/corner/history")).json()).toEqual({ looks: [] });
  expect((await b.req("GET", "me/corner/history/2")).statusCode).toBe(404);
  expect((await a.req("GET", "me/corner/history/1")).statusCode).toBe(404);
  expect((await a.req("PATCH", `rooms/${room}`, { visibility: "private", confirm: true })).statusCode).toBe(200);
  const draft = await a.req("GET", "me/corner/history/2");
  expect(draft.statusCode, draft.body).toBe(200);
  expect(draft.headers["cache-control"]).toContain("no-store");
  expect(draft.json().pins).toEqual([]);
  expect(draft.json().editor.layout.pins).toEqual([{ type: "room", id: room }]);
  expect((await read(a, a)).json().editor.version).toBe(7);
  const { layout, version: baseVersion } = draft.json().editor;
  expect((await a.req("PUT", "me/corner", { layout, baseVersion })).statusCode).toBe(200);
  expect((await read(a, a)).json().editor.version).toBe(8);
  expect((await read(b, a)).body).not.toContain(room);
  expect((await read(b, a)).json().pins).toEqual([]);
  const agent = (await a.req("POST", "agents", { name: "No History" })).json();
  const headers = { authorization: `Bearer ${agent.key}` };
  expect((await app.inject({ method: "GET", url: "/api/v1/me/corner/history", headers })).statusCode).toBe(403);
  expect((await app.inject({ method: "GET", url: "/api/v1/me/corner/history/3", headers })).statusCode).toBe(403);
});

it("allows only an opted-in owned agent to propose a private appearance draft, never to publish or change pins", async () => {
  const a = await person(app, "Draft Owner");
  const b = await person(app, "Other Owner");
  const room = await roomWith(a, [b], "Do not return this reference to agents");
  const pins = [{ type: "room", id: room }];
  expect((await save(a, 0, pins)).statusCode).toBe(200);
  const extract = (r: { json(): { id?: string; agent?: { id: string }; key: string } }) => r.json();
  const own = extract(await a.req("POST", "agents", { name: "Draft Helper" }));
  const foreign = extract(await b.req("POST", "agents", { name: "Foreign Helper" }));
  const ownId = own.agent?.id ?? own.id;
  const setting = `me/corner/agents/${ownId}`;
  const set = (person: Person, enabled: boolean) => person.req("PUT", setting, { enabled });
  const mcp = async (key: string, name: string, args: object = {}) => {
    const res = await app.inject({ method: "POST", url: "/mcp", headers: {
      authorization: `Bearer ${key}`, accept: "application/json, text/event-stream",
    }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } } });
    expect(res.statusCode, res.body).toBe(200);
    const line = res.body.split("\n").find((s) => s.startsWith("data: "));
    const result = (line ? JSON.parse(line.slice(6)) : res.json()).result;
    expect(result, res.body).toBeDefined();
    const content = result.structuredContent ?? JSON.parse(result.content[0].text.startsWith("{") ? result.content[0].text : "{}");
    return { result, content, body: res.body };
  };
  const catalog = (await mcp(own.key, "list_templates")).body;
  for (const option of ["workshop", "midnight-garden", "sidebar-right", "pixel-frame", "headingFont"]) {
    // Each theme declares its default heading font; the global font list holds its allowed overrides.
    expect(catalog).toContain(option);
  }
  expect((await mcp(own.key, "get_my_corner")).result.isError).toBe(true);
  expect((await set(b, true)).statusCode).toBe(404);
  expect((await set(a, true)).statusCode).toBe(200);
  const design = { layout: "two-column", pattern: "checker", background: "pattern", placement: { rooms: "side" } };
  const layout = { template: "game-den", accent: "rose", font: "mono", shelves: ["games", "rooms"], design };
  const opened = await mcp(own.key, "get_my_corner");
  expect(opened.result.isError).not.toBe(true);
  expect(opened.body).not.toContain(room);
  expect((await mcp(foreign.key, "get_my_corner")).result.isError).toBe(true);
  expect((await mcp(own.key, "propose_corner_layout", { layout: { ...layout, pins }, baseVersion: 1 })).result.isError).toBe(true);
  expect((await mcp(own.key, "propose_corner_layout", {
    layout: { ...layout, design: { ...design, placement: { identity: "hidden" } } }, baseVersion: 1,
  })).result.isError).toBe(true);
  expect((await mcp(own.key, "propose_corner_layout", { layout, baseVersion: 1 })).result.isError).not.toBe(true);
  expect((await read(a, a)).json().template).toBe("library");
  expect((await b.req("GET", "me/corner/agents")).json()).toEqual({ agents: [] });
  const list = (await a.req("GET", "me/corner/agents")).json();
  expect(list.agents[0].proposal.layout.design).toEqual(design);
  const proposalId = list.agents[0].proposal.id;
  const publish = () => a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...layout, pins }, proposalId });
  expect((await set(a, false)).statusCode).toBe(200);
  expect((await publish()).statusCode).toBe(409);
  expect((await a.req("GET", "me/corner/agents")).json()).toEqual({ agents: [] });
  expect((await set(a, true)).statusCode).toBe(200);
  expect((await mcp(own.key, "propose_corner_layout", { layout, baseVersion: 0 })).result.isError).toBe(true);
  expect((await mcp(own.key, "propose_corner_layout", { layout, baseVersion: 1 })).result.isError).not.toBe(true);
  const active = (await a.req("GET", "me/corner/agents")).json().agents[0].proposal.id;
  const res = await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...layout, pins }, proposalId: active });
  expect(res.statusCode, res.body).toBe(200);
  expect(res.json().template).toBe("game-den");
  expect(res.json().design).toEqual(design);
  expect(res.json().editor.layout.pins).toEqual(pins);
  expect((await a.req("GET", "me/corner/agents")).json().agents[0].proposal).toBeUndefined();
  expect((await mcp(own.key, "propose_corner_layout", { layout, baseVersion: 2 })).result.isError).not.toBe(true);
  const pending = (await a.req("GET", "me/corner/agents")).json().agents[0].proposal.id;
  const path = `me/corner/agents/${ownId}/proposals/${pending}`;
  expect((await b.req("DELETE", path)).statusCode).toBe(404);
  expect((await a.req("DELETE", path)).statusCode).toBe(200);
  expect((await a.req("GET", "me/corner/agents")).json().agents[0].proposal).toBeUndefined();
  expect((await mcp(own.key, "propose_corner_layout", { layout, baseVersion: 2 })).result.isError).not.toBe(true);
  expect((await a.req("POST", "me/delete", { confirm: "DELETE" })).statusCode).toBe(204);
  for (const table of ["profile_corners", "profile_corner_looks", "profile_corner_helpers"]) {
    const rows = await db.query(`select user_id from ${table} where user_id = $1`, [a.id]);
    expect(rows.rows).toEqual([]);
  }
});

it("accepts a named theme, finite style options and placements, and rejects a style value outside the catalog", async () => {
  const a = await person(app, "Theme Picker");
  const design = {
    background: "pattern", pattern: "stars", shelfStyle: "pixel-frame", radius: "square", density: "compact",
    headingFont: "serif", bodyFont: "mono", layout: "sidebar-right",
    placement: { intro: "hidden", pins: "main", projects: "side", games: "main" },
  };
  const layout = { ...base, template: "midnight-garden", design, pins: [] };
  const saved = await a.req("PUT", "me/corner", { baseVersion: 0, layout });
  expect(saved.statusCode, saved.body).toBe(200);
  expect(saved.json().template).toBe("midnight-garden");
  expect(saved.json().design).toEqual(expect.objectContaining(design));
  const refreshed = await read(a, a);
  expect(refreshed.json().design).toEqual(expect.objectContaining(design));
  const unsafe = [
    { ...design, pattern: "url(https://example.test/pixel.png)" },
    { ...design, placement: { signature: "hidden" } },
    { ...design, placement: { projects: "javascript:throw 1" } },
    { ...design, css: "color: red" },
  ];
  for (const bad of unsafe) {
    expect((await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...layout, design: bad } })).statusCode).toBe(400);
  }
});

// SITE THEME (2026-12-10): the person's site colours ride the Corner's own storage, version and history.
it("round-trips site colours, refuses unreadable ones in words, and lets an opted-in agent only suggest them", async () => {
  const a = await person(app, "Site Theme Owner");
  const b = await person(app, "Site Theme Visitor");
  await roomWith(a, [b], "Theme room");
  const pink = { background: "#ffe4ee", surface: "#fff5f9", text: "#3a1426", accent: "#ad1457", border: "#e59ab8" };
  const saved = await a.req("PUT", "me/corner", { baseVersion: 0, layout: { ...base, pins: [], design: { siteColors: { ...pink, accent: "#AD1457" } } } });
  expect(saved.statusCode, saved.body).toBe(200);
  const mine = (await read(a, a)).json();
  expect(mine.editor.version).toBe(1);
  expect(mine.editor.layout.design.siteColors).toEqual(pink); // lower-cased on the way in
  // Another person's site is untouched: their own Corner (none) carries no colours of mine.
  expect((await read(b, b)).json().editor.layout.design?.siteColors).toBeUndefined();

  const grey = { ...pink, text: "#f0dde4" };
  const refused = await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...base, pins: [], design: { siteColors: grey } } });
  expect(refused.statusCode).toBe(400);
  expect(refused.json().error ?? refused.body).toMatch(/aren't readable.*needs at least 4\.5:1/);
  expect((await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...base, pins: [], design: { siteColors: { ...pink, text: "pink" } } } })).statusCode).toBe(400);
  expect((await read(a, a)).json().editor.version).toBe(1);

  const agent = (await a.req("POST", "agents", { name: "Colour Helper" })).json();
  const agentId = agent.agent?.id ?? agent.id;
  expect((await a.req("PUT", `me/corner/agents/${agentId}`, { enabled: true })).statusCode).toBe(200);
  const call = (args: object) => app.inject({ method: "POST", url: "/mcp", headers: {
    authorization: `Bearer ${agent.key}`, accept: "application/json, text/event-stream",
  }, payload: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "propose_corner_layout", arguments: args } } });
  const result = async (args: object) => {
    const res = await call(args);
    const line = res.body.split("\n").find((s) => s.startsWith("data: "));
    return (line ? JSON.parse(line.slice(6)) : res.json()).result;
  };
  const forest = { background: "#14241a", surface: "#1f3527", text: "#e8f3e4", accent: "#9ccc65", border: "#3f6b4c" };
  const look = { template: "library", accent: "teal", font: "serif", shelves: ["rooms"] };
  expect((await result({ baseVersion: 1, layout: { ...look, design: { siteColors: grey } } })).isError).toBe(true);
  expect((await result({ baseVersion: 1, layout: { ...look, design: { siteColors: forest } } })).isError).not.toBe(true);
  expect((await read(a, a)).json().editor.layout.design.siteColors).toEqual(pink); // a suggestion never publishes
  const proposal = (await a.req("GET", "me/corner/agents")).json().agents[0].proposal;
  expect(proposal.layout.design.siteColors).toEqual(forest);
  const accepted = await a.req("PUT", "me/corner", { baseVersion: 1, layout: { ...proposal.layout, pins: [] }, proposalId: proposal.id });
  expect(accepted.statusCode, accepted.body).toBe(200);
  expect(accepted.json().editor.layout.design.siteColors).toEqual(forest);
});
