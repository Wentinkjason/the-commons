// What: TABLETOP-SPEC T1a's fairness test for the server's roller (tabletop/dice.ts rollFaces, crypto.randomInt once per
// die), called directly, not through the route: 600,000 1d6 rolls pass a chi-square test at p = 0.001; every face of a
// 1d100 and a 1d2 appears in 20,000 rolls; advantage keeps the higher d20 and disadvantage the lower.
// Why: "nobody fakes a roll" also means the server's own dice are fair. Node's documentation says randomInt is uniform;
// this checks it rather than trusting the docs (the spec's UNVERIFIED list).
// How it works: the chi-square statistic of the six face counts against 100,000 each, with 5 degrees of freedom; at
// p = 0.001 the critical value is 20.515. A fair die exceeds it about once in a thousand runs by chance, so a run over it
// rolls the 600,000 again once and fails only if the second run is over it too (the test's name says so).
// How to tell it works: `npm test -w apps/api`; with rollFaces biased (say, a 6 rerolled once in a hundred) it fails.
// What makes it stale: rollFaces changing how it draws (a seeded roller would need this test to inject nothing).
import { describe, expect, it } from "vitest";
import { diceTotal, parseDice, type DiceExpr } from "@commons/shared";
import { rollFaces } from "./dice.js";

const expr = (s: string): DiceExpr => {
  const p = parseDice(s);
  if (!p.ok) throw new Error(p.error);
  return p.dice;
};

/** Chi-square critical value for 5 degrees of freedom at p = 0.001. */
const CHI2_5_P001 = 20.515;

function chiSquare1d6(rolls: number): number {
  const d6 = expr("1d6");
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < rolls; i++) counts[rollFaces(d6)[0][0] - 1]++;
  const want = rolls / 6;
  return counts.reduce((sum, c) => sum + ((c - want) ** 2) / want, 0);
}

describe("the server's dice are fair (TABLETOP-SPEC T1a)", () => {
  it("600,000 1d6 rolls pass chi-square at p = 0.001 (one rerun before failing: a fair die fails about 1 in 1,000)", () => {
    let chi = chiSquare1d6(600_000);
    if (chi > CHI2_5_P001) chi = chiSquare1d6(600_000);
    expect(chi).toBeLessThan(CHI2_5_P001);
  }, 60_000);

  it("every face of 1d100 and of 1d2 appears in 20,000 rolls, and none outside them", () => {
    for (const [dice, sides] of [["1d100", 100], ["1d2", 2]] as const) {
      const e = expr(dice);
      const seen = new Set<number>();
      for (let i = 0; i < 20_000; i++) seen.add(rollFaces(e)[0][0]);
      expect([...seen].sort((a, b) => a - b), dice).toEqual(Array.from({ length: sides }, (_, i) => i + 1));
    }
  });

  it("advantage keeps the higher d20, disadvantage the lower; a many-dice roll has one face per die", () => {
    const adv = expr("1d20+5 adv");
    const dis = expr("1d20 dis");
    let differed = 0;
    for (let i = 0; i < 2_000; i++) {
      const a = rollFaces(adv);
      expect(a).toHaveLength(1);
      expect(a[0]).toHaveLength(2);
      expect(diceTotal(adv, a)).toBe(Math.max(...a[0]) + 5);
      const d = rollFaces(dis);
      expect(diceTotal(dis, d)).toBe(Math.min(...d[0]));
      if (a[0][0] !== a[0][1]) differed++;
    }
    expect(differed).toBeGreaterThan(1_500); // two dice, not one die twice
    const many = rollFaces(expr("20d6+9d4+1d100"));
    expect(many.map((t) => t.length)).toEqual([20, 9, 1]);
  });
});
