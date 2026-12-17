// What: TABLETOP-SPEC T1a's shared dice rules (src/dice.ts): every grammar case the spec names, each refusal sentence,
// the normal form, the total by the expression's rule (and null for rolls that don't fit), the line's body words, and
// the widened field model (SYSTEM_LINE_FIELD_TYPES: B1's fields keep their types; dice.rolled's are dice, faces, int).
// Why: the API stores only the normal form and re-parses it to check a stored line, and the web refuses a bad roll in
// the same words before sending; one parser, pinned here, keeps them in step.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a new limit or sentence in TABLETOP-SPEC's "Limits" table, T3's check rolls, T2's tableId.
import { describe, expect, it } from "vitest";
import {
  ROLL_ADV, ROLL_MODIFIER, ROLL_NOT_DICE, ROLL_REQUIRED, ROLL_SIDES, ROLL_TOO_MANY, ROLL_TOO_MANY_TERMS,
  SYSTEM_LINE_FIELDS, SYSTEM_LINE_FIELD_TYPES, SYSTEM_LINE_OPTIONAL_FIELDS, diceTotal, normalDice, parseDice, systemLineBody,
  type DiceExpr,
} from "../src/index.js";

const expr = (s: string): DiceExpr => {
  const p = parseDice(s);
  if (!p.ok) throw new Error(`${s}: ${p.error}`);
  return p.dice;
};

