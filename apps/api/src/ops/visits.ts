// What: OPERATIONS' visitors (ticket d-20261205-082529): visits, distinct people and time on site from the live
// connections (live/presence.ts: a person's online and offline edges), and the signed-out page loads (POST /visits),
// kept as DAILY TOTALS only: in memory as deltas, written every minute (and before every count, and at app close) to
// site_day_counts, one row a UTC day and counter name. Counter names are fixed here (DAY_COUNTERS); the table's CHECK
// holds every name to lowercase letters, `_` and `:`.
// Why: Jason asked "how many people visited today, how long they stayed". First-party and aggregate: no visitor is
// recorded. What sits in memory while the process runs is what presence already holds (who is online, since when) plus,
// for "different people today", a set of keyed hashes under a random key made for that UTC day and dropped with it.
// Nothing about any one person is written, sent or kept past the day.
//   - A visit: a person going from no live connection to one (presence's online edge; a reload inside the grace is the
//     same visit). It ends at the offline edge, which presence announces PRESENCE_GRACE_MS after the last connection
//     closed: the grace is taken off its length. A visit is counted on the UTC day it began; its length on the day it
//     ended. Agents' connections are not visits.
//   - Different people today: the in-memory set's size, written as GREATEST(stored, now) so a restart never lowers it;
//     after a restart the day is a lower bound (`peopleTodayAtLeast`), since the new set starts empty.
//   - A page load: one count for a page name from COUNTED_PAGES, at most PAGE_LOADS_PER_ADDRESS_PER_HOUR an address an
//     hour (an in-memory LoginLimiter, as every limiter: the address is never written).
// How to tell it works: ops/visits.test.ts (edges on an injected clock, the grace, midnight, a restart's lower bound,
// the flush and its retry, the page limit); ops/operations.test.ts through the app.
// What makes it stale: a second API process (each would count its own people), presence's edges changing meaning, a
// page added to COUNTED_PAGES (no migration: names are data), a wish to keep per-person history (not this table).
import { createHmac, randomBytes } from "node:crypto";
import { gte, sql } from "drizzle-orm";
import { COUNTED_PAGES, PAGE_LOADS_PER_ADDRESS_PER_HOUR, type CountedPage } from "@commons/shared";
import type { Db } from "../db/index.js";
import { siteDayCounts } from "../db/schema.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import type { Presence } from "../live/presence.js";

const DAY = 24 * 60 * 60 * 1000;
/** Every counter name this table may hold. */
export const DAY_COUNTERS = Object.freeze({
  visits: "visits",
  visitMs: "visit_ms",
  ended: "visits_ended",
  people: "people_seen",
  page: (p: CountedPage) => `page:${p}`,
});
export const VISITS_FLUSH_EVERY_MS = 60_000;

export const dayOf = (ms: number) => new Date(Math.floor(ms / DAY) * DAY).toISOString().slice(0, 10);

/** One day's totals as read back. */
export interface DayTotals { visits: number; visitMs: number; ended: number; people: number; pages: Record<CountedPage, number> }
const emptyDay = (): DayTotals => ({
  visits: 0, visitMs: 0, ended: 0, people: 0, pages: Object.fromEntries(COUNTED_PAGES.map((p) => [p, 0])) as Record<CountedPage, number>,
});

export interface VisitCounterOptions {
  /** The app clock in ms. */
  now: () => number;
  /** Presence's grace (taken off each visit's length). */
  graceMs: number;
  /** Page loads counted per address per hour (default PAGE_LOADS_PER_ADDRESS_PER_HOUR). */
  pageLoadsPerHour?: number;
}

export class VisitCounter {
  readonly startedAt: number;
  private readonly now: () => number;
  private readonly graceMs: number;
  /** "user:<id>" -> when this visit began, only while the person is online (presence holds the same). */
  private readonly open = new Map<string, number>();
  /** "<day>|<name>" -> a count not yet written. */
  private pending = new Map<string, number>();
  private seenDay = "";
  private salt: Buffer = randomBytes(32);
  private readonly seen = new Set<string>();
  /** Days that ended before a flush wrote their set's size: day -> that size (written as GREATEST, then dropped). */
  private closedDays = new Map<string, number>();
  private readonly pageLimit: LoginLimiter;

  constructor(opts: VisitCounterOptions) {
    this.now = opts.now;
    this.graceMs = opts.graceMs;
    this.startedAt = opts.now();
    this.pageLimit = new LoginLimiter(opts.pageLoadsPerHour ?? PAGE_LOADS_PER_ADDRESS_PER_HOUR, 60 * 60 * 1000, opts.now);
    this.rollDay(this.startedAt);
  }

  /** Hear presence's edges; returns the unsubscribe. */
  watch(presence: Presence): () => void {
    return presence.onChange((key, online) => (online ? this.began(key) : this.ended(key)));
  }

  /** A person's online edge (agents are ignored). */
  began(key: string, at = this.now()): void {
    if (!key.startsWith("user:")) return;
    this.rollDay(at);
    if (this.open.has(key)) return;
    this.open.set(key, at);
    this.add(dayOf(at), DAY_COUNTERS.visits, 1);
    this.seen.add(this.hashOf(key));
  }

