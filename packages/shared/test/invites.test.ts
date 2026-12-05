// What: PHASE3-SPEC M1's invite constants (the owner's decision 5 of 2026-12-04, PLAN.md TG 37223: "Invite links: a list
// with REVOKE; new links last 7 days and 25 uses"): the defaults, the request's limits, the line the create flow shows
// before a code is made, and the list's four status words.
// Why: the API (rooms/service.ts createInvite, rooms/invites.ts) and the web (the + INVITE popover, the INVITES dialog)
// read the same numbers and words; a change here is a change to the owner's decision.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the owner changing the defaults (change them here, and the sentence follows).
import { describe, expect, it } from "vitest";
import {
  INVITE_DEFAULT_DAYS, INVITE_DEFAULT_SECONDS, INVITE_DEFAULT_USES, INVITE_MAX_SECONDS, INVITE_MAX_USES, INVITE_SENTENCES,
  type InviteStatus,
} from "../src/index.js";

describe("M1 invite defaults (owner decision 5, 2026-12-04)", () => {
  it("a new code lasts 7 days and 25 uses, inside the request's limits", () => {
    expect(INVITE_DEFAULT_USES).toBe(25);
    expect(INVITE_DEFAULT_DAYS).toBe(7);
    expect(INVITE_DEFAULT_SECONDS).toBe(7 * 24 * 60 * 60);
    expect(INVITE_DEFAULT_USES).toBeLessThanOrEqual(INVITE_MAX_USES);
    expect(INVITE_DEFAULT_SECONDS).toBeLessThanOrEqual(INVITE_MAX_SECONDS);
    expect(INVITE_MAX_SECONDS).toBe(30 * 24 * 60 * 60);
  });

  it("the create flow says the defaults in words before a code is made", () => {
    expect(INVITE_SENTENCES.defaults).toBe("A new link lasts 7 days, 25 uses.");
  });

  it("the status words are the four the list shows", () => {
    const all: Record<InviteStatus, true> = { active: true, used_up: true, expired: true, revoked: true };
    expect(Object.keys(all)).toHaveLength(4);
    // The refusal for a code that no longer works is the one accept and preview already give.
    expect(INVITE_SENTENCES.gone).toBe("That invite has expired or been used up");
  });
});
