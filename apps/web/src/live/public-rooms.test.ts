// What: unit tests for the web's public-room rules (live/public-rooms.ts), the feed's "This room is now public" line
// drawn from room.updated (live/room-feed.ts), and the mock API's browse, join and switch (api/mock.ts), PHASE1-SPEC S2
// "Public rooms" (2026-12-02).
// Why: the components only render these; this pins what a room.updated does to the list and the open room, the
// header tag (none on a DM), the confirm's words (the API's sentence), and that mock mode answers like the API
// (owner only, confirm required, DM refused, join idempotent, a private room 404).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the API's rules or wording for public rooms (apps/api/src/rooms/public.ts) changing.
import { describe, expect, it } from "vitest";
import { PUBLIC_ROOM_WARNING, type MessageView, type RoomSummary, type RoomUpdatedEvent } from "@commons/shared";
import type { LiveEvent } from "../api/client";
import { mockApi } from "../api/mock";
import { ApiRequestError } from "../api/errors";
import { openRoomFeed, type RoomFeedApi } from "./room-feed";
import {
  applyRoomUpdated, applyRoomUpdatedToRoom, browseSubtitle, makePublicWarning, mergePublicPages, publicRoomMeta, visibilityLine,
  visibilityLineText, visibilityNotice, visibilityTag, wentPublic,
} from "./public-rooms";

const jason = { type: "user" as const, id: "u_jason", name: "Jason", isAgent: false };
const ev = (roomId: string, visibility: "public" | "private"): RoomUpdatedEvent => ({ roomId, visibility, by: jason });

describe("public-rooms rules", () => {
  const list: RoomSummary[] = [
    { id: "a", name: "alpha", visibility: "private", unread: 0, kind: "workspace" },
    { id: "b", name: "beta", visibility: "private", unread: 2, kind: "workspace" },
  ];
  it("room.updated changes only that room, in the list and the open room; the same value changes nothing", () => {
    const next = applyRoomUpdated(list, ev("b", "public"))!;
    expect(next.map((r) => r.visibility)).toEqual(["private", "public"]);
    expect(next[1].unread).toBe(2);
    expect(applyRoomUpdated(list, ev("b", "private"))).toBe(list);
    expect(applyRoomUpdated(list, ev("zz", "public"))).toBe(list);
    expect(applyRoomUpdated(undefined, ev("b", "public"))).toBeUndefined();
    expect(applyRoomUpdatedToRoom(list[0], ev("a", "public"))!.visibility).toBe("public");
    expect(applyRoomUpdatedToRoom(list[0], ev("b", "public"))).toBe(list[0]);
  });
  it("repair: wentPublic finds rooms a re-read list has public that were private before; the notice names them", () => {
    const after = [{ ...list[0], visibility: "public" as const }, list[1], { id: "c", name: "new", visibility: "public" as const, unread: 0, kind: "workspace" as const }];
    expect(wentPublic(list, after).map((r) => r.id)).toEqual(["a"]); // "c" wasn't listed before: not a change I missed
    expect(wentPublic(undefined, after)).toEqual([]);
    expect(wentPublic(after, list)).toEqual([]); // going private isn't "went public"
    expect(visibilityNotice(["alpha"], "public")).toBe("#alpha is now public: anyone signed in can find it under BROWSE ROOMS, join, and read everything already said.");
    expect(visibilityNotice(["alpha", "beta"], "public")).toContain("#alpha, #beta are now public");
    expect(visibilityNotice(["alpha"], "private")).toContain("#alpha is now private");
  });
  it("the header tag: PUBLIC or PRIVATE, none on a DM", () => {
    expect(visibilityTag({ visibility: "public" })).toBe("PUBLIC");
    expect(visibilityTag({ visibility: "private" })).toBe("PRIVATE");
    expect(visibilityTag({ visibility: "private", dm: true })).toBeNull();
  });
  it("the confirm states the API's own warning first, in plain words", () => {
    const words = makePublicWarning("garage");
    expect(words[0]).toBe(`${PUBLIC_ROOM_WARNING}.`);
    expect(words.join(" ")).toContain("#garage");
    expect(words.join(" ")).toContain("every message already in it");
    expect(words.join(" ")).not.toContain("add files");
  });
  it("UPLOADS-SPEC F1g: with files on, the confirm, the notice and BROWSE's subtitle say files too", () => {
    const words = makePublicWarning("garage", true);
    expect(words.at(-1)).toBe("Only you and the mods can add files until you change that in room settings.");
    expect(visibilityNotice(["alpha"], "public", true)).toBe("#alpha is now public: anyone signed in can find it under BROWSE ROOMS, join, and read everything already said and see every file.");
    expect(browseSubtitle()).toBe("Public rooms: anyone signed in can join and read everything said in them.");
    expect(browseSubtitle(true)).toBe("Public rooms: anyone signed in can join and read everything said in them and see every file in them.");
  });
  it("the system line and its words", () => {
    const line = visibilityLine("r1", ev("r1", "public"), "2026-12-02T10:00:00.000Z");
    expect(line.system).toEqual({ kind: "room.public", actor: jason });
    expect(visibilityLineText("room.public")).toBe("This room is now public");
    expect(visibilityLineText("room.private")).toBe("This room is now private");
  });
  it("a browse row's small print and paging without repeats", () => {
    const now = Date.parse("2026-12-02T10:10:00.000Z");
    expect(publicRoomMeta({ memberCount: 1, agentCount: 0, lastActivityAt: "2026-12-02T10:09:50.000Z" }, now)).toBe("1 person · active just now");
    expect(publicRoomMeta({ memberCount: 3, agentCount: 2, lastActivityAt: "2026-12-02T10:05:00.000Z" }, now)).toBe("3 people · 2 agents · active 5 min ago");
    const r = (id: string) => ({ id, name: id, memberCount: 1, agentCount: 0, lastActivityAt: "2026-12-02T10:00:00.000Z", createdAt: "2026-12-01T10:00:00.000Z", joined: false });
    expect(mergePublicPages([r("a"), r("b")], [r("b"), r("c")]).map((x) => x.id)).toEqual(["a", "b", "c"]);
  });
});

