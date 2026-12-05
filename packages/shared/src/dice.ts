// What: TABLETOP-SPEC T1a, dice notation shared by the API and the web: parseDice (the grammar and its limits),
// DiceExpr, normalDice (the one form ever stored, "1d20+3 adv", "2d6+1d4-1"), diceTotal (a stored roll's total by the
// expression's rule, or null when the faces don't fit it), diceBody (the fixed words a `dice.rolled` line's body holds)
// and every sentence a roll is refused with.
// Why: only the server rolls (apps/api/src/tabletop/dice.ts rollFaces), but the web's composer and mock (T1b) must refuse
// a bad roll in the same words before it is sent, and the API's systemLineOf re-parses a stored line to check its faces
// and total: one parser means everyone agrees what a roll is.
// How it works: case-insensitive, whitespace ignored, at most DICE_MAX_CHARS characters as typed. Terms joined by `+`
// or `-` (the first may carry a sign); a term is `NdS`, `dS` (N = 1) or a whole number; `d%` is `d100`; an optional
// ending `adv` or `dis`. Checks in this order, the first that fails answers: length, shape, sides, kinds of dice,
// number of dice, the constant's sum, advantage. Dice terms keep the order typed (never merged); the constants are
// summed exactly (BigInt, however many digits were typed) into `modifier`.
// How to tell it works: packages/shared/test/dice-parse.test.ts; apps/api/src/tabletop/dice.test.ts (the route and
// systemLineOf through it).
// What makes it stale: T3's `check` rolls (the body gains its word), a new limit in the spec's "Limits" table, or a
// change to the body's words (the web's T1b line draws from the fields, the body is for agents and excerpts).

export const DICE_MAX_CHARS = 60;
export const DICE_MAX_DICE = 30;
export const DICE_MAX_TERMS = 4;
export const DICE_SIDES_MIN = 2;
export const DICE_SIDES_MAX = 100;
export const DICE_MODIFIER_MAX = 50;

export const ROLL_REQUIRED = "dice is required";
export const ROLL_NOT_TEXT = "dice must be text";
export const ROLL_NOT_DICE = "That isn't a roll. Write it like 1d20+3, 2d6 or 1d20 adv.";
export const ROLL_TOO_MANY = "Up to 30 dice in one roll.";
export const ROLL_TOO_MANY_TERMS = "Up to 4 kinds of dice in one roll.";
export const ROLL_SIDES = "Dice have 2 to 100 sides.";
export const ROLL_MODIFIER = "Add or take away up to 50 in all.";
export const ROLL_ADV = "Advantage and disadvantage work on one d20, like 1d20+5 adv.";

export type DiceMode = "plain" | "adv" | "dis";
export interface DiceTerm { count: number; sides: number; sign: 1 | -1 }
export interface DiceExpr { terms: DiceTerm[]; modifier: number; mode: DiceMode }
export type DiceParse = { ok: true; dice: DiceExpr } | { ok: false; error: string };

/** POST /rooms/:id/rolls and the MCP tool roll_dice take this. */
export interface RollDiceRequest { dice: string }

const TERM = /^([+-]?)(?:(\d*)d(\d+|%)|(\d+))/;
const no = (error: string): DiceParse => ({ ok: false, error });

/** Read a roll as typed. Never throws; a refusal carries one of the sentences above. */
export function parseDice(input: string): DiceParse {
  if (typeof input !== "string") return no(ROLL_NOT_TEXT);
  if (input.length > DICE_MAX_CHARS) return no(ROLL_NOT_DICE);
  let s = input.replace(/\s+/g, "").toLowerCase();
  if (!s) return no(ROLL_REQUIRED);
  let mode: DiceMode = "plain";
  if (s.endsWith("adv")) { mode = "adv"; s = s.slice(0, -3); }
  else if (s.endsWith("dis")) { mode = "dis"; s = s.slice(0, -3); }
  const terms: DiceTerm[] = [];
  // As BigInt: a constant of up to ~55 digits fits in 60 characters, and summed as doubles two of them can round to a
  // sum inside (or outside) the limit that isn't what was typed.
  const constants: bigint[] = [];
  let first = true;
  while (s.length) {
    const m = TERM.exec(s);
    if (!m || (!first && !m[1])) return no(ROLL_NOT_DICE); // after the first term, every term needs its + or -
    const sign: 1 | -1 = m[1] === "-" ? -1 : 1;
    if (m[4] !== undefined) constants.push(sign < 0 ? -BigInt(m[4]) : BigInt(m[4]));
    else {
      const count = m[2] === "" ? 1 : Number(m[2]);
      const sides = m[3] === "%" ? 100 : Number(m[3]);
      if (count < 1) return no(ROLL_NOT_DICE);
      terms.push({ count, sides, sign });
    }
    s = s.slice(m[0].length);
    first = false;
  }
  if (!terms.length) return no(ROLL_NOT_DICE);
  if (terms.some((t) => t.sides < DICE_SIDES_MIN || t.sides > DICE_SIDES_MAX)) return no(ROLL_SIDES);
  if (terms.length > DICE_MAX_TERMS) return no(ROLL_TOO_MANY_TERMS);
  if (terms.reduce((n, t) => n + t.count, 0) > DICE_MAX_DICE) return no(ROLL_TOO_MANY);
  const sum = constants.reduce((a, b) => a + b, 0n);
  const most = BigInt(DICE_MODIFIER_MAX);
  if (sum > most || sum < -most) return no(ROLL_MODIFIER);
  const modifier = Number(sum); // exact: within ±DICE_MODIFIER_MAX
  if (mode !== "plain" && !(terms.length === 1 && terms[0].count === 1 && terms[0].sides === 20 && terms[0].sign === 1)) {
    return no(ROLL_ADV);
  }
  return { ok: true, dice: { terms, modifier: modifier === 0 ? 0 : modifier, mode } };
}

