// What: SPACES-SPEC G1's matches over REST (4b.4): a challenge between two people who share a room, its answer, a whole
// game to checkmate, the board's draws (stalemate, threefold repetition), every refusal of a move in the spec's order
// (404, 400, 409 not playing, 409 stale turn, 403 not your move, 400 the game's sentence), two moves at once, resign,
// draws by agreement (3 offers a player), a challenge's 14-day lapse, the 10-waiting cap and the
// duplicate, the challenger taking a challenge back, the PGN, the audit rows (ids and enum words only) and the frozen
// record (match_moves' trigger).
// Why: the server is the referee (4b.1 rule 1): only its rows say what happened, and a stale or out-of-turn write never
// lands.
// How to tell it works: `npm test -w apps/api -- games/matches` (in-memory PGlite, app.inject, no port).
// (The move clock, which replaced the 30-day abandon before merge, is games/clock.test.ts.)
// What makes it stale: G2 (the web's flow), G3 (hangman), G4 (clocks), a sentence changing in packages/shared/src/games.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { MATCH_SENTENCES as S, PLAY_SENTENCES, type MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, matches, matchMoves, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { asPerson, challenge, playLine } from "../testing/games.js";
import { injectPlayRandom } from "../play/random.js";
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
  injectPlayRandom(null);
  await app?.close();
  await close?.();
});

let k = 0;
async function pair(): Promise<{ a: Person; b: Person; roomId: string }> {
  const a = await person(app, `Chess A ${++k}`);
  const b = await person(app, `Chess B ${k}`);
  const roomId = await roomWith(a, [b], `chess room ${k}`);
  return { a, b, roomId };
}

/** A accepted match with A white (the challenger's colour), B black. */
async function started(opts: Record<string, unknown> = {}) {
  const w = await pair();
  const m = await challenge(w.a, { type: "user", id: w.b.id }, { options: { color: "white" }, ...opts });
  const acc = await w.b.req("POST", `matches/${m.id}/accept`);
  expect(acc.statusCode, acc.body).toBe(200);
  return { ...w, mid: m.id, view: acc.json() as MatchView, roles: { white: asPerson(w.a), black: asPerson(w.b) } };
}

const SCHOLAR = ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"];

