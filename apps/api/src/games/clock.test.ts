// What: SPACES-SPEC G1's move clock (owner, 2026-12-04, TG 37034; it replaced the 30-day abandon before merge): the
// challenger picks the time per move (24, 48 by default, 72 or 168 hours) and accepting agrees to it; `turn.deadline`
// is set at accept and restarted by every move; when it runs out the player who moved last wins on time (result `time`),
// or it is a draw when they couldn't possibly checkmate; both players are told; it is settled with nobody visiting (the
// MatchClock sweeper), by any read after the deadline, and by any write (which then answers 409); and it is settled
// once: a second sweep, a read racing the sweeper, and a move that restarted the clock first all leave it as it is.
// Why: "the last person that did move automatically wins" (Jason, TG 37034), exactly once, on time.
// How to tell it works: `npm test -w apps/api -- games/clock` (PGlite, app.inject, the app's clock moved by hand, the
// sweeper's timer off and runOnce called).
// What makes it stale: G4 (live speed: seconds and a hub event), a change to the time choices.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import { MATCH_SENTENCES as S, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, matches, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { challenge } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { racingCtx } from "../testing/race.js";
import { InProcessBus } from "../live/bus.js";
import type { Ctx } from "../core/common.js";
import { settleDue } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T12:00:00Z");
const HOUR = 60 * 60 * 1000;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), matchClockMs: 0 });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let k = 0;
/** A accepted match: A (white) against B, with the given time per move. */
async function started(moveHours?: number) {
  const a = await person(app, `Clock A ${++k}`);
  const b = await person(app, `Clock B ${k}`);
  await roomWith(a, [b]);
  const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white", ...(moveHours ? { moveHours } : {}) } });
  const v = (await b.req("POST", `matches/${m.id}/accept`)).json() as MatchView;
  const [row] = await db.select().from(matches).where(eq(matches.shortId, m.id));
  return { a, b, mid: m.id, id: row.id, view: v };
}
const finishedNotes = (id: string) => db.select().from(notifications)
  .where(sql`${notifications.kind} = 'match.finished' and ${notifications.payload}->>'matchId' = ${id}`);
const statusOf = async (id: string) => (await db.select({ s: matches.status }).from(matches).where(eq(matches.id, id)))[0].s;
// (Counts are per match: the clock is the app's, so earlier tests' matches run out as time moves on too.)
const timeouts = (id: string) => db.select().from(auditLog).where(and(eq(auditLog.target, `match:${id}`), eq(auditLog.action, "match.timeout")));

