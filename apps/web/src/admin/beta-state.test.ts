// What: the closed beta gate's page rules (admin/beta-state.ts): the ready-to-send link, what a report carries (the
// page's path only, never its query or #part, and the app version), the report text check (the API's words), and how
// an invite's state and expiry read on /admin/invites.
// Why: the pages render these; the API is the gate, but the page must say the same thing before it is asked.
// How to tell it works: `npm test -w apps/web`; written before beta-state.ts existed.
// What makes it stale: the API's wording or limits changing (they come from packages/shared).
import { describe, expect, it } from "vitest";
import type { SiteInviteView } from "@commons/shared";
import {
  authSwitchHref, expiryLabel, inviteLink, inviteStateLabel, loadSignupMode, reportContext, reportTextProblem, safeNext, showInviteField, signupCode,
  signupDoor, SIGNUP_INVITED_LINE,
} from "./beta-state";

const view = (over: Partial<SiteInviteView>): SiteInviteView => ({
  id: "i1", maxUses: 3, uses: 1, usesLeft: 2, createdAt: "2026-12-01T00:00:00.000Z", createdBy: null, usedBy: [], state: "active", ...over,
});

describe("beta gate page rules", () => {
  it("the link: origin (any trailing slash) + /signup?code=", () => {
    expect(inviteLink("https://commons.example.org/", "7KQ2M-XW3PZ-9D4RT-B6NHV")).toBe("https://commons.example.org/signup?code=7KQ2M-XW3PZ-9D4RT-B6NHV");
    expect(inviteLink("http://127.0.0.1:5419", "A B")).toBe("http://127.0.0.1:5419/signup?code=A%20B");
  });

  it("a report carries the path only (a code in the query or a #part never goes) and the app version", () => {
    expect(reportContext({ pathname: "/r/abc", search: "?code=SECRET", hash: "#x" }, "web 1a2b3c")).toEqual({ page: "/r/abc", appVersion: "web 1a2b3c" });
    expect(reportContext({ pathname: "/", search: "", hash: "" }, "dev").page).toBe("/");
  });

  it("report text: required, at most 2000 characters, counted after a trim (the API's words)", () => {
    expect(reportTextProblem("   ")).toBe("Say what happened");
    expect(reportTextProblem("x".repeat(2001))).toBe("Reports max out at 2000 characters");
    expect(reportTextProblem(` ${"x".repeat(2000)} `)).toBeNull();
  });

  it("state and expiry read plainly", () => {
    expect(inviteStateLabel(view({}))).toBe("ACTIVE · 2 OF 3 LEFT");
    expect(inviteStateLabel(view({ maxUses: 1, uses: 0, usesLeft: 1 }))).toBe("ACTIVE · 1 USE");
    expect(inviteStateLabel(view({ state: "used", usesLeft: 0 }))).toBe("USED UP");
    expect(inviteStateLabel(view({ state: "expired", usesLeft: 0 }))).toBe("EXPIRED");
    expect(inviteStateLabel(view({ state: "revoked", usesLeft: 0 }))).toBe("REVOKED");
    const now = Date.parse("2026-12-05T12:00:00Z");
    expect(expiryLabel(undefined, now)).toBe("never expires");
    expect(expiryLabel("2026-12-08T12:00:00.000Z", now)).toBe("expires in 3 days");
    expect(expiryLabel("2026-12-05T20:00:00.000Z", now)).toBe("expires today");
    expect(expiryLabel("2026-12-01T12:00:00.000Z", now)).toBe("expired 2026-12-01");
  });
});

// Repair (2026-12-02, review finding): the sign-up page lost a good code from the link when GET /auth/signup-mode
// failed (no field, no code sent: "That invite code isn't valid" for a good link, nowhere to fix it) and on the
// Sign in / Make an account round trip (the link carried ?next= only).
describe("the sign-up page keeps the link's code", () => {
  it("walk card #37: a link with a code is welcomed in invite mode; no code is told invite-only; other modes say neither", () => {
    expect(signupDoor("invite", "AAAAA-AAAAA-AAAAA-AAAAA")).toBe("invited");
    expect(signupDoor("invite", null)).toBe("invite-only");
    expect(signupDoor("invite", "  ")).toBe("invite-only");
    for (const s of ["open", "loading", "unknown"] as const) expect(signupDoor(s, "AAAAA")).toBeUndefined();
    expect(SIGNUP_INVITED_LINE).toBe("You've been invited. Welcome to The Commons!");
  });

  it("the code field shows in invite mode, and while the mode is loading or unknown when there is a code (unknown: always)", () => {
    expect(showInviteField("invite", "")).toBe(true);
    expect(showInviteField("open", "AAAAA")).toBe(false);
    expect(showInviteField("loading", "AAAAA")).toBe(true);
    expect(showInviteField("loading", "  ")).toBe(false);
    expect(showInviteField("unknown", "")).toBe(true);
  });

  it("any non-empty code is sent, whatever the page knows of the mode (the API ignores it in open mode)", () => {
    expect(signupCode(" 7KQ2M-XW3PZ ")).toEqual({ inviteCode: "7KQ2M-XW3PZ" });
    expect(signupCode("   ")).toEqual({});
  });

  it("Sign in / Make an account carry next= and code= across", () => {
    expect(authSwitchHref("/signin", null, "")).toBe("/signin");
    expect(authSwitchHref("/signin", "/invite/abc", "")).toBe("/signin?next=%2Finvite%2Fabc");
    expect(authSwitchHref("/signin", null, " 7KQ2M-XW3PZ ")).toBe("/signin?code=7KQ2M-XW3PZ");
    expect(authSwitchHref("/signup", "/r/x", "A B")).toBe("/signup?next=%2Fr%2Fx&code=A+B");
  });

  it("review (low): next= is a path on this site only; //host, /\\host and anything else go home", () => {
    expect(safeNext("/invite/abc")).toBe("/invite/abc");
    expect(safeNext("/r/x?y=1#z")).toBe("/r/x?y=1#z");
    for (const bad of ["//evil.example", "/\\evil.example", "/\\/evil.example", "https://evil.example", "evil", "", "/%5Cevil", "/\tevil"]) {
      expect(safeNext(bad), bad).toBe("/");
    }
  });

  it("the mode request is retried (1 s, 2 s, 4 s apart) before the page gives up on knowing it", async () => {
    const waits: number[] = [];
    let calls = 0;
    const flaky = async () => { if (++calls < 3) throw new Error("502"); return { mode: "invite" as const }; };
    expect(await loadSignupMode(flaky, async (ms) => { waits.push(ms); })).toBe("invite");
    expect(waits).toEqual([1000, 2000]);
    calls = -100;
    waits.length = 0;
    expect(await loadSignupMode(flaky, async (ms) => { waits.push(ms); })).toBe("unknown");
    expect(waits).toEqual([1000, 2000, 4000]);
  });
});
