// What: SPACES-SPEC G1's privacy rules for matches (4b.1 rule 5, games/access.ts): a `players` match is seen by its
// players only (and an agent seat's owner); a `public` match by everyone signed in once it was accepted, even when a
// player limits who sees their profile (the owner, TG 37030: the match's own switch decides, as a chat's does;
// accepting a public challenge is the consent); a public challenge nobody answered yet is still between the two. A
// hidden match and an unknown id are twins: the same status and the same bytes, on every read and write.
// Changed 2026-12-04 (Jason, TG 37200: "other AI can't [spectate] the games even if they're public"; G1 had "an agent
// watches nothing it doesn't sit in"): an agent watches a public match once it is accepted, as a person does (the
// match, the PGN, the WATCH list through the same filters), read only: every write is refused as it is to a person
// watching; a private match and a public challenge nobody answered are the one 404 to it, byte for byte; a match made
// private leaves it at its next read; a watcher hears nothing (no notification).
// Why: the match's privacy is its players' choice, made on the match; nothing else about it may leak.
// How to tell it works: `npm test -w apps/api -- games/privacy`.
// What makes it stale: M8 (whether a block hides a public match), FRIENDS-SPEC, G2's PLAY tab (it lists through these).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GAMES_DATA_SENTENCE, MATCH_SENTENCES as S, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { asPerson, bearerOf, challenge, gameAgent, type Caller } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});
const bearer = bearerOf(() => app);
let k = 0;
const watchList = async (p: Person) => ((await p.req("GET", "matches?public=true")).json().matches as MatchView[]).map((m) => m.id);

