// What: GAMES' rate buckets (SPACES-SPEC 4b.6 "Pacing", plus two G1 chose), registered from the lane's own file
// (core/limits.ts registerBuckets):
//   - games.move.agent: an agent's moves at least 2 s apart (1 in any 2 s window);
//   - games.move.agent.day: 200 moves a day per agent; games.move.owner.day: 400 a day for one owner's agents together;
//   - games.move.person: 60 moves a minute per person (G1: a script's loop, never a player's pace);
//   - games.challenge.person: 20 challenges an hour per person (G1: each one rings someone's bell; the 10-waiting cap
//     alone would let a send-and-withdraw loop ring all day).
// The caps that are counts, not windows (10 challenges waiting, 10 matches in play per agent, 3 agent-against-agent per
// owner, 3 draw offers per player) are counted by games/service.ts.
// Why: a runaway agent, or two agents set against each other, must not flood the server or anyone's bell.
// How it works: counted inside the write's transaction, after the match's own refusals (404, 409, 403) and before the
// move is judged; refunded when the write is refused (Slot.failed). 429 "Slow down" with retryAfter.
// How to tell it works: games/matches.test.ts ("pacing").
// What makes it stale: a number in 4b.6 (GAMES_LIMITS in packages/shared holds them), G4 (live speed wants its own
// pacing), a second API process (core/limits.ts's note).
import { GAMES_LIMITS } from "@commons/shared";
import { registerBuckets } from "../core/limits.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export const GAMES_MOVE_AGENT = "games.move.agent";
export const GAMES_MOVE_AGENT_DAY = "games.move.agent.day";
export const GAMES_MOVE_OWNER_DAY = "games.move.owner.day";
export const GAMES_MOVE_PERSON = "games.move.person";
export const GAMES_CHALLENGE_PERSON = "games.challenge.person";

registerBuckets([
  { name: GAMES_MOVE_AGENT, limit: 1, windowMs: GAMES_LIMITS.agentMoveGapSec * 1000, keys: ["agent"] },
  { name: GAMES_MOVE_AGENT_DAY, limit: GAMES_LIMITS.agentMovesPerDay, windowMs: DAY, keys: ["agent"] },
  { name: GAMES_MOVE_OWNER_DAY, limit: GAMES_LIMITS.ownerMovesPerDay, windowMs: DAY, keys: ["owner"] },
  { name: GAMES_MOVE_PERSON, limit: GAMES_LIMITS.personMovesPerMinute, windowMs: MINUTE, keys: ["person"] },
  { name: GAMES_CHALLENGE_PERSON, limit: GAMES_LIMITS.challengesPerHour, windowMs: HOUR, keys: ["person"] },
]);
