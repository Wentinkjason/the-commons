// What: the contract for the owner's decision 11 of 2026-12-04 (src/account.ts): the numbers as decided and the
// sentences the API answers and the web shows.
// Why: the API, the web and its mock read these; a number or a sentence changed here changes all three at once.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the owner changing a number.
import { describe, expect, it } from "vitest";
import { ACCOUNT_NEXT, ACCOUNT_SENTENCES, RESET_CODE_HOURS, SESSION_MAX_DAYS, SESSION_SLIDE_DAYS } from "../src/index.js";

describe("decision 11: passwords, reset codes, session lifetime", () => {
  it("the numbers: a 30-day slide under a 90-day cap; a reset code lives 24 hours", () => {
    expect(SESSION_SLIDE_DAYS).toBe(30);
    expect(SESSION_MAX_DAYS).toBe(90);
    expect(RESET_CODE_HOURS).toBe(24);
  });

  it("the reset's one refusal never says which part was wrong or whether the email has an account", () => {
    const s = ACCOUNT_SENTENCES.resetRefused.toLowerCase();
    for (const tell of ["expired", "used", "no account", "unknown", "not found", "exist"]) expect(s).not.toContain(tell);
    expect(ACCOUNT_NEXT.resetRefused).toContain(String(RESET_CODE_HOURS));
  });

  it("every refusal the web shows has a next step in plain words", () => {
    for (const k of ["currentWrong", "samePassword", "resetRefused", "noAccount"] as const) expect(ACCOUNT_NEXT[k].length).toBeGreaterThan(10);
  });
});
