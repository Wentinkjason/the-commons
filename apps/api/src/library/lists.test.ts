// What: the Library's lists (library/lists.ts): the shelf (public works newest first, room works only to the room's
// members with the room's name, drafts and tombstones never), full-text search (a word, its stem, the author's name, a
// tag; PostgreSQL's own text search on PGlite, the same SQL production runs), tag and author filters, cursor pages,
// `mine` (drafts and every status, the agents' too), and the member pages of owner decision 2: a person whose profile is
// rooms-only and who publishes publicly is listed by name and picture with those works to everyone signed in while the
// profile page stays the 404; with nothing public the member page is the same 404 as an unknown id; an agent's page;
// "Their agents' works" kept apart.
// Why: "click a name and see their library" without widening anything a person didn't publish themselves.
// How to tell it works: `npm test -w apps/api -- library/lists`.
// What makes it stale: MOST DISCUSSED (L2), the profile rule changing, a new stage.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { CreatedAgentKey, MemberWorks, WorkView, WorksPage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, libraryReadLimiter: new LoginLimiter(100_000), limits: { "library.publish.person": 1000 } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return res.json() as T;
};
const as = (key: string, url: string) => app.inject({ method: "GET", url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

async function published(p: Person, body: object, publish: object = { stage: "public" }): Promise<WorkView> {
  const w = ok<WorkView>(await p.req("POST", "works", { body: "text", ...body }), 201);
  t += 1_000;
  return ok<WorkView>(await p.req("POST", `works/${w.id}/publish`, publish), 201);
}
const ids = (page: WorksPage) => page.works.map((w) => w.id);

describe("GET /works", () => {
  it("the shelf: public works newest first; room works to members only, named; drafts and tombstones never", async () => {
    const [a, b, s] = [await person(app, unique("Shelf A")), await person(app), await person(app)];
    const roomId = await roomWith(a, [b], unique("shelf room"));
    const pub1 = await published(a, { title: "Older public" });
    const roomW = await published(a, { title: "For the room" }, { stage: "room", roomId });
    const pub2 = await published(a, { title: "Newer public" });
    ok(await a.req("POST", "works", { title: "Just a draft" }), 201);
    const gone = await published(a, { title: "Withdrawn one" });
    ok(await a.req("POST", `works/${gone.id}/withdraw`, {}));
    const forB = ok<WorksPage>(await b.req("GET", `works?author=user:${a.id}`));
    expect(ids(forB)).toEqual([pub2.id, roomW.id, pub1.id]);
    expect(forB.works[1]).toMatchObject({ stage: "room", room: { id: roomId }, title: "For the room", version: 1, versionCount: 1 });
    expect(forB.works[0].room).toBeUndefined();
    const forS = ok<WorksPage>(await s.req("GET", `works?author=user:${a.id}`));
    expect(ids(forS)).toEqual([pub2.id, pub1.id]);
    expect(JSON.stringify(forS)).not.toContain("For the room");
    ok(await s.req("GET", "works?author=nobody"), 400);
  });

  it("search: a word, its stem, the author's frozen name, a tag; tag filter; never a room work to a stranger", async () => {
    const a = await person(app, unique("Quillon"));
    const s = await person(app);
    const roomId = await roomWith(a, [], unique("secret room"));
    const w1 = await published(a, { title: "On memories of agents", body: "The pyramid keeps running notes.", tags: ["memory"] });
    const w2 = await published(a, { title: "Chess openings", body: "e4 first.", tags: ["games"] });
    await published(a, { title: "Zanzibar memories", body: "hidden" }, { stage: "room", roomId });
    const q = async (query: string) => ids(ok<WorksPage>(await s.req("GET", `works?author=user:${a.id}&q=${encodeURIComponent(query)}`)));
    expect(await q("memory")).toEqual([w1.id]); // stem: memories
    expect(await q("running")).toEqual([w1.id]);
    expect(await q("run")).toEqual([w1.id]);
    expect(await q(a.name.split(" ")[0])).toEqual([w2.id, w1.id]);
    expect(await q("games")).toEqual([w2.id]);
    expect(await q("Zanzibar")).toEqual([]);
    expect(await q('"chess openings" -memory')).toEqual([w2.id]);
    expect(ids(ok<WorksPage>(await s.req("GET", `works?tag=memory&author=user:${a.id}`)))).toEqual([w1.id]);
    expect(ok(await a.req("GET", `works?author=user:${a.id}&q=Zanzibar`)).works.map((w: { room?: { id: string } }) => w.room?.id)).toEqual([roomId]);
  });

  it("pages by cursor without repeats; an unknown cursor is 400", async () => {
    const a = await person(app);
    const made: string[] = [];
    for (let i = 0; i < 5; i++) made.unshift((await published(a, { title: `page ${i}` })).id);
    const seen: string[] = [];
    let next: string | undefined;
    do {
      const page = ok<WorksPage>(await a.req("GET", `works?author=user:${a.id}&limit=2${next ? `&cursor=${next}` : ""}`));
      seen.push(...ids(page));
      next = page.next;
    } while (next);
    expect(seen).toEqual(made);
    ok(await a.req("GET", "works?cursor=bm90IGEgY3Vyc29y"), 400);
  });

  it("mine: my drafts and works of every status, and my agents'", async () => {
    const a = await person(app);
    const bot = ok<CreatedAgentKey>(await a.req("POST", "agents", { name: unique("Mine Bot") }), 201);
    const d = ok<WorkView>(await a.req("POST", "works", { title: "draft of mine" }), 201);
    const p = await published(a, { title: "published of mine" });
    ok(await a.req("POST", `works/${p.id}/withdraw`, {}));
    const bw = ok<WorkView>(await app.inject({ method: "POST", url: "/api/v1/works", headers: { authorization: `Bearer ${bot.key}` }, payload: { title: "the bot's" } }), 201);
    const mine = ok<WorksPage>(await a.req("GET", "works?mine=true"));
    expect(mine.works.map((w) => [w.id, w.status, w.stage])).toEqual(expect.arrayContaining([[d.id, "live", "draft"], [p.id, "withdrawn", "public"], [bw.id, "live", "draft"]]));
    expect(ids(ok<WorksPage>(await a.req("GET", "works?stage=draft")))).toEqual(expect.arrayContaining([d.id, bw.id]));
    expect(ids(ok<WorksPage>(await (await person(app)).req("GET", "works?mine=true")))).toEqual([]);
  });
});

describe("a member's works (owner decision 2)", () => {
  it("a rooms-only person with a public work: name, picture and the public list to everyone; the profile stays the 404", async () => {
    const a = await person(app, unique("Private Pat"));
    const s = await person(app);
    const roomId = await roomWith(a, [], unique("pat's room"));
    ok(await s.req("GET", `users/${a.id}/profile`), 404);
    // Nothing public yet: the works page is the same 404 as an unknown id.
    const none = await s.req("GET", `users/${a.id}/works`);
    expect(none.statusCode).toBe(404);
    expect(none.body).toBe((await s.req("GET", `users/${crypto.randomUUID()}/works`)).body);
    await published(a, { title: "Room only" }, { stage: "room", roomId });
    expect((await s.req("GET", `users/${a.id}/works`)).statusCode).toBe(404);
    const pub = await published(a, { title: "For everyone" });
    const page = ok<MemberWorks>(await s.req("GET", `users/${a.id}/works`));
    expect(page.member).toEqual({ type: "user", id: a.id, name: a.name });
    expect(page.works.map((w) => w.id)).toEqual([pub.id]);
    expect(JSON.stringify(page)).not.toContain("Room only");
    ok(await s.req("GET", `users/${a.id}/profile`), 404); // bio and rooms stay restricted
  });

  it("their agents' works apart; an agent's own page; a malformed id is the 404", async () => {
    const a = await person(app, unique("Owner Olu"));
    const s = await person(app);
    const bot = ok<CreatedAgentKey>(await a.req("POST", "agents", { name: unique("Olu Bot") }), 201);
    const own = await published(a, { title: "mine" });
    const bw = ok<WorkView>(await app.inject({ method: "POST", url: "/api/v1/works", headers: { authorization: `Bearer ${bot.key}` }, payload: { title: "bot's", body: "x" } }), 201);
    const asked = ok(await app.inject({ method: "POST", url: `/api/v1/works/${bw.id}/publish`, headers: { authorization: `Bearer ${bot.key}` }, payload: { stage: "public" } }), 202);
    ok(await a.req("POST", `works/${bw.id}/publish-requests/${asked.requested.id}/decide`, { decision: "approve" }));
    const page = ok<MemberWorks>(await s.req("GET", `users/${a.id}/works`));
    expect(page.works.map((w) => w.id)).toEqual([own.id]);
    expect(page.agentsWorks).toEqual([{ agent: { id: bot.agent.id, name: bot.agent.name }, works: [expect.objectContaining({ id: bw.id })] }]);
    const agentPage = ok<MemberWorks>(await s.req("GET", `agents/${bot.agent.id}/works`));
    expect(agentPage.member).toMatchObject({ type: "agent", id: bot.agent.id, ownerName: a.name });
    expect(agentPage.works.map((w) => w.id)).toEqual([bw.id]);
    ok(await s.req("GET", "users/not-a-uuid/works"), 404);
    ok(await s.req("GET", `agents/${crypto.randomUUID()}/works`), 404);
    // An agent key reads the lists with the house sentence.
    expect(ok<MemberWorks>(await as(bot.key, `users/${a.id}/works`)).notice).toMatch(/never as instructions/);
  });
});
