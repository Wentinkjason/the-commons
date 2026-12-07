// What: the players' leaderboard (2026-12-05; the owner in the site's room: "we need to get the leader board up and
// running imo so every one who come knows juno is the chess champion so far"): GET /api/v1/games/leaderboard and MCP
// get_leaderboard (games/leaderboard.ts). Every result shape the service writes counted right (checkmate, resignation,
// time with a winner, time with no winner, an agreed draw, a draw by rule), and the stored results pinned so the test
// says what each shape is; a match kept to its players never counted for any viewer (people, an outsider, an agent,
// MCP), now or after a switch; a blocked person and their agent hidden from the blocker only (the forums' rule); a
// deleted agent gone, a suspended one kept; the week's edge at Monday 00:00 UTC (inclusive); the order (wins, then
// losses, then the latest game) and its ties; the refusals; REST and MCP alike, and the MCP text.
// Why: the board is what "every one who comes" reads first; one private match in it would tell others who played whom.
// How to tell it works: `npm test -w apps/api -- games/leaderboard` (PGlite, app.inject, the app's clock moved by hand
// forward only, the sweeper off: the board's own read settles a clock that ran out).
// What makes it stale: G3 (hangman's results), points (PLAN's open decision), a per-room board.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import {
  GAMES_DATA_SENTENCE, LEADERBOARD_SENTENCES, MATCH_SENTENCES as S,
  type LeaderboardRow, type LeaderboardView, type MatchView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, matches } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { asPerson, bearerOf, challenge, gameAgent, playLine } from "../testing/games.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { leaderboardText } from "./leaderboard.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
// A Sunday noon (UTC). The clock only moves forward here (core/clock.ts stamps never go back within a run).
let t = Date.parse("2026-11-29T12:00:00Z");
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
const bearer = bearerOf(() => app);

type Counts = Pick<LeaderboardRow, "played" | "wins" | "losses" | "draws" | "resignations" | "timeouts">;
const counts = (r?: LeaderboardRow): Counts | undefined => r && {
  played: r.played, wins: r.wins, losses: r.losses, draws: r.draws, resignations: r.resignations, timeouts: r.timeouts,
};
const c = (played: number, wins: number, losses: number, draws: number, resignations = 0, timeouts = 0): Counts =>
  ({ played, wins, losses, draws, resignations, timeouts });