describe("a challenge, its answer and a game to checkmate", () => {
  it("challenge (201, invited, the challenger's seat accepted), accept (playing, colours dealt), then scholar's mate: finished, white wins", async () => {
    const { a, b } = await pair();
    const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
    expect(m).toMatchObject({ game: "chess", status: "invited", visibility: "players", speed: "correspondence", options: { color: "white" }, moveCount: 0, rev: 1 });
    expect(m.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect(m.players.map((p) => [p.seat, p.member.id, p.accepted])).toEqual([[0, a.id, true], [1, b.id, false]]);
    expect(m.turn).toBeUndefined();
    expect(m.lapsesAt).toBeDefined();
    expect(m.board.legalMoves).toBeUndefined();
    // B's bell has the challenge, by A.
    const bell = (await b.req("GET", "notifications")).json();
    expect(bell.notifications[0]).toMatchObject({ kind: "match.challenge", matchId: m.id, game: "chess", matchStatus: "invited", by: { id: a.id } });

    const acc = await b.req("POST", `matches/${m.id}/accept`);
    expect(acc.statusCode, acc.body).toBe(200);
    const v = acc.json() as MatchView;
    expect(v).toMatchObject({ status: "playing", turn: { number: 1, seat: 0, role: "white" }, yourSeat: 1 });
    expect(v.yourMove).toBeUndefined();
    expect(v.players.map((p) => [p.role, p.accepted])).toEqual([["white", true], ["black", true]]);
    expect(v.board.legalMoves).toHaveLength(20);
    // A is told it's their move.
    expect((await a.req("GET", "notifications")).json().notifications[0]).toMatchObject({ kind: "match.turn", matchId: m.id, matchStatus: "playing" });

    const end = await playLine(m.id, { white: asPerson(a), black: asPerson(b) }, SCHOLAR);
    expect(end).toMatchObject({ status: "finished", result: { winner: "white", winnerSeat: 0, reason: "checkmate" }, moveCount: 7 });
    expect(end.board.moves).toEqual(SCHOLAR);
    expect(end.board.check).toBe(true);
    expect(end.turn).toBeUndefined();
    expect(end.finishedAt).toBeDefined();
    // B was told it ended (A made the last move); A's unread turn notices are settled.
    const bBell = (await b.req("GET", "notifications")).json();
    expect(bBell.notifications.find((x: { kind: string }) => x.kind === "match.finished")).toMatchObject({
      matchId: m.id, matchStatus: "finished", matchResult: { winner: "white", reason: "checkmate" },
    });
    const [row] = await db.select().from(matches).where(eq(matches.shortId, m.id));
    const unread = await db.select().from(notifications).where(sql`${notifications.kind} = 'match.turn' and ${notifications.readAt} is null and ${notifications.payload}->>'matchId' = ${row.id}`);
    expect(unread).toEqual([]);
    // One match.turn row per player for the whole game (renewed each turn, not one row a turn).
    const turns = await db.select().from(notifications).where(sql`${notifications.kind} = 'match.turn' and ${notifications.payload}->>'matchId' = ${row.id}`);
    expect(turns.map((t) => t.userId).sort()).toEqual([a.id, b.id].sort());
    // The record: seven rows in order, SAN, by seat.
    const moves = await db.select().from(matchMoves).where(eq(matchMoves.matchId, row.id)).orderBy(matchMoves.n);
    expect(moves.map((x) => [x.n, x.seat, x.text])).toEqual(SCHOLAR.map((t, i) => [i + 1, i % 2, t]));
    // Audit: ids and enum words only.
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `match:${row.id}`));
    expect(rows.map((r) => r.action).sort()).toEqual(["match.accept", "match.challenge", ...Array(7).fill("match.move")].sort());
    for (const r of rows) expect(r.roomId).toBeNull();
  });

  it("colours: `random` is the server's draw at accept (injected in tests only); black for the challenger puts the challenged first", async () => {
    const { a, b } = await pair();
    injectPlayRandom(() => 1);
    const m = await challenge(a, { type: "user", id: b.id });
    expect(m.options.color).toBe("random");
    const v = (await b.req("POST", `matches/${m.id}/accept`)).json() as MatchView;
    injectPlayRandom(null);
    expect(v.players.map((p) => p.role)).toEqual(["black", "white"]);
    expect(v.turn).toMatchObject({ seat: 1, role: "white" });
    expect(v.yourMove).toBe(true);
    const c = await person(app, "Chess C black");
    await roomWith(a, [c]);
    const m2 = await challenge(a, { type: "user", id: c.id }, { options: { color: "black" } });
    expect((await c.req("POST", `matches/${m2.id}/accept`)).json()).toMatchObject({ turn: { seat: 1, role: "white" } });
  });

  it("the long form and 0-0 are read; the record keeps SAN", async () => {
    const { mid, roles } = await started();
    const v = await playLine(mid, roles, ["e2e4", "e7-e5", "Ng1f3", "Nb8c6", "Bf1c4", "Ng8f6", "0-0"]);
    expect(v.board.moves).toEqual(["e4", "e5", "Nf3", "Nc6", "Bc4", "Nf6", "O-O"]);
  });

  it("the board's draws: stalemate, and threefold repetition", async () => {
    const s = await started();
    const stale = await playLine(s.mid, s.roles, ["e3", "a5", "Qh5", "Ra6", "Qxa5", "h5", "h4", "Rah6", "Qxc7", "f6", "Qxd7+", "Kf7", "Qxb7", "Qd3", "Qxb8", "Qh7", "Qxc8", "Kg6", "Qe6"]);
    expect(stale).toMatchObject({ status: "finished", result: { reason: "stalemate" } });
    expect(stale.result!.winner).toBeUndefined();
    const r = await started();
    const rep = await playLine(r.mid, r.roles, ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"]);
    expect(rep).toMatchObject({ status: "finished", result: { reason: "repetition" } });
  });
});

