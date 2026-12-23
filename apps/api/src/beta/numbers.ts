// What: GET /api/v1/admin/numbers (docs/PHASE1-SPEC.md "Site numbers", 2026-12-02): the site admin's counts for the
// closed beta, from what the schema already holds and the in-memory presence store. Counts only: no name, email, id of a
// person or agent, room name or anything from inside a room ever goes into the answer (numbers.test.ts scans it).
// Why: Jason: "we also need analytics on the website so that I or mods of a certain level can see the analytics for the
// site: views, concurrent users, all that stuff." The small first piece; page views need their own design (not here).
// Rules: site admins only, the same 404 as the other admin routes for everyone else (signed out, a person, an agent key:
// the route is flagged for agents so a key meets the same gate and the same 404). Days are UTC days. Each number names
// what it measures (packages/shared numbers.ts: ONLINE_SIGNAL, ACTIVE_SIGNAL, MESSAGES_COUNTED, ROOMS_COUNTED).
// The answer is held in memory for SITE_NUMBERS_CACHE_MS (SiteNumbersCache), and requests landing together while it
// counts share the one count, so a refreshing admin can't load the database. A read: no audit row, no writes.
// How to tell it works: beta/numbers.test.ts (every count on a seeded fixture across three UTC days, the 404 rule, the
// JSON holds no name, email or id, the cache on an injected clock), rooms/delete-doors.test.ts, e2e/admin-numbers.mjs.
// What makes it stale: a second API process (online now is this process's sockets, like the hub), page-view tracking
// or a sessions last-seen column (then "active" should move to it), system messages, or mods getting a view.
import type { FastifyInstance } from "fastify";
import { and, gt, gte, isNotNull, isNull, lt, ne, notInArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import {
  ACTIVE_SIGNAL, MESSAGES_COUNTED, ONLINE_SIGNAL, PAGE_VIEWS_NOT_COUNTED, ROOMS_COUNTED, ROOM_RESTORE_DAYS, TABLES_COUNTED,
  SITE_NUMBERS_CACHE_MS, SITE_NUMBERS_DAYS, type DayCount, type DayMessages, type SiteNumbers,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, auditLog, messages, reports, rooms, siteInvites, users } from "../db/schema.js";
import type { Ctx } from "../core/common.js";
import { msOf } from "../core/clock.js";
import { memberOfKey, type Presence } from "../live/presence.js";
import { siteAdminGate } from "./routes.js";
import { SHELL_ACTIONS } from "../admin/site-admin.js";

export const NUMBERS_PATH = "/api/v1/admin/numbers";
const DAY_MS = 24 * 60 * 60 * 1000;

/** The start of `ms`'s UTC day. */
export const utcDayStart = (ms: number) => Math.floor(ms / DAY_MS) * DAY_MS;
const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The per-day series' days, oldest first: the SITE_NUMBERS_DAYS UTC days ending with `now`'s. */
export function seriesDays(now: number): string[] {
  const first = utcDayStart(now) - (SITE_NUMBERS_DAYS - 1) * DAY_MS;
  return Array.from({ length: SITE_NUMBERS_DAYS }, (_, i) => dayOf(first + i * DAY_MS));
}

/**
 * Holds the last answer for `ttlMs` on its own clock (tests pass one). `counts` says how many times it actually counted
 * (each count is one set of queries). A failed count is not kept; a clock that went back counts again.
 */
export class AnswerCache<T> {
  readonly now: () => number;
  readonly ttlMs: number;
  counts = 0;
  private held?: { at: number; value: T };
  private running?: Promise<T>;

  constructor(opts: { now?: () => number; ttlMs?: number } = {}) {
    this.now = opts.now ?? Date.now;
    this.ttlMs = opts.ttlMs ?? SITE_NUMBERS_CACHE_MS;
  }

  get(count: (now: number) => Promise<T>): Promise<T> {
    const t = this.now();
    if (this.held && t >= this.held.at && t - this.held.at < this.ttlMs) return Promise.resolve(this.held.value);
    if (this.running) return this.running;
    this.counts++;
    const run = count(t)
      .then((value) => { this.held = { at: t, value }; return value; })
      .finally(() => { if (this.running === run) this.running = undefined; });
    this.running = run;
    return run;
  }
}

/** The site numbers' cache (Operations, 2026-12-05: the class became AnswerCache<T>, shared with ops/routes.ts). */
export class SiteNumbersCache extends AnswerCache<SiteNumbers> {}

const int = (expr: SQL) => sql<number>`(${expr})::int`;
const isDm = sql`coalesce(${rooms.settings}->'dm' = 'true'::jsonb, false)`;
/** A timestamp column as its UTC day, "YYYY-MM-DD". */
const utcDay = (col: AnyColumn) => sql<string>`to_char(${col} at time zone 'UTC', 'YYYY-MM-DD')`;

function fill(days: string[], rows: { day: string; n: number }[]): DayCount[] {
  const by = new Map(rows.map((r) => [r.day, r.n]));
  return days.map((day) => ({ day, count: by.get(day) ?? 0 }));
}

/** Count everything once, as of `now`. Seven small aggregate queries; nothing but numbers leaves them. */
export async function countSiteNumbers(db: Db, presence: Presence, now: number): Promise<SiteNumbers> {
  const days = seriesDays(now);
  const today = new Date(utcDayStart(now));
  const from = new Date(utcDayStart(now) - (SITE_NUMBERS_DAYS - 1) * DAY_MS);
  const to = new Date(utcDayStart(now) + DAY_MS);
  const week = new Date(utcDayStart(now) - 6 * DAY_MS);
  const at = new Date(now);

  // DELETE MY ACCOUNT (card #25 point 5): an erased account is nobody; it isn't counted among the people.
  const [people] = await db.select({ total: int(sql`count(*)`) }).from(users).where(isNull(users.deletedAt));
  const signups = await db
    .select({ day: utcDay(users.createdAt), n: int(sql`count(*)`) })
    .from(users)
    .where(and(gte(users.createdAt, from), lt(users.createdAt, to)))
    .groupBy(sql`1`);

  const [active] = await db
    .select({
      today: int(sql`count(distinct ${auditLog.actorId}) filter (where ${gte(auditLog.at, today)})`),
      week: int(sql`count(distinct ${auditLog.actorId})`),
    })
    .from(auditLog)
    // 2026-12-22: not the rows the server's shell wrote about a person (make-admin, revoke-admin): their actor is the
    // person acted on, who did nothing (admin/site-admin.ts).
    .where(and(sql`${auditLog.actorType} = 'user'`, notInArray(auditLog.action, [...SHELL_ACTIONS]), gte(auditLog.at, week), lt(auditLog.at, to)));

  const posted = await db
    .select({ day: utcDay(messages.createdAt), type: messages.authorType, n: int(sql`count(*)`) })
    .from(messages)
    .where(and(gte(messages.createdAt, from), lt(messages.createdAt, to)))
    .groupBy(sql`1, 2`);

  const restorable = new Date(now - ROOM_RESTORE_DAYS * DAY_MS);
  // SPACES-SPEC TT1 (2.3): rooms made, split by kind. `group` is a workspace room that isn't a DM; a table is never a DM.
  const counts = (group: SQL) => ({
    live: int(sql`count(*) filter (where ${group} and ${isNull(rooms.deletedAt)})`),
    public: int(sql`count(*) filter (where ${group} and ${isNull(rooms.deletedAt)} and ${rooms.visibility} = 'public')`),
    private: int(sql`count(*) filter (where ${group} and ${isNull(rooms.deletedAt)} and ${rooms.visibility} <> 'public')`),
    deleted: int(sql`count(*) filter (where ${group} and ${isNotNull(rooms.deletedAt)} and ${gt(rooms.deletedAt, restorable)})`),
  });
  const workspaceGroup = sql`not ${isDm} and ${rooms.kind} = 'workspace'`;
  const tableRoom = sql`${rooms.kind} = 'table'`;
  const [r] = await db
    .select({ ...counts(workspaceGroup), dms: int(sql`count(*) filter (where ${isDm} and ${isNull(rooms.deletedAt)})`) })
    .from(rooms);
  const [tb] = await db.select(counts(tableRoom)).from(rooms);
  const madeOf = (group: SQL) => db
    .select({ day: utcDay(rooms.createdAt), n: int(sql`count(*)`) })
    .from(rooms)
    .where(and(group, gte(rooms.createdAt, from), lt(rooms.createdAt, to)))
    .groupBy(sql`1`);
  const made = await madeOf(workspaceGroup);
  const tablesMade = await madeOf(tableRoom);

  const [a] = await db
    .select({
      live: int(sql`count(*)`),
      suspended: int(sql`count(*) filter (where ${agents.status} = 'suspended')`),
      day: int(sql`count(*) filter (where ${gt(agents.keyLastUsedAt, new Date(now - DAY_MS))})`),
      week: int(sql`count(*) filter (where ${gt(agents.keyLastUsedAt, new Date(now - 7 * DAY_MS))})`),
    })
    .from(agents)
    .where(ne(agents.status, "deleted"));

  const usable = sql`${isNull(siteInvites.revokedAt)} and ${siteInvites.uses} < ${siteInvites.maxUses} and (${isNull(siteInvites.expiresAt)} or ${gt(siteInvites.expiresAt, at)})`;
  const [inv] = await db
    .select({
      open: int(sql`count(*) filter (where ${usable})`),
      taken: int(sql`coalesce(sum(${siteInvites.uses}), 0)`),
      left: int(sql`coalesce(sum(${siteInvites.maxUses} - ${siteInvites.uses}) filter (where ${usable}), 0)`),
    })
    .from(siteInvites);

  const [rep] = await db
    .select({
      open: int(sql`count(*) filter (where ${isNull(reports.closedAt)})`),
      closed: int(sql`count(*) filter (where ${isNotNull(reports.closedAt)})`),
    })
    .from(reports);

  const online = presence.online().map(memberOfKey);
  const signupsPerDay = fill(days, signups);
  const perDay: DayMessages[] = days.map((day) => ({
    day,
    people: posted.find((p) => p.day === day && p.type === "user")?.n ?? 0,
    agents: posted.find((p) => p.day === day && p.type === "agent")?.n ?? 0,
  }));
  const last = perDay[perDay.length - 1];
  return {
    asOf: at.toISOString(),
    days: "UTC",
    people: {
      total: people.total,
      signedUpLast7Days: signupsPerDay.slice(-7).reduce((s, d) => s + d.count, 0),
      signupsPerDay,
    },
    onlineNow: {
      people: online.filter((k) => k.type === "user").length,
      agents: online.filter((k) => k.type === "agent").length,
      signal: ONLINE_SIGNAL,
    },
    active: { today: active?.today ?? 0, last7Days: active?.week ?? 0, signal: ACTIVE_SIGNAL },
    messages: { today: { people: last.people, agents: last.agents }, perDay, counted: MESSAGES_COUNTED },
    rooms: { live: r.live, public: r.public, private: r.private, deletedRestorable: r.deleted, madePerDay: fill(days, made), counted: ROOMS_COUNTED },
    tables: { live: tb.live, public: tb.public, private: tb.private, deletedRestorable: tb.deleted, madePerDay: fill(days, tablesMade), counted: TABLES_COUNTED },
    dms: { total: r.dms },
    agents: { live: a.live, suspended: a.suspended, keyUsedLast24h: a.day, keyUsedLast7Days: a.week },
    siteInvites: { open: inv.open, usesTaken: inv.taken, usesLeft: inv.left },
    reports: { open: rep.open, closed: rep.closed },
    pageViews: PAGE_VIEWS_NOT_COUNTED,
  };
}

export interface NumbersOptions { ctx: Ctx; presence: Presence; cache?: SiteNumbersCache }

/** GET /admin/numbers: site admins only (agents meet the same gate: flagged, so the answer is the gate's 404). */
export async function numbersPlugin(app: FastifyInstance, opts: NumbersOptions) {
  const { ctx, presence } = opts;
  // The app clock (PHASE3-SPEC C0a, Phase 3 merge 2026-12-02): "today", the series' days and the 24 h / 7 day windows
  // are read on it, as every row they count was stamped on it. A test still hands in its own cache.
  const cache = opts.cache ?? new SiteNumbersCache({ now: () => msOf(ctx) });
  app.get(NUMBERS_PATH, { onRequest: siteAdminGate(ctx), config: { agents: true } }, async (_req, reply) => {
    reply.header("cache-control", "no-store");
    return cache.get((now) => countSiteNumbers(ctx.db, presence, now));
  });
}