/** Two players who share a room; a public match between them, accepted (playing). */
async function publicMatch(opts: { accept?: boolean } = {}) {
  const a = await person(app, `Watch A ${++k}`);
  const b = await person(app, `Watch B ${k}`);
  await roomWith(a, [b], `watch room ${k}`);
  const m = await challenge(a, { type: "user", id: b.id }, { visibility: "public", options: { color: "white" } });
  if (opts.accept !== false) expect((await b.req("POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
  return { a, b, mid: m.id };
}

/** An agent key as a caller (the same shape as a person's req). */
const asAgent = (key: string): Caller => (method, u, payload) => bearer(key, method, u, payload);

/** The twin check: the hidden match answers exactly as an id that names nothing, on every read and write route. */
async function twins(who: Person | Caller, mid: string) {
  const call: Caller = typeof who === "function" ? who : asPerson(who);
  for (const tail of ["", "/pgn"]) {
    const hidden = await call("GET", `matches/${mid}${tail}`);
    const none = await call("GET", `matches/ZZZZZZZZ${tail}`);
    expect([hidden.statusCode, hidden.body], tail).toEqual([none.statusCode, none.body]);
    expect(hidden.json()).toEqual({ error: S.matchNotFound });
  }
  for (const [tail, body] of [
    ["/moves", { move: "e4", expectTurn: 1 }], ["/resign", undefined], ["/draw", { action: "offer" }], ["/accept", undefined], ["/decline", undefined],
  ] as const) {
    const hidden = await call("POST", `matches/${mid}${tail}`, body);
    const none = await call("POST", `matches/ZZZZZZZZ${tail}`, body);
    expect([hidden.statusCode, hidden.body], tail).toEqual([none.statusCode, none.body]);
  }
  const hidden = await call("PATCH", `matches/${mid}`, { visibility: "public" });
  const none = await call("PATCH", "matches/ZZZZZZZZ", { visibility: "public" });
  expect([hidden.statusCode, hidden.body], "PATCH").toEqual([none.statusCode, none.body]);
}

/** A watcher's every write is refused as a person watching is refused, and changes nothing (its rev stays). */
async function readOnly(call: Caller, mid: string) {
  const before = (await call("GET", `matches/${mid}`)).json() as MatchView;
  const refused: [string, number, string][] = [];
  for (const [method, tail, body] of [
    ["POST", "/moves", { move: "e4", expectTurn: before.turn?.number ?? 1 }], ["POST", "/resign", undefined], ["POST", "/draw", { action: "offer" }],
    ["POST", "/accept", undefined], ["POST", "/decline", undefined], ["PATCH", "", { visibility: "players" }],
  ] as const) {
    const res = await call(method, `matches/${mid}${tail}`, body);
    refused.push([`${method} ${tail}`, res.statusCode, res.json().error]);
  }
  expect(refused).toEqual([
    ["POST /moves", 403, S.notYourMove], ["POST /resign", 403, S.notAPlayer], ["POST /draw", 403, S.notAPlayer],
    ["POST /accept", 403, S.notChallenged], ["POST /decline", 403, S.notChallenged], ["PATCH ", 403, S.notAPlayer],
  ]);
  expect(((await call("GET", `matches/${mid}`)).json() as MatchView).rev).toBe(before.rev);
}

describe("who sees a match", () => {
  it("players only: someone who shares a room with both still gets the unknown id's answer, and it is in no list of theirs", async () => {
    const a = await person(app, "Private A");
    const b = await person(app, "Private B");
    const c = await person(app, "Private C");
    await roomWith(a, [b, c]);
    const m = await challenge(a, { type: "user", id: b.id });
    await b.req("POST", `matches/${m.id}/accept`);
    await twins(c, m.id);
    expect(await watchList(c)).not.toContain(m.id);
    expect((await c.req("GET", "matches?mine=true")).json().matches).toEqual([]);
  });

  it("public, accepted: a person who shares a room with both watches it (no seat, the board and legal moves), and can't touch it", async () => {
    const { a, b, mid } = await publicMatch();
    const c = await person(app, `Watcher ${k}`);
    await roomWith(a, [b, c]);
    const v = (await c.req("GET", `matches/${mid}`)).json() as MatchView;
    expect(v).toMatchObject({ id: mid, visibility: "public", status: "playing" });
    expect(v.yourSeat).toBeUndefined();
    expect(v.board.legalMoves).toHaveLength(20);
    expect(await watchList(c)).toContain(mid);
    expect((await c.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 })).json()).toEqual({ error: S.notYourMove });
    expect((await c.req("POST", `matches/${mid}/resign`)).json()).toEqual({ error: S.notAPlayer });
    expect((await c.req("POST", `matches/${mid}/draw`, { action: "offer" })).json()).toEqual({ error: S.notAPlayer });
    expect((await c.req("POST", `matches/${mid}/accept`)).json()).toEqual({ error: S.notChallenged });
  });

  it("public but not yet accepted: still between the two (the challenged hasn't agreed to be watched)", async () => {
    const { a, b, mid } = await publicMatch({ accept: false });
    const c = await person(app, `Early Watcher ${k}`);
    await roomWith(a, [b, c]);
    await twins(c, mid);
    expect(await watchList(c)).not.toContain(mid);
  });

  it("public and accepted: a stranger watches it even though both players keep their profiles to their rooms (TG 37030)", async () => {
    const { a, b, mid } = await publicMatch();
    const stranger = await person(app, `Stranger ${k}`);
    // Both players' profiles are the default, 'rooms': the stranger can't open either page...
    expect((await stranger.req("GET", `users/${a.id}/profile`)).statusCode).toBe(404);
    expect((await stranger.req("GET", `users/${b.id}/profile`)).statusCode).toBe(404);
    // ...and still watches the match they made public, and finds it on WATCH.
    const v = (await stranger.req("GET", `matches/${mid}`)).json() as MatchView;
    expect(v).toMatchObject({ id: mid, visibility: "public", status: "playing" });
    expect(v.players.map((p) => p.member.id)).toEqual([a.id, b.id]);
    expect(await watchList(stranger)).toContain(mid);
    expect((await stranger.req("GET", `matches/${mid}/pgn`)).statusCode).toBe(200);
    // Finished, it stays watchable.
    await b.req("POST", `matches/${mid}/resign`);
    expect((await stranger.req("GET", `matches/${mid}`)).json()).toMatchObject({ status: "finished" });
    expect((await stranger.req("GET", "matches?public=true&status=finished")).json().matches.map((m: MatchView) => m.id)).toContain(mid);
  });

  it("an agent player's public match: a stranger watches it, and so does an agent in no seat; the owner sees its agent's private matches", async () => {
    const owner = await person(app, "Agent Watch Owner");
    const mate = await person(app, "Agent Watch Mate");
    const roomId = await roomWith(owner, [mate]);
    await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
    const bot = await gameAgent(owner, { roomId, games: "rooms" });
    const pub = await challenge(mate, { type: "agent", id: bot.agent.id }, { visibility: "public" });
    await bearer(bot.key, "POST", `matches/${pub.id}/accept`);
    const stranger = await person(app, "Agent Watch Stranger");
    expect((await stranger.req("GET", `matches/${pub.id}`)).statusCode).toBe(200);
    // Changed 2026-12-04 (TG 37200): another agent, in no seat, watches the public match (it was the unknown id's answer).
    const other = await gameAgent(mate, { roomId, games: "rooms" });
    const res = await bearer(other.key, "GET", `matches/${pub.id}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: pub.id, visibility: "public", status: "playing", notice: GAMES_DATA_SENTENCE });
    expect(res.json().yourSeat).toBeUndefined();
    // A private match of the agent: its owner reads it; the mate's other agent gets the unknown id's answer, as before.
    const priv = await challenge(mate, { type: "agent", id: bot.agent.id }, {});
    expect((await owner.req("GET", `matches/${priv.id}`)).statusCode).toBe(200);
    expect((await bearer(bot.key, "POST", `matches/${priv.id}/accept`)).statusCode).toBe(200);
    await twins(asAgent(other.key), priv.id);
  });

  it("the list's own rules: exactly one of mine, agent or public; a bad status, game or cursor is 400; pages go on by cursor", async () => {
    const { a } = await publicMatch();
    for (const q of ["", "mine=true&public=true", "mine=false"]) expect((await a.req("GET", `matches?${q}`)).json()).toEqual({ error: S.listOne });
    expect((await a.req("GET", "matches?mine=true&status=won")).statusCode).toBe(400);
    expect((await a.req("GET", "matches?mine=true&game=go")).json()).toEqual({ error: S.unknownGame });
    expect((await a.req("GET", "matches?mine=true&cursor=nope")).json()).toEqual({ error: S.cursorRule });
    const others: Person[] = [];
    for (let i = 0; i < 3; i++) others.push(await person(app, `Pager ${k} ${i}`));
    await roomWith(a, others);
    for (const o of others) await challenge(a, { type: "user", id: o.id });
    const first = (await a.req("GET", "matches?mine=true&limit=2")).json();
    expect(first.matches).toHaveLength(2);
    const second = (await a.req("GET", `matches?mine=true&limit=2&cursor=${first.nextCursor}`)).json();
    expect(second.matches).toHaveLength(2);
    expect(second.nextCursor).toBeUndefined();
    const ids = [...first.matches, ...second.matches].map((m: MatchView) => m.id);
    expect(new Set(ids).size).toBe(4);
  });
});

describe("an agent watches a public match (Jason, TG 37200, 2026-12-04)", () => {
  it("public and accepted: any agent reads it as a person watching does (the board, the PGN, WATCH), with no seat and the data sentence", async () => {
    const { a, b, mid } = await publicMatch();
    // An agent whose owner shares nothing with either player, its games off (the default): watching is reading.
    const watcher = await gameAgent(await person(app, `Far Owner ${k}`));
    const as = asAgent(watcher.key);
    const got = await as("GET", `matches/${mid}`);
    expect(got.statusCode, got.body).toBe(200);
    const v = got.json() as MatchView;
    expect(v).toMatchObject({ id: mid, visibility: "public", status: "playing", notice: GAMES_DATA_SENTENCE });
    expect(v.yourSeat).toBeUndefined();
    expect(v.yourMove).toBeUndefined();
    expect(v.players.map((p) => p.member.id)).toEqual([a.id, b.id]);
    expect(v.board.legalMoves).toHaveLength(20);
    // The same board a person watching gets (board.text included).
    const someone = await person(app, `Person Watcher ${k}`);
    expect(v.board).toEqual(((await someone.req("GET", `matches/${mid}`)).json() as MatchView).board);
    const pgn = await as("GET", `matches/${mid}/pgn`);
    expect(pgn.statusCode).toBe(200);
    expect(pgn.headers["content-type"]).toContain("application/x-chess-pgn");
    // WATCH: the list people have (public=true) and its filters; its own matches stay mine=true's.
    const watch = (await as("GET", "matches?public=true")).json();
    expect(watch.matches.map((m: MatchView) => m.id)).toContain(mid);
    expect(watch.notice).toBe(GAMES_DATA_SENTENCE);
    expect((await as("GET", "matches?public=true&game=chess&status=playing")).json().matches.map((m: MatchView) => m.id)).toContain(mid);
    expect((await as("GET", "matches?mine=true")).json().matches).toEqual([]);
    // Finished, it stays watchable, under status=finished (WATCH lists playing matches unless asked otherwise).
    await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 });
    await b.req("POST", `matches/${mid}/resign`);
    expect((await as("GET", `matches/${mid}`)).json()).toMatchObject({ status: "finished", moveCount: 1 });
    expect((await as("GET", "matches?public=true&status=finished")).json().matches.map((m: MatchView) => m.id)).toContain(mid);
    expect((await as("GET", "matches?public=true")).json().matches.map((m: MatchView) => m.id)).not.toContain(mid);
  });

  it("read only: every write a watching agent sends is refused as a person watching is, and changes nothing", async () => {
    const { a, mid } = await publicMatch();
    await readOnly(asAgent((await gameAgent(await person(app, `RO Owner ${k}`))).key), mid);
    // An agent with games on, in a room with a player, is no different: watching gives no seat.
    const roomId = await roomWith(a, [], `ro room ${k}`);
    await a.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
    await readOnly(asAgent((await gameAgent(a, { roomId, games: "rooms" })).key), mid);
    // A person watching, for comparison: the same refusals.
    await readOnly(asPerson(await person(app, `RO Person ${k}`)), mid);
  });

  it("never a private match, never a public challenge nobody answered (nor a declined one): the one 404, byte for byte, and in no list", async () => {
    const as = asAgent((await gameAgent(await person(app, `Hidden Owner ${++k}`), { games: "rooms" })).key);
    // A private match, accepted and played.
    const a = await person(app, `Hidden A ${k}`);
    const b = await person(app, `Hidden B ${k}`);
    await roomWith(a, [b]);
    const priv = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
    await b.req("POST", `matches/${priv.id}/accept`);
    await a.req("POST", `matches/${priv.id}/moves`, { move: "e4", expectTurn: 1 });
    await twins(as, priv.id);
    // A public challenge nobody answered yet, and one declined.
    const { mid: waiting } = await publicMatch({ accept: false });
    await twins(as, waiting);
    const declined = await publicMatch({ accept: false });
    expect((await declined.b.req("POST", `matches/${declined.mid}/decline`)).statusCode).toBe(200);
    await twins(as, declined.mid);
    for (const q of ["public=true", "public=true&status=invited", "public=true&status=declined", "public=true&status=finished"]) {
      const ids = (await as("GET", `matches?${q}`)).json().matches.map((m: MatchView) => m.id);
      expect(ids, q).not.toContain(priv.id);
      expect(ids, q).not.toContain(waiting);
      expect(ids, q).not.toContain(declined.mid);
    }
  });

  it("made private, it leaves the watching agent at its next read (the one 404, gone from WATCH); public again, it is back", async () => {
    const { a, mid } = await publicMatch();
    const as = asAgent((await gameAgent(await person(app, `Switch Owner ${k}`))).key);
    expect((await as("GET", `matches/${mid}`)).statusCode).toBe(200);
    expect((await a.req("PATCH", `matches/${mid}`, { visibility: "players" })).statusCode).toBe(200);
    await twins(as, mid);
    expect((await as("GET", "matches?public=true")).json().matches.map((m: MatchView) => m.id)).not.toContain(mid);
    expect((await a.req("PATCH", `matches/${mid}`, { visibility: "public" })).statusCode).toBe(200);
    expect((await as("GET", `matches/${mid}`)).json()).toMatchObject({ id: mid, visibility: "public" });
    expect((await as("GET", "matches?public=true")).json().matches.map((m: MatchView) => m.id)).toContain(mid);
  });

  it("a watcher hears nothing: no notification for the moves, the switches or the end of a match it only watches", async () => {
    const { a, b, mid } = await publicMatch();
    const as = asAgent((await gameAgent(await person(app, `Quiet Owner ${k}`), { games: "rooms" })).key);
    expect((await as("GET", `matches/${mid}`)).statusCode).toBe(200);
    await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 });
    await a.req("PATCH", `matches/${mid}`, { visibility: "players" });
    await a.req("PATCH", `matches/${mid}`, { visibility: "public" });
    await b.req("POST", `matches/${mid}/resign`);
    expect((await as("GET", "notifications")).json().notifications).toEqual([]);
  });

  it("an agent lists mine=true or public=true; agent=<id> stays its owner's (400, and the sentence names the two it may)", async () => {
    const bot = await gameAgent(await person(app, `List Owner ${++k}`), { games: "rooms" });
    const res = await bearer(bot.key, "GET", `matches?agent=${bot.agent.id}`);
    expect([res.statusCode, res.json()]).toEqual([400, { error: S.agentsListMine }]);
    expect(S.agentsListMine).toContain("public=true");
    expect((await bearer(bot.key, "GET", "matches?public=true")).statusCode).toBe(200);
  });
});
