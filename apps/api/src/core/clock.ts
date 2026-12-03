// What: the app's one clock (PHASE3-SPEC C0a). Ctx.now (core/common.ts) is a Clock; buildApp's `clock` option feeds it
// (default the real time) and every timed part of the app reads it: sessions, room invites, site invites, the hub, the
// rate limits, the audit summaries, the room purge, agent keys' last use, name holds. stamp() turns it into a row
// timestamp, so every row a write inserts or updates carries the app's time, never a column default's.
// Why: Phase 3's points decay, invite expiry, sanctions that run out and the browser check points.mjs all need time to
// move without waiting for it, and a rule that compares a row's time with "now" (since_join, an account's age) only
// holds under a fake clock if both sides come from the same clock.
// How to tell it works: core/clock.test.ts (a fake clock moves invite expiry, session expiry and the hub's timers with
// no real wait; every timestamp column a flow writes carries the fake time; CLOCK_OFFSET_MS refused in production).
// What makes it stale: a new time read that calls Date.now() or new Date() itself (grep them; the test catches columns,
// not in-memory reads), a second process (each process keeps its own stamp sequence), or a timestamp column whose
// precision Postgres changes.
import { sql, type SQL } from "drizzle-orm";

/** The time now. Pure: no timers hang off it; whoever needs to act later sets its own timer and reads this then. */
export type Clock = () => Date;

export const realClock: Clock = () => new Date();

/** Anything that may carry the app's clock: a Ctx, or a Ctx built by hand without one in a test (the real time then). */
export interface Clocked { now?: Clock }

/** The clock's time now; a Ctx built by hand without a clock (some service-level tests) reads the real time. */
export const nowOf = (c: Clocked | undefined): Date => (c?.now ? c.now() : new Date());

/** The same, in milliseconds (the in-memory stores count in milliseconds). */
export const msOf = (c: Clocked | undefined): number => nowOf(c).getTime();

/** A Clock as the millisecond function the older stores take (`now: () => number`). */
export const msClock = (clock: Clock) => (): number => clock().getTime();

// ---------------------------------------------------------------- row timestamps

/** The millisecond the current run of stamps started in, and the last stamp handed out (microseconds since the epoch). */
let runMs = -Infinity;
let lastMicros = -Infinity;

/**
 * A row timestamp for `ms` (the app clock's milliseconds) as a SQL timestamptz literal, strictly increasing within this
 * process at microsecond grain: a second stamp in the same millisecond gets the next microsecond. Why: the columns it
 * fills order pages and lists ((created_at, id), joined_at, audit `at`), and a JavaScript Date holds milliseconds only;
 * before C0a those rows took SQL now() (microseconds), so two writes in one millisecond kept their order. Stamps still
 * read back as the same millisecond (the API never shows finer), so a fake clock frozen at t writes t on every row.
 * It never wraps (C0a repair, 2026-12-02): a run of stamps keeps counting past the millisecond it started in for as
 * long as the clock hasn't moved past the run's last stamp. The case that needs it is a FROZEN test clock: Phase 3's
 * tests run on one and write hundreds of rows a test (500 cards a board, 500 agent writes a day, each post 2 or more
 * stamps), and the first cut started the millisecond over after 1,000 stamps, which scrambled the feed's order. The
 * price: the 1,001st stamp in one millisecond reads back a millisecond late, the 2,001st two (the real clock moves on
 * long before). A clock that goes back before the run's millisecond (another app on another clock in the same process,
 * in tests) starts a new run at its own time, so apps on different clocks don't push each other's time.
 */
export function stampAt(ms: number): SQL {
  const msFloor = Math.floor(ms);
  const base = msFloor * 1000;
  let micros: number;
  if (msFloor >= runMs && lastMicros >= base) {
    micros = lastMicros + 1; // the same run: the next microsecond, past the run's first millisecond if it must be
  } else {
    micros = base;
    runMs = msFloor;
  }
  lastMicros = micros;
  return sql`${isoMicros(micros)}::timestamptz`;
}

/** stampAt for the app clock now: what every insert and update writes into a timestamp column. */
export const stamp = (c: Clocked | undefined): SQL => stampAt(msOf(c));

/** 2026-12-02T12:00:00.123456Z for a time in microseconds since the epoch. */
export function isoMicros(micros: number): string {
  const ms = Math.floor(micros / 1000);
  const frac = String(micros - ms * 1000).padStart(3, "0");
  return `${new Date(ms).toISOString().slice(0, -1)}${frac}Z`;
}

// ---------------------------------------------------------------- CLOCK_OFFSET_MS (dev-server only)

export const CLOCK_OFFSET_IN_PRODUCTION = "CLOCK_OFFSET_MS is for the dev server's browser checks only and is refused when NODE_ENV=production";
export const CLOCK_OFFSET_NOT_A_NUMBER = "CLOCK_OFFSET_MS must be a whole number of milliseconds";
/** 3,650 days either way: far enough for any browser check, near enough that every row time it makes is valid. */
export const CLOCK_OFFSET_MAX_MS = 3650 * 24 * 60 * 60 * 1000;
export const CLOCK_OFFSET_TOO_FAR =
  `CLOCK_OFFSET_MS must be a whole number of milliseconds no more than ${CLOCK_OFFSET_MAX_MS} (about 10 years) either way`;

/**
 * dev-server.ts's clock: the real time moved by CLOCK_OFFSET_MS (Phase 3's points.mjs runs the site days ahead), or the
 * real clock when it is unset or empty. Throws (the dev server prints it and stops) when it is set under
 * NODE_ENV=production (any case, spaces trimmed), isn't a whole number, or is more than about 10 years either way.
 * server.ts never reads it.
 */
export function clockFromEnv(env: { CLOCK_OFFSET_MS?: string; NODE_ENV?: string }): Clock {
  const raw = env.CLOCK_OFFSET_MS?.trim();
  if (raw === undefined || raw === "") return realClock;
  // C0a repair: "Production" and " production " are production too (the rest of the app reads NODE_ENV exactly; this
  // refusal guards the deployment, so it errs the safe way).
  if (env.NODE_ENV?.trim().toLowerCase() === "production") throw new Error(CLOCK_OFFSET_IN_PRODUCTION);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw new Error(CLOCK_OFFSET_NOT_A_NUMBER);
  const offset = Number(raw);
  // C0a repair: a whole number far past this passed, then every write threw (Invalid time value in stamp()).
  if (Math.abs(offset) > CLOCK_OFFSET_MAX_MS) throw new Error(CLOCK_OFFSET_TOO_FAR);
  return offset === 0 ? realClock : () => new Date(Date.now() + offset);
}
