// What: TABLETOP-SPEC T1b's composer split (dice-command.ts): `/roll` and `/r` are rolls, `/rolled` and other slash
// words are text, `/roll` alone is refused with ROLL_SAY_WHAT, a bad roll with the shared parser's sentence, and the
// hint line shows only while the box could still become a roll.
// Why: the split decides whether a message goes to the chat or to the server's dice; a wrong split posts a roll as text
// (or eats a message).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: another slash command, or the shared sentences changing (packages/shared/src/dice.ts).
import { describe, expect, it } from "vitest";
import { ROLL_ADV, ROLL_NOT_DICE, ROLL_REQUIRED, ROLL_TOO_MANY } from "@commons/shared";
import { DICE_HINT, ROLL_SAY_WHAT, rollCommand, rollProblem, showsDiceHint } from "./dice-command";

describe("rollCommand", () => {
  it("/roll and /r take the rest as the dice", () => {
    expect(rollCommand("/roll 2d6+3")).toBe("2d6+3");
    expect(rollCommand("/r 1d20 adv")).toBe("1d20 adv");
    expect(rollCommand("  /roll   d%  ")).toBe("d%");
    expect(rollCommand("/Roll 1d4")).toBe("1d4"); // a phone's capital first letter
    expect(rollCommand("/roll\n1d8")).toBe("1d8");
  });

  it("/roll alone is a roll with no dice, refused in words that say what to type (refusals ticket 2026-12-05)", () => {
    expect(rollCommand("/roll")).toBe("");
    expect(rollCommand("/r ")).toBe("");
    expect(rollProblem("")).toBe(ROLL_SAY_WHAT);
    expect(ROLL_SAY_WHAT).not.toBe(ROLL_REQUIRED); // the API's field words stay the API's, for agents
  });

  it("anything else is text, as before", () => {
    for (const t of ["/rolled 1d20", "/rolls", "/shrug", "roll 1d20", "rolled 1d20: 20", "hello /roll 1d20", "/", "/ro 1d6"]) {
      expect(rollCommand(t), t).toBeNull();
    }
  });

  it("the shared parser's sentences come back before anything is sent", () => {
    expect(rollProblem("31d6")).toBe(ROLL_TOO_MANY);
    expect(rollProblem("hello")).toBe(ROLL_NOT_DICE);
    expect(rollProblem("2d20 adv")).toBe(ROLL_ADV);
    expect(rollProblem("2d6+3")).toBeUndefined();
  });
});

describe("the hint line", () => {
  it("shows from the first `/` while the box could still be a roll", () => {
    for (const t of ["/", "/r", "/ro", "/rol", "/roll", "/roll 2d6", "/r 1d20"]) expect(showsDiceHint(t), t).toBe(true);
  });
  it("not for text, other slash words or /rolled", () => {
    for (const t of ["", "hi", "/s", "/shrug", "/rolled", "/rolled 1d20", " hi /"]) expect(showsDiceHint(t), t).toBe(false);
  });
  it("says the spec's words", () => {
    expect(DICE_HINT).toBe("/roll 1d20+3  The server rolls; everyone sees the same result.");
  });
});
