// What: SPACES-SPEC G2, the move clock in words (owner, TG 37034/37035: both players see a countdown): from a match's
// `turn.deadline` (G1's view), "Blake has 31 h to move", "You have 45 min to move", "Ren has 4 days 6 h to move", and
// "Time ran out for Blake." once it has passed (the server settles it on the next read). Hours are whole hours left
// (31 h 50 min reads 31 h): the clock never says more time than there is.
// Why: the countdown is the rule people play by now (it replaced G1's 30-day abandon); one function so the lobby rows,
// the match page and the PLAY tab say it the same way.
// How to tell it works: games/clock-text.test.ts.
// What makes it stale: G4's live speed (minutes and seconds), a new MOVE_HOURS choice.
import type { MatchView } from "@commons/shared";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/** Time left in words: "45 min" under an hour, "31 h" under two days, "4 days 6 h" past that. */
export function timeLeftWords(ms: number): string {
  if (ms < HOUR) return `${Math.max(1, Math.floor(ms / MIN))} min`;
  if (ms < 2 * DAY) return `${Math.floor(ms / HOUR)} h`;
  const days = Math.floor(ms / DAY);
  const hours = Math.floor((ms - days * DAY) / HOUR);
  return hours ? `${days} days ${hours} h` : `${days} days`;
}

/** The choice words for MOVE_HOURS (NEW GAME and the challenge's summary): 24 h, 48 h, 72 h, 7 days. */
export function moveHoursWords(h: number): string {
  return h === 168 ? "7 days" : `${h} h`;
}

export interface ClockLine {
  text: string;
  /** Under two hours left: the page marks it (with the words, never colour alone). */
  urgent: boolean;
  /** The deadline has passed (the next read settles the match on time). */
  out: boolean;
}

/** The clock line for a match being played, or undefined (not playing, no deadline). `now` in ms. */
export function clockLine(match: Pick<MatchView, "status" | "turn" | "players" | "yourSeat">, now: number): ClockLine | undefined {
  if (match.status !== "playing" || !match.turn?.deadline) return undefined;
  const left = Date.parse(match.turn.deadline) - now;
  if (Number.isNaN(left)) return undefined;
  const mine = match.yourSeat !== undefined && match.turn.seat === match.yourSeat;
  const name = match.players.find((p) => p.seat === match.turn!.seat)?.member.name ?? "The player to move";
  if (left <= 0) return { text: mine ? "Your time ran out." : `Time ran out for ${name}.`, urgent: true, out: true };
  return { text: `${mine ? "You have" : `${name} has`} ${timeLeftWords(left)} to move`, urgent: left < 2 * HOUR, out: false };
}