describe("room feed: the visibility line", () => {
  it("room.updated draws 'This room is now public' then 'private' in the feed, as join lines are drawn", async () => {
    const ROOM = "11111111-1111-4111-8111-111111111111";
    let handler: ((e: LiveEvent) => void) | undefined;
    let state: { messages: MessageView[] } = { messages: [] };
    const api: RoomFeedApi = {
      listMessages: async () => ({ messages: [], hasMore: false }),
      postMessage: async () => { throw new Error("unused"); },
      addReaction: async () => [],
      removeReaction: async () => [],
      subscribe: (_ids, h) => { handler = h; return () => {}; },
      isLiveFor: () => true,
      onLiveChange: () => () => {},
    };
    const feed = openRoomFeed({ api, roomId: ROOM, meId: "me", limit: 50, onChange: (s) => { state = s; }, onRead: () => {}, visible: () => true });
    await new Promise((r) => setTimeout(r, 0));
    handler!({ event: "room.updated", roomId: ROOM, data: ev(ROOM, "public"), at: "2026-12-02T10:00:00.000Z" });
    handler!({ event: "room.updated", roomId: ROOM, data: ev(ROOM, "private"), at: "2026-12-02T10:01:00.000Z" });
    expect(state.messages.filter((m) => m.system).map((m) => m.system!.kind)).toEqual(["room.public", "room.private"]);
    feed.stop();
  });
});

describe("mock API: browse, join, switch (as the real API answers)", () => {
  it("lists a public room I'm not in; JOIN puts me in as a member (twice is the same); a private room is 404", async () => {
    const page = await mockApi.listPublicRooms();
    const open = page.rooms.find((r) => !r.joined)!;
    expect(open).toBeTruthy();
    expect(page.rooms.every((r) => r.id && r.lastActivityAt)).toBe(true);
    const room = await mockApi.joinRoom(open.id);
    expect(room).toMatchObject({ id: open.id, myRole: "member", visibility: "public" });
    expect((await mockApi.joinRoom(open.id)).myRole).toBe("member");
    expect((await mockApi.listRooms()).map((r) => r.id)).toContain(open.id);
    expect((await mockApi.listPublicRooms()).rooms.find((r) => r.id === open.id)!.joined).toBe(true);
    await expect(mockApi.joinRoom("r_nowhere")).rejects.toMatchObject({ status: 404 });
  });
  it("the switch: owner only, public needs confirm, a DM can't, events reach the room", async () => {
    const seen: LiveEvent[] = [];
    const off = mockApi.subscribe(["r_sage"], (e) => seen.push(e));
    await expect(mockApi.setRoomVisibility("r_sage", "public")).rejects.toMatchObject({ status: 400, message: PUBLIC_ROOM_WARNING });
    const pub = await mockApi.setRoomVisibility("r_sage", "public", true);
    expect(pub.visibility).toBe("public");
    expect(seen.filter((e) => e.event === "room.updated").map((e) => (e.data as RoomUpdatedEvent).visibility)).toEqual(["public"]);
    expect((await mockApi.setRoomVisibility("r_sage", "public", true)).visibility).toBe("public"); // same value: no event
    expect(seen.filter((e) => e.event === "room.updated").length).toBe(1);
    expect((await mockApi.setRoomVisibility("r_sage", "private")).visibility).toBe("private");
    await expect(mockApi.setRoomVisibility("r_work", "public", true)).rejects.toBeInstanceOf(ApiRequestError); // not mine
    await expect(mockApi.setRoomVisibility("r_dm_sam", "public", true)).rejects.toMatchObject({ status: 403 });
    off();
  });
});
