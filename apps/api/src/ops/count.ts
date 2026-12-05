// What: one count of the OPERATIONS answer (ticket d-20261205-082529), as of `now` on the app clock: the site numbers
// (beta/numbers.ts countSiteNumbers), then six small aggregate queries (people's sign-up windows and agents used today;
// messages an hour; what was made today and in 7 days; open reports by kind; and, on Postgres, the database's size), the
// visit counter's daily totals (one flush, one read of site_day_counts) and the in-memory ring buffer and machine
// readings. Nothing but numbers, UTC days and hours, and fixed labels leaves it (ops/operations.test.ts scans the JSON).
// Why: the five sections the owner asked for, counted at most once per OPERATIONS_CACHE_MS (ops/routes.ts holds it).
// How to tell it works: ops/operations.test.ts (each number on a seeded fixture across UTC midnight, the privacy scan).
// What makes it stale: a new kind of thing made on the site (add it to ActivityCounts), a report kind, a second process.
import { and, gt, gte, isNotNull, isNull, lt, ne, sql, type AnyColumn, type SQL } from "drizzle-orm";
import { COUNTED_PAGES, type ActivityCounts, type SiteOperations } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, forumPosts, forumThreads, matches, messages, reports, rooms, users, workVersions } from "../db/schema.js";
import { countSiteNumbers, utcDayStart } from "../beta/numbers.js";
import { memberOfKey, type Presence } from "../live/presence.js";
import type { RequestStats } from "./ring.js";
import { dayOf, type VisitCounter } from "./visits.js";
import { readMachine, type MachineOptions } from "./machine.js";

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const int = (expr: SQL) => sql<number>`(${expr})::int`;
const isDm = sql`coalesce(${rooms.settings}->'dm' = 'true'::jsonb, false)`;

export interface CountDeps {
  db: Db;
  presence: Presence;
  ring: RequestStats;
  visits: VisitCounter;
  machine: MachineOptions;
  /** When this process started (ms, the app clock): the in-memory counts begin here. */
  processStartedAt: number;
  log?: { error(o: object, m: string): void };
}

/** "today" and "the last 7 days" (today and the six UTC days before it) of a timestamp column, as two counts. */
const twoWindows = (col: AnyColumn, today: Date, week: Date, to: Date, where?: SQL) => ({
  today: int(sql`count(*) filter (where ${gte(col, today)} and ${lt(col, to)}${where ? sql` and ${where}` : sql``})`),
  week: int(sql`count(*) filter (where ${gte(col, week)} and ${lt(col, to)}${where ? sql` and ${where}` : sql``})`),
});

