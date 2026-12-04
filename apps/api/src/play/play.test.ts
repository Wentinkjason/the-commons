// What: the shared turn core (apps/api/src/play/) on its own: expectTurn's two refusals, the stale check, a member's
// seat, and the server's randomness (its range, a test's injection and putting crypto back). No game's or table's word.
// Why: GAMES uses it now and TABLETOP T2a will; both must answer a stale or missing turn with the same words.
// How to tell it works: `npm test -w apps/api -- play/`.
// What makes it stale: T2a (its turn entries; the pointer check stays this one).
import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PLAY_SENTENCES } from "@commons/shared";
import { HttpError } from "../errors.js";
import { assertTurn, readExpectTurn, seatOf } from "./turns.js";
import { injectPlayRandom, playRandomInt } from "./random.js";

afterEach(() => injectPlayRandom(null));

const refusal = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    return e instanceof HttpError ? [e.status, e.message] : e;
  }
  return null;
};

describe("play/turns.ts", () => {
  it("expectTurn: required, a whole number from 0", () => {
    expect(refusal(() => readExpectTurn(undefined))).toEqual([400, PLAY_SENTENCES.expectTurnRequired]);
    expect(refusal(() => readExpectTurn(null))).toEqual([400, PLAY_SENTENCES.expectTurnRequired]);
    for (const bad of ["3", 1.5, -1, true, {}]) expect(refusal(() => readExpectTurn(bad))).toEqual([400, PLAY_SENTENCES.expectTurnWhole]);
    expect(readExpectTurn(0)).toBe(0);
    expect(readExpectTurn(42)).toBe(42);
  });

  it("the stale check: 409 unless the caller saw the current turn", () => {
    expect(refusal(() => assertTurn(5, 4))).toEqual([409, "The turn has already moved on."]);
    expect(refusal(() => assertTurn(5, 6))).toEqual([409, "The turn has already moved on."]);
    expect(refusal(() => assertTurn(5, 5))).toBeNull();
  });

  it("seatOf finds a member by type and id", () => {
    const seats = [{ seat: 0, member: { type: "user" as const, id: "a" } }, { seat: 1, member: { type: "agent" as const, id: "a" } }];
    expect(seatOf(seats, { type: "agent", id: "a" })?.seat).toBe(1);
    expect(seatOf(seats, { type: "user", id: "b" })).toBeUndefined();
  });
});

describe("play/random.ts", () => {
  it("a whole number from 0 to n - 1, from crypto; an injected draw in tests; bad n and bad draws refused", () => {
    const seen = new Set<number>();
    for (let i = 0; i < 200; i++) seen.add(playRandomInt(3));
    expect([...seen].sort()).toEqual([0, 1, 2]);
    injectPlayRandom(() => 1);
    expect(playRandomInt(2)).toBe(1);
    injectPlayRandom(() => 2);
    expect(() => playRandomInt(2)).toThrow(/out of range/);
    injectPlayRandom(null);
    expect(() => playRandomInt(0)).toThrow();
    expect(() => playRandomInt(1.5)).toThrow();
  });
});

describe("the core stays the core", () => {
  it("no code in play/ names a game or a table (TABLETOP T2a builds on it as it is; the headers may say who uses it)", () => {
    const dir = fileURLToPath(new URL(".", import.meta.url));
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".ts") && !n.endsWith(".test.ts"))) {
      const text = readFileSync(join(dir, f), "utf8").split("\n").filter((l) => !/^\s*(\/\/|\/?\*)/.test(l)).join("\n").toLowerCase();
      for (const word of ["chess", "tabletop", "hangman", "../games/", "../tabletop/"]) expect(text, `${f}: ${word}`).not.toContain(word);
    }
  });
});
