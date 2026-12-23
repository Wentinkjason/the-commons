// What: GET /api/v1/admin/numbers through the app (docs/PHASE1-SPEC.md "Site numbers"; in-memory PGlite, app.inject, no
// ports): the 404 rule (signed out, a person who isn't a site admin, an agent key: the same {error} as any unknown
// address); every count against a seeded fixture whose timestamps are set by hand across three UTC days (23:59:59 and
// 00:00:00 on either side of midnight), with a deleted message and a message in a deleted room (both counted: they were
// posted; this base has no system messages), a DM, a deleted-and-restorable room and one past the 30 days, an
// invite-only room (counted private), suspended and deleted agents, site invites open, used up, revoked and expired;
// the JSON holds no name, email, id, room name or text from the fixture; the 30 second cache on an injected clock.
// Why: counts only, for the site admin, and each number says what it measures (no claim past the signal).
// How to tell it works: `npm test -w apps/api`.
// What makes it stale: a new count in SiteNumbers (add it to the fixture), or the signals changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray } from "drizzle-orm";
import {
  ACTIVE_SIGNAL, MESSAGES_COUNTED, ONLINE_SIGNAL, PAGE_VIEWS_NOT_COUNTED, ROOMS_COUNTED, SITE_NUMBERS_DAYS,
  type CreatedAgentKey, type SiteNumbers,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, messages, reports, rooms, siteInvites, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { withAuditGuardOff } from "../testing/audit-guard.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "../live/presence.js";
import { mintSiteInvite } from "./site-invites.js";
import { SiteNumbersCache, seriesDays, utcDayStart } from "./numbers.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const presence = new Presence({ graceMs: 1 });
// The app's clock for the numbers: today is 2026-12-10 (UTC). Each test that needs a fresh count moves it on past the
// cache (the day stays the same).
let t = Date.parse("2026-12-10T12:00:00Z");
const cache = new SiteNumbersCache({ now: () => t });
const at = (iso: string) => new Date(iso);
const fresh = () => { t += 60_000; };

let admin: Person;
let plain: Person;
let owner: Person;
let agentKey: string;
let countBot: string;
/** The active agent's key last used at a known time (the 404 test's real call stamps the real clock's time on it). */
const keyUsedToday = () => db.update(agents).set({ keyLastUsedAt: at("2026-12-10T11:30:00Z") }).where(eq(agents.id, countBot));
/** Every string from the fixture that must never appear in the answer. */
const secrets: string[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000), presence, siteNumbers: cache });
  await app.ready();

  // People (sign-ups through the API, then their times set by hand): 5 in all.
  admin = await person(app, "Numbers Admin");
  plain = await person(app, "Plain Person");
  owner = await person(app, "Agent Owner");
  const early = await person(app, "Early Bird");
  const ancient = await person(app, "Ancient One");
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id)); // what make-admin does
  const born: [Person, string][] = [
    [admin, "2026-12-10T00:00:00Z"], // today, first second
    [plain, "2026-12-09T23:59:59Z"], // yesterday, last second
    [owner, "2026-12-04T00:00:00Z"], // first day of the 7
    [early, "2026-12-03T23:59:59Z"], // the day before the 7 (in the 14)
    [ancient, "2026-11-01T00:00:00Z"], // before the 14
  ];
  for (const [p, when] of born) await db.update(users).set({ createdAt: at(when) }).where(eq(users.id, p.id));
  const everyone = await db.select({ id: users.id, email: users.email, name: users.displayName }).from(users);
  for (const u of everyone) secrets.push(u.id, u.email, u.name);

  // Agents: one active (key used today), one suspended (used 5 days ago), one deleted (used today), one never used.
  const made: CreatedAgentKey[] = [];
  for (const name of ["Count Bot", "Sleepy Bot", "Gone Bot", "Quiet Bot"]) {
    const res = await owner.req("POST", "agents", { name });
    expect(res.statusCode, res.body).toBe(201);
    made.push(res.json());
  }
  agentKey = made[0].key;
  countBot = made[0].agent.id;
  await keyUsedToday();
  await db.update(agents).set({ status: "suspended", keyLastUsedAt: at("2026-12-05T12:00:00Z") }).where(eq(agents.id, made[1].agent.id));
  await db.update(agents).set({ status: "deleted", keyHash: null, keyLastUsedAt: at("2026-12-10T11:00:00Z") }).where(eq(agents.id, made[2].agent.id));
  for (const m of made) secrets.push(m.agent.id, m.agent.name, m.key, m.key.slice(0, 16));

  // Rooms, straight into the table with their times: live public, live private, live invite-only (reads private), deleted
  // two days ago (restorable), deleted 40 days before the clock (past the 30, not purged yet), made before the 14, a DM.
  const room = async (name: string, values: Partial<typeof rooms.$inferInsert>) => {
    const [r] = await db.insert(rooms).values({ name, createdBy: owner.id, visibility: "private", ...values }).returning();
    secrets.push(r.id, name);
    return r.id;
  };
  const plaza = await room("Public Plaza", { visibility: "public", createdAt: at("2026-12-10T00:00:00Z") });
  const den = await room("Secret Den", { createdAt: at("2026-12-09T23:59:59Z") });
  await room("Invite Nook", { visibility: "invite", createdAt: at("2026-12-10T05:00:00Z") });
  const doomed = await room("Doomed Room", { createdAt: at("2026-12-08T10:00:00Z"), deletedAt: at("2026-12-08T12:00:00Z"), deletedBy: owner.id });
  await room("Ancient Ruin", { createdAt: at("2026-10-01T00:00:00Z"), deletedAt: at("2026-10-31T00:00:00Z"), deletedBy: owner.id });
  await room("Old Hall", { createdAt: at("2026-11-26T23:59:59Z") });
  const dmKey = `user:${owner.id}|user:${plain.id}`;
  const dm = await room("direct message", { settings: { dm: true }, dmKey, createdAt: at("2026-12-10T01:00:00Z") });
  secrets.push(dmKey);

  // Messages, by hand, across three UTC days (and one before the 14).
  const posts: [string, "user" | "agent", string, string, Date?][] = [
    [den, "user", owner.id, "2026-12-08T23:59:59Z"],
    [plaza, "agent", made[0].agent.id, "2026-12-09T00:00:00Z"],
    [dm, "user", plain.id, "2026-12-09T12:00:00Z"],
    [den, "user", owner.id, "2026-12-09T13:00:00Z", at("2026-12-09T13:05:00Z")], // deleted since: still counted
    [den, "user", owner.id, "2026-12-10T00:00:00Z"],
    [plaza, "agent", made[0].agent.id, "2026-12-10T00:00:01Z"],
    [doomed, "agent", made[0].agent.id, "2026-12-08T11:00:00Z"], // in a room deleted since: still counted (12-08)
    [den, "user", owner.id, "2026-11-26T23:59:59Z"], // before the 14: not in any day
  ];
  let i = 0;
  for (const [roomId, authorType, authorId, when, deletedAt] of posts) {
    const body = `SECRETBODY${++i}`;
    const [m] = await db.insert(messages).values({ roomId, authorType, authorId, body, createdAt: at(when), deletedAt }).returning();
    secrets.push(body, m.id);
  }

  // Site invites: open (3 uses, 1 taken), used up (1 of 1), revoked (0 of 2), expired (1 of 5).
  const inv = async (uses: number, note: string) => {
    const { invite, code } = await mintSiteInvite(db, null, { uses, note }, t);
    secrets.push(invite.id, note, code, code.replace(/-/g, ""));
    return invite.id;
  };
  const open = await inv(3, "NOTE-open");
  const usedUp = await inv(1, "NOTE-used");
  const revoked = await inv(2, "NOTE-revoked");
  const expired = await inv(5, "NOTE-expired");
  await db.update(siteInvites).set({ uses: 1 }).where(inArray(siteInvites.id, [open, usedUp, expired]));
  await db.update(siteInvites).set({ revokedAt: at("2026-12-09T00:00:00Z") }).where(eq(siteInvites.id, revoked));
  await db.update(siteInvites).set({ expiresAt: at("2026-12-09T00:00:00Z") }).where(eq(siteInvites.id, expired));

  // Reports: two open, one closed.
  for (const [body, closed] of [["REPORT-one", false], ["REPORT-two", false], ["REPORT-three", true]] as const) {
    const [r] = await db.insert(reports).values({ userId: plain.id, body, ...(closed ? { closedAt: at("2026-12-10T02:00:00Z"), closedBy: admin.id } : {}) }).returning();
    secrets.push(r.id, body);
  }

  // The audit log is the "active" signal: replace what the sign-ups wrote with rows at known times.
  await withAuditGuardOff(db, (tx) => tx.delete(auditLog)); // the 0057 guard is off for this fixture only
  const act = (actorType: "user" | "agent", actorId: string, when: string) =>
    db.insert(auditLog).values({ actorType, actorId, action: "message.post", at: at(when) });
  await act("user", admin.id, "2026-12-10T00:00:00Z"); // today
  await act("user", plain.id, "2026-12-09T23:59:59Z"); // yesterday
  await act("user", owner.id, "2026-12-04T00:00:00Z"); // first of the 7
  await act("user", owner.id, "2026-12-10T11:00:00Z"); // and today (one person, counted once)
  await act("user", early.id, "2026-12-03T23:59:59Z"); // just before the 7
  await act("user", ancient.id, "2026-12-04T00:00:00Z"); // first second of the 7, and nothing since
  await act("agent", made[0].agent.id, "2026-12-10T10:00:00Z"); // agents aren't people: never "active"
  // 2026-12-22: make-admin and revoke-admin at the shell, on the just-before-the-7 person, today. The row's actor is the
  // person the shell acted on (admin/site-admin.ts), not something they did: never "active".
  for (const action of ["site_admin.grant.shell", "site_admin.revoke.shell"]) {
    await db.insert(auditLog).values({ actorType: "user", actorId: early.id, action, target: `user:${early.id}`, at: at("2026-12-10T09:00:00Z") });
  }

  // Online now: two people (one with two tabs), an agent's socket and another agent's open wait.
  presence.socketOpened(`user:${plain.id}`);
  presence.socketOpened(`user:${owner.id}`);
  presence.socketOpened(`user:${owner.id}`);
  presence.socketOpened(`agent:${made[0].agent.id}`);
  presence.setWaiting(`agent:${made[3].agent.id}`, true);
}, 120_000);