  /** A person's offline edge: the visit ends `graceMs` before it (presence waited that long to say so). */
  ended(key: string, at = this.now(), grace = this.graceMs): void {
    if (!key.startsWith("user:")) return;
    this.rollDay(at);
    const from = this.open.get(key);
    if (from === undefined) return;
    this.open.delete(key);
    const day = dayOf(at);
    this.add(day, DAY_COUNTERS.visitMs, Math.max(0, at - grace - from));
    this.add(day, DAY_COUNTERS.ended, 1);
  }

  /** App close: everyone still online leaves now (no grace: they were here until the stop). */
  endAll(at = this.now()): void {
    for (const key of [...this.open.keys()]) this.ended(key, at, 0);
  }

  /** A signed-out page load (POST /visits). False when this address is past its hourly count (nothing counted). */
  pageLoad(page: CountedPage, ip: string): boolean {
    if (!this.pageLimit.hit(`page|${ip}`).allowed) return false;
    this.add(dayOf(this.now()), DAY_COUNTERS.page(page), 1);
    return true;
  }

  /** Different people seen today in this process (the set's size). */
  peopleToday(at = this.now()): number {
    this.rollDay(at);
    return this.seen.size;
  }

  /**
   * Write what is pending: one statement, sums added to what is stored (people_seen keeps the larger). A failure puts
   * the counts back for the next try and throws.
   */
  async flush(db: Db, at = this.now()): Promise<void> {
    this.rollDay(at);
    const taken = this.pending;
    const closed = this.closedDays;
    this.pending = new Map();
    this.closedDays = new Map();
    const rows = [...taken].map(([k, count]) => {
      const [day, name] = k.split("|");
      return { day, name, count };
    });
    for (const [day, count] of closed) rows.push({ day, name: DAY_COUNTERS.people, count });
    if (this.seen.size) rows.push({ day: this.seenDay, name: DAY_COUNTERS.people, count: this.seen.size });
    if (!rows.length) return;
    try {
      await db.insert(siteDayCounts).values(rows).onConflictDoUpdate({
        target: [siteDayCounts.day, siteDayCounts.name],
        set: {
          count: sql`case when excluded.name = ${DAY_COUNTERS.people} then greatest(${siteDayCounts.count}, excluded.count) else ${siteDayCounts.count} + excluded.count end`,
        },
      });
    } catch (err) {
      for (const [k, v] of taken) this.pending.set(k, (this.pending.get(k) ?? 0) + v);
      for (const [d, v] of closed) this.closedDays.set(d, Math.max(this.closedDays.get(d) ?? 0, v));
      throw err;
    }
  }

  /** The stored totals of the `days` UTC days ending with `at`'s (after a flush; anything still pending is added). */
  async read(db: Db, days: string[]): Promise<Map<string, DayTotals>> {
    const out = new Map(days.map((d) => [d, emptyDay()]));
    const rows = await db.select().from(siteDayCounts).where(gte(siteDayCounts.day, days[0]));
    const put = (day: string, name: string, n: number, sum: boolean) => {
      const t = out.get(day);
      if (!t) return;
      if (name === DAY_COUNTERS.visits) t.visits += n;
      else if (name === DAY_COUNTERS.visitMs) t.visitMs += n;
      else if (name === DAY_COUNTERS.ended) t.ended += n;
      else if (name === DAY_COUNTERS.people) t.people = sum ? t.people + n : Math.max(t.people, n);
      else if (name.startsWith("page:")) {
        const p = name.slice(5) as CountedPage;
        if (p in t.pages) t.pages[p] += n;
      }
    };
    for (const r of rows) put(r.day, r.name, Number(r.count), false);
    for (const [k, v] of this.pending) {
      const [day, name] = k.split("|");
      put(day, name, v, true);
    }
    for (const [day, v] of this.closedDays) put(day, DAY_COUNTERS.people, v, false);
    const today = out.get(this.seenDay);
    if (today) today.people = Math.max(today.people, this.seen.size);
    return out;
  }

  /** Whether today's "different people" can miss someone: the process started after today began (a restart today). */
  peopleTodayAtLeast(at = this.now()): boolean {
    return dayOf(this.startedAt) === dayOf(at) && this.startedAt > Math.floor(at / DAY) * DAY;
  }

  private add(day: string, name: string, n: number) {
    if (!n) return;
    const k = `${day}|${name}`;
    this.pending.set(k, (this.pending.get(k) ?? 0) + n);
  }

  /**
   * A new UTC day: the day that ended keeps only its set's SIZE (written by the next flush), then a new random key and
   * an empty set, and everyone still online is seen today too.
   */
  private rollDay(at: number) {
    const day = dayOf(at);
    if (day === this.seenDay) return;
    if (this.seenDay && this.seen.size) this.closedDays.set(this.seenDay, Math.max(this.closedDays.get(this.seenDay) ?? 0, this.seen.size));
    this.seenDay = day;
    this.salt = randomBytes(32);
    this.seen.clear();
    for (const key of this.open.keys()) this.seen.add(this.hashOf(key));
  }

  private hashOf(key: string): string {
    return createHmac("sha256", this.salt).update(key).digest("base64url").slice(0, 22);
  }
}