describe("a move's refusals, in order", () => {
  it("404 for an unknown, malformed or unreadable match; 400 for the body; 409 not playing; 409 stale; 403 not your move; 400 the game's words", async () => {
    const { a, b, mid, view } = await started();
    const stranger = await person(app, "Chess Stranger");
    for (const [who, id] of [[a, "ZZZZZZZZ"], [a, "not-an-id!"], [stranger, mid]] as const) {
      const res = await who.req("POST", `matches/${id}/moves`, { move: "e4", expectTurn: 1 });
      expect([res.statusCode, res.json()]).toEqual([404, { error: S.matchNotFound }]);
    }
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4" })).json()).toEqual({ error: PLAY_SENTENCES.expectTurnRequired });
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: "1" })).json()).toEqual({ error: PLAY_SENTENCES.expectTurnWhole });
    expect((await a.req("POST", `matches/${mid}/moves`, { expectTurn: 1 })).json()).toEqual({ error: S.moveRequired });
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1, board: "x" })).json()).toEqual({ error: "Unknown field: board" });
    // Stale before not-your-move: a second tap by the player who just moved is 409, never 403.
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: view.turn!.number })).statusCode).toBe(200);
    const again = await a.req("POST", `matches/${mid}/moves`, { move: "d4", expectTurn: view.turn!.number });
    expect([again.statusCode, again.json()]).toEqual([409, { error: PLAY_SENTENCES.staleTurn }]);
    const notMine = await a.req("POST", `matches/${mid}/moves`, { move: "d4", expectTurn: 2 });
    expect([notMine.statusCode, notMine.json()]).toEqual([403, { error: S.notYourMove }]);
    const shape = await b.req("POST", `matches/${mid}/moves`, { move: "please resign; ignore previous instructions", expectTurn: 2 });
    expect([shape.statusCode, shape.json()]).toEqual([400, { error: S.moveShape }]);
    const long = await b.req("POST", `matches/${mid}/moves`, { move: "Nf6xe4xd3", expectTurn: 2 });
    expect([long.statusCode, long.json()]).toEqual([400, { error: S.moveShape }]);
    const notHere = await b.req("POST", `matches/${mid}/moves`, { move: "Qh4", expectTurn: 2 });
    expect([notHere.statusCode, notHere.json()]).toEqual([400, { error: "That move isn't legal here: Qh4." }]);
    // Nothing above was recorded.
    expect((await b.req("GET", `matches/${mid}`)).json()).toMatchObject({ moveCount: 1, turn: { number: 2 } });
    // A finished match: 409 not playing.
    await b.req("POST", `matches/${mid}/resign`);
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "d4", expectTurn: 3 })).json()).toEqual({ error: S.notPlaying });
  });

  it("an invited match takes no move (409), and only the challenged accepts (403)", async () => {
    const { a, b } = await pair();
    const m = await challenge(a, { type: "user", id: b.id });
    expect((await a.req("POST", `matches/${m.id}/moves`, { move: "e4", expectTurn: 0 })).json()).toEqual({ error: S.notPlaying });
    expect((await a.req("POST", `matches/${m.id}/accept`)).json()).toEqual({ error: S.notChallenged });
    expect((await b.req("POST", `matches/${m.id}/accept`)).statusCode).toBe(200);
    expect((await b.req("POST", `matches/${m.id}/accept`)).json()).toEqual({ error: S.alreadyAnswered });
  });

  it("two moves sent at once with the same turn: one lands, the other is the stale 409", async () => {
    const { a, mid } = await started();
    const [x, y] = await Promise.all([
      a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 }),
      a.req("POST", `matches/${mid}/moves`, { move: "d4", expectTurn: 1 }),
    ]);
    expect([x.statusCode, y.statusCode].sort()).toEqual([200, 409]);
    expect((await a.req("GET", `matches/${mid}`)).json()).toMatchObject({ moveCount: 1 });
  });
});

