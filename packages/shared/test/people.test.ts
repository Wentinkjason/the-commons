// What: PEOPLE's shared contract (src/people.ts, 2026-12-06): the paste box's reader (parseInviteInput) on full links, bare
// codes and junk; the numbers and the sentences the API and the web both speak; room.invite in NOTIFICATION_KINDS.
// Why: the paste box is the owner's "have a place to actually paste the link"; it must take what people actually paste.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a room code or a site code changing shape (rooms/service.ts createInvite, beta/site-invites.ts).
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_KINDS, PEOPLE_LIMITS, PEOPLE_SENTENCES, ROOM_INVITE_WORDS, formatInviteCode, parseInviteInput, spaceOfNotification,
} from "../src/index.js";

describe("parseInviteInput (the paste box)", () => {
  const room = "AbC123xyz_-9";
  it("a full room link from any host, with or without a trailing slash or query, is a room code", () => {
    for (const t of [
      `https://commons.example/invite/${room}`, `http://localhost:5173/invite/${room}`, `commons.example/invite/${room}/`,
      `  https://commons.example/invite/${room}?from=dm  `, `Join my room! https://x.y/invite/${room} see you there`,
    ]) expect(parseInviteInput(t), t).toEqual({ kind: "room", code: room });
  });
  it("a bare room code is a room code (spaces around it are fine)", () => {
    expect(parseInviteInput(room)).toEqual({ kind: "room", code: room });
    expect(parseInviteInput(`  ${room}\n`)).toEqual({ kind: "room", code: room });
  });
  it("a site sign-up link or code (dashed, spaced, lower case, O/I/L misread) is the site's code, normalized", () => {
    const site = "7KQ2MXW3PZ9D4RTB6NHV";
    expect(parseInviteInput(`https://commons.example/signup?code=${formatInviteCode(site)}`)).toEqual({ kind: "site", code: site });
    expect(parseInviteInput(`https://commons.example/signup?next=%2F&code=${site}`)).toEqual({ kind: "site", code: site });
    expect(parseInviteInput(formatInviteCode(site))).toEqual({ kind: "site", code: site });
    expect(parseInviteInput(formatInviteCode(site).toLowerCase())).toEqual({ kind: "site", code: site });
    expect(parseInviteInput("7KQ2M XW3PZ 9D4RT B6NHV")).toEqual({ kind: "site", code: site });
    expect(parseInviteInput("OOOOO-IIIII-LLLLL-22222")).toEqual({ kind: "site", code: "00000111111111122222" });
  });
  it("anything else is nothing: empty, too short, too long, a room link with a bad code, other pages", () => {
    for (const t of ["", "   ", "hello", "AbC123", "AbC123xyz_-9X", "https://x.y/invite/short", "https://x.y/r/abc", "https://x.y/signup",
      "https://x.y/signup?code=nope", "x".repeat(501), "AbC123 xyz_-9"]) {
      expect(parseInviteInput(t), t).toEqual({ kind: "none" });
    }
  });
});

describe("PEOPLE numbers and words", () => {
  it("the limits the API and the web read", () => {
    expect(PEOPLE_LIMITS).toEqual({ pageSize: 50, queryMax: 80, invitesPerHour: 10, inviteDays: 7, declineQuietDays: 30, roomsMax: 200 });
    expect(Object.isFrozen(PEOPLE_LIMITS)).toBe(true);
  });
  it("sentences", () => {
    expect(PEOPLE_SENTENCES.already("Ava")).toBe("Ava is already in this room.");
    expect(PEOPLE_SENTENCES.tooMany(1)).toBe("You've invited 10 people in the last hour. You can invite more in about 1 minute.");
    expect(PEOPLE_SENTENCES.tooMany(12)).toBe("You've invited 10 people in the last hour. You can invite more in about 12 minutes.");
    expect(PEOPLE_SENTENCES.invited("Ava", "build-night")).toBe("Invited Ava to #build-night. They'll see it in their bell.");
    expect(ROOM_INVITE_WORDS.open("Dale", "dad's room")).toBe("Dale invited you to #dad's room");
  });
  it("room.invite is a notification kind, and it belongs to WORK on the spine", () => {
    expect(NOTIFICATION_KINDS).toContain("room.invite");
    expect(spaceOfNotification("room.invite")).toBe("work");
  });
});
