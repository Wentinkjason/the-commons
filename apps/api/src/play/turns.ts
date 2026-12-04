// What: the shared turn core's pointer rules (SPACES-SPEC 4b.3, "the turn pointer and its stale check"): read the turn
// number a caller sent (`expectTurn`: 400 when missing or not a whole number), refuse a stale one with 409 "The turn has
// already moved on." (TABLETOP-SPEC T2a's sentence), and find a member's seat in a seat list.
// Why: two taps, or two players at once, must never skip a turn: every turn-moving write carries the number its caller
// saw and is checked under the lock that serialises the writes (the caller's row lock: a match's in GAMES, a table's in
// T2a). Written once, without a game's or a table's words, so GAMES and TABLETOP answer alike.
// How to tell it works: play/play.test.ts; games/matches.test.ts (two moves at once: one lands, one 409).
// What makes it stale: T2a's turn entries (they keep their own order and rounds; the pointer check stays this one).
import { PLAY_SENTENCES, isTurnNumber, sameMember, type SeatMember } from "@commons/shared";
import { HttpError } from "../errors.js";

/** The caller's `expectTurn`, or 400 with the core's sentence. */
export function readExpectTurn(raw: unknown): number {
  if (raw === undefined || raw === null) throw new HttpError(400, PLAY_SENTENCES.expectTurnRequired);
  if (!isTurnNumber(raw)) throw new HttpError(400, PLAY_SENTENCES.expectTurnWhole);
  return raw;
}

/** 409 "The turn has already moved on." unless the caller saw the turn that is current (check under the write's lock). */
export function assertTurn(current: number, expected: number): void {
  if (current !== expected) throw new HttpError(409, PLAY_SENTENCES.staleTurn);
}

/** The seat a member holds, or undefined. */
export function seatOf<S extends { member: SeatMember }>(seats: readonly S[], who: SeatMember): S | undefined {
  return seats.find((s) => sameMember(s.member, who));
}