describe("parseDice (TABLETOP-SPEC T1a)", () => {
  it("reads every grammar case the spec names, and stores the normal form", () => {
    const cases: [string, DiceExpr, string][] = [
      ["d20", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: 0, mode: "plain" }, "1d20"],
      ["1D20 + 3", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: 3, mode: "plain" }, "1d20+3"],
      ["d%", { terms: [{ count: 1, sides: 100, sign: 1 }], modifier: 0, mode: "plain" }, "1d100"],
      ["2d6+1d4-1", { terms: [{ count: 2, sides: 6, sign: 1 }, { count: 1, sides: 4, sign: 1 }], modifier: -1, mode: "plain" }, "2d6+1d4-1"],
      ["1d20 adv", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: 0, mode: "adv" }, "1d20 adv"],
      ["1d20+5 dis", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: 5, mode: "dis" }, "1d20+5 dis"],
      // Constants anywhere are summed; a dice term may be taken away; the first term may carry a sign.
      ["3 + 1d8 - 1d4 + 2", { terms: [{ count: 1, sides: 8, sign: 1 }, { count: 1, sides: 4, sign: -1 }], modifier: 5, mode: "plain" }, "1d8-1d4+5"],
      ["-1d4+5", { terms: [{ count: 1, sides: 4, sign: -1 }], modifier: 5, mode: "plain" }, "-1d4+5"],
      ["1d20+3-3", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: 0, mode: "plain" }, "1d20"],
      ["30d2", { terms: [{ count: 30, sides: 2, sign: 1 }], modifier: 0, mode: "plain" }, "30d2"],
      ["1d20-50 ADV", { terms: [{ count: 1, sides: 20, sign: 1 }], modifier: -50, mode: "adv" }, "1d20-50 adv"],
    ];
    for (const [input, want, normal] of cases) {
      const got = parseDice(input);
      expect(got, input).toEqual({ ok: true, dice: want });
      expect(normalDice(want), input).toBe(normal);
      expect(parseDice(normal), `${normal} re-reads as itself`).toEqual({ ok: true, dice: want });
    }
  });

  it("each refusal answers its sentence", () => {
    const cases: [string, string][] = [
      ["0d6", ROLL_NOT_DICE],
      ["31d6", ROLL_TOO_MANY],
      ["20d6+11d4", ROLL_TOO_MANY],
      ["1d1", ROLL_SIDES],
      ["1d101", ROLL_SIDES],
      ["1d20+51", ROLL_MODIFIER],
      ["1d20-30-21", ROLL_MODIFIER],
      ["2d20 adv", ROLL_ADV],
      ["1d20+1d4 adv", ROLL_ADV],
      ["1d12 dis", ROLL_ADV],
      ["hello", ROLL_NOT_DICE],
      ["5", ROLL_NOT_DICE],
      ["1d20*3", ROLL_NOT_DICE],
      ["1d20 advantage", ROLL_NOT_DICE],
      ["1d6+".padEnd(61, " "), ROLL_NOT_DICE], // 61 characters as typed
      ["1d4+1d4+1d4+1d4+1d4", ROLL_TOO_MANY_TERMS],
      ["", ROLL_REQUIRED],
      ["   ", ROLL_REQUIRED],
    ];
    for (const [input, error] of cases) expect(parseDice(input), JSON.stringify(input)).toEqual({ ok: false, error });
    expect(ROLL_NOT_DICE).toBe("That isn't a roll. Write it like 1d20+3, 2d6 or 1d20 adv.");
    expect([ROLL_REQUIRED, ROLL_TOO_MANY, ROLL_TOO_MANY_TERMS, ROLL_SIDES, ROLL_MODIFIER, ROLL_ADV]).toEqual([
      "dice is required", "Up to 30 dice in one roll.", "Up to 4 kinds of dice in one roll.", "Dice have 2 to 100 sides.",
      "Add or take away up to 50 in all.", "Advantage and disadvantage work on one d20, like 1d20+5 adv.",
    ]);
    // Exactly 60 characters is still read.
    const sixty = "1d6".padEnd(60, " ");
    expect(sixty).toHaveLength(60);
    expect(parseDice(sixty).ok).toBe(true);
  });

  it("sums the constants exactly: one too big for a JavaScript number never rounds the sum into range or out of it", () => {
    const d20 = (modifier: number) => ({ ok: true, dice: { terms: [{ count: 1, sides: 20, sign: 1 }], modifier, mode: "plain" } });
    // 10^20 - 99999999999999999950 is 50 (as a double the second constant rounds to 10^20, and the sum read 0).
    expect(parseDice("1d20+100000000000000000000-99999999999999999950")).toEqual(d20(50));
    expect(normalDice(expr("1d20+100000000000000000000-99999999999999999950"))).toBe("1d20+50");
    expect(parseDice("1d20+9007199254740993-9007199254740992")).toEqual(d20(1)); // both read 2^53 as doubles
    expect(parseDice("1d20+100000000000000000000-99999999999999999949")).toEqual({ ok: false, error: ROLL_MODIFIER }); // 51
    expect(parseDice("1d20-100000000000000000000+99999999999999999949")).toEqual({ ok: false, error: ROLL_MODIFIER }); // -51
    expect(parseDice("1d20+100000000000000000000-100000000000000000000")).toEqual(d20(0));
    expect(parseDice("1d20+99999999999999999999999999999999999999999")).toEqual({ ok: false, error: ROLL_MODIFIER });
  });
});

