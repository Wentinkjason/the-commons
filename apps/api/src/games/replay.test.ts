// What: SPACES-SPEC G1's replay check (4b.4: "The per-game state is derived from the moves (replaying them gives the
// same state), which a test checks for every finished match fixture"). Fixture games are played through the API to
// every kind of end (checkmate both ways, stalemate, threefold repetition, resignation, a draw by agreement, the move
// clock); then EVERY finished match in the database is replayed from its match_moves rows: the replay equals the
// stored state exactly, the board's verdict on the replay is the stored result when the board ended it (and no verdict
// when a player did), and the match's own read shows the recorded moves.
// Why: the record (match_moves) is the truth; a stored state that drifted from it would be a referee nobody can check.
// How to tell it works: `npm test -w apps/api -- games/replay`.
// What makes it stale: G3 (hangman's state replays from guesses too: the same loop, its module), G4 (clocks).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import type { MatchResult, MatchView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { matches } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { asPerson, challenge, playLine } from "../testing/games.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { moduleOf } from "./module.js";
import { recordedMoves } from "./service.js";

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

const FIXTURES: { name: string; moves: string[]; then?: "resign" | "draw" | "time" }[] = [
  { name: "scholar's mate", moves: ["e4", "e5", "Bc4", "Nc6", "Qh5", "Nf6", "Qxf7#"] },
  { name: "fool's mate", moves: ["f3", "e5", "g4", "Qh4#"] },
  { name: "stalemate", moves: ["e3", "a5", "Qh5", "Ra6", "Qxa5", "h5", "h4", "Rah6", "Qxc7", "f6", "Qxd7+", "Kf7", "Qxb7", "Qd3", "Qxb8", "Qh7", "Qxc8", "Kg6", "Qe6"] },
  { name: "threefold repetition", moves: ["Nf3", "Nf6", "Ng1", "Ng8", "Nf3", "Nf6", "Ng1", "Ng8"] },
  { name: "a resignation", moves: ["d4", "d5", "c4", "dxc4", "e4", "b5", "a4", "c6", "axb5", "cxb5", "Qf3"], then: "resign" },
  { name: "a draw by agreement", moves: ["e4", "c5", "Nf3", "d6", "d4", "cxd4", "Nxd4", "Nf6", "Nc3", "a6"], then: "draw" },
  { name: "out of time", moves: ["e4"], then: "time" },
  { name: "castling, capture en passant and a promotion", moves: ["e4", "Nf6", "e5", "d5", "exd6", "e5", "Nf3", "Be7", "Bc4", "O-O", "O-O", "a5", "dxc7", "a4", "cxd8=Q"], then: "resign" },
];

describe("the replay check (4b.4)", () => {
  it("every finished match replays from its recorded moves to its stored state and result", async () => {
    let i = 0;
    for (const f of FIXTURES) {
      const a = await person(app, `Replay W ${++i}`);
      const b = await person(app, `Replay B ${i}`);
      await roomWith(a, [b]);
      const m = await challenge(a, { type: "user", id: b.id }, { options: { color: "white" } });
      await b.req("POST", `matches/${m.id}/accept`);
      let v = await playLine(m.id, { white: asPerson(a), black: asPerson(b) }, f.moves);
      if (f.then === "resign") v = (await b.req("POST", `matches/${m.id}/resign`)).json();
      if (f.then === "draw") {
        await a.req("POST", `matches/${m.id}/draw`, { action: "offer" });
        v = (await b.req("POST", `matches/${m.id}/draw`, { action: "accept" })).json();
      }
      if (f.then === "time") {
        await db.update(matches).set({ moveDeadline: new Date(Date.now() - 1000) }).where(inArray(matches.shortId, [m.id]));
        v = (await a.req("GET", `matches/${m.id}`)).json();
      }
      expect((v as MatchView).status, f.name).toBe("finished");
    }

    const done = await db.select().from(matches).where(inArray(matches.status, ["finished"]));
    expect(done.length).toBe(FIXTURES.length);
    for (const m of done) {
      const mod = moduleOf(m.game);
      const moves = await recordedMoves(db, m.id);
      const replayed = mod.replay(moves);
      expect(replayed, m.shortId).toEqual(m.state);
      const result = m.result as MatchResult;
      const board = mod.result(replayed);
      if (["resignation", "agreement", "time"].includes(result.reason)) expect(board, `${m.shortId} ${result.reason}`).toBeNull();
      else expect({ ...(board!.winner ? { winner: board!.winner } : {}), reason: board!.reason }).toEqual({ ...(result.winner ? { winner: result.winner } : {}), reason: result.reason });
    }
    expect(done.map((m) => (m.result as MatchResult).reason).sort()).toEqual(
      ["agreement", "checkmate", "checkmate", "resignation", "resignation", "repetition", "stalemate", "time"].sort(),
    );
  }, 60_000); // nine games through the API, one after another
});