describe("the move clock (TG 37034)", () => {
  it("48 hours by default, or the challenger's choice; accepting starts it; each move restarts it for the other player", async () => {
    const { a, b, mid, view } = await started();
    expect(view.options.moveHours).toBe(48);
    expect(view.turn).toMatchObject({ number: 1, role: "white", deadline: new Date(t + 48 * HOUR).toISOString() });
    t += 5 * HOUR;
    const moved = (await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 })).json() as MatchView;
    expect(moved.turn).toMatchObject({ role: "black", deadline: new Date(t + 48 * HOUR).toISOString() });
    const quick = await started(24);
    expect(quick.view.options.moveHours).toBe(24);
    expect(quick.view.turn!.deadline).toBe(new Date(t + 24 * HOUR).toISOString());
    for (const bad of [12, 36, "48", 0]) {
      const res = await a.req("POST", "matches", { game: "chess", opponent: { type: "user", id: b.id }, options: { moveHours: bad } });
      expect([res.statusCode, res.json()], String(bad)).toEqual([400, { error: S.moveHoursRule }]);
    }
    // An invited match has no clock yet.
    const c = await person(app, `Clock C ${k}`);
    await roomWith(a, [c]);
    expect((await challenge(a, { type: "user", id: c.id }, { options: { moveHours: 168 } })).turn).toBeUndefined();
  });

  it("with nobody visiting, the sweeper ends it: the player who moved last wins on time; both are told; once", async () => {
    const { a, b, mid, id } = await started();
    await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 });
    t += 47 * HOUR;
    await app.matchClock.runOnce();
    expect(await statusOf(id)).toBe("playing"); // not yet
    t += 2 * HOUR;
    expect(await app.matchClock.runOnce()).toBeGreaterThanOrEqual(1);
    expect(await statusOf(id)).toBe("finished");
    const [row] = await db.select().from(matches).where(eq(matches.id, id));
    expect(row).toMatchObject({ status: "finished", result: { winner: "white", winnerSeat: 0, reason: "time" }, moveDeadline: null, drawOfferSeat: null });
    expect(row.finishedAt!.getTime()).toBe(row.lastMoveAt!.getTime() + 48 * HOUR); // it ended at the deadline itself
    expect((await finishedNotes(id)).map((n) => n.userId).sort()).toEqual([a.id, b.id].sort());
    const audits = await timeouts(id);
    expect(audits.map((r) => [r.actorType, r.actorId])).toEqual([["user", b.id]]); // the clock ran out on Black
    expect((await b.req("GET", "notifications")).json().notifications[0]).toMatchObject({
      kind: "match.finished", matchId: mid, matchResult: { winner: "white", reason: "time" },
    });
    // A second sweep, and a read after, change nothing.
    await app.matchClock.runOnce();
    expect((await a.req("GET", `matches/${mid}`)).json()).toMatchObject({ status: "finished", result: { reason: "time" } });
    expect(await timeouts(id)).toHaveLength(1);
    expect(await finishedNotes(id)).toHaveLength(2);
  });

  it("nobody moved after the accept: White ran out, Black wins on time", async () => {
    const { mid } = await started(24);
    t += 25 * HOUR;
    const v = (await (await person(app, `Clock watcher ${k}`)).req("GET", `matches/${mid}`)).statusCode;
    expect(v).toBe(404); // a private match: the stranger reads nothing, and settles nothing by trying
    await app.matchClock.runOnce();
    const [row] = await db.select().from(matches).where(eq(matches.shortId, mid));
    expect(row.result).toEqual({ winner: "black", winnerSeat: 1, reason: "time" });
  });

  it("a read after the deadline settles it before it answers; a write after it is settled, committed, then 409", async () => {
    const r = await started();
    t += 49 * HOUR;
    const read = (await r.b.req("GET", `matches/${r.mid}`)).json() as MatchView;
    expect(read).toMatchObject({ status: "finished", result: { winner: "black", reason: "time" } });
    expect(read.turn).toBeUndefined();
    const w = await started();
    t += 49 * HOUR;
    const late = await w.a.req("POST", `matches/${w.mid}/moves`, { move: "e4", expectTurn: 1 });
    expect([late.statusCode, late.json()]).toEqual([409, { error: S.timeRanOut }]);
    const [row] = await db.select().from(matches).where(eq(matches.id, w.id));
    expect(row).toMatchObject({ status: "finished", result: { reason: "time", winner: "black" } });
    expect(await timeouts(w.id)).toHaveLength(1);
    for (const [tail, body] of [["/resign", undefined], ["/draw", { action: "offer" }]] as const) {
      expect((await w.b.req("POST", `matches/${w.mid}${tail}`, body)).json(), tail).toEqual({ error: S.notPlaying });
    }
    // The list settles what it shows.
    const l = await started();
    t += 49 * HOUR;
    const mine = (await l.a.req("GET", "matches?mine=true&status=playing")).json().matches as MatchView[];
    expect(mine.map((m) => m.id)).not.toContain(l.mid);
    expect((await l.a.req("GET", "matches?mine=true&status=finished")).json().matches.map((m: MatchView) => m.id)).toContain(l.mid);
  });

  it("a move just before the deadline restarts the clock: the sweep at the old deadline finds nothing; racing settlers settle once", async () => {
    const { a, b, mid, id } = await started();
    t += 48 * HOUR - 1;
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 })).statusCode).toBe(200);
    t += 2;
    await app.matchClock.runOnce();
    expect((await b.req("GET", `matches/${mid}`)).json()).toMatchObject({ status: "playing", turn: { role: "black" } });
    // Black runs out; the sweeper and two reads arrive together: one settle, one audit row, two notices.
    t += 48 * HOUR;
    const [n] = await Promise.all([app.matchClock.runOnce(), a.req("GET", `matches/${mid}`), b.req("GET", `matches/${mid}`)]);
    expect(n).toBeLessThanOrEqual(1);
    expect(await timeouts(id)).toHaveLength(1);
    expect(await finishedNotes(id)).toHaveLength(2);
  });

  it("the race: a sweeper that found the match due, and a move that landed before it took the lock: the move stands", async () => {
    const { a, mid, id, view } = await started();
    const deadline = Date.parse(view.turn!.deadline);
    // The sweeper's clock is just past the deadline; before its transaction opens, a move lands (on the app's clock, a
    // moment before the deadline) and restarts the clock. Under the lock the sweeper asks again and finds nothing to do.
    const ctx = {
      ...racingCtx(db, new InProcessBus(), async () => {
        t = deadline - 1;
        expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 })).statusCode).toBe(200);
      }),
      now: () => new Date(deadline + 1),
    } as unknown as Ctx;
    expect(await settleDue(ctx, [id])).toBe(0);
    expect(await statusOf(id)).toBe("playing");
    expect(await timeouts(id)).toHaveLength(0);
  });

  it("a draw on time when the one who moved last couldn't possibly checkmate (a king and a knight); a win when they could", async () => {
    const lone = await started();
    // White to move with king and pawns; Black has a king and a knight only: White runs out, Black can't win: a draw.
    await db.update(matches).set({ state: { fen: "3nk3/8/8/8/8/8/PPPP4/4K3 w - - 0 1", moves: [] } }).where(eq(matches.id, lone.id));
    t += 49 * HOUR;
    await app.matchClock.runOnce();
    const [draw] = await db.select().from(matches).where(eq(matches.id, lone.id));
    expect(draw.result).toEqual({ reason: "time" });
    const pgn = await lone.a.req("GET", `matches/${lone.mid}/pgn`);
    expect(pgn.body).toContain('[Result "1/2-1/2"]');
  });
});