/** The one stored form: dice terms as typed, then the constant, then " adv" / " dis". */
export function normalDice(expr: DiceExpr): string {
  const dice = expr.terms.map((t, i) => `${t.sign < 0 ? "-" : i ? "+" : ""}${t.count}d${t.sides}`).join("");
  const mod = expr.modifier > 0 ? `+${expr.modifier}` : expr.modifier < 0 ? `${expr.modifier}` : "";
  return `${dice}${mod}${expr.mode === "plain" ? "" : ` ${expr.mode}`}`;
}

/** How many faces each term's array holds: its count, or the two d20s of advantage or disadvantage. */
export const facesPerTerm = (expr: DiceExpr, term: DiceTerm): number => (expr.mode === "plain" ? term.count : 2);

/**
 * The total of `rolls` by the expression's rule (each term's faces summed and signed, advantage keeping the higher d20
 * and disadvantage the lower, then the constant), or null when the rolls don't fit the expression: a wrong number of
 * arrays or faces, or a face that isn't a whole number from 1 to the die's sides.
 */
export function diceTotal(expr: DiceExpr, rolls: unknown): number | null {
  if (!Array.isArray(rolls) || rolls.length !== expr.terms.length) return null;
  let total = expr.modifier;
  for (let i = 0; i < expr.terms.length; i++) {
    const t = expr.terms[i];
    const faces = rolls[i];
    if (!Array.isArray(faces) || faces.length !== facesPerTerm(expr, t)) return null;
    if (!faces.every((f) => Number.isSafeInteger(f) && f >= 1 && f <= t.sides)) return null;
    const n = faces as number[];
    const kept = expr.mode === "adv" ? Math.max(...n) : expr.mode === "dis" ? Math.min(...n) : n.reduce((a, b) => a + b, 0);
    total += t.sign * kept;
  }
  return total;
}

/**
 * A `dice.rolled` line's fixed words after "rolled": `1d20+3: 14 + 3 = 17`; `2d6+1d4-1: [4, 5] + [2] - 1 = 10`;
 * `1d20+5 adv: 14, 6 (keeps 14) + 5 = 19`. Numbers and the normal expression only. A term is bracketed when there are
 * two or more, or when the one term is taken away.
 */
export function diceBody(dice: string, rolls: number[][], total: number): string {
  const parsed = parseDice(dice);
  if (!parsed.ok) return `${dice} = ${total}`; // never stored (systemLineOf refuses it); a fallback for a bad line only
  const expr = parsed.dice;
  const bracket = expr.terms.length > 1 || expr.terms[0].sign < 0;
  const parts = expr.terms.map((t, i) => {
    const faces = rolls[i] ?? [];
    let words = faces.join(", ");
    if (expr.mode !== "plain") words += ` (keeps ${expr.mode === "adv" ? Math.max(...faces) : Math.min(...faces)})`;
    if (bracket) words = `[${words}]`;
    if (i === 0) return t.sign < 0 ? `-${words}` : words;
    return `${t.sign < 0 ? "-" : "+"} ${words}`;
  });
  const mod = expr.modifier > 0 ? ` + ${expr.modifier}` : expr.modifier < 0 ? ` - ${-expr.modifier}` : "";
  return `${dice}: ${parts.join(" ")}${mod} = ${total}`;
}