afterAll(async () => {
  await app?.close();
  await close?.();
});

const H = { "x-commons": "1" };
async function numbers(): Promise<SiteNumbers> {
  const res = await admin.req("GET", "admin/numbers");
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  return res.json();
}

describe("GET /admin/numbers: who may ask", () => {
  it("is the unknown address's 404 to everyone but a site admin: signed out, a person, an agent key", async () => {
    const out = await app.inject({ method: "GET", url: "/api/v1/admin/numbers", headers: H });
    expect(out.statusCode).toBe(404);
    expect(out.json()).toEqual({ error: "Not found" });
    const mine = await plain.req("GET", "admin/numbers");
    expect(mine.statusCode).toBe(404);
    expect(mine.json()).toEqual({ error: "Not found" });
    const key = await app.inject({ method: "GET", url: "/api/v1/admin/numbers", headers: { authorization: `Bearer ${agentKey}` } });
    expect(key.statusCode).toBe(404);
    expect(key.json()).toEqual({ error: "Not found" });
    const unknown = await plain.req("GET", "admin/nothing-here");
    expect(mine.json()).toEqual(unknown.json()); // the same answer an address that doesn't exist gets
  });
});

describe("GET /admin/numbers: the counts", () => {
  it("counts the fixture: people, online, active, messages a day, rooms, DMs, agents, invites, reports", async () => {
    fresh();
    await keyUsedToday();
    const n = await numbers();
    const days = seriesDays(t);
    expect(days).toHaveLength(SITE_NUMBERS_DAYS);
    expect(days[0]).toBe("2026-11-27");
    expect(days[13]).toBe("2026-12-10");
    expect(n.days).toBe("UTC");
    expect(n.asOf).toBe(new Date(t).toISOString());
    const dayOf = <T extends { day: string }>(list: T[], day: string) => list.find((d) => d.day === day)!;

    // People: 5 in all; one each on 12-10, 12-09, 12-04, 12-03 (the 11-01 one is before the 14); 3 in the last 7 days.
    expect(n.people.total).toBe(5);
    expect(n.people.signupsPerDay.map((d) => d.day)).toEqual(days);
    expect(n.people.signupsPerDay.filter((d) => d.count).map((d) => [d.day, d.count])).toEqual([
      ["2026-12-03", 1], ["2026-12-04", 1], ["2026-12-09", 1], ["2026-12-10", 1],
    ]);
    expect(n.people.signedUpLast7Days).toBe(3);

    // Online now: two people (two tabs are one person), two agents (a socket, a wait).
    expect(n.onlineNow).toEqual({ people: 2, agents: 2, signal: ONLINE_SIGNAL });

    // Active (the audit log, people only): today the admin (00:00:00) and the owner (twice: once); in 7 days also the
    // plain person (yesterday 23:59:59) and the one whose only row is 12-04 00:00:00; not the 12-03 23:59:59 one.
    expect(n.active).toEqual({ today: 2, last7Days: 4, signal: ACTIVE_SIGNAL });

    // Messages: 12-08 one person + the agent in the since-deleted room; 12-09 the agent at 00:00:00, the DM and the
    // since-deleted message (people 2); 12-10 one person at 00:00:00 and one agent at 00:00:01.
    expect(n.messages.counted).toBe(MESSAGES_COUNTED);
    expect(n.messages.perDay.map((d) => d.day)).toEqual(days);
    expect(dayOf(n.messages.perDay, "2026-12-08")).toEqual({ day: "2026-12-08", people: 1, agents: 1 });
    expect(dayOf(n.messages.perDay, "2026-12-09")).toEqual({ day: "2026-12-09", people: 2, agents: 1 });
    expect(dayOf(n.messages.perDay, "2026-12-10")).toEqual({ day: "2026-12-10", people: 1, agents: 1 });
    expect(n.messages.today).toEqual({ people: 1, agents: 1 });
    expect(n.messages.perDay.reduce((s, d) => s + d.people + d.agents, 0)).toBe(7); // the 11-26 one is outside

    // Rooms: live 4 = public 1 + private 3 (one invite-only, one made before the 14); restorable 1, the 40-day-old
    // delete not; the DM apart.
    expect(n.rooms).toMatchObject({ live: 4, public: 1, private: 3, deletedRestorable: 1, counted: ROOMS_COUNTED });
    expect(n.rooms.madePerDay.filter((d) => d.count).map((d) => [d.day, d.count])).toEqual([
      ["2026-12-08", 1], ["2026-12-09", 1], ["2026-12-10", 2],
    ]);
    expect(n.dms).toEqual({ total: 1 });

    // Agents: live = active 2 + suspended 1 (the deleted one isn't); keys used: today 1, in 7 days 2.
    expect(n.agents).toEqual({ live: 3, suspended: 1, keyUsedLast24h: 1, keyUsedLast7Days: 2 });

    // Invites: open 1 (2 uses left); uses taken over all of them 1 + 1 + 0 + 1.
    expect(n.siteInvites).toEqual({ open: 1, usesTaken: 3, usesLeft: 2 });
    expect(n.reports).toEqual({ open: 2, closed: 1 });
    expect(n.pageViews).toBe(PAGE_VIEWS_NOT_COUNTED);
  });

  it("the 23:59:59 / 00:00:00 edges land on their own UTC day, and the day moves at midnight UTC", async () => {
    const before = t;
    try {
      t = Date.parse("2026-12-11T00:00:00Z"); // a new UTC day: yesterday's numbers move one place left
      const n = await numbers();
      expect(n.messages.today).toEqual({ people: 0, agents: 0 });
      expect(n.messages.perDay.at(-2)).toEqual({ day: "2026-12-10", people: 1, agents: 1 });
      expect(n.people.signupsPerDay[0].day).toBe("2026-11-28");
      expect(n.active.today).toBe(0);
      expect(n.active.last7Days).toBe(3); // 12-05..12-11: the 12-04-only person falls out; admin, plain, owner (12-10) stay
      expect(utcDayStart(t)).toBe(t);
    } finally {
      t = before + 120_000;
    }
  });

  it("holds no name, email, id, room name, key, invite code or text from the fixture", async () => {
    fresh();
    const body = JSON.stringify(await numbers());
    expect(secrets.length).toBeGreaterThan(40);
    for (const s of secrets) expect(body, `the answer contains "${s}"`).not.toContain(s);
    // Nothing shaped like a uuid or an email either.
    expect(body).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(body).not.toMatch(/@[a-z0-9-]+\.[a-z]/i);
  });

  it("is a read: no audit row, no change", async () => {
    fresh();
    const rowsBefore = (await db.select({ id: auditLog.id }).from(auditLog)).length;
    await numbers();
    expect((await db.select({ id: auditLog.id }).from(auditLog)).length).toBe(rowsBefore);
  });
});

