// What: the front page's door words by sign-up mode (pages/FrontPage.tsx frontDoor, 2026-12-10).
// Why: the door must never promise open sign-up while the API needs an invite code; only an API answer of "open" says
// CREATE ACCOUNT. How to tell it works: `npm test -w apps/web`. Stale when: the sign-up gate gains a third mode.
import { describe, expect, it } from "vitest";
import { frontDoor } from "./FrontPage";

describe("frontDoor", () => {
  it("invite mode, still asking, or no answer: I HAVE AN INVITE and the invite line", () => {
    for (const mode of ["invite", "loading", "unknown"] as const) {
      const d = frontDoor(mode);
      expect(d.join, mode).toBe("I HAVE AN INVITE");
      expect(d.note, mode).toContain("invite-only beta");
      expect(d.note, mode).toContain("invite code");
    }
  });
  it("open mode only: CREATE ACCOUNT", () => {
    expect(frontDoor("open").join).toBe("CREATE ACCOUNT");
    expect(frontDoor("open").note).not.toContain("invite");
  });
});
