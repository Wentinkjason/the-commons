// What: the MatchClock (G1, owner 2026-12-04, TG 37034): the sweeper that settles every playing match whose move clock
// has run out, so a match ends on time with nobody visiting it. An unref'd timer on the app's clock (every minute by
// default; BuildAppOptions.matchClockMs, 0 = no timer) with runOnce for tests; one run at a time; a failed run is logged
// and the next tries again; startup never fails on it. The work is games/service.ts settleAllDue (at most 200 a run,
// oldest deadline first), each match settled in its own transaction under its row lock and asked again there, so the
// sweeper, a read that settles, and a move racing the deadline never settle a match twice.
// Shape borrowed from rooms/delete.ts RoomPurge and models/sweep.ts ModelSweeper (not imported): the same timer in the
// same process, no new process.
// Why: "the last person that did move automatically wins" (Jason, TG 37034) must happen when the time is up, not when
// someone next looks.
// How to tell it works: games/clock.test.ts (app.matchClock.runOnce() past a deadline: settled once, both told; a second
// run changes nothing).
// What makes it stale: G4 (live speed: seconds, not a minute's sweep), a second API process (two sweepers are safe match
// by match: each settles under the row lock).
import type { FastifyBaseLogger } from "fastify";
import type { Ctx } from "../core/common.js";
import { settleAllDue } from "./service.js";

export const MATCH_CLOCK_EVERY_MS = 60_000;

export class MatchClock {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<number>;

  constructor(private readonly ctx: Ctx, private readonly everyMs = MATCH_CLOCK_EVERY_MS) {}

  /** One sweep now: how many matches it settled on time. A failure is logged, never thrown. */
  async runOnce(log?: FastifyBaseLogger): Promise<number> {
    if (this.running) return this.running;
    this.running = (async () => {
      try {
        const n = await settleAllDue(this.ctx);
        if (n && log) log.info({ settled: n }, "match clock: matches ended on time");
        return n;
      } catch (err) {
        log?.error({ err }, "match clock failed; the next run tries again");
        return 0;
      } finally {
        this.running = undefined;
      }
    })();
    return this.running;
  }

  /** Unless everyMs is 0: run now and then every everyMs (unref'd). */
  async start(log?: FastifyBaseLogger): Promise<void> {
    if (this.everyMs <= 0) return;
    await this.runOnce(log);
    this.timer = setInterval(() => void this.runOnce(log), this.everyMs);
    this.timer.unref?.();
  }

  async stop(): Promise<void> {
    clearInterval(this.timer);
    this.timer = undefined;
    await this.running;
  }
}

declare module "fastify" {
  interface FastifyInstance {
    /** The app's match clock (app.ts; tests call runOnce). */
    matchClock: MatchClock;
  }
}
