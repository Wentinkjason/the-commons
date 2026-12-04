// What: TABLETOP-SPEC T1b's mock dice (mock-dice.ts, mock.ts rollDice): the API's 400 sentences, every face within its
// die and the total by the expression's rule, crypto faces covering every value, the line sent as message.created, and
// the seeded table's two rolls (SPACES-SPEC TT1 moved them from #arcade to the mock table, and a workspace room refuses).
// Why: mock mode is how the web is clicked through without the API; its rolls must look and refuse like the server's.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the shared dice contract, or the mock's seed changing.
import { describe, expect, it } from "vitest";
import { DICE_AT_A_TABLE, ROLL_NOT_DICE, ROLL_NOT_TEXT, ROLL_REQUIRED, ROLL_TOO_MANY, diceTotal, parseDice, type MessageView, type StoredSystemLine } from "@commons/shared";
import { cryptoFace, mockRollLine, rollLine } from "./mock-dice";
import { mockApi } from "./mock";
import type { LiveEvent } from "./client";

describe("mock dice", () => {
  it("refuses in the API's sentences", () => {
    expect(() => mockRollLine(undefined)).toThrow(ROLL_REQUIRED);
    expect(() => mockRollLine("  ")).toThrow(ROLL_REQUIRED);
    expect(() => mockRollLine(5)).toThrow(ROLL_NOT_TEXT);
    expect(() => mockRollLine("31d6")).toThrow(ROLL_TOO_MANY);
    expect(() => mockRollLine("hello")).toThrow(ROLL_NOT_DICE);
  });

  it("a roll's faces fit its dice and its total is the rule's", () => {
    for (let i = 0; i < 200; i++) {
      const { system } = mockRollLine("2d6+1d4-1");
      const p = parseDice(system.dice!);
      expect(p.ok).toBe(true);
      if (p.ok) expect(diceTotal(p.dice, system.rolls)).toBe(system.total);
    }
    const adv = mockRollLine("1D20 + 5 ADV").system;
    expect(adv.dice).toBe("1d20+5 adv");
    expect(adv.rolls?.[0]).toHaveLength(2);
  });

  it("crypto faces cover 1..sides and nothing else", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 3000; i++) seen.add(cryptoFace(6));
    expect([...seen].sort()).toEqual([1, 2, 3, 4, 5, 6]);
    for (let i = 0; i < 500; i++) { const f = cryptoFace(100); expect(f >= 1 && f <= 100).toBe(true); }
  });

  it("rollLine refuses faces that don't fit", () => {
    expect(() => rollLine("1d6", [[7]])).toThrow();
    expect(rollLine("1d20+3", [[14]]).body).toBe("rolled 1d20+3: 14 + 3 = 17");
  });

  it("rollDice stores the line, sends message.created, and the mock table holds two seeded rolls; #arcade refuses (409)", async () => {
    const T = "r_table_sunken";
    const seeded = (await mockApi.listMessages(T)).messages.filter((m) => m.system?.kind === "dice.rolled");
    expect(seeded).toHaveLength(2);
    expect((await mockApi.listMessages("r_arcade")).messages.filter((m) => m.system?.kind === "dice.rolled")).toHaveLength(0);
    await expect(mockApi.rollDice("r_arcade", "2d6")).rejects.toThrow(DICE_AT_A_TABLE);
    const got: LiveEvent[] = [];
    const off = mockApi.subscribe([T], (ev) => got.push(ev));
    const v = await mockApi.rollDice(T, "2d6+3");
    off();
    expect(v.system?.kind).toBe("dice.rolled");
    expect((v.system as StoredSystemLine).dice).toBe("2d6+3");
    expect(got.some((ev) => ev.event === "message.created" && (ev.data as MessageView).id === v.id)).toBe(true);
    await expect(mockApi.rollDice("r_table_sunken", "31d6")).rejects.toThrow(ROLL_TOO_MANY);
  });
});
