// What: the home page's rules (home/home-state.ts): YOUR ROOMS order and its unread (the room list's own rows), DIRECT
// apart, the hot/new split of the public list, JOIN or OPEN, and who's online under presence events.
// Why: Jason's home page (2026-12-02); the component only renders these.
// How to tell it works: `npm test -w apps/web`. Stale when: GET /rooms gains a last-message field, or presence states.
import { describe, expect, it } from "vitest";
import type { PresenceList, PresenceMember, PublicRoom, RoomSummary } from "@commons/shared";
import {
  applyPresence, hotRooms, madeText, membershipKey, newRoomMeta, newRooms, onlineSummary, outRooms, roomAction, stampNewRooms, stampRoom,
  stampsSince, unreadText, yourRooms,
} from "./home-state";

const room = (id: string, unread = 0, dm = false): RoomSummary => ({ id, name: id, visibility: "private", unread, kind: "workspace", ...(dm ? { dm: true } : {}) });
const pub = (id: string, lastActivityAt: string, createdAt: string, joined = false): PublicRoom =>
  ({ id, name: id, memberCount: 1, agentCount: 0, lastActivityAt, createdAt, joined });
const who = (id: string, name: string, isAgent = false): PresenceMember => ({ type: isAgent ? "agent" : "user", id, name, isAgent });
const none: PresenceList = { people: [], agents: [], more: { people: 0, agents: 0 } };

describe("YOUR ROOMS", () => {
  it("keeps the server's activity order on the first read, DMs in their own row", () => {
    const list = [room("a"), room("dm1", 0, true), room("b"), room("c")];
    const stamps = stampNewRooms(undefined, list, new Map(), 1000);
    expect(stamps.size).toBe(0);
    const out = yourRooms(list, stamps);
    expect(out.rooms.map((r) => r.id)).toEqual(["a", "b", "c"]);
    expect(out.dms.map((r) => r.id)).toEqual(["dm1"]);
  });

  it("a message in a room (anyone's, mine too) moves it to the top; the newest stamp first; reading moves nothing", () => {
    const list = [room("a"), room("b"), room("c")];
    let stamps = stampRoom(new Map(), "c", 2000);
    expect(yourRooms(list, stamps).rooms.map((r) => r.id)).toEqual(["c", "a", "b"]);
    stamps = stampRoom(stamps, "b", 3000);
    expect(yourRooms(list, stamps).rooms.map((r) => r.id)).toEqual(["b", "c", "a"]);
    // Reading a room (unread back to 0) is a new list with no new room: the same stamps come back.
    const read = [room("a"), room("b", 0), room("c", 0)];
    expect(stampNewRooms(list, read, stamps, 4000)).toBe(stamps);
  });

  it("a room that appears (made, joined, a new DM) goes first; a room that left the list drops its stamp", () => {
    const before = [room("a"), room("b")];
    const after = [room("a"), room("b"), room("new")];
    const stamps = stampNewRooms(before, after, new Map(), 5000);
    expect(yourRooms(after, stamps).rooms[0].id).toBe("new");
    expect(stampNewRooms(after, [room("a")], stamps, 6000).has("new")).toBe(false);
  });

  it("a fresh GET /rooms keeps only the stamps from when it was sent: its order holds everything older", () => {
    let stamps = stampRoom(new Map(), "a", 1000);
    stamps = stampRoom(stamps, "b", 3000);
    const kept = stampsSince(stamps, 2000);
    expect([...kept.keys()]).toEqual(["b"]);
    expect(stampsSince(kept, 2000)).toBe(kept); // nothing dropped: the same map
  });

  it("the cards show the room list's own unread: the same objects come back, never a recount", () => {
    const list = [room("a", 3), room("b", 120), room("dm", 1, true)];
    const out = yourRooms(list, new Map());
    expect(out.rooms[0]).toBe(list[0]);
    expect(out.dms[0]).toBe(list[2]);
    expect(unreadText(out.rooms[0].unread)).toBe("3");
    expect(unreadText(out.rooms[1].unread)).toBe("99+");
    expect(unreadText(0)).toBe("");
  });
});

