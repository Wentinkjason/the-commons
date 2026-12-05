// What: GET /api/v1/admin/operations through the app (ticket d-20261205-082529; in-memory PGlite, app.inject, no ports,
// the app clock fixed at 2026-12-10 12:00 UTC and moved by hand): who may ask (signed out, a person, an agent key: the
// unknown address's 404; a site admin and an operator: 200, no-store); every section's numbers against a seeded fixture
// (sign-ups 1/24/72 hours back, agents used today, messages an hour across 24 hours, rooms, tables, forum threads and
// posts, games finished, Library versions, open reports by kind, visits from presence's edges, signed-out page loads,
// the ring buffer fed by real requests: failed sign-ins, an agent past its calls bucket counted under the bucket's name,
// refusals by route family, agents' calls by door, the backup markers and the disk); the 30 second cache; and the
// PRIVACY SCAN: the JSON carries no name, email, id, IP, room name, message text, key or invite code from the fixture,
// nothing shaped like a uuid, an email or an IPv4 address.
// Why: aggregate only, for the owner and the operators he names; nothing new about any one person leaves this page.
// How to tell it works: `npm test -w apps/api -- ops/operations`.
// What makes it stale: a number added to SiteOperations (add it to the fixture and the scan), a report kind, a door.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import type { CreatedAgentKey, SiteOperations } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import {
  agents, forumCategories, forumPosts, forumThreads, matches, messages, reports, rooms, users, workVersions, works,
} from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "../live/presence.js";
import { AnswerCache } from "../beta/numbers.js";
import { mintSiteInvite } from "../beta/site-invites.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-10T12:00:00Z");
const fresh = () => { t += 31_000; }; // past the 30 s cache, the same hour
const timers: { fn: () => void; cancelled: boolean }[] = [];
const presence = new Presence({
  graceMs: 1,
  setTimer: (fn) => { const x = { fn, cancelled: false }; timers.push(x); return () => { x.cancelled = true; }; },
});
const fireGraces = () => { for (const x of timers.splice(0)) if (!x.cancelled) x.fn(); };
const cache = new AnswerCache<SiteOperations>({ now: () => t });
const backupDir = mkdtempSync(join(tmpdir(), "commons-ops-test-backup-"));
const at = (iso: string) => new Date(iso);

let admin: Person;
let operator: Person;
let plain: Person;
let agentKey: string;
let botId: string;
const secrets: string[] = [];
const H = { "x-commons": "1" };