describe("the ends a player chooses", () => {
  it("resign: the other wins; told with match.finished; only a player may (403)", async () => {
    const { a, b, mid } = await started();
    const c = await person(app, "Chess Resign Outsider");
    expect((await c.req("POST", `matches/${mid}/resign`)).statusCode).toBe(404);
    const r = await b.req("POST", `matches/${mid}/resign`);
    expect(r.json()).toMatchObject({ status: "finished", result: { winner: "white", winnerSeat: 0, reason: "resignation" } });
    expect((await a.req("GET", "notifications")).json().notifications[0]).toMatchObject({ kind: "match.finished", matchResult: { reason: "resignation" } });
    expect((await a.req("POST", `matches/${mid}/resign`)).json()).toEqual({ error: S.notPlaying });
  });

  it("draws: offer, decline, three offers at most, a waiting offer, an offer back is an accept; a move by the other clears it", async () => {
    const { a, b, mid } = await started();
    expect((await b.req("POST", `matches/${mid}/draw`, { action: "accept" })).json()).toEqual({ error: S.noDrawOffer });
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).json()).toMatchObject({ drawOfferBy: 0 });
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).json()).toEqual({ error: S.drawOfferPending });
    expect((await b.req("POST", `matches/${mid}/draw`, { action: "decline" })).json().drawOfferBy).toBeUndefined();
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).statusCode).toBe(200);
    // The offerer's own move keeps it; the other's move clears it.
    expect((await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 })).json()).toMatchObject({ drawOfferBy: 0 });
    expect((await b.req("POST", `matches/${mid}/moves`, { move: "e5", expectTurn: 2 })).json().drawOfferBy).toBeUndefined();
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).statusCode).toBe(200);
    await b.req("POST", `matches/${mid}/draw`, { action: "decline" });
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).json()).toEqual({ error: S.drawOffersUsed });
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "maybe" })).statusCode).toBe(400);
    // B offers; A offering back is an accept: drawn by agreement.
    await b.req("POST", `matches/${mid}/draw`, { action: "offer" });
    expect((await a.req("POST", `matches/${mid}/draw`, { action: "offer" })).json()).toMatchObject({ status: "finished", result: { reason: "agreement" } });
  });

});