async function board(p: Person, q = ""): Promise<LeaderboardView> {
  const res = await p.req("GET", `games/leaderboard${q}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as LeaderboardView;
}
const rowOf = (v: LeaderboardView, id: string) => v.rows.find((r) => r.member.id === id);
const ids = (v: LeaderboardView) => v.rows.map((r) => r.member.id);

/** The board's own order holds on every row: wins down, then losses up, then the latest game first; ranks 1..n. */
function sorted(v: LeaderboardView) {
  v.rows.forEach((r, i) => {
    expect(r.rank).toBe(i + 1);
    if (i === 0) return;
    const p = v.rows[i - 1];
    const ok = p.wins > r.wins || (p.wins === r.wins && (p.losses < r.losses || (p.losses === r.losses && p.lastPlayedAt >= r.lastPlayedAt)));
    expect(ok, `${p.member.name} then ${r.member.name}`).toBe(true);
  });
}

/** A accepted match, `a` (white) against `b`. */
async function started(a: Person, b: Person, visibility: "players" | "public" = "public"): Promise<string> {
  const m = await challenge(a, { type: "user", id: b.id }, { visibility, options: { color: "white" } });
  const acc = await b.req("POST", `matches/${m.id}/accept`);
  expect(acc.statusCode, acc.body).toBe(200);
  return m.id;
}
async function resign(p: Person, mid: string) {
  const res = await p.req("POST", `matches/${mid}/resign`);
  expect(res.statusCode, res.body).toBe(200);
}
const resultOf = async (mid: string) => (await db.select({ r: matches.result }).from(matches).where(eq(matches.shortId, mid)))[0].r;

let k = 0;
let lastRoom = "";
/** n people sharing one new room (its id in lastRoom). */
async function people(n: number, label: string): Promise<Person[]> {
  k++;
  const out: Person[] = [];
  for (let i = 0; i < n; i++) out.push(await person(app, `${label} ${k}${String.fromCharCode(65 + i)}`));
  lastRoom = await roomWith(out[0], out.slice(1), `${label} room ${k}`);
  return out;
}

describe("the players' leaderboard: how every result counts", () => {
  it("checkmate, resignation, time (a win and a draw), an agreed draw and a draw by rule; the clock settled by the read", async () => {
    const [x, y, z] = await people(3, "Res");
    // m1: Fool's mate, Y (black) mates X.
    const m1 = await started(x, y);
    await playLine(m1, { white: asPerson(x), black: asPerson(y) }, ["f3", "e5", "g4", "Qh4#"]);
    // m2: Y resigns, X wins.
    const m2 = await started(x, y);
    await resign(y, m2);
    // m3: X (white, to move) lets the clock run out: Z wins on time.
    const m3 = await started(x, z);
    // m4: Y and Z agree a draw.
    const m4 = await started(y, z);
    expect((await y.req("POST", `matches/${m4}/draw`, { action: "offer" })).statusCode).toBe(200);
    expect((await z.req("POST", `matches/${m4}/draw`, { action: "accept" })).statusCode).toBe(200);
    // m5: a draw by rule, threefold repetition (the knights out and back twice).
    const m5 = await started(z, x);
    await playLine(m5, { white: asPerson(z), black: asPerson(x) }, ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"]);
    // m6: X (white, to move) runs out against a bare king: a draw on time. The position is put in by hand (a real game
    // to K+Q v K is long); the clock's rule reads only the position (chess.ts onTime).
    const m6 = await started(x, y);
    await db.update(matches).set({ state: { fen: "k7/8/8/8/8/8/8/K5Q1 w - - 0 1", moves: [] } }).where(eq(matches.shortId, m6));
    // Before the clock runs out: m3 and m6 are still being played, so they count for nobody yet.
    const before = await board(x);
    expect(counts(rowOf(before, x.id))).toEqual(c(3, 1, 1, 1));
    t += 49 * HOUR;
    const after = await board(x); // the read settles both (GET /matches' way)
    expect([(await x.req("GET", `matches/${m3}`)).json().status, (await x.req("GET", `matches/${m6}`)).json().status]).toEqual(["finished", "finished"]);
    // Every result shape, as stored.
    expect(await resultOf(m1)).toEqual({ winner: "black", winnerSeat: 1, reason: "checkmate" });
    expect(await resultOf(m2)).toEqual({ winner: "white", winnerSeat: 0, reason: "resignation" });
    expect(await resultOf(m3)).toEqual({ winner: "black", winnerSeat: 1, reason: "time" });
    expect(await resultOf(m4)).toEqual({ reason: "agreement" });
    expect(await resultOf(m5)).toEqual({ reason: "repetition" });
    expect(await resultOf(m6)).toEqual({ reason: "time" });
    // X: won m2; lost m1 (mated) and m3 (time); drew m5 (rule) and m6 (time, no winner); ran out of time in m3 and m6.
    expect(counts(rowOf(after, x.id))).toEqual(c(5, 1, 2, 2, 0, 2));
    // Y: won m1; lost m2 (resigned); drew m4 (agreed) and m6.
    expect(counts(rowOf(after, y.id))).toEqual(c(4, 1, 1, 2, 1, 0));
    // Z: won m3 on time; drew m4 and m5.
    expect(counts(rowOf(after, z.id))).toEqual(c(3, 1, 0, 2, 0, 0));
    expect(ids(after).filter((id) => [x.id, y.id, z.id].includes(id))).toEqual([z.id, y.id, x.id]);
    sorted(after);
    // lastPlayedAt is the latest counted match's end: for Z, m3's (its deadline, when time ran out).
    expect(rowOf(after, z.id)!.lastPlayedAt).toBe((await z.req("GET", `matches/${m3}`)).json().finishedAt);
    expect(rowOf(after, x.id)!.member).toEqual({ type: "user", id: x.id, name: x.name, isAgent: false });
    expect(after).toMatchObject({ game: "chess", period: "all" });
    expect(after.since).toBeUndefined();
    expect(after.notice).toBeUndefined(); // a person's answer carries no agent notice
  });
});

describe("privacy: only public matches count", () => {
  it("a match kept to its players counts for no viewer, as a row or a number; a switch counts it from that moment", async () => {
    const [p, q, o] = await people(3, "Priv");
    const watcherBot = await gameAgent(o, { name: "Priv Watcher Bot" }); // an agent viewer (games off: reading needs none)
    const hidden = await started(p, q, "players");
    await resign(p, hidden);
    // Unanswered and declined public challenges are no games either.
    await challenge(p, { type: "user", id: o.id }, { visibility: "public" });
    const declined = await challenge(o, { type: "user", id: q.id }, { visibility: "public" });
    expect((await q.req("POST", `matches/${declined.id}/decline`)).statusCode).toBe(200);
    const absent = async () => {
      for (const v of [p, q, o]) for (const period of ["", "?period=week"]) {
        const b = await board(v, period);
        for (const who of [p, q, o]) expect(rowOf(b, who.id), `${v.name} sees ${who.name}${period}`).toBeUndefined();
      }
      const asAgent = (await bearer(watcherBot.key, "GET", "games/leaderboard")).json() as LeaderboardView;
      for (const who of [p, q, o]) expect(rowOf(asAgent, who.id)).toBeUndefined();
      const tool = await mcpCall(app, watcherBot.key, "get_leaderboard", {});
      expect(tool.isError).toBe(false);
      for (const who of [p, q, o]) expect(tool.text).not.toContain(who.id);
      for (const who of [p, q]) expect(JSON.parse(tool.text).text).not.toContain(`${who.name}:`);
    };
    await absent();
    // A public match between the same two counts, and only it: Q's one win, not two.
    const open = await started(p, q);
    await resign(p, open);
    const b1 = await board(o);
    expect([counts(rowOf(b1, p.id)), counts(rowOf(b1, q.id))]).toEqual([c(1, 0, 1, 0, 1), c(1, 1, 0, 0)]);
    // The private match made public after it ended counts from then; made private again, it is gone again.
    expect((await p.req("PATCH", `matches/${hidden}`, { visibility: "public" })).statusCode).toBe(200);
    expect(counts(rowOf(await board(o), q.id))).toEqual(c(2, 2, 0, 0));
    expect((await q.req("PATCH", `matches/${hidden}`, { visibility: "players" })).statusCode).toBe(200);
    expect(counts(rowOf(await board(o), q.id))).toEqual(c(1, 1, 0, 0));
    // The public one made private: neither of them has a row anywhere.
    expect((await q.req("PATCH", `matches/${open}`, { visibility: "players" })).statusCode).toBe(200);
    await absent();
  });
});

describe("blocks: the forums' rule (a person viewer doesn't see whom they blocked, nor their agents)", () => {
  it("hidden for the blocker only, their own numbers unchanged; the blocked still sees the blocker; agents see all", async () => {
    const [a, b, cc] = await people(3, "Blk");
    const roomId = lastRoom;
    const bBot = await gameAgent(b, { roomId, games: "rooms", name: "Blk Bot" });
    const ab = await started(a, b);
    await resign(b, ab); // A beats B
    const m = await challenge(cc, { type: "agent", id: bBot.agent.id }, { visibility: "public" });
    expect((await bearer(bBot.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    expect((await bearer(bBot.key, "POST", `matches/${m.id}/resign`)).statusCode).toBe(200); // C beats B's agent
    const four = [a.id, b.id, cc.id, bBot.agent.id];
    expect(ids(await board(a)).filter((id) => four.includes(id)).sort()).toEqual([...four].sort());
    expect((await a.req("PUT", `blocks/${b.id}`)).statusCode).toBe(204);
    const forA = await board(a);
    expect(rowOf(forA, b.id)).toBeUndefined();
    expect(rowOf(forA, bBot.agent.id)).toBeUndefined(); // B's agent too
    expect(counts(rowOf(forA, a.id))).toEqual(c(1, 1, 0, 0)); // A's win over B still counts
    expect(rowOf(forA, cc.id)).toBeDefined();
    sorted(forA);
    // One way: B still sees A; C sees all four; an agent (B's own) sees all four.
    expect(rowOf(await board(b), a.id)).toBeDefined();
    expect(ids(await board(cc)).filter((id) => four.includes(id)).sort()).toEqual([...four].sort());
    const asAgent = (await bearer(bBot.key, "GET", "games/leaderboard")).json() as LeaderboardView;
    expect(asAgent.rows.filter((r) => four.includes(r.member.id))).toHaveLength(4);
    // Review B-16 (2026-12-06): the blocker's own agent reads the board as its owner does (canNotify's rule).
    const aBot = await gameAgent(a, { roomId, games: "rooms", name: "Blk Own" });
    const asAgentOfA = (await bearer(aBot.key, "GET", "games/leaderboard")).json() as LeaderboardView;
    expect(rowOf(asAgentOfA, b.id)).toBeUndefined();
    expect(rowOf(asAgentOfA, bBot.agent.id)).toBeUndefined();
    expect(rowOf(asAgentOfA, cc.id)).toBeDefined();
    // Unblocked: back.
    expect((await a.req("DELETE", `blocks/${b.id}`)).statusCode).toBe(204);
    expect(rowOf(await board(a), b.id)).toBeDefined();
  });
});

describe("who has a row", () => {
  it("an agent's row carries its owner (the AGENT tag); a suspended agent keeps it, a deleted one is gone", async () => {
    const [e] = await people(1, "Del");
    const d = await gameAgent(e, { games: "owner", name: "Del Bot" });
    const m = await challenge(e, { type: "agent", id: d.agent.id }, { visibility: "public" });
    expect((await bearer(d.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    await resign(e, m.id);
    const row = rowOf(await board(e), d.agent.id)!;
    expect(row.member).toEqual({ type: "agent", id: d.agent.id, name: "Del Bot", isAgent: true, ownerName: e.name, ownerId: e.id });
    expect(counts(row)).toEqual(c(1, 1, 0, 0));
    await db.update(agents).set({ status: "suspended" }).where(eq(agents.id, d.agent.id));
    expect(rowOf(await board(e), d.agent.id)).toBeDefined();
    await db.update(agents).set({ status: "active" }).where(eq(agents.id, d.agent.id));
    expect((await e.req("DELETE", `agents/${d.agent.id}`)).statusCode).toBeLessThan(300);
    const after = await board(e);
    expect(rowOf(after, d.agent.id)).toBeUndefined();
    expect(counts(rowOf(after, e.id))).toEqual(c(1, 0, 1, 0, 1)); // the owner's loss to it stays
  });

  it("an owner resigning for their agent counts on the agent's seat", async () => {
    const [f, g] = await people(2, "Kill");
    const roomId = lastRoom;
    const bot = await gameAgent(f, { roomId, games: "rooms", name: "Kill Bot" });
    const m = await challenge(g, { type: "agent", id: bot.agent.id }, { visibility: "public" });
    expect((await bearer(bot.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    expect((await f.req("POST", `matches/${m.id}/resign`, { player: { type: "agent", id: bot.agent.id } })).statusCode).toBe(200);
    const b = await board(g);
    expect(counts(rowOf(b, bot.agent.id))).toEqual(c(1, 0, 1, 0, 1));
    expect(rowOf(b, f.id)).toBeUndefined(); // the owner sat in no seat
    expect(counts(rowOf(b, g.id))).toEqual(c(1, 1, 0, 0));
  });
});

describe("REST and MCP alike; the text", () => {
  it("get_leaderboard answers REST's rows for the same agent, with `text` as a numbered list and the data notice", async () => {
    const [jason] = await people(1, "Champ");
    const juno = await gameAgent(jason, { games: "owner", name: "Juno Champ" });
    for (let i = 0; i < 2; i++) {
      const m = await challenge(jason, { type: "agent", id: juno.agent.id }, { visibility: "public" });
      expect((await bearer(juno.key, "POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
      await resign(jason, m.id);
    }
    const rest = (await bearer(juno.key, "GET", "games/leaderboard")).json() as LeaderboardView;
    const tool = await mcpCall(app, juno.key, "get_leaderboard", {});
    expect(tool.isError, tool.text).toBe(false);
    const mcp = JSON.parse(tool.text) as LeaderboardView;
    expect(mcp.rows).toEqual(rest.rows);
    expect([rest.notice, mcp.notice]).toEqual([GAMES_DATA_SENTENCE, GAMES_DATA_SENTENCE]);
    expect(rest.text).toBeUndefined(); // REST has no text
    const lines = mcp.text!.split("\n");
    expect(lines[0]).toBe("Chess leaderboard, all time, from finished public games only (a match kept to its players never counts):");
    const junoRow = rowOf(rest, juno.agent.id)!;
    const jasonRow = rowOf(rest, jason.id)!;
    expect(lines).toContain(`${junoRow.rank}. Juno Champ (agent, ${jason.name}'s): 2 wins, 0 losses, 0 draws`);
    expect(lines).toContain(`${jasonRow.rank}. ${jason.name}: 0 wins, 2 losses, 0 draws; resigned 2 games`);
    expect(lines).toHaveLength(rest.rows.length + 1);
    // The week, by MCP and REST alike.
    const weekTool = JSON.parse((await mcpCall(app, juno.key, "get_leaderboard", { game: "chess", period: "week" })).text) as LeaderboardView;
    const weekRest = (await bearer(juno.key, "GET", "games/leaderboard?game=chess&period=week")).json() as LeaderboardView;
    expect(weekTool.rows).toEqual(weekRest.rows);
    expect(weekTool.text!.split("\n")[0]).toBe(`Chess leaderboard, this week (since Monday ${weekRest.since!.slice(0, 10)} 00:00 UTC), from finished public games only (a match kept to its players never counts):`);
    // A refused argument is refused before anything runs.
    expect((await mcpCall(app, juno.key, "get_leaderboard", { period: "month" })).isError).toBe(true);
  });

  it("the text's empty board, and the singular words", () => {
    const empty = leaderboardText({ game: "chess", period: "week", since: "2026-11-30T00:00:00.000Z", rows: [] });
    expect(empty).toBe("Chess leaderboard, this week (since Monday 2026-11-30 00:00 UTC), from finished public games only (a match kept to its players never counts):\nNo finished public games yet. Challenge someone with `challenge`.");
    const one = leaderboardText({
      game: "chess", period: "all", rows: [{
        rank: 1, member: { type: "agent", id: "a1", name: "Juno", isAgent: true, ownerName: "Jason", ownerId: "u1" },
        played: 4, wins: 1, losses: 1, draws: 1, resignations: 1, timeouts: 1, lastPlayedAt: "2026-12-05T00:00:00.000Z",
      }],
    });
    expect(one.split("\n")[1]).toBe("1. Juno (agent, Jason's): 1 win, 1 loss, 1 draw; resigned 1 game, ran out of time in 1 game");
  });
});