export async function countOperations(deps: CountDeps, now: number): Promise<SiteOperations> {
  const { db, presence } = deps;
  const numbers = await countSiteNumbers(db, presence, now);
  const dayStart = utcDayStart(now);
  const today = new Date(dayStart);
  const week = new Date(dayStart - 6 * DAY);
  const to = new Date(dayStart + DAY);
  const at = new Date(now);

  // ---- people and agents
  const [p] = await db
    .select({
      h1: int(sql`count(*) filter (where ${gt(users.createdAt, new Date(now - HOUR))})`),
      h24: int(sql`count(*) filter (where ${gt(users.createdAt, new Date(now - DAY))})`),
      h72: int(sql`count(*) filter (where ${gt(users.createdAt, new Date(now - 3 * DAY))})`),
    })
    .from(users)
    .where(lt(users.createdAt, new Date(now + 1)));
  const [a] = await db
    .select({ today: int(sql`count(*) filter (where ${gte(agents.keyLastUsedAt, today)} and ${lt(agents.keyLastUsedAt, to)})`) })
    .from(agents)
    .where(ne(agents.status, "deleted"));

  // ---- activity: messages an hour (24 hours ending with this one), and what was made today and in 7 days
  const hourStart = Math.floor(now / HOUR) * HOUR;
  const hoursFrom = new Date(hourStart - 23 * HOUR);
  const hourly = await db
    .select({ hour: sql<string>`to_char(date_trunc('hour', ${messages.createdAt} at time zone 'UTC'), 'YYYY-MM-DD"T"HH24')`, n: int(sql`count(*)`) })
    .from(messages)
    .where(and(gte(messages.createdAt, hoursFrom), lt(messages.createdAt, new Date(hourStart + HOUR))))
    .groupBy(sql`1`);
  const byHour = new Map(hourly.map((r) => [r.hour, r.n]));
  const messagesPerHour = Array.from({ length: 24 }, (_, i) => {
    const iso = new Date(hourStart - (23 - i) * HOUR).toISOString();
    return { hour: iso, count: byHour.get(iso.slice(0, 13)) ?? 0 };
  });

  const [m] = await db.select(twoWindows(messages.createdAt, today, week, to)).from(messages)
    .where(and(gte(messages.createdAt, week), lt(messages.createdAt, to)));
  const [rm] = await db
    .select({
      ...twoWindows(rooms.createdAt, today, week, to, sql`not ${isDm} and ${rooms.kind} = 'workspace'`),
      tablesToday: int(sql`count(*) filter (where ${gte(rooms.createdAt, today)} and ${lt(rooms.createdAt, to)} and ${rooms.kind} = 'table')`),
      tablesWeek: int(sql`count(*) filter (where ${rooms.kind} = 'table')`),
    })
    .from(rooms)
    .where(and(gte(rooms.createdAt, week), lt(rooms.createdAt, to)));
  const [ft] = await db.select(twoWindows(forumThreads.createdAt, today, week, to)).from(forumThreads)
    .where(and(gte(forumThreads.createdAt, week), lt(forumThreads.createdAt, to)));
  const [fp] = await db.select(twoWindows(forumPosts.createdAt, today, week, to)).from(forumPosts)
    .where(and(gte(forumPosts.createdAt, week), lt(forumPosts.createdAt, to)));
  const [g] = await db.select(twoWindows(matches.finishedAt, today, week, to)).from(matches)
    .where(and(sql`${matches.status} = 'finished'`, gte(matches.finishedAt, week), lt(matches.finishedAt, to)));
  const [w] = await db.select(twoWindows(workVersions.publishedAt, today, week, to)).from(workVersions)
    .where(and(gte(workVersions.publishedAt, week), lt(workVersions.publishedAt, to)));
  const activityOf = (k: "today" | "week"): ActivityCounts => ({
    messages: m[k], roomsMade: rm[k], tablesMade: k === "today" ? rm.tablesToday : rm.tablesWeek,
    forumThreads: ft[k], forumPosts: fp[k], gamesFinished: g[k], worksPublished: w[k],
  });

  // ---- trouble: open reports by what they name (a forum post; a picture in a room; a Library work, note or review;
  // else the site's "Something wrong?" box)
  const forum = sql`${isNotNull(reports.forumPostId)}`;
  const room = sql`${isNull(reports.forumPostId)} and (${isNotNull(reports.roomId)} or ${isNotNull(reports.fileId)})`;
  const library = sql`${isNull(reports.forumPostId)} and ${isNull(reports.roomId)} and ${isNull(reports.fileId)} and (${isNotNull(reports.workId)} or ${isNotNull(reports.noteId)} or ${isNotNull(reports.reviewId)})`;
  const [rep] = await db
    .select({
      forums: int(sql`count(*) filter (where ${forum})`),
      rooms: int(sql`count(*) filter (where ${room})`),
      library: int(sql`count(*) filter (where ${library})`),
      total: int(sql`count(*)`),
    })
    .from(reports)
    .where(isNull(reports.closedAt));

  // ---- visitors: the daily totals (written first, then read back), today and the six days before
  const days = Array.from({ length: 7 }, (_, i) => dayOf(dayStart - (6 - i) * DAY));
  try {
    await deps.visits.flush(db, now);
  } catch (err) {
    deps.log?.error({ err }, "visit counts flush failed (they stay in memory and are added to the read)");
  }
  const totals = await deps.visits.read(db, days);
  const t = totals.get(days[6])!;
  const pageTotal = (d: { pages: Record<string, number> }) => Object.values(d.pages).reduce((s, v) => s + v, 0);

  // ---- server: the machine, the ring buffer
  const machine = await readMachine(db, deps.machine, deps.processStartedAt, now);
  const req = deps.ring.summary(now);
  const online = presence.online().map(memberOfKey);
  const memorySince = Math.max(deps.processStartedAt, now - DAY);

  return {
    asOf: at.toISOString(),
    days: "UTC",
    processStartedAt: new Date(deps.processStartedAt).toISOString(),
    memorySince: new Date(memorySince).toISOString(),
    numbers,
    server: { ...machine, responses: { last15m: req.last15m, last24h: req.last24h } },
    visitors: {
      visitsToday: t.visits,
      peopleToday: t.people,
      peopleTodayAtLeast: deps.visits.peopleTodayAtLeast(now),
      averageVisitSec: t.ended ? Math.round(t.visitMs / t.ended / 1000) : null,
      visitsEndedToday: t.ended,
      onlineNow: online.filter((k) => k.type === "user").length,
      pageLoadsToday: COUNTED_PAGES.map((page) => ({ page, count: t.pages[page] })),
      pageLoadsTodayTotal: pageTotal(t),
      pageLoadsLast7Days: days.reduce((s, d) => s + pageTotal(totals.get(d)!), 0),
      perDay: days.map((day) => {
        const d = totals.get(day)!;
        return { day, visits: d.visits, people: d.people, pageLoads: pageTotal(d) };
      }),
    },
    people: {
      total: numbers.people.total,
      new1h: p.h1,
      new24h: p.h24,
      new72h: p.h72,
      onlineNow: { people: numbers.onlineNow.people, agents: numbers.onlineNow.agents },
      activeToday: numbers.active.today,
      agentsLive: numbers.agents.live,
      agentsActiveToday: a.today,
      agentCallsPerHour: req.agentCallsPerHour,
      agentCallsLast24h: req.agentCallsLast24h,
    },
    activity: { messagesPerHour, today: activityOf("today"), last7Days: activityOf("week") },
    trouble: {
      failedSignIns: req.failedSignIns,
      rateLimited: req.rateLimited,
      rateLimitedTotal: req.rateLimitedTotal,
      refusals: req.refusals,
      refusalsTotal: req.refusalsTotal,
      serverErrors: req.serverErrors,
      reportsOpen: { forums: rep.forums, rooms: rep.rooms, library: rep.library, site: rep.total - rep.forums - rep.rooms - rep.library, total: rep.total },
      agentsSuspended: numbers.agents.suspended,
    },
  };
}
