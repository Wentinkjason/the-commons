// What: PEOPLE's pure web rules (people/people-rules.ts, 2026-12-06): the paste box's GO, "member since", a room row's
// button words by state, and the bell's room.invite line in each state.
// How to tell it works: `npm test -w apps/web -- people-rules`.
// What makes it stale: a state or a code shape changing (packages/shared people.ts).
import { describe, expect, it } from "vitest";
import { PASTE_WORDS, type NotificationView } from "@commons/shared";
import { inviteStateWords, memberSince, pasteAction, roomInviteLine } from "./people-rules";

describe("the paste box (pasteAction)", () => {
  it("a full link or a bare room code goes to the join page; a site code says what it is; junk says so", () => {
    expect(pasteAction("https://commons.example/invite/AbC123xyz_-9")).toEqual({ go: "/invite/AbC123xyz_-9" });
    expect(pasteAction(" AbC123xyz_-9 ")).toEqual({ go: "/invite/AbC123xyz_-9" });
    expect(pasteAction("7KQ2M-XW3PZ-9D4RT-B6NHV")).toEqual({ say: PASTE_WORDS.site });
    expect(pasteAction("hello there")).toEqual({ say: PASTE_WORDS.none });
  });
});

describe("words", () => {
  it("member since, by the UTC month", () => {
    expect(memberSince("2026-12-06T02:00:00Z")).toBe("Member since Dec 2026");
    expect(memberSince("nope")).toBe("");
  });
  it("a room row's button", () => {
    expect(inviteStateWords("none")).toEqual({ label: "INVITE", can: true });
    expect(inviteStateWords("invited")).toEqual({ label: "INVITED ✓", can: false });
    expect(inviteStateWords("member")).toEqual({ label: "ALREADY IN", can: false });
  });
  it("the bell's room.invite line: open (with JOIN / NO THANKS), joined, declined, closed", () => {
    const base: NotificationView = { id: "n1", kind: "room.invite", createdAt: "2026-12-06T00:00:00Z" };
    const by = { type: "user" as const, id: "u1", name: "Dale", isAgent: false };
    expect(roomInviteLine({ ...base, by, roomName: "dad's room", inviteState: "open", inviteCode: "c" }))
      .toEqual({ who: "Dale", did: "invited you to", where: "#dad's room", actions: true });
    expect(roomInviteLine({ ...base, by, roomName: "x", inviteState: "joined", roomId: "r" })).toMatchObject({ who: "You", did: "joined", actions: false });
    expect(roomInviteLine({ ...base, by, roomName: "x", inviteState: "declined" })).toMatchObject({ did: "said no thanks to", actions: false });
    expect(roomInviteLine({ ...base, closed: true })).toMatchObject({ did: "This invite is no longer open", actions: false });
  });
});
