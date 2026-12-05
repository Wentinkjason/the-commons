// What: the INVITES section's words and rules (invite-rules.ts, PHASE3-SPEC M1 2026-12-05): who gets the menu line, the
// intro and empty lines by role, the status tags, the made / uses / ends / revoked lines, who may REVOKE a row, the
// confirm naming the code, and the + INVITE popover's two lines.
// How to tell it works: `npm test -w apps/web -- invite-rules`.
// What makes it stale: the API's defaults or statuses changing (packages/shared INVITE_*).
import { describe, expect, it } from "vitest";
import type { Invite } from "@commons/shared";
import {
  DEFAULTS_LINE, canRevoke, confirmLine, emptyLine, endsLine, introLine, inviteWhen, invitesShown, madeLine, madeLinkLine,
  revokedLine, seesAll, statusOf, statusWords, usesLine,
} from "./invite-rules";

const NOW = new Date(2026, 11, 5, 21, 15); // Dec 5 2026, 9:15 PM local
const iso = (y: number, m: number, d: number, h = 9, min = 0) => new Date(y, m, d, h, min).toISOString();
const sam = { type: "user" as const, id: "u_sam", name: "Sam", isAgent: false };
const me = { type: "user" as const, id: "u_me", name: "Jason", isAgent: false };
const inv = (over: Partial<Invite> = {}): Invite => ({
  code: "hK3vX9pQ", roomId: "r1", uses: 2, maxUses: 25, expiresAt: iso(2026, 11, 12, 21, 15), createdAt: iso(2026, 11, 5, 9),
  createdBy: sam, status: "active", valid: true, ...over,
});

describe("who sees INVITES and what it says", () => {
  it("everyone in a room but a guest gets the menu line; never in a DM", () => {
    expect(invitesShown({ myRole: "owner" })).toBe(true);
    expect(invitesShown({ myRole: "mod" })).toBe(true);
    expect(invitesShown({ myRole: "member" })).toBe(true);
    expect(invitesShown({ myRole: "guest" })).toBe(false);
    expect(invitesShown({ myRole: "owner", dm: true })).toBe(false);
  });

  it("the owner and mods see every link; a member their own: the intro and empty lines say which", () => {
    expect(seesAll("owner")).toBe(true);
    expect(seesAll("mod")).toBe(true);
    expect(seesAll("member")).toBe(false);
    expect(introLine("owner")).toMatch(/^Every invite link made for this room, newest first\./);
    expect(introLine("member")).toMatch(/^The invite links you made for this room, newest first\./);
    expect(introLine("mod")).toContain("people already in stay");
    expect(emptyLine("owner")).toBe("No invite links have been made for this room yet.");
    expect(emptyLine("member")).toBe("You haven't made any invite links for this room yet.");
  });

  it("the + INVITE popover says the defaults before a link is made, and this link's own after", () => {
    expect(DEFAULTS_LINE).toBe("A new link lasts 7 days, 25 uses.");
    expect(madeLinkLine({ maxUses: 25, expiresAt: iso(2026, 11, 12, 21, 15) }, NOW)).toBe("This link: 25 uses, until Dec 12, 9:15 PM.");
    expect(madeLinkLine({ maxUses: 1 }, NOW)).toBe("This link: 1 use, with no end.");
  });
});

describe("a row", () => {
  it("its status tag, in words; a code with no status reads by `valid`", () => {
    expect(statusWords(inv())).toBe("ACTIVE");
    expect(statusWords(inv({ status: "used_up" }))).toBe("USED UP");
    expect(statusWords(inv({ status: "expired" }))).toBe("EXPIRED");
    expect(statusWords(inv({ status: "revoked" }))).toBe("REVOKED");
    expect(statusOf({ valid: false })).toBe("expired");
    expect(statusOf({})).toBe("active");
  });

  it("made by whom and when ('you' for mine); uses with and without a limit; when it ends or ended", () => {
    expect(madeLine(inv(), "u_me", NOW)).toBe("Made by Sam · Dec 5, 9:00 AM");
    expect(madeLine(inv({ createdBy: me }), "u_me", NOW)).toBe("Made by you · Dec 5, 9:00 AM");
    expect(madeLine(inv({ createdAt: undefined }), "u_me", NOW)).toBe("Made by Sam");
    expect(madeLine(inv({ createdAt: iso(2025, 0, 2) }), "u_me", NOW)).toBe("Made by Sam · Jan 2, 2025, 9:00 AM");
    expect(usesLine(inv())).toBe("2 of 25 uses");
    expect(usesLine(inv({ uses: 1, maxUses: 1 }))).toBe("1 of 1 use");
    expect(usesLine(inv({ uses: 1, maxUses: undefined }))).toBe("1 use, no limit");
    expect(usesLine(inv({ uses: 40, maxUses: undefined }))).toBe("40 uses, no limit");
    expect(endsLine(inv(), NOW)).toBe("Ends Dec 12, 9:15 PM");
    expect(endsLine(inv({ expiresAt: iso(2026, 11, 1) }), NOW)).toBe("Ended Dec 1, 9:00 AM");
    expect(endsLine(inv({ expiresAt: undefined }), NOW)).toBe("Never ends");
    expect(inviteWhen("not a time", NOW)).toBe("");
    expect(inviteWhen(undefined, NOW)).toBe("");
  });

  it("who revoked it, for the owner and mods (the API sends it to them only); nothing when it isn't revoked", () => {
    expect(revokedLine(inv({ status: "revoked", revokedBy: me, revokedAt: iso(2026, 11, 4, 8, 30) }), "u_me", NOW)).toBe("Revoked by you · Dec 4, 8:30 AM");
    expect(revokedLine(inv({ status: "revoked", revokedBy: sam, revokedAt: iso(2026, 11, 4, 8, 30) }), "u_me", NOW)).toBe("Revoked by Sam · Dec 4, 8:30 AM");
    expect(revokedLine(inv({ status: "revoked" }), "u_me", NOW)).toBeNull(); // a member's own revoked code: no who, no when
    expect(revokedLine(inv(), "u_me", NOW)).toBeNull();
  });

  it("REVOKE: on an active code only; the owner and mods any, a member their own", () => {
    expect(canRevoke(inv(), "owner", "u_me")).toBe(true);
    expect(canRevoke(inv(), "mod", "u_me")).toBe(true);
    expect(canRevoke(inv(), "member", "u_me")).toBe(false);
    expect(canRevoke(inv({ createdBy: me }), "member", "u_me")).toBe(true);
    for (const status of ["used_up", "expired", "revoked"] as const) expect(canRevoke(inv({ status }), "owner", "u_me")).toBe(false);
  });

  it("the confirm names the code and says what happens", () => {
    expect(confirmLine("hK3vX9pQ")).toBe("Revoke the link with code hK3vX9pQ? Nobody new can join with it. People already in the room stay.");
  });
});
