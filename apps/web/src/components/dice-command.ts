// What: TABLETOP-SPEC T1b, the composer's `/roll` as plain functions. rollCommand reads a message as typed: one that
// starts with `/roll` or `/r` (then a space or nothing) is a roll, and the rest is the dice; anything else (`/rolled`,
// `/shrug`, plain text) is posted as text, as before. rollProblem checks the dice with the shared parser so a bad roll
// is refused in the API's own sentence before it is sent. showsDiceHint says when the one hint line under the box shows.
// Why: the composer is shared with other crews (pictures); keeping the rule here keeps Composer.tsx's edit to a few lines
// and lets the split be unit-tested without a DOM.
// How to tell it works: components/dice-command.test.ts; e2e/dice.mjs step 1 (`/roll 2d6+3` lands as a roll line,
// `/roll 31d6` keeps the text and shows "Up to 30 dice in one roll.").
// What makes it stale: another slash command (a shared command table would replace this), or the shared parser's
// sentences moving (packages/shared/src/dice.ts).
import { parseDice } from "@commons/shared";

/** The hint line's words (spec T1b): the command, two spaces, what it does. */
export const DICE_HINT = "/roll 1d20+3  The server rolls; everyone sees the same result.";

const COMMAND = /^\/(roll|r)(?:\s+([\s\S]*))?$/i;

/** The dice of a `/roll` (or `/r`) message, trimmed (maybe empty), or null when the message is not a roll. */
export function rollCommand(text: string): string | null {
  const m = COMMAND.exec(text.trim());
  return m ? (m[2] ?? "").trim() : null;
}

/** `/roll` with nothing after it (refusals ticket, 2026-12-05). */
export const ROLL_SAY_WHAT = "Say what to roll, like /roll 1d20+3 or /roll 2d6.";

/** The sentence the API would answer for these dice, or undefined when they are a roll. */
export function rollProblem(dice: string): string | undefined {
  // Refusals ticket (2026-12-05): `/roll` alone was refused in the API's field words ("dice is required"); a person reads
  // what to type instead. The API keeps its sentence for agents (ROLL_REQUIRED names the field they send).
  if (!dice.trim()) return ROLL_SAY_WHAT;
  const parsed = parseDice(dice);
  return parsed.ok ? undefined : parsed.error;
}

/**
 * The hint shows while the box starts with `/` and could still become a roll (`/`, `/r`, `/ro`, `/roll 2d6`), and not
 * for other slash words (`/shrug`) or `/rolled`, which are posted as text.
 */
export function showsDiceHint(text: string): boolean {
  const t = text.trimStart();
  if (!t.startsWith("/")) return false;
  if (rollCommand(t) !== null) return true;
  const word = t.toLowerCase();
  return !/\s/.test(word) && "/roll".startsWith(word);
}