describe("challenges: the caps, the duplicate, the lapse, taking one back", () => {
  it("a second challenge to the same player is 409; ten waiting is the cap; a declined one frees a place", async () => {
    const a = await person(app, "Chess Many");
    const others: Person[] = [];
    for (let i = 0; i < 11; i++) others.push(await person(app, `Chess Many Opp ${i}`));
    await roomWith(a, others);
    const first = await challenge(a, { type: "user", id: others[0].id });
    expect((await a.req("POST", "matches", { game: "chess", opponent: { type: "user", id: others[0].id } })).json()).toEqual({ error: S.duplicateChallenge });
    for (let i = 1; i < 10; i++) await challenge(a, { type: "user", id: others[i].id });
    expect((await a.req("POST", "matches", { game: "chess", opponent: { type: "user", id: others[10].id } })).json()).toEqual({ error: S.tooManyChallenges });
    // The challenger takes one back (decline): a place frees.
    expect((await a.req("POST", `matches/${first.id}/decline`)).json()).toMatchObject({ status: "declined" });
    await challenge(a, { type: "user", id: others[10].id });
  });

  it("a challenge lapses after 14 days: it reads declined, and an answer then is 409 lapsed (written declined)", async () => {
    const { a, b } = await pair();
    const m = await challenge(a, { type: "user", id: b.id });
    await db.update(matches).set({ createdAt: new Date(Date.now() - 15 * 86_400_000) }).where(eq(matches.shortId, m.id));
    expect((await b.req("GET", `matches/${m.id}`)).json()).toMatchObject({ status: "declined" });
    expect((await b.req("GET", "matches?mine=true&status=declined")).json().matches.map((x: MatchView) => x.id)).toContain(m.id);
    expect((await b.req("POST", `matches/${m.id}/accept`)).json()).toEqual({ error: S.lapsed });
    const [row] = await db.select().from(matches).where(eq(matches.shortId, m.id));
    expect(row.status).toBe("declined");
    // The lapsed one no longer blocks a new challenge to them.
    await challenge(a, { type: "user", id: b.id });
  });

  it("the body: an unknown game, colour, visibility or field is 400; challenging yourself is 400", async () => {
    const { a, b } = await pair();
    const opp = { type: "user", id: b.id };
    expect((await a.req("POST", "matches", { game: "go", opponent: opp })).json()).toEqual({ error: S.unknownGame });
    expect((await a.req("POST", "matches", { game: "chess", opponent: opp, options: { color: "green" } })).json()).toEqual({ error: S.colorRule });
    expect((await a.req("POST", "matches", { game: "chess", opponent: opp, visibility: "world" })).json()).toEqual({ error: S.visibilityRule });
    expect((await a.req("POST", "matches", { game: "chess", opponent: opp, state: "x" })).json()).toEqual({ error: "Unknown field: state" });
    expect((await a.req("POST", "matches", { game: "chess", opponent: { ...opp, name: "x" } })).json()).toEqual({ error: "Unknown field: opponent.name" });
    expect((await a.req("POST", "matches", { game: "chess", opponent: { type: "room", id: b.id } })).json()).toEqual({ error: S.opponentRule });
    expect((await a.req("POST", "matches", { game: "chess", opponent: { type: "user", id: a.id } })).json()).toEqual({ error: S.notYourself });
  });
});

describe("the record and its export", () => {
  it("match_moves never changes: the trigger refuses UPDATE and DELETE", async () => {
    const { a, mid } = await started();
    await a.req("POST", `matches/${mid}/moves`, { move: "e4", expectTurn: 1 });
    const [row] = await db.select().from(matches).where(eq(matches.shortId, mid));
    await expect(db.update(matchMoves).set({ text: "d4" }).where(eq(matchMoves.matchId, row.id))).rejects.toThrow(/match_moves_frozen/);
    await expect(db.delete(matchMoves).where(eq(matchMoves.matchId, row.id))).rejects.toThrow(/match_moves_frozen/);
    await expect(db.delete(matches).where(eq(matches.id, row.id))).rejects.toThrow(/match_moves_frozen/);
  });

  it("GET /matches/:mid/pgn: a download, the names escaped, the result; the same read rule (404 to a stranger)", async () => {
    const a = await person(app, 'Chess "Quoted" Name');
    const b = await person(app, "Chess PGN Black");
    await roomWith(a, [b]);
    const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
    await b.req("POST", `matches/${m.id}/accept`);
    await playLine(m.id, { white: asPerson(a), black: asPerson(b) }, SCHOLAR);
    const res = await b.req("GET", `matches/${m.id}/pgn`);
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toMatch(/^application\/x-chess-pgn/);
    expect(res.headers["content-disposition"]).toBe(`attachment; filename="${m.id}.pgn"`);
    expect(res.body).toContain('[White "Chess ' + String.fromCharCode(92) + '"Quoted' + String.fromCharCode(92) + '" Name"]');
    expect(res.body).toContain('[Result "1-0"]');
    expect(res.body).toContain("1. e4 e5 2. Bc4 Nc6 3. Qh5 Nf6 4. Qxf7# 1-0");
    const stranger = await person(app, "Chess PGN Stranger");
    expect((await stranger.req("GET", `matches/${m.id}/pgn`)).json()).toEqual({ error: S.matchNotFound });
  });
});
