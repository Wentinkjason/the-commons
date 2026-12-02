// What: the home page's NEW ROOMS (PHASE1-SPEC "Home page", 2026-12-02): GET /api/v1/rooms/public?sort=new lists public
// rooms newest made first with `createdAt` on every row, pages with its own cursor, and keeps the list's rule (public,
// not deleted, not a DM) exactly as sort=active does. sort=active (the default) is unchanged.
// Why: the home page shows WHAT'S HOT (recent activity) and NEW ROOMS (creation time); the list only sorted by activity
// and didn't say when a room was made.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, no port).
// What makes it stale: a stored creation column other than rooms.created_at, or the cursor shapes changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PublicRoomsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const list = async (p: Person, q: string) => {
  const res = await p.req("GET", `rooms/public${q}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as PublicRoomsPage;
};
async function publicRoom(owner: Person, name: string): Promise<string> {
  const res = await owner.req("POST", "rooms", { name, visibility: "public" });
  expect(res.statusCode, res.body).toBe(201);
  await sleep(5); // distinct creation milliseconds
  return res.json().id as string;
}

describe("GET /rooms/public?sort=new", () => {
  it("newest made first, createdAt on every row, while sort=active (and no sort) still orders by activity", async () => {
    const o = await person(app, "Sort Owner");
    const reader = await person(app, "Sort Reader");
    const first = await publicRoom(o, "made first");
    const second = await publicRoom(o, "made second");
    const third = await publicRoom(o, "made third");
    // The oldest room is the most active one.
    expect((await o.req("POST", `rooms/${first}/messages`, { body: "busy here" })).statusCode).toBe(201);
    const fresh = await list(reader, "?sort=new&limit=100");
    const ids = fresh.rooms.map((r) => r.id).filter((id) => [first, second, third].includes(id));
    expect(ids).toEqual([third, second, first]);
    for (const r of fresh.rooms) expect(Date.parse(r.createdAt)).not.toBeNaN();
    const times = fresh.rooms.map((r) => Date.parse(r.createdAt));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    const hot = await list(reader, "?sort=active&limit=100");
    expect(hot.rooms.map((r) => r.id).filter((id) => [first, second, third].includes(id))).toEqual([first, third, second]);
    const plain = await list(reader, "?limit=100");
    expect(plain.rooms.map((r) => r.id)).toEqual(hot.rooms.map((r) => r.id));
    expect(plain.rooms.find((r) => r.id === first)!.createdAt).toBe(fresh.rooms.find((r) => r.id === first)!.createdAt);
  });

  it("pages with its own cursor: nothing repeats or is skipped, and an activity cursor is refused there (and the other way)", async () => {
    const o = await person(app, "Page Owner");
    const reader = await person(app, "Page Reader");
    for (let i = 0; i < 5; i++) await publicRoom(o, `paged ${i}`);
    const all = (await list(reader, "?sort=new&limit=100")).rooms.map((r) => r.id);
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 50; i++) {
      const page = await list(reader, `?sort=new&limit=2${before ? `&before=${encodeURIComponent(before)}` : ""}`);
      seen.push(...page.rooms.map((r) => r.id));
      // A message in a room already shown must not move anything in this order.
      if (i === 0) expect((await o.req("POST", `rooms/${page.rooms[0].id}/messages`, { body: "moved?" })).statusCode).toBe(201);
      if (!page.hasMore) break;
      before = page.next;
    }
    expect(seen).toEqual(all);
    const activityCursor = (await list(reader, "?limit=1")).next!;
    const newCursor = (await list(reader, "?sort=new&limit=1")).next!;
    expect(newCursor.startsWith("c")).toBe(true);
    const a = await reader.req("GET", `rooms/public?sort=new&before=${encodeURIComponent(activityCursor)}`);
    expect(a.statusCode).toBe(400);
    expect(a.json()).toEqual({ error: "before is not a cursor from this list" });
    const b = await reader.req("GET", `rooms/public?before=${encodeURIComponent(newCursor)}`);
    expect(b.statusCode).toBe(400);
    // Repair (2026-12-02, reviewer): the cursor is read case-blind (ids are canonicalised at every edge), so an
    // upper-cased new cursor is still a new cursor: refused by sort=active, taken by sort=new.
    const upper = newCursor.toUpperCase();
    const c = await reader.req("GET", `rooms/public?before=${encodeURIComponent(upper)}`);
    expect(c.statusCode).toBe(400);
    expect(c.json()).toEqual({ error: "before is not a cursor from this list" });
    expect((await reader.req("GET", `rooms/public?sort=new&before=${encodeURIComponent(upper)}`)).statusCode).toBe(200);
  });

  it("the list's rule holds: no private room, no deleted room, no DM; an unknown sort is 400; an agent key is 403", async () => {
    const o = await person(app, "Rule Owner");
    const other = await person(app, "Rule Other");
    const priv = await roomWith(o, [other], "rule private");
    const gone = await publicRoom(o, "rule gone");
    expect((await o.req("DELETE", `rooms/${gone}`, { confirmName: "rule gone" })).statusCode).toBe(204);
    const dm = (await o.req("POST", "dms", { userId: other.id })).json().id as string;
    const shown = (await list(other, "?sort=new&limit=100")).rooms.map((r) => r.id);
    for (const id of [priv, gone, dm]) expect(shown).not.toContain(id);
    const bad = await other.req("GET", "rooms/public?sort=hot");
    expect(bad.statusCode).toBe(400);
    expect(Object.keys(bad.json())).toEqual(["error"]);
    const made = (await o.req("POST", "agents", { name: "Rule Bot" })).json() as { key: string };
    const agent = await app.inject({ method: "GET", url: "/api/v1/rooms/public?sort=new", headers: { authorization: `Bearer ${made.key}` } });
    expect(agent.statusCode).toBe(403);
  });
});