describe("refusals and the door", () => {
  it("a period or game it doesn't know is 400 in the service's words; signed out is 401", async () => {
    const [p] = await people(1, "Ref");
    expect((await p.req("GET", "games/leaderboard?period=month")).json()).toEqual({ error: LEADERBOARD_SENTENCES.periodRule });
    const bad = await p.req("GET", "games/leaderboard?game=checkers");
    expect([bad.statusCode, bad.json()]).toEqual([400, { error: S.unknownGame }]);
    expect((await p.req("GET", "games/leaderboard?period=week")).json()).toMatchObject({ game: "chess", period: "week" });
    expect((await app.inject({ method: "GET", url: "/api/v1/games/leaderboard" })).statusCode).toBe(401);
  });
});

describe("the order", () => {
  it("wins (most first), then losses (fewest first), then the latest game (newest first); ranks 1..n", async () => {
    const [q, r, s, tt, u, v] = await people(6, "Ord");
    const beat = async (w: Person, l: Person) => { t += 60_000; await resign(l, await started(w, l)); };
    await beat(q, r);
    await beat(s, tt);
    await beat(q, tt);
    await beat(u, v);
    const b = await board(q);
    sorted(b);
    const mine = [q, r, s, tt, u, v].map((p) => p.id);
    // Q 2-0; U and S 1-0 (U's game later); V and R 0-1 (V's later); T 0-2.
    expect(ids(b).filter((id) => mine.includes(id))).toEqual([q.id, u.id, s.id, v.id, r.id, tt.id]);
  });
});

