// What: the shared turn core's contract (SPACES-SPEC 4b.3, "one small core, apps/api/src/play/, plus
// packages/shared/src/play.ts"): a seat's member, the turn pointer every turn-taking write sends back (`expectTurn`), and
// the sentences the core answers with. Nothing here knows a game or a table: GAMES (G1, chess first) and TABLETOP
// (T2a's seats and turns) both build on it.
// Why: two taps, or two players, must never skip a turn. A write that moves the turn carries the turn number its caller
// saw; a stale one is refused with one sentence (TABLETOP-SPEC T2a's), the same in every space.
// How to tell it works: `npm test -w packages/shared` (test/play.test.ts); apps/api/src/play/*.test.ts.
// What makes it stale: T2a (its turn entries, rounds and NPCs are its own; only the pointer and the sentences are here),
// a second kind of seat holder besides people and agents.
import type { MemberType } from "./index.js";

/** Who sits in a seat: a person or an agent, by type and id (never by name). */
export interface SeatMember { type: MemberType; id: string }

/** The core's sentences, the same words over REST and MCP in every space that takes turns. */
export const PLAY_SENTENCES = Object.freeze({
  /** TABLETOP-SPEC T2a's sentence: the turn moved on since the caller looked (two taps never skip a player). */
  staleTurn: "The turn has already moved on.",
  expectTurnRequired: "expectTurn is required",
  expectTurnWhole: "expectTurn must be a whole number",
});

/** The largest turn number the core accepts (a turn a second for 60 years would not reach it). */
export const TURN_MAX = 2_000_000_000;

/** Is `v` a turn number a caller may send: a whole number from 0 to TURN_MAX. */
export const isTurnNumber = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= 0 && v <= TURN_MAX;

/** Two seat members are the same member. */
export const sameMember = (a: SeatMember, b: SeatMember): boolean => a.type === b.type && a.id === b.id;
