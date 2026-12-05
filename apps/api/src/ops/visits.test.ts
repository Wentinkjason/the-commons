// What: the OPERATIONS visit counter (ops/visits.ts) on a test database and a hand-set clock: a visit from presence's
// online edge to its offline edge (the grace taken off), a reload inside the grace is one visit, agents aren't
// visitors, different people today, a visit across UTC midnight, the daily totals written and read back (sums added,
// people kept at the larger), a restart's lower bound, a failed flush kept for the next, the signed-out page loads and
// their hourly cap per address, and nothing in the table but day, counter name and number.
// Why: "how many people visited today, how long they stayed", aggregate and first-party; no person's trail is kept.
// How to tell it works: `npm test -w apps/api -- ops/visits`.
// What makes it stale: presence's edges or grace changing meaning, a counter added (DAY_COUNTERS).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Presence } from "../live/presence.js";
import type { Db } from "../db/index.js";
import { siteDayCounts } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { VisitCounter } from "./visits.js";

let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

const GRACE = 5_000;
/** Presence on a hand-fired timer: `fire()` runs the graces that are due. */
function manualPresence() {
  const timers: { fn: () => void; cancelled: boolean }[] = [];
  const presence = new Presence({
    graceMs: GRACE,
    setTimer: (fn) => { const t = { fn, cancelled: false }; timers.push(t); return () => { t.cancelled = true; }; },
  });
  const fire = () => { for (const t of timers.splice(0)) if (!t.cancelled) t.fn(); };
  return { presence, fire };
}

describe("VisitCounter", () => {
  it("counts visits from the edges, takes the grace off, ignores agents and reloads; totals written and read back", async () => {
    let t = Date.parse("2026-12-10T10:00:00Z");
    const now = () => t;
    const { presence, fire } = manualPresence();
    const v = new VisitCounter({ now, graceMs: GRACE });
    v.watch(presence);
    // Ann: one visit of 10 minutes, with a reload inside the grace (one visit, not two).
    presence.socketOpened("user:ann");
    t += 5 * 60_000;
    presence.socketClosed("user:ann");
    t += 1_000;
    presence.socketOpened("user:ann"); // back inside the grace: the same visit
    t += 5 * 60_000 - 1_000;
    presence.socketClosed("user:ann");
    t += GRACE;
    fire(); // the first close's grace was cancelled by the reload; this one ends the visit
    // Bob: still online. An agent: never a visit.
    presence.socketOpened("user:bob");
    presence.socketOpened("agent:bot");
    expect(v.peopleToday()).toBe(2);

    await v.flush(db);
    const read = await v.read(db, ["2026-12-09", "2026-12-10"]);
    const day = read.get("2026-12-10")!;
    expect(day.visits).toBe(2);
    expect(day.ended).toBe(1);
    expect(day.visitMs).toBe(10 * 60_000); // the grace is not counted as time on the site
    expect(day.people).toBe(2);
    expect(read.get("2026-12-09")!.visits).toBe(0);
    // The table holds the day, a counter name and a number: no person.
    const rows = await db.select().from(siteDayCounts);
    expect(JSON.stringify(rows)).not.toMatch(/ann|bob|bot|user:|agent:/);
    expect(rows.map((r) => r.name).sort()).toEqual(["people_seen", "visit_ms", "visits", "visits_ended"]);

    // A second flush adds only what is new (sums), and keeps the larger people count.
    presence.socketOpened("user:cat");
    await v.flush(db);
    const again = (await v.read(db, ["2026-12-10"])).get("2026-12-10")!;
    expect(again.visits).toBe(3);
    expect(again.people).toBe(3);
    expect(again.ended).toBe(1);

    // Midnight: Bob's visit began yesterday and ends today; he is seen today too (still online at the turn).
    t = Date.parse("2026-12-11T00:10:00Z");
    expect(v.peopleToday()).toBe(2); // Bob and Cat, online across midnight
    presence.socketClosed("user:bob");
    t += GRACE;
    fire();
    await v.flush(db);
    const both = await v.read(db, ["2026-12-10", "2026-12-11"]);
    expect(both.get("2026-12-10")!.people).toBe(3); // yesterday keeps its count
    expect(both.get("2026-12-11")!.visits).toBe(0); // nobody began a visit today
    expect(both.get("2026-12-11")!.ended).toBe(1); // Bob's visit ended today
    expect(both.get("2026-12-11")!.people).toBe(2);
    await db.delete(siteDayCounts);
  });

  it("a restart today is a lower bound for people; endAll counts everyone still online; a failed flush is kept", async () => {
    let t = Date.parse("2026-12-12T09:00:00Z");
    const v = new VisitCounter({ now: () => t, graceMs: GRACE });
    expect(v.peopleTodayAtLeast()).toBe(true); // started at 09:00 today
    const early = new VisitCounter({ now: () => Date.parse("2026-12-12T00:00:00Z"), graceMs: GRACE });
    expect(early.peopleTodayAtLeast(Date.parse("2026-12-12T12:00:00Z"))).toBe(false); // started at midnight: whole day seen
    // A stored count from the process before the restart is kept when this one has seen fewer.
    await db.insert(siteDayCounts).values({ day: "2026-12-12", name: "people_seen", count: 7 });
    v.began("user:dee");
    t += 60_000;
    v.endAll();
    await v.flush(db);
    const d = (await v.read(db, ["2026-12-12"])).get("2026-12-12")!;
    expect(d.people).toBe(7);
    expect(d.ended).toBe(1);
    expect(d.visitMs).toBe(60_000); // no grace at a stop: they were here until it
    // A flush that fails keeps its counts for the next one (and the read adds them meanwhile).
    v.began("user:eve");
    const broken = { insert: () => { throw new Error("database away"); } } as unknown as Db;
    await expect(v.flush(broken)).rejects.toThrow("database away");
    expect((await v.read(db, ["2026-12-12"])).get("2026-12-12")!.visits).toBe(2);
    await v.flush(db);
    expect((await v.read(db, ["2026-12-12"])).get("2026-12-12")!.visits).toBe(2);
    await db.delete(siteDayCounts);
  });

  it("signed-out page loads: a counter per page, at most N an address an hour", async () => {
    let t = Date.parse("2026-12-13T08:00:00Z");
    const v = new VisitCounter({ now: () => t, graceMs: GRACE, pageLoadsPerHour: 3 });
    expect(v.pageLoad("signin", "203.0.113.9")).toBe(true);
    expect(v.pageLoad("signup", "203.0.113.9")).toBe(true);
    expect(v.pageLoad("signin", "203.0.113.9")).toBe(true);
    expect(v.pageLoad("signin", "203.0.113.9")).toBe(false); // the fourth this hour from one address
    expect(v.pageLoad("connect", "198.51.100.4")).toBe(true);
    t += 60 * 60_000 + 1;
    expect(v.pageLoad("signin", "203.0.113.9")).toBe(true); // a new hour
    await v.flush(db);
    const day = (await v.read(db, ["2026-12-13"])).get("2026-12-13")!;
    expect(day.pages).toEqual({ signin: 3, signup: 1, reset: 0, invite: 0, connect: 1 });
    const rows = await db.select().from(siteDayCounts);
    expect(JSON.stringify(rows)).not.toMatch(/203\.0|198\.51/);
    await db.delete(siteDayCounts);
  });
});
