// What: TABLETOP-SPEC T1b, the dice sheet's model as plain functions. A Build holds the dice in the order they were
// first added (a second d6 makes it 2d6), a constant from -50 to +50 and advantage or disadvantage; addDie and
// stepModifier refuse what the server would refuse, in the shared sentences (`Up to 30 dice in one roll.`, `Up to 4
// kinds of dice in one roll.`), before anything is sent; buildDice is the text sent (`2d6+1d4+2`, `1d20+5 adv`);
// buildWords the line read aloud on the sheet (`2d6 + 1d4 + 2`); advOffered says when ADV and DIS show (exactly one d20).
// Why: the sheet must never offer a roll the API refuses, and its rules belong in a tested module, not the component.
// How to tell it works: components/dice-builder.test.ts; e2e/dice.mjs step 2 (builds 1d20+5 adv and rolls it).
// What makes it stale: a new die on the sheet (DIE_SIDES), a change to the shared limits (packages/shared/src/dice.ts),
// or T3's check rolls (they come from a sheet, not from here).
import { DICE_MODIFIER_MAX, parseDice } from "@commons/shared";

/** The seven dice on the sheet, in the order they are drawn. */
export const DIE_SIDES = [4, 6, 8, 10, 12, 20, 100] as const;

export type BuildMode = "plain" | "adv" | "dis";
export interface Build { dice: { sides: number; count: number }[]; modifier: number; mode: BuildMode }

export const EMPTY_BUILD: Build = { dice: [], modifier: 0, mode: "plain" };

/** The roll as text, the way the API reads it: `2d6+1d4-1`, `1d20+5 adv`; "" while no die is chosen. */
export function buildDice(b: Build): string {
  if (!b.dice.length) return "";
  const dice = b.dice.map((d) => `${d.count}d${d.sides}`).join("+");
  const mod = b.modifier > 0 ? `+${b.modifier}` : b.modifier < 0 ? `${b.modifier}` : "";
  return `${dice}${mod}${b.mode === "plain" ? "" : ` ${b.mode}`}`;
}

/** The roll in words on the sheet: `2d6 + 1d4 + 2`, `1d20 - 1 with advantage`; empty while no die is chosen. */
export function buildWords(b: Build): string {
  if (!b.dice.length) return "";
  const dice = b.dice.map((d) => `${d.count}d${d.sides}`).join(" + ");
  const mod = b.modifier > 0 ? ` + ${b.modifier}` : b.modifier < 0 ? ` - ${-b.modifier}` : "";
  const mode = b.mode === "adv" ? " with advantage" : b.mode === "dis" ? " with disadvantage" : "";
  return `${dice}${mod}${mode}`;
}

/** ADV and DIS are offered only when the line is exactly one d20 (any constant). */
export function advOffered(b: Build): boolean {
  return b.dice.length === 1 && b.dice[0].sides === 20 && b.dice[0].count === 1;
}

/** One more die of these sides, or the shared sentence that refuses it. Advantage goes when the line stops being one d20. */
export function addDie(b: Build, sides: number): { build: Build } | { error: string } {
  const i = b.dice.findIndex((d) => d.sides === sides);
  const dice = i < 0 ? [...b.dice, { sides, count: 1 }] : b.dice.map((d, j) => (j === i ? { ...d, count: d.count + 1 } : d));
  const next: Build = { ...b, dice };
  if (!advOffered(next)) next.mode = "plain";
  const parsed = parseDice(buildDice(next));
  return parsed.ok ? { build: next } : { error: parsed.error };
}

/** The constant moved by `by`, held to -50..+50. */
export function stepModifier(b: Build, by: number): Build {
  const modifier = Math.max(-DICE_MODIFIER_MAX, Math.min(DICE_MODIFIER_MAX, b.modifier + by));
  return { ...b, modifier };
}

/** ADV or DIS pressed: on, or off again when it was already on. Ignored unless the line is one d20. */
export function toggleMode(b: Build, mode: "adv" | "dis"): Build {
  if (!advOffered(b)) return b;
  return { ...b, mode: b.mode === mode ? "plain" : mode };
}