describe("diceTotal and the line's body", () => {
  it("totals by the expression's rule; advantage keeps the higher, disadvantage the lower", () => {
    expect(diceTotal(expr("1d20+3"), [[14]])).toBe(17);
    expect(diceTotal(expr("2d6+1d4-1"), [[4, 5], [2]])).toBe(10);
    expect(diceTotal(expr("1d20+5 adv"), [[14, 6]])).toBe(19);
    expect(diceTotal(expr("1d20 dis"), [[14, 6]])).toBe(6);
    expect(diceTotal(expr("1d4-5"), [[4]])).toBe(-1);
    expect(diceTotal(expr("1d4-5"), [[1]])).toBe(-4);
    expect(diceTotal(expr("1d8-1d4"), [[2], [4]])).toBe(-2);
  });

  it("is null for rolls that don't fit: a face above its sides or below 1, a wrong count, a missing term, not numbers", () => {
    const e = expr("2d6+1d4");
    for (const rolls of [[[7, 1], [2]], [[0, 1], [2]], [[1], [2]], [[1, 2, 3], [2]], [[1, 2]], [[1, 2], [2], [1]], [[1.5, 2], [2]], [["1", 2], [2]], "x", null]) {
      expect(diceTotal(e, rolls), JSON.stringify(rolls)).toBeNull();
    }
    expect(diceTotal(expr("1d20 adv"), [[14]])).toBeNull(); // advantage stores both d20s
  });

  it("the body: numbers and the normal expression only", () => {
    const body = (dice: string, rolls: number[][], total: number) => systemLineBody({ kind: "dice.rolled", dice, rolls, total });
    expect(body("1d20+3", [[14]], 17)).toBe("rolled 1d20+3: 14 + 3 = 17");
    expect(body("2d6+1d4-1", [[4, 5], [2]], 10)).toBe("rolled 2d6+1d4-1: [4, 5] + [2] - 1 = 10");
    expect(body("1d20+5 adv", [[14, 6]], 19)).toBe("rolled 1d20+5 adv: 14, 6 (keeps 14) + 5 = 19");
    expect(body("1d20 dis", [[14, 6]], 6)).toBe("rolled 1d20 dis: 14, 6 (keeps 6) = 6");
    expect(body("3d6", [[1, 2, 3]], 6)).toBe("rolled 3d6: 1, 2, 3 = 6");
    expect(body("1d4-5", [[2]], -3)).toBe("rolled 1d4-5: 2 - 5 = -3");
    expect(body("1d8-1d4", [[2], [4]], -2)).toBe("rolled 1d8-1d4: [2] - [4] = -2");
  });
});

describe("the widened field model (T1a)", () => {
  it("every field has one type; B1's keep theirs; dice.rolled's are dice, faces and int, all required", () => {
    // HEX-ARENA-SPEC (2026-12-05): a field only ever optional (arena.roll's `versus`) has its type too.
    const listed = new Set([...Object.values(SYSTEM_LINE_FIELDS).flat(), ...Object.values(SYSTEM_LINE_OPTIONAL_FIELDS).flat()]);
    expect(Object.keys(SYSTEM_LINE_FIELD_TYPES).sort()).toEqual([...listed].sort());
    expect(SYSTEM_LINE_FIELD_TYPES).toEqual({
      boardId: "id", cardId: "id", cardNumber: "count", fromColumnId: "id", toColumnId: "id", docId: "id", assignee: "actor",
      count: "count", dice: "dice", rolls: "faces", total: "int", number: "count",
      // TABLETOP-SPEC T2a (2026-12-04): the table lines' fields (tables.test.ts).
      tableId: "short", how: "word", entries: "ids", faces: "ints", mods: "ints",
      // HEX-ARENA-SPEC (2026-12-05): the arena lines' fields (arena.test.ts, tables.test.ts).
      arenaId: "id", unit: "int", target: "int", outcome: "word", amount: "int", hp: "int", versus: "int", result: "word",
      // 2026-12-05 (the first real party): a hit's damage before the target's HP capped it (arena.test.ts).
      damage: "int",
      // 2026-12-05 (Juno): arena.tally's three lists, one entry a hero (arena.test.ts).
      felled: "ints", dealt: "ints", healed: "ints",
      // POLLS (2026-12-05): poll.created's poll (polls.test.ts).
      pollId: "id",
      // Arena v2 (2026-12-06): a roll's ability, one word from the classes' ability keys (arena-v2.test.ts).
      ability: "word",
      // Card #8 (2026-12-17): arena.boss's two words.
      boss: "word", beat: "word",
    });
    // T2a: table.turn's assignee (an NPC's turn names nobody). dice.rolled keeps its three (a roll happens only in its
    // table's own room since SPACES-SPEC TT1, so no tableId); T3 adds `check`. 2026-12-05: arena.roll's `damage` (a hit's,
    // and absent on lines from before it was kept).
    expect(SYSTEM_LINE_OPTIONAL_FIELDS).toEqual({ "table.turn": ["assignee"], "arena.roll": ["versus", "damage", "ability"], "arena.ability": ["target"] }); // card #24 // arena v2: a roll's ability
  });
});