describe("GET /admin/numbers: the 30 second cache", () => {
  it("two calls inside 30 s count once (one query set) and answer the same; at 30 s it counts again", async () => {
    fresh();
    const counted = cache.counts;
    const first = await numbers();
    expect(cache.counts).toBe(counted + 1);
    await person(app, "Late Joiner"); // a new person meanwhile: not seen until the cache runs out
    t += 29_999;
    const second = await numbers();
    expect(cache.counts).toBe(counted + 1);
    expect(second).toEqual(first);
    t += 1;
    const third = await numbers();
    expect(cache.counts).toBe(counted + 2);
    expect(third.people.total).toBe(first.people.total + 1);
    expect(third.asOf).toBe(new Date(t).toISOString());
  });

  it("calls landing together while it counts share the one count; a failed count is not kept", async () => {
    let now = 1_000_000;
    const c = new SiteNumbersCache({ now: () => now });
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    const count = async () => { runs++; await gate; return { asOf: "x" } as unknown as SiteNumbers; };
    const a = c.get(count);
    const b = c.get(count);
    release();
    expect(await a).toBe(await b);
    expect(runs).toBe(1);
    expect(c.counts).toBe(1);
    now += 30_000;
    await expect(c.get(async () => { throw new Error("database down"); })).rejects.toThrow("database down");
    await c.get(count); // the failure wasn't kept: it counts again
    expect(runs).toBe(2);
    now -= 60_000; // a clock that went back counts again rather than trusting an answer from its future
    await c.get(count);
    expect(runs).toBe(3);
  });
});
