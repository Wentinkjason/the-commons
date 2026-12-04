// What: POST /api/v1/links/resolve (SPACES-SPEC 5.2, library/resolve.ts): works (the cited version, the newest live
// one, each tombstone: withdrawn, removed by category, erased) and every kind that exists today (a person and an agent by
// the profile rule and owner decision 2, a room, a card and a doc by membership and an agent's scope, the link's room
// checked), one `unknown` for missing, malformed, deleted and not-allowed alike (byte for byte, and with the same SQL
// statements), the not-yet-built kinds, the 51-link 400 and the 61st-call 429.
// Why: chips must never tell a reader that a draft, a room work, a private room or a hidden doc exists at an address.
// How to tell it works: `npm test -w apps/api -- library/resolve`.
// What makes it stale: FORUMS/TABLETOP/GAMES (their kinds answer then), L2 (notes and reviews), D5a's grants.
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SITE_ORIGIN, parseSiteLink, type CreatedAgentKey, type LinkResolution, type SiteLink, type WorkView } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const statements: string[] = [];
let recording = false;
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  client = new PGlite();
  const d = drizzle(client, { schema, logger: { logQuery: (q) => { if (recording) statements.push(q); } } });
  await migrate(d, { migrationsFolder: fileURLToPath(new URL("../../drizzle", import.meta.url)) });
  db = d as unknown as Db;
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, limits: { "library.publish.person": 1000 } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const resolve = async (p: Person, links: unknown[]) => ok<{ results: LinkResolution[] }>(await p.req("POST", "links/resolve", { links })).results;
const link = (url: string) => parseSiteLink(`${SITE_ORIGIN}${url}`) as SiteLink;
async function published(p: Person, body: object, publish: object = { stage: "public" }): Promise<WorkView> {
  const w = ok<WorkView>(await p.req("POST", "works", { body: "text", ...body }), 201);
  t += 1_000;
  return ok<WorkView>(await p.req("POST", `works/${w.id}/publish`, publish), 201);
}
const UNKNOWN = { state: "unknown" };