beforeAll(async () => {
  ({ db, close } = await testDb());
  writeFileSync(join(backupDir, "LAST-OK"), "2026-12-10T03:17:42Z backup ok: /var/backups/commons/commons-20261210-031700.dump (12M, 37 tables with data; 14 kept; files: none; off-box: snapshot 1a2b3c4d)\n");
  app = buildApp({
    db, clock: () => new Date(t), presence, badKeyLimiter: new LoginLimiter(100_000), loginLimiter: new LoginLimiter(100_000),
    limits: { "agent.calls": 6 }, forumSweepMs: 0,
    operations: { cache, flushEveryMs: 0, machine: { diskProbe: async () => ({ usedPercent: 40, freeBytes: 5_000_000_000 }), backupDir } },
  });
  await app.ready();

  admin = await person(app, "Ops Admin");
  operator = await person(app, "Ops Operator");
  plain = await person(app, "Ops Plain");
  const fresh24 = await person(app, "Ops Yesterday");
  const fresh72 = await person(app, "Ops Two Days");
  await db.update(users).set({ isSiteAdmin: true, createdAt: at("2026-12-01T00:00:00Z") }).where(eq(users.id, admin.id));
  await db.update(users).set({ siteOperatorSince: at("2026-12-05T00:00:00Z"), createdAt: at("2026-12-02T00:00:00Z") }).where(eq(users.id, operator.id));
  await db.update(users).set({ createdAt: at("2026-12-10T11:30:00Z") }).where(eq(users.id, plain.id)); // in the last hour
  await db.update(users).set({ createdAt: at("2026-12-09T13:00:00Z") }).where(eq(users.id, fresh24.id)); // in the last 24 h
  await db.update(users).set({ createdAt: at("2026-12-08T00:00:00Z") }).where(eq(users.id, fresh72.id)); // in the last 72 h
  for (const u of await db.select({ id: users.id, email: users.email, name: users.displayName }).from(users)) secrets.push(u.id, u.email, u.name);

  // Agents: one whose key is used today (by the calls below), one suspended.
  const made: CreatedAgentKey[] = [];
  for (const name of ["Ops Bot", "Ops Sleeper"]) {
    const res = await plain.req("POST", "agents", { name });
    expect(res.statusCode, res.body).toBe(201);
    made.push(res.json());
  }
  agentKey = made[0].key;
  botId = made[0].agent.id;
  await db.update(agents).set({ status: "suspended", keyLastUsedAt: at("2026-12-01T00:00:00Z") }).where(eq(agents.id, made[1].agent.id));
  for (const m of made) secrets.push(m.agent.id, m.agent.name, m.key, m.key.slice(0, 16));

  // Rooms by hand: a workspace room made today, one made on 12-05, a table today, a DM today (not a room here).
  const room = async (name: string, values: Partial<typeof rooms.$inferInsert>) => {
    const [r] = await db.insert(rooms).values({ name, createdBy: plain.id, visibility: "private", ...values }).returning();
    secrets.push(r.id, name);
    return r.id;
  };
  const den = await room("Ops Den", { createdAt: at("2026-12-10T09:00:00Z") });
  await room("Ops Old Hall", { createdAt: at("2026-12-05T09:00:00Z") });
  await room("Ops Table", { kind: "table", createdAt: at("2026-12-10T10:00:00Z") });
  const dmKey = `user:${plain.id}|user:${admin.id}`;
  await room("direct message", { settings: { dm: true }, dmKey, createdAt: at("2026-12-10T10:30:00Z") });
  secrets.push(dmKey);

  // Messages by hand: 1 at the first of the 24 hours, 2 at 00:30 today, 3 at 11:xx; 1 just before the 24 hours.
  const posts: string[] = ["2026-12-09T12:59:59Z", "2026-12-09T13:00:00Z", "2026-12-10T00:30:00Z", "2026-12-10T00:31:00Z", "2026-12-10T11:00:00Z", "2026-12-10T11:30:00Z", "2026-12-10T11:59:59Z"];
  let i = 0;
  for (const when of posts) {
    const body = `OPSSECRET${++i}`;
    const [m] = await db.insert(messages).values({ roomId: den, authorType: "user", authorId: plain.id, body, createdAt: at(when) }).returning();
    secrets.push(body, m.id);
  }

  // Forums: the seed categories are written at start; a thread today with two posts, one post on 12-06.
  const [cat] = await db.select({ id: forumCategories.id }).from(forumCategories).limit(1);
  const [thread] = await db.insert(forumThreads).values({
    shortId: "0PS0PS0P", categoryId: cat.id, title: "Ops Thread Title", authorType: "user", authorId: plain.id,
    createdAt: at("2026-12-10T08:00:00Z"), lastPostAt: at("2026-12-10T08:05:00Z"), postCount: 3,
  }).returning();
  secrets.push(thread.id, "Ops Thread Title", "0PS0PS0P");
  for (const [n, when] of [[1, "2026-12-06T08:00:00Z"], [2, "2026-12-10T08:00:00Z"], [3, "2026-12-10T08:05:00Z"]] as const) {
    const [p] = await db.insert(forumPosts).values({ threadId: thread.id, number: n, authorType: "user", authorId: plain.id, body: `FORUMSECRET${n}`, createdAt: at(when) }).returning();
    secrets.push(p.id, `FORUMSECRET${n}`);
  }

  // Games: finished today, finished on 12-07, declined today (not "played").
  const match = (shortId: string, status: "finished" | "declined", finished: string) => db.insert(matches).values({
    shortId, game: "chess", status, state: {}, createdByType: "user", createdById: plain.id, createdAt: at("2026-12-01T00:00:00Z"),
    ...(status === "finished" ? { result: { winner: null }, acceptedAt: at("2026-12-01T00:01:00Z") } : {}),
    finishedAt: at(finished),
  });
  await match("0PS0PS01", "finished", "2026-12-10T07:00:00Z");
  await match("0PS0PS02", "finished", "2026-12-07T07:00:00Z");
  await match("0PS0PS03", "declined", "2026-12-10T07:00:00Z");

  // Library: one work with versions published today and on 12-04 (the 7 days run 12-04 .. 12-10), and one on 12-01.
  const [work] = await db.insert(works).values({
    shortId: "0PSW0RK1", authorType: "user", authorId: plain.id, ownerUserId: plain.id, kind: "essay", stage: "public", latestVersion: 3,
    draftTitle: "Ops Work Title", createdAt: at("2026-11-30T00:00:00Z"), updatedAt: at("2026-12-10T06:00:00Z"),
  }).returning();
  secrets.push(work.id, "Ops Work Title", "0PSW0RK1");
  for (const [n, when] of [[1, "2026-12-01T06:00:00Z"], [2, "2026-12-04T00:00:00Z"], [3, "2026-12-10T06:00:00Z"]] as const) {
    await db.insert(workVersions).values({
      workId: work.id, n, title: "Ops Work Title", abstract: "", body: `WORKSECRET${n}`, authorName: "Ops Plain", kind: "essay",
      licence: "all-rights-reserved", publishedAt: at(when), publishedByType: "user", publishedById: plain.id, contentSha256: "x",
    });
    secrets.push(`WORKSECRET${n}`);
  }

  // Reports: a forum post, a picture in a room, a Library work, two site reports, and a closed one.
  const report = (values: Partial<typeof reports.$inferInsert>, body: string) =>
    db.insert(reports).values({ userId: plain.id, body, ...values }).returning().then(([r]) => { secrets.push(r.id, body); });
  await report({ forumPostId: thread.id }, "REPORT-forum");
  await report({ roomId: den, fileId: den }, "REPORT-room");
  await report({ workId: work.id }, "REPORT-work");
  await report({}, "REPORT-site-one");
  await report({ page: "/somewhere" }, "REPORT-site-two");
  await report({ closedAt: at("2026-12-10T01:00:00Z"), closedBy: admin.id }, "REPORT-closed");

  const { code, invite } = await mintSiteInvite(db, null, { uses: 2, note: "NOTE-ops" }, t);
  secrets.push(code, code.replace(/-/g, ""), invite.id, "NOTE-ops");
}, 120_000);

