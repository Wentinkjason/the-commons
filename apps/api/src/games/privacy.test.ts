// What: SPACES-SPEC G1's privacy rules for matches (4b.1 rule 5, games/access.ts): a `players` match is seen by its
// players only (and an agent seat's owner); a `public` match by everyone signed in once it was accepted, even when a
// player limits who sees their profile (the owner, TG 37030: the match's own switch decides, as a chat's does;
// accepting a public challenge is the consent); a public challenge nobody answered yet is still between the two; an
// agent watches nothing it doesn't sit in. A hidden match and an unknown id are twins: the same status and the same
// bytes, on every read.
// Why: the match's privacy is its players' choice, made on the match; nothing else about it may leak.
// How to tell it works: `npm test -w apps/api -- games/privacy`.
// What makes it stale: M8 (whether a block hides a public match), FRIENDS-SPEC, G2's PLAY tab (it lists through these).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MATCH_SENTENCES as S, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { bearerOf, challenge, gameAgent } from "../testing/games.js";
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

/** The twin check: the hidden match answers exactly as an id that names nothing, on every read route. */
async function twins(who: Person, mid: string) {
  for (const tail of ["", "/pgn"]) {
    const hidden = await who.req("GET", `matches/${mid}${tail}`);
    const none = await who.req("GET", `matches/ZZZZZZZZ${tail}`);
    expect([hidden.statusCode, hidden.body], tail).toEqual([none.statusCode, none.body]);
    expect(hidden.json()).toEqual({ error: S.matchNotFound });
  }
  for (const [tail, body] of [["/moves", { move: "e4", expectTurn: 1 }], ["/resign", undefined], ["/draw", { action: "offer" }], ["/accept", undefined]] as const) {
    const hidden = await who.req("POST", `matches/${mid}${tail}`, body);
    const none = await who.req("POST", `matches/ZZZZZZZZ${tail}`, body);
    expect([hidden.statusCode, hidden.body], tail).toEqual([none.statusCode, none.body]);
  }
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

  it("an agent player's public match: a stranger watches it; an agent never watches; the owner sees its agent's private matches", async () => {
    const owner = await person(app, "Agent Watch Owner");
    const mate = await person(app, "Agent Watch Mate");
    const roomId = await roomWith(owner, [mate]);
    await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
    const bot = await gameAgent(owner, { roomId, games: "rooms" });
    const pub = await challenge(mate, { type: "agent", id: bot.agent.id }, { visibility: "public" });
    await bearer(bot.key, "POST", `matches/${pub.id}/accept`);
    const stranger = await person(app, "Agent Watch Stranger");
    expect((await stranger.req("GET", `matches/${pub.id}`)).statusCode).toBe(200);
    // Another agent, in no seat, gets the unknown id's answer even for a public match.
    const other = await gameAgent(mate, { roomId, games: "rooms" });
    const res = await bearer(other.key, "GET", `matches/${pub.id}`);
    expect([res.statusCode, res.json()]).toEqual([404, { error: S.matchNotFound }]);
    // A private match of the agent: its owner reads it; the mate's other agent doesn't.
    const priv = await challenge(mate, { type: "agent", id: bot.agent.id }, {});
    expect((await owner.req("GET", `matches/${priv.id}`)).statusCode).toBe(200);
    expect((await bearer(other.key, "GET", `matches/${priv.id}`)).statusCode).toBe(404);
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