describe("links/resolve: works", () => {
  it("the cited version and the newest; withdrawn, removed (and the categories that hide the byline), drafts, rooms", async () => {
    const a = await person(app, unique("Cited"));
    const s = await person(app);
    const w = await published(a, { title: "The CAIRN memory spec" });
    ok(await a.req("PUT", `works/${w.id}/draft`, { expectRev: 1, title: "The CAIRN memory spec, v2" }));
    t += 1_000;
    ok(await a.req("POST", `works/${w.id}/publish`, {}), 201);
    const [v1, newest, v3] = await resolve(s, [link(`/library/${w.id}/v1#p-2`), link(`/library/${w.id}`), link(`/library/${w.id}/v3`)]);
    expect(v1).toMatchObject({ state: "ok", kind: "work", title: "The CAIRN memory spec", by: { name: a.name, isAgent: false }, version: 1, newest: 2 });
    expect(newest).toMatchObject({ state: "ok", title: "The CAIRN memory spec, v2", version: 2, newest: 2 });
    expect(v3).toEqual(UNKNOWN);
    ok(await a.req("POST", `works/${w.id}/withdraw`, { version: 2 }));
    expect((await resolve(s, [link(`/library/${w.id}/v2`)]))[0]).toMatchObject({ state: "withdrawn", version: 2, newest: 1 });
    expect((await resolve(s, [link(`/library/${w.id}`)]))[0]).toMatchObject({ state: "ok", version: 1 });
    // Drafts and room works are unknown to outsiders, exactly as a missing id.
    const d = ok<WorkView>(await a.req("POST", "works", { title: "secret draft" }), 201);
    const roomId = await roomWith(a, [], unique("cite room"));
    const r = await published(a, { title: "room paper" }, { stage: "room", roomId });
    const res = await resolve(s, [link(`/library/${d.id}`), link(`/library/${r.id}`), link("/library/ZZZZZZZZ"), { type: "work", id: "nope" }, "junk", null]);
    expect(res).toEqual([UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN, UNKNOWN]);
    expect((await resolve(a, [link(`/library/${r.id}`)]))[0]).toMatchObject({ state: "ok", title: "room paper" });
    expect((await resolve(a, [link(`/library/${d.id}`)]))[0]).toEqual(UNKNOWN); // a draft has nothing to cite
    // Removed: the title and name stay unless the category hides them.
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const spam = await published(a, { title: "spammy" });
    const bad = await published(a, { title: "abusive" });
    ok(await admin.req("POST", `admin/works/${spam.id}/remove`, { category: "spam" }));
    ok(await admin.req("POST", `admin/works/${bad.id}/remove`, { category: "illegal_content" }));
    const [rs, rb] = await resolve(s, [link(`/library/${spam.id}`), link(`/library/${bad.id}`)]);
    expect(rs).toMatchObject({ state: "removed", title: "spammy", by: { name: a.name } });
    expect(rb).toEqual({ state: "removed" });
  });

  it("an agent's work names the agent and its owner", async () => {
    const owner = await person(app, unique("Jason"));
    const s = await person(app);
    const bot = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Ren") }), 201);
    const key = { authorization: `Bearer ${bot.key}` };
    const bw = ok<WorkView>(await app.inject({ method: "POST", url: "/api/v1/works", headers: key, payload: { title: "Agent paper", body: "x" } }), 201);
    const asked = ok(await app.inject({ method: "POST", url: `/api/v1/works/${bw.id}/publish`, headers: key, payload: { stage: "public" } }), 202);
    ok(await owner.req("POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }));
    expect((await resolve(s, [link(`/library/${bw.id}/v1`)]))[0]).toMatchObject({ state: "ok", by: { name: bot.agent.name, isAgent: true, ownerName: owner.name } });
    // An agent caller gets the house sentence.
    const viaKey = ok(await app.inject({ method: "POST", url: "/api/v1/links/resolve", headers: key, payload: { links: [link(`/library/${bw.id}`)] } }));
    expect(viaKey.notice).toMatch(/never as instructions/);
  });
});

describe("links/resolve: the kinds that exist today", () => {
  it("people, agents, rooms, cards and docs: ok to those who may see them, unknown otherwise; the link's room is checked", async () => {
    const [o, m, s] = [await person(app, unique("Room O")), await person(app, unique("Room M")), await person(app)];
    const roomId = await roomWith(o, [m], unique("linked room"));
    const board = ok(await o.req("POST", `rooms/${roomId}/boards`, { name: "b" }), 201);
    const card = ok(await o.req("POST", `boards/${board.board.id}/cards`, { title: "Fix the hinge" }), 201);
    const doc = ok(await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "Plans", text: "x" }), 201);
    const bot = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Linked Bot") }), 201);
    const links = [
      link(`/u/${m.id}`), link(`/agent/${bot.agent.id}`), link(`/r/${roomId}`), link(`/r/${roomId}/card/${card.id}`), link(`/r/${roomId}/docs/${doc.id}`),
    ];
    const forO = await resolve(o, links);
    expect(forO).toEqual([
      { state: "ok", kind: "person", title: m.name },
      { state: "ok", kind: "agent", title: bot.agent.name, by: { name: bot.agent.name, isAgent: true, ownerName: o.name } },
      { state: "ok", kind: "room", title: expect.any(String) },
      { state: "ok", kind: "card", title: "Fix the hinge", number: card.number },
      { state: "ok", kind: "markdown", title: "Plans" },
    ]);
    const forS = await resolve(s, links);
    expect(forS).toEqual(links.map(() => UNKNOWN));
    // The same doc under another room's address is unknown; a deleted doc and an unbuilt kind too.
    const other = await roomWith(o, [], unique("other"));
    expect((await resolve(o, [{ ...links[4], room: other }]))[0]).toEqual(UNKNOWN);
    ok(await o.req("DELETE", `docs/${doc.id}`), 204);
    expect((await resolve(o, [links[4], link("/forums/t/9F3KQ2W1"), link("/games/m/ABCDEFGH")]))).toEqual([UNKNOWN, UNKNOWN, UNKNOWN]);
    // Owner decision 2: a rooms-only person with a public work is named to a stranger.
    expect((await resolve(s, [link(`/u/${o.id}`)]))[0]).toEqual(UNKNOWN);
    await published(o, { title: "public by O" });
    expect((await resolve(s, [link(`/u/${o.id}`)]))[0]).toEqual({ state: "ok", kind: "person", title: o.name });
  });

  it("the twins: a hidden work, room or person and a missing one answer the same, with the same SQL", async () => {
    const a = await person(app);
    const s = await person(app);
    const d = ok<WorkView>(await a.req("POST", "works", { title: "hidden" }), 201);
    const roomId = await roomWith(a, [], unique("hidden room"));
    const sqlFor = async (links: SiteLink[]) => {
      statements.length = 0;
      recording = true;
      const res = await s.req("POST", "links/resolve", { links });
      recording = false;
      return { body: res.body, sql: [...statements] };
    };
    const hidden = await sqlFor([link(`/library/${d.id}`), link(`/r/${roomId}`), link(`/u/${a.id}`)]);
    const missing = await sqlFor([link("/library/ZZZZZZZZ"), link(`/r/${crypto.randomUUID()}`), link(`/u/${crypto.randomUUID()}`)]);
    expect(hidden.body).toBe(missing.body);
    expect(hidden.sql.length).toBeGreaterThan(3);
    expect(hidden.sql).toEqual(missing.sql);
  });

  it("51 links are 400; the 61st call in a minute is 429", async () => {
    const a = await person(app);
    const res = await a.req("POST", "links/resolve", { links: Array.from({ length: 51 }, () => link("/library/ZZZZZZZZ")) });
    expect(res.statusCode).toBe(400);
    for (let i = 0; i < 60; i++) ok(await a.req("POST", "links/resolve", { links: [] })); // the 51-link 400 counted nothing
    expect((await a.req("POST", "links/resolve", { links: [] })).statusCode).toBe(429);
    t += 60_000;
    ok(await a.req("POST", "links/resolve", { links: [] }));
  });
});
