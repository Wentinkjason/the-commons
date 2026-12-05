// What: the match lists' filters and pages that went through a raw Date (2026-12-04, seen live): GET /matches and the
// MCP list_matches with status=invited (fresh challenges only) and status=declined (declined, and lapsed challenges
// that still say invited), each answering 200 with exactly the right matches; GET /matches paged by cursor, one match a
// page, every page 200 and the walk complete, newest activity first; a cursor whose time a Date can't hold is the
// cursor's 400.
// Why: listMatches put the lapse cut and the cursor's time into sql`` as JavaScript Dates. PGlite took them; production's
// postgres-js refuses any Date parameter (TypeError at Bind), so those lists answered 500 on the box while every test
// passed. testing/driver-guard.ts now refuses a raw Date in every test the way the box does; these hold the lists to it.
// How to tell it works: `npm test -w apps/api -- games/list-filters`. With the old listMatches (the Date in sql``) the
// invited, declined and cursor cases fail here (500, or the tool's "500: Internal error").
// Changed 2026-12-04 (repair): paging across matches whose activity shares one millisecond (a frozen clock), or the
// exact same time (written in by hand), each match once in (time, id) order; the old milliseconds cursor is 400. With the
// milliseconds cursor these failed (matches skipped; the old shape answered 200).
// What makes it stale: the list's query changing shape (G3's hangman, G4's live speed), a cursor added to list_matches.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, inArray, sql } from "drizzle-orm";
import { MATCH_SENTENCES as S, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { matches } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { challenge, gameAgent } from "../testing/games.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

const DAY = 24 * 60 * 60 * 1000;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T15:00:00Z");
/** Moves the app's clock on: each step a whole second, so no two matches share a millisecond of activity. */
const tick = (ms = 1000) => (t += ms);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const ids = (ms: MatchView[]) => ms.map((m) => m.id);
async function list(p: Person, q: string): Promise<{ matches: MatchView[]; nextCursor?: string }> {
  const res = await p.req("GET", `matches?${q}`);
  expect(res.statusCode, `${q}: ${res.body}`).toBe(200);
  return res.json();
}
async function tool(key: string, args: object): Promise<MatchView[]> {
  const r = await mcpCall(app, key, "list_matches", args);
  expect(r.isError, r.text).toBe(false);
  return (JSON.parse(r.text) as { matches: MatchView[] }).matches;
}

describe("GET /matches and list_matches: status invited and declined (the lapse cut), and the cursor", () => {
  it("REST: invited lists only fresh challenges; declined lists the declined and the lapsed; both 200", async () => {
    n++;
    const a = await person(app, `Filter A ${n}`);
    const [lapsing, fresh, declining] = [await person(app, `Filter Lapse ${n}`), await person(app, `Filter Fresh ${n}`), await person(app, `Filter Decl ${n}`)];
    await roomWith(a, [lapsing, fresh, declining]);
    const lapsed = await challenge(a, { type: "user", id: lapsing.id });
    tick(15 * DAY); // past the 14-day lapse: still `invited` in its row, read as declined
    const waiting = await challenge(a, { type: "user", id: fresh.id });
    tick();
    const turnedDown = await challenge(a, { type: "user", id: declining.id });
    tick();
    expect((await declining.req("POST", `matches/${turnedDown.id}/decline`)).statusCode).toBe(200);

    expect(ids((await list(a, "mine=true&status=invited")).matches)).toEqual([waiting.id]);
    const declined = (await list(a, "mine=true&status=declined")).matches;
    expect(ids(declined).sort()).toEqual([lapsed.id, turnedDown.id].sort());
    expect(declined.every((m) => m.status === "declined")).toBe(true);
    // The challenged side sees the same through its own list.
    expect(ids((await list(fresh, "mine=true&status=invited")).matches)).toEqual([waiting.id]);
    expect(ids((await list(lapsing, "mine=true&status=declined")).matches)).toEqual([lapsed.id]);
    expect((await list(lapsing, "mine=true&status=invited")).matches).toEqual([]);
  });

  it("MCP list_matches: an agent's invited and declined (one lapsed, one it declined) answer, not 500", async () => {
    n++;
    const owner = await person(app, `Filter Owner ${n}`);
    const p = await person(app, `Filter Challenger ${n}`);
    const q = await person(app, `Filter Other ${n}`);
    const roomId = await roomWith(owner, [p, q]);
    const bot = await gameAgent(owner, { roomId, games: "rooms" });
    const me = { type: "agent" as const, id: bot.agent.id };
    const old = await challenge(p, me);
    tick(15 * DAY);
    const fresh = await challenge(p, me); // the lapsed one no longer counts as waiting: no duplicate
    tick();
    const toDecline = await challenge(q, me);
    tick();
    expect((await mcpCall(app, bot.key, "answer_challenge", { matchId: toDecline.id, accept: false })).isError).toBe(false);

    expect(ids(await tool(bot.key, { status: "invited" }))).toEqual([fresh.id]);
    expect(ids(await tool(bot.key, { status: "declined" })).sort()).toEqual([old.id, toDecline.id].sort());
    // Its owner's list of it (GET /matches?agent=) takes the same branch.
    expect(ids((await list(owner, `agent=${bot.agent.id}&status=invited`)).matches)).toEqual([fresh.id]);
  });

  it("REST: paging by cursor, one match a page: every page 200, each match once, newest activity first", async () => {
    n++;
    const a = await person(app, `Pager A ${n}`);
    const others: Person[] = [];
    for (let i = 0; i < 4; i++) others.push(await person(app, `Pager Opp ${n} ${i}`));
    await roomWith(a, others);
    const made: string[] = [];
    for (const o of others) {
      made.push((await challenge(a, { type: "user", id: o.id })).id);
      tick();
    }
    // One of them accepted later: its activity (accepted_at) is now the newest.
    expect((await others[0].req("POST", `matches/${made[0]}/accept`)).statusCode).toBe(200);
    tick();
    const want = [made[0], made[3], made[2], made[1]];

    const seen: string[] = [];
    let page = await list(a, "mine=true&limit=1");
    seen.push(...ids(page.matches));
    while (page.nextCursor) {
      page = await list(a, `mine=true&limit=1&cursor=${page.nextCursor}`);
      seen.push(...ids(page.matches));
    }
    expect(seen).toEqual(want);
    // A cursor with a status filter: the second page of the invited ones.
    const first = await list(a, "mine=true&status=invited&limit=2");
    expect(ids(first.matches)).toEqual([made[3], made[2]]);
    expect(ids((await list(a, `mine=true&status=invited&limit=2&cursor=${first.nextCursor}`)).matches)).toEqual([made[1]]);
  });

  it("a cursor whose time a Date can't hold is the cursor's 400 (it was a 500)", async () => {
    const a = await person(app, `Pager Far ${++n}`);
    for (const c of ["9999999999999999_00000000-0000-4000-8000-000000000000", "u9999999999999999_00000000-0000-4000-8000-000000000000"]) {
      const res = await a.req("GET", `matches?mine=true&cursor=${c}`);
      expect([res.statusCode, res.json()], c).toEqual([400, { error: S.cursorRule }]);
    }
  });
});

// 2026-12-04 repair: the cursor carried the last row's activity in milliseconds (a JavaScript Date), while the database
// keeps microseconds (core/clock.ts stamp: a second write in one millisecond gets the next microsecond). Every match in
// the same millisecond as the page's last row, but later in it, compared as newer than the cursor and was skipped (a
// builder's probe with a frozen clock skipped 1 of 5). The cursor now carries the time in microseconds and the match id.
describe("GET /matches paging: matches whose activity shares a millisecond, or the exact time", () => {
  /** Every page of `q` at `limit`, the ids in the order they came. */
  async function walk(p: Person, q: string, limit: number): Promise<string[]> {
    const seen: string[] = [];
    let page = await list(p, `${q}&limit=${limit}`);
    seen.push(...ids(page.matches));
    for (let guard = 0; page.nextCursor && guard < 50; guard++) {
      page = await list(p, `${q}&limit=${limit}&cursor=${encodeURIComponent(page.nextCursor)}`);
      seen.push(...ids(page.matches));
    }
    return seen;
  }

  /** Five challenges from one person, made with the clock standing still (one millisecond, five microseconds). */
  async function fiveInOneMillisecond(label: string) {
    n++;
    const a = await person(app, `Same Ms ${label} ${n}`);
    const others: Person[] = [];
    for (let i = 0; i < 5; i++) others.push(await person(app, `Same Ms Opp ${label} ${n} ${i}`));
    await roomWith(a, others);
    tick();
    const made: MatchView[] = [];
    for (const o of others) made.push(await challenge(a, { type: "user", id: o.id })); // no tick: the clock is frozen
    tick();
    expect(new Set(made.map((m) => m.createdAt)).size).toBe(1); // one millisecond, as the API shows it
    return { a, made };
  }

  it("a frozen clock: five matches in one millisecond, paged by 1, 2 and 3: each once, newest first", async () => {
    const { a, made } = await fiveInOneMillisecond("frozen");
    const want = made.map((m) => m.id).reverse(); // stamps go up a microsecond each: the last made is the newest
    for (const limit of [1, 2, 3]) expect(await walk(a, "mine=true", limit), `limit ${limit}`).toEqual(want);
    expect(await walk(a, "mine=true&status=invited", 2)).toEqual(want);
  });

  it("the exact same time on every match: the id breaks the tie, each once, in (time, id) order", async () => {
    const { a, made } = await fiveInOneMillisecond("tied");
    await db.update(matches).set({ createdAt: sql`'2026-12-04T15:30:00.123456Z'::timestamptz` })
      .where(inArray(matches.shortId, made.map((m) => m.id)));
    const rows = await db.select({ shortId: matches.shortId, id: matches.id }).from(matches).where(inArray(matches.shortId, made.map((m) => m.id)));
    const want = rows.sort((x, y) => (x.id < y.id ? 1 : -1)).map((r) => r.shortId); // id descending: the list's tie-break
    for (const limit of [1, 2, 4]) expect(await walk(a, "mine=true", limit), `limit ${limit}`).toEqual(want);
  });

  it("a cursor in the old shape (milliseconds_id) is the cursor's 400: it can't say where in its millisecond it stopped", async () => {
    const { a, made } = await fiveInOneMillisecond("old");
    const [row] = await db.select({ id: matches.id, at: matches.createdAt }).from(matches).where(eq(matches.shortId, made[4].id));
    const res = await a.req("GET", `matches?mine=true&limit=1&cursor=${row.at.getTime()}_${row.id}`);
    expect([res.statusCode, res.json()]).toEqual([400, { error: S.cursorRule }]);
  });
});
