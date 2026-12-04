// What: TABLETOP-SPEC T1b's dice sheet model (dice-builder.ts): dice add up per kind in the order first chosen, the
// 30-dice and 4-kinds limits refuse in the shared sentences before sending, the constant stays within -50..+50, ADV and
// DIS are offered only for exactly one d20 (and drop when it stops being one), and the text sent parses to itself.
// Why: the sheet must never build a roll the API refuses, and must refuse in the same words.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the sheet's dice or the shared limits changing.
import { describe, expect, it } from "vitest";
import { ROLL_TOO_MANY, ROLL_TOO_MANY_TERMS, normalDice, parseDice } from "@commons/shared";
import { DIE_SIDES, EMPTY_BUILD, addDie, advOffered, buildDice, buildWords, stepModifier, toggleMode, type Build } from "./dice-builder";

function add(b: Build, ...sides: number[]): Build {
  for (const s of sides) {
    const r = addDie(b, s);
    if ("error" in r) throw new Error(r.error);
    b = r.build;
  }
  return b;
}

describe("dice sheet builder", () => {
  it("offers the seven dice", () => {
    expect([...DIE_SIDES]).toEqual([4, 6, 8, 10, 12, 20, 100]);
  });

  it("adds dice per kind in the order first chosen, with the constant", () => {
    let b = add(EMPTY_BUILD, 6, 4, 6);
    b = stepModifier(stepModifier(b, 1), 1);
    expect(buildDice(b)).toBe("2d6+1d4+2");
    expect(buildWords(b)).toBe("2d6 + 1d4 + 2");
    b = stepModifier(b, -5);
    expect(buildDice(b)).toBe("2d6+1d4-3");
    expect(buildWords(b)).toBe("2d6 + 1d4 - 3");
  });

  it("nothing chosen: no text to send", () => {
    expect(buildDice(EMPTY_BUILD)).toBe("");
    expect(buildWords(stepModifier(EMPTY_BUILD, 3))).toBe("");
  });

  it("the 31st die is refused with the API's sentence, and the build is unchanged", () => {
    let b = EMPTY_BUILD;
    for (let i = 0; i < 30; i++) b = add(b, 6);
    expect(buildDice(b)).toBe("30d6");
    expect(addDie(b, 6)).toEqual({ error: ROLL_TOO_MANY });
    expect(addDie(b, 8)).toEqual({ error: ROLL_TOO_MANY });
  });

  it("a fifth kind is refused with the API's sentence", () => {
    const b = add(EMPTY_BUILD, 4, 6, 8, 10);
    expect(addDie(b, 12)).toEqual({ error: ROLL_TOO_MANY_TERMS });
    expect("build" in addDie(b, 4)).toBe(true); // more of a kind already there is fine
  });

  it("the constant is held to -50..+50", () => {
    let b = EMPTY_BUILD;
    for (let i = 0; i < 60; i++) b = stepModifier(b, 1);
    expect(b.modifier).toBe(50);
    for (let i = 0; i < 120; i++) b = stepModifier(b, -1);
    expect(b.modifier).toBe(-50);
  });

  it("ADV and DIS only for exactly one d20; hidden for 2d6", () => {
    expect(advOffered(add(EMPTY_BUILD, 6, 6))).toBe(false);
    expect(advOffered(add(EMPTY_BUILD, 20, 20))).toBe(false);
    expect(advOffered(add(EMPTY_BUILD, 20, 4))).toBe(false);
    const d20 = stepModifier(add(EMPTY_BUILD, 20), 5);
    expect(advOffered(d20)).toBe(true);
    const adv = toggleMode(d20, "adv");
    expect(buildDice(adv)).toBe("1d20+5 adv");
    expect(buildWords(adv)).toBe("1d20 + 5 with advantage");
    expect(buildDice(toggleMode(adv, "adv"))).toBe("1d20+5"); // pressed again: off
    expect(buildDice(toggleMode(adv, "dis"))).toBe("1d20+5 dis");
    expect(toggleMode(add(EMPTY_BUILD, 6), "adv").mode).toBe("plain"); // ignored off a d20
  });

  it("advantage drops when a second die is added", () => {
    const adv = toggleMode(add(EMPTY_BUILD, 20), "adv");
    const more = add(adv, 20);
    expect(more.mode).toBe("plain");
    expect(buildDice(more)).toBe("2d20");
  });

  it("every built roll parses to exactly itself (the stored form)", () => {
    for (const b of [add(EMPTY_BUILD, 100), stepModifier(add(EMPTY_BUILD, 8, 10, 12), -50), toggleMode(add(EMPTY_BUILD, 20), "dis")]) {
      const p = parseDice(buildDice(b));
      expect(p.ok).toBe(true);
      if (p.ok) expect(normalDice(p.dice)).toBe(buildDice(b));
    }
  });
});