describe("WHAT'S HOT and NEW ROOMS", () => {
  const rooms = [
    pub("old-busy", "2026-12-02T12:00:00Z", "2026-11-01T00:00:00Z"),
    pub("new-quiet", "2026-12-02T09:00:00Z", "2026-12-02T09:00:00Z"),
    pub("mid", "2026-12-02T10:00:00Z", "2026-11-20T00:00:00Z"),
  ];
  it("HOT is by recent activity, NEW by creation, each capped", () => {
    expect(hotRooms(rooms).map((r) => r.id)).toEqual(["old-busy", "mid", "new-quiet"]);
    expect(newRooms(rooms).map((r) => r.id)).toEqual(["new-quiet", "mid", "old-busy"]);
    expect(hotRooms(rooms, 2)).toHaveLength(2);
    expect(newRooms(rooms, 1).map((r) => r.id)).toEqual(["new-quiet"]);
  });
  it("OPEN for a room I'm in (the API says so, or I joined since it was read), JOIN otherwise", () => {
    expect(roomAction(pub("x", "", "", true), new Set())).toBe("OPEN");
    expect(roomAction(pub("x", "", ""), new Set(["x"]))).toBe("OPEN");
    expect(roomAction(pub("x", "", ""), new Set(["y"]))).toBe("JOIN");
  });
  // MOD-CONTROLS (2026-12-05): a room I'm suspended or banned from offers no JOIN (the API would refuse it).
  it("a room I'm out of says SUSPENDED or BANNED instead of JOIN; one I'm in (back since) is OPEN", () => {
    const out = outRooms([
      { kind: "suspend", room: { id: "s" } }, { kind: "ban", room: { id: "b" } }, { kind: "mute", room: { id: "m" } },
      { kind: "suspend", room: { id: "ended" }, endedAt: "2026-12-05T00:00:00Z" }, { kind: "ban", room: { name: "gone" } as { id?: string } },
      { kind: "suspend", room: { id: "b" } }, // a ban outranks a suspension in the same room
    ]);
    expect([...out.entries()].sort()).toEqual([["b", "ban"], ["s", "suspend"]]);
    expect(roomAction(pub("s", "", ""), new Set(), out)).toBe("SUSPENDED");
    expect(roomAction(pub("b", "", ""), new Set(), out)).toBe("BANNED");
    expect(roomAction(pub("m", "", ""), new Set(), out)).toBe("JOIN"); // a mute is inside the room: nothing to join
    expect(roomAction(pub("ended", "", ""), new Set(), out)).toBe("JOIN");
    expect(roomAction(pub("s", "", "", true), new Set(), out)).toBe("OPEN");
  });
});

describe("WHO'S ONLINE", () => {
  it("online adds by name in the right list, offline removes, a rename replaces, my own is ignored", () => {
    let l = applyPresence(none, { member: who("u2", "Zed"), online: true }, "u1");
    l = applyPresence(l, { member: who("u3", "amy"), online: true }, "u1");
    l = applyPresence(l, { member: who("a1", "Bot", true), online: true }, "u1");
    expect(l.people.map((m) => m.name)).toEqual(["amy", "Zed"]);
    expect(l.agents.map((m) => m.name)).toEqual(["Bot"]);
    l = applyPresence(l, { member: who("u2", "Ann"), online: true }, "u1");
    expect(l.people.map((m) => m.name)).toEqual(["amy", "Ann"]);
    l = applyPresence(l, { member: who("u3", "amy"), online: false }, "u1");
    expect(l.people.map((m) => m.id)).toEqual(["u2"]);
    expect(applyPresence(l, { member: who("u1", "Me"), online: true }, "u1")).toBe(l);
    expect(applyPresence(l, { member: who("u9", "Never"), online: false }, "u1")).toBe(l);
  });
  // FRIENDS (2026-12-06, FRIENDS-SPEC FR1b's two): an event sent only because we're friends isn't WHO'S ONLINE's.
  it("a room: false online event leaves WHO'S ONLINE alone", () => {
    const l = applyPresence(none, { member: who("u2", "Zed"), online: true, room: true, friend: true }, "u1");
    expect(applyPresence(l, { member: who("u4", "Friend"), online: true, room: false, friend: true }, "u1")).toBe(l);
  });
  it("a room: false offline event leaves it alone too", () => {
    const l = applyPresence(none, { member: who("u2", "Zed"), online: true }, "u1");
    expect(applyPresence(l, { member: who("u2", "Zed"), online: false, room: false, friend: true }, "u1")).toBe(l);
  });
  it("says how many, counting past the cap", () => {
    expect(onlineSummary(none)).toBe("Nobody else is here right now");
    expect(onlineSummary({ people: [who("u2", "A")], agents: [who("a", "B", true)], more: { people: 4, agents: 0 } })).toBe("5 people · 1 agent online");
  });
  it("re-reads when the rooms I'm in change, not when their unread does", () => {
    expect(membershipKey([room("b"), room("a")])).toBe(membershipKey([room("a", 4), room("b")]));
    expect(membershipKey([room("a")])).not.toBe(membershipKey([room("a"), room("b")]));
  });
});

describe("NEW ROOMS says when a room was made (repair 2026-12-02, verifier)", () => {
  // Local dates: "today" is the reader's calendar day, not the last 24 hours.
  const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
  const iso = (t: number) => new Date(t).toISOString();
  it("made today is 'new today' (even 23 h ago on the same day); yesterday; then days ago, by calendar day", () => {
    const now = at(10, 23, 30);
    expect(madeText(iso(at(10, 0, 5)), now)).toBe("new today");
    expect(madeText(iso(at(10, 23, 29)), now)).toBe("new today");
    expect(madeText(iso(at(9, 23, 50)), at(10, 0, 10))).toBe("made yesterday"); // 20 minutes ago, but yesterday
    expect(madeText(iso(at(7, 12)), now)).toBe("made 3 days ago");
    expect(madeText(iso(at(10, 23, 45)), now)).toBe("new today"); // a clock a little ahead is still today
    expect(madeText("not a date", now)).toBe("");
  });

  it("the NEW ROOMS row: people, agents, then when it was made (never when it was last active)", () => {
    const now = at(10, 12);
    const r = { ...pub("n", iso(at(10, 11, 59)), iso(at(7, 9))), memberCount: 3, agentCount: 1 };
    expect(newRoomMeta(r, now)).toBe("3 people · 1 agent · made 3 days ago");
    expect(newRoomMeta({ ...r, memberCount: 1, agentCount: 0, createdAt: iso(at(10, 8)) }, now)).toBe("1 person · new today");
    expect(newRoomMeta(r, now)).not.toContain("active");
  });
});
