// What: TABLETOP-SPEC T1b, what a `dice.rolled` line in the feed shows, from its stored fields alone (never its body or
// any chat text): diceLineModel gives one group per dice term with its sign and every face, which face is struck (the
// dropped d20 of advantage or disadvantage), the constant, the total, `NAT 20` / `NAT 1` and `with advantage` /
// `with disadvantage`. diceSentence is the line read aloud ("Blake rolled 1d20+3: 14 + 3 = 17").
// Why: a roll nobody can fake is drawn only from a stored system line's fields, so chat typed as "rolled 1d20: 20"
// stays a chat bubble (rule 2); and the words beside the faces (NAT 20, the struck die) must never be colour alone.
// How to tell it works: components/dice-line.test.ts; e2e/dice.mjs steps 1 and 2.
// What makes it stale: T3's `check` field (the line gains its word: "rolled DEX save"), T2's `tableId`, or a change to
// the shared expression form (packages/shared/src/dice.ts).
// Decided here (T1b): NAT 20 and NAT 1 are said only for a lone d20 (`1d20`, or the kept die of `adv` / `dis`); a
// `2d20` or `3d20` sum has no natural roll, so it says neither.
import { diceBody, parseDice, type StoredSystemLine } from "@commons/shared";

export interface DiceFace { value: number; dropped: boolean }
export interface DiceGroup { sign: 1 | -1; sides: number; faces: DiceFace[] }
export interface DiceLineModel {
  dice: string;
  groups: DiceGroup[];
  modifier: number;
  total: number;
  mode: "plain" | "adv" | "dis";
  nat?: "NAT 20" | "NAT 1";
}

/** The line's parts, or null when its fields are not a roll (never stored; the feed then shows the fixed body). */
export function diceLineModel(s: StoredSystemLine | undefined): DiceLineModel | null {
  if (!s || s.kind !== "dice.rolled" || typeof s.dice !== "string" || !Array.isArray(s.rolls) || typeof s.total !== "number") return null;
  const parsed = parseDice(s.dice);
  if (!parsed.ok || parsed.dice.terms.length !== s.rolls.length) return null;
  const expr = parsed.dice;
  const groups: DiceGroup[] = expr.terms.map((t, i) => {
    const faces = s.rolls![i] ?? [];
    if (expr.mode === "plain") return { sign: t.sign, sides: t.sides, faces: faces.map((value) => ({ value, dropped: false })) };
    const kept = expr.mode === "adv" ? Math.max(...faces) : Math.min(...faces);
    const keptAt = faces.indexOf(kept);
    return { sign: t.sign, sides: t.sides, faces: faces.map((value, j) => ({ value, dropped: j !== keptAt })) };
  });
  let nat: DiceLineModel["nat"];
  if (groups.length === 1 && groups[0].sides === 20) {
    const kept = groups[0].faces.filter((f) => !f.dropped);
    if (kept.length === 1) nat = kept[0].value === 20 ? "NAT 20" : kept[0].value === 1 ? "NAT 1" : undefined;
  }
  return { dice: s.dice, groups, modifier: expr.modifier, total: s.total, mode: expr.mode, ...(nat ? { nat } : {}) };
}

/** `with advantage` / `with disadvantage`, or "". */
export const modeWords = (mode: DiceLineModel["mode"]): string =>
  mode === "adv" ? "with advantage" : mode === "dis" ? "with disadvantage" : "";

/** The whole line as one sentence for screen readers: the name, the shared body words, then the extra words. */
export function diceSentence(who: string, model: DiceLineModel): string {
  const rolls = model.groups.map((g) => g.faces.map((f) => f.value));
  const extra = [modeWords(model.mode), model.nat ?? ""].filter(Boolean).join(", ");
  return `${who} rolled ${diceBody(model.dice, rolls, model.total)}${extra ? `, ${extra}` : ""}.`;
}