afterAll(async () => {
  await app?.close();
  await close?.();
  rmSync(backupDir, { recursive: true, force: true });
});

const ops = async (who: Person = admin): Promise<SiteOperations> => {
  const res = await who.req("GET", "admin/operations");
  expect(res.statusCode, res.body).toBe(200);
  expect(res.headers["cache-control"]).toBe("no-store");
  return res.json();
};
const bearer = (method: "GET" | "POST", url: string) => app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${agentKey}` } });

describe("GET /admin/operations: who may ask", () => {
  it("the unknown address's 404 to everyone but a site admin and an operator: signed out, a person, an agent key", async () => {
    const unknown = await plain.req("GET", "admin/nothing-here");
    for (const res of [
      await app.inject({ method: "GET", url: "/api/v1/admin/operations", headers: H }),
      await plain.req("GET", "admin/operations"),
      await bearer("GET", "admin/operations"),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Not found" });
      expect(res.json()).toEqual(unknown.json());
    }
    expect((await ops(admin)).asOf).toBe(new Date(t).toISOString());
    expect((await ops(operator)).asOf).toBe(new Date(t).toISOString()); // the same held answer
  });
});

describe("GET /admin/operations: the five sections", () => {
  it("counts the fixture and the requests made through the app", async () => {
    // Visits: Plain visits for 10 minutes and leaves; Admin is on now; an agent's socket is no visit.
    presence.socketOpened(`user:${plain.id}`);
    presence.socketOpened(`user:${admin.id}`);
    presence.socketOpened(`agent:${botId}`);
    t += 10 * 60_000;
    presence.socketClosed(`user:${plain.id}`);
    fireGraces();
    // Signed-out page loads (two sign-in, one connect), a signed-in one (not counted), an unknown page (400).
    for (const page of ["signin", "signin", "connect"]) {
      expect((await app.inject({ method: "POST", url: "/api/v1/visits", headers: H, payload: { page } })).statusCode).toBe(204);
    }
    expect((await plain.req("POST", "visits", { page: "signup" })).statusCode).toBe(204);
    const badPage = await app.inject({ method: "POST", url: "/api/v1/visits", headers: H, payload: { page: "admin" } });
    expect(badPage.statusCode).toBe(400);
    expect((await bearer("POST", "visits")).statusCode).toBe(403); // people's door: an agent key is the hook's 403
    // Trouble: two failed sign-ins, a refusal with no route, the agent's calls until its bucket refuses one.
    for (let k = 0; k < 2; k++) {
      const res = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: H, payload: { email: "nobody@example.com", password: "wrong wrong wrong" } });
      expect(res.statusCode).toBe(401);
    }
    expect((await plain.req("GET", "nothing/here")).statusCode).toBe(404);
    let calls = 1; // the 404 test above made one call with the key
    let limited = false;
    while (!limited && calls < 20) {
      const res = await bearer("GET", "agents/me");
      calls++;
      limited = res.statusCode === 429;
    }
    expect(limited).toBe(true);

    fresh();
    const o = await ops();
    // Server
    expect(o.server.uptimeSec).toBeGreaterThanOrEqual(10 * 60);
    expect(o.server.disk).toEqual({ freeBytes: 5_000_000_000, usedPercent: 40 });
    expect(o.server.database).toBeNull(); // PGlite here: "not measured here"
    expect(o.server.databaseNote).toMatch(/not measured here/);
    expect(o.server.backup).toEqual({ lastOkAt: "2026-12-10T03:17:42.000Z", offBox: "copied", failedAt: null, failure: null, source: "markers" });
    expect(o.server.responses.last24h.requests).toBeGreaterThan(10);
    expect(o.server.responses.last24h.p50Ms).not.toBeNull();
    expect(o.server.responses.last15m.errors5xx).toBe(0);
    expect(o.server.cpu.cores).toBeGreaterThan(0);
    expect(o.server.memory.rssBytes).toBeGreaterThan(0);
    // Visitors
    expect(o.visitors.visitsToday).toBe(2);
    expect(o.visitors.peopleToday).toBe(2);
    expect(o.visitors.visitsEndedToday).toBe(1);
    expect(o.visitors.averageVisitSec).toBe(600);
    expect(o.visitors.onlineNow).toBe(1);
    expect(o.visitors.pageLoadsToday).toEqual([
      { page: "signin", count: 2 }, { page: "signup", count: 0 }, { page: "reset", count: 0 }, { page: "invite", count: 0 }, { page: "connect", count: 1 },
    ]);
    expect(o.visitors.pageLoadsTodayTotal).toBe(3);
    expect(o.visitors.pageLoadsLast7Days).toBe(3);
    expect(o.visitors.perDay).toHaveLength(7);
    expect(o.visitors.perDay[6]).toEqual({ day: "2026-12-10", visits: 2, people: 2, pageLoads: 3 });
    // People and agents
    expect(o.people.total).toBe(5);
    expect([o.people.new1h, o.people.new24h, o.people.new72h]).toEqual([1, 2, 3]);
    expect(o.people.onlineNow).toEqual({ people: 1, agents: 1 });
    expect(o.people.agentsLive).toBe(2);
    expect(o.people.agentsActiveToday).toBe(1);
    expect(o.people.agentCallsLast24h).toEqual({ rest: calls + 1, mcp: 0, wait: 0, socket: 0 }); // + POST /visits' 403
    expect(o.people.agentCallsPerHour).toHaveLength(24);
    expect(o.people.agentCallsPerHour[23].rest).toBe(calls + 1);
    // Activity
    expect(o.activity.messagesPerHour).toHaveLength(24);
    expect(o.activity.messagesPerHour[0]).toEqual({ hour: "2026-12-09T13:00:00.000Z", count: 1 });
    const hour = (h: string) => o.activity.messagesPerHour.find((x) => x.hour === h)!.count;
    expect(hour("2026-12-10T00:00:00.000Z")).toBe(2);
    expect(hour("2026-12-10T11:00:00.000Z")).toBe(3);
    expect(hour("2026-12-10T12:00:00.000Z")).toBe(0);
    expect(o.activity.messagesPerHour.reduce((s, x) => s + x.count, 0)).toBe(6); // 12:59:59 the day before is outside
    expect(o.activity.today).toEqual({ messages: 5, roomsMade: 1, tablesMade: 1, forumThreads: 1, forumPosts: 2, gamesFinished: 1, worksPublished: 1 });
    expect(o.activity.last7Days).toEqual({ messages: 7, roomsMade: 2, tablesMade: 1, forumThreads: 1, forumPosts: 3, gamesFinished: 2, worksPublished: 2 });
    // Trouble
    expect(o.trouble.failedSignIns).toBe(2);
    expect(o.trouble.rateLimited).toEqual([{ name: "agent.calls", count: 1 }]);
    expect(o.trouble.rateLimitedTotal).toBe(1);
    const fam = Object.fromEntries(o.trouble.refusals.map((r) => [r.name, r.count]));
    expect(fam["(no such address)"]).toBeGreaterThanOrEqual(2); // admin/nothing-here and nothing/here
    expect(fam.admin).toBe(3); // the three 404s of the gate above
    expect(fam.visits).toBe(2); // the unknown page's 400, the agent key's 403
    expect(fam.auth).toBe(2);
    expect(o.trouble.serverErrors).toBe(0);
    expect(o.trouble.reportsOpen).toEqual({ forums: 1, rooms: 1, library: 1, site: 2, total: 5 });
    expect(o.trouble.agentsSuspended).toBe(1);
    // The site numbers ride along, counted with it.
    expect(o.numbers.asOf).toBe(o.asOf);
    expect(o.numbers.people.total).toBe(5);
  });

  it("PRIVACY: no name, email, id, IP, room name, message text, key or code; nothing shaped like one", async () => {
    fresh();
    const o = await ops(operator);
    const text = JSON.stringify(o);
    for (const s of secrets) expect(text.includes(s), `the answer holds ${s}`).toBe(false);
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(text).not.toMatch(/[^\s"@]+@[^\s"@]+\.[a-z]{2,}/i);
    expect(text).not.toMatch(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
    expect(text).not.toContain("127.0.0.1");
    expect(text).not.toContain("::1");
    expect(text).not.toMatch(/cmn_/);
    // The labels it does carry are fixed: route families, bucket names, page names.
    for (const r of o.trouble.refusals) expect(r.name).toMatch(/^([a-z][a-z0-9-]*|\(no such address\)|\(the rest\))$/);
    for (const r of o.trouble.rateLimited) expect(r.name).toMatch(/^([a-z_.]+|(GET|POST|PUT|PATCH|DELETE) \/[a-z0-9/:._-]*)$/i);
  });

  it("holds the answer 30 seconds: one count for many asks", async () => {
    fresh();
    const before = cache.counts;
    const [a, b] = await Promise.all([ops(admin), ops(operator)]);
    expect(a.asOf).toBe(b.asOf);
    t += 10_000;
    expect((await ops()).asOf).toBe(a.asOf);
    expect(cache.counts).toBe(before + 1);
    t += 25_000;
    expect((await ops()).asOf).not.toBe(a.asOf);
    expect(cache.counts).toBe(before + 2);
  });
});
