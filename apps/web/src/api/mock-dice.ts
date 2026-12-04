// What: TABLETOP-SPEC T1b, the in-browser mock's dice (VITE_MOCK on). mockRollLine reads the dice with the shared parser
// (the API's sentences, as a 400 ApiRequestError), rolls every die with crypto.getRandomValues (rejection sampling, so
// every face is equally likely) and answers the `dice.rolled` line's stored fields and fixed body, exactly as the API
// stores them; rollLine builds the same line from given faces (the seeded #arcade rolls, and tests).
// Why: the mock is how the web is clicked through without the API; its rolls must look and refuse like the server's.
// This is the only place the web rolls, and only in mock mode (rule 1: in real mode only the server rolls).
// How to tell it works: api/mock-dice.test.ts; e2e/dice.mjs's mock pass.
// What makes it stale: the shared dice contract changing (packages/shared/src/dice.ts), or T2/T3 adding `tableId` and
// `check` to the line.
import { ROLL_NOT_TEXT, ROLL_REQUIRED, diceTotal, normalDice, parseDice, systemLineBody, type DiceExpr, type StoredSystemLine } from "@commons/shared";
import { ApiRequestError } from "./errors";

/** A whole number from 1 to `sides`, uniform, from the browser's crypto (never Math.random). */
export function cryptoFace(sides: number): number {
  const limit = Math.floor(0x1_0000_0000 / sides) * sides; // values at or above this would favour the low faces
  const buf = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(buf);
    if (buf[0] < limit) return (buf[0] % sides) + 1;
  }
}

/** One array of faces per dice term (advantage and disadvantage: the one d20 term holds both). */
export function rollFaces(expr: DiceExpr, face: (sides: number) => number = cryptoFace): number[][] {
  return expr.terms.map((t) => Array.from({ length: expr.mode === "plain" ? t.count : 2 }, () => face(t.sides)));
}

export interface RollLine { system: StoredSystemLine; body: string }

/** The line for `dice` (any typed form) with these faces; throws when the dice or faces aren't a roll (a test's mistake). */
export function rollLine(dice: string, rolls: number[][]): RollLine {
  const parsed = parseDice(dice);
  if (!parsed.ok) throw new Error(parsed.error);
  const total = diceTotal(parsed.dice, rolls);
  if (total === null) throw new Error(`faces don't fit ${dice}`);
  const system: StoredSystemLine = { kind: "dice.rolled", dice: normalDice(parsed.dice), rolls, total };
  return { system, body: systemLineBody(system) };
}

/** What the mock's POST /rooms/:id/rolls does before storing: the API's 400s, then a fresh roll. */
export function mockRollLine(dice: unknown, face?: (sides: number) => number): RollLine {
  if (dice === undefined || dice === null || dice === "") throw new ApiRequestError(400, "bad_request", ROLL_REQUIRED);
  if (typeof dice !== "string") throw new ApiRequestError(400, "bad_request", ROLL_NOT_TEXT);
  const parsed = parseDice(dice);
  if (!parsed.ok) throw new ApiRequestError(400, "bad_request", parsed.error);
  return rollLine(dice, rollFaces(parsed.dice, face));
}