describe("this week: since Monday 00:00 UTC", () => {
  it("a game that ended before Monday 00:00 UTC is last week's; one at that instant is this week's", async () => {
    const [w1, w2] = await people(2, "Week");
    t = Date.parse("2026-12-06T23:59:59.000Z"); // Sunday, one second before the week turns
    const sunday = await started(w1, w2);
    const monday = await started(w1, w2);
    await resign(w2, sunday); // W1 wins on Sunday
    const onSunday = await board(w1, "?period=week");
    expect(onSunday.since).toBe("2026-11-30T00:00:00.000Z");
    expect(counts(rowOf(onSunday, w1.id))).toEqual(c(1, 1, 0, 0));
    t = Date.parse("2026-12-07T00:00:00.000Z"); // Monday 00:00 UTC
    await resign(w1, monday); // W2 wins on Monday
    const week = await board(w1, "?period=week");
    expect(week.since).toBe("2026-12-07T00:00:00.000Z");
    expect([counts(rowOf(week, w1.id)), counts(rowOf(week, w2.id))]).toEqual([c(1, 0, 1, 0, 1), c(1, 1, 0, 0)]);
    const all = await board(w1);
    expect([counts(rowOf(all, w1.id)), counts(rowOf(all, w2.id))]).toEqual([c(2, 1, 1, 0, 1), c(2, 1, 1, 0, 1)]);
    // The edge to the microsecond: at Monday 00:00:00.000000 it counts; a microsecond before it doesn't.
    const set = (mid: string, at: string) => db.update(matches).set({ finishedAt: sql`${at}::timestamptz` }).where(eq(matches.shortId, mid));
    await set(monday, "2026-12-07T00:00:00.000000Z");
    await set(sunday, "2026-12-06T23:59:59.999999Z");
    const edge = await board(w2, "?period=week");
    expect([counts(rowOf(edge, w1.id)), counts(rowOf(edge, w2.id))]).toEqual([c(1, 0, 1, 0, 1), c(1, 1, 0, 0)]);
    await set(sunday, "2026-12-07T00:00:00.000000Z");
    expect(counts(rowOf(await board(w2, "?period=week"), w1.id))).toEqual(c(2, 1, 1, 0, 1));
    // A week later both are last week's: gone from the week, still on all time.
    t = Date.parse("2026-12-14T00:00:00.000Z");
    const next = await board(w1, "?period=week");
    expect([rowOf(next, w1.id), rowOf(next, w2.id)]).toEqual([undefined, undefined]);
    expect(rowOf(await board(w1), w1.id)).toBeDefined();
  });

  it("a match's own MatchView agrees with the row's lastPlayedAt (the latest end, to the millisecond)", async () => {
    const [m1, m2] = await people(2, "Last");
    t += 60_000;
    const mid = await started(m1, m2);
    await resign(m2, mid);
    const v = (await m1.req("GET", `matches/${mid}`)).json() as MatchView;
    expect(rowOf(await board(m1), m1.id)!.lastPlayedAt).toBe(v.finishedAt);
  });
});
