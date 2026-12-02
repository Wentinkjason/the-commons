// What: how a site invite code is read and shown (closed beta gate, 2026-12-02): normalizeInviteCode folds case,
// spaces, dashes and the letters people mistake for digits; formatInviteCode shows four groups of five.
// Why: the API hashes the normalized form, the web prefills and shows the formatted one; both must agree.
// How to tell it works: `npm test -w packages/shared`. Written after the two functions (they are exercised first by the
// API's beta-gate tests, which were written before them).
// What makes it stale: a new code alphabet or length.
import { describe, expect, it } from "vitest";
import { SITE_INVITE_ALPHABET, formatInviteCode, normalizeInviteCode } from "../src/index.js";

describe("invite codes", () => {
  it("normalize: case, spaces, dashes, O as 0, I and L as 1", () => {
    expect(normalizeInviteCode(" 7kq2m-xw3pz 9d4rt-b6nhv ")).toBe("7KQ2MXW3PZ9D4RTB6NHV");
    expect(normalizeInviteCode("oil")).toBe("011");
    expect(SITE_INVITE_ALPHABET).not.toMatch(/[ILOU]/);
    expect(SITE_INVITE_ALPHABET).toHaveLength(32);
  });

  it("format: four groups of five, from any typing", () => {
    expect(formatInviteCode("7kq2mxw3pz9d4rtb6nhv")).toBe("7KQ2M-XW3PZ-9D4RT-B6NHV");
    expect(formatInviteCode("7KQ2M-XW3PZ-9D4RT-B6NHV")).toBe("7KQ2M-XW3PZ-9D4RT-B6NHV");
  });
});
