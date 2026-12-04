// What: unit tests for the web's room-delete state rules (live/room-delete.ts) and the mock API's delete, list and
// restore (api/mock.ts), PHASE1-SPEC S2 "Room delete" (2026-12-02).
// Why: the page code only calls these; this pins the confirm rule (the API's), the list and open-room outcome of a
// room.deleted event, the purge-date wording, and that mock mode behaves like the API (owner only, DM refused,
// restore brings the room back with its messages).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the API's rule or wording for room delete changing (rooms/delete.ts).
import { describe, expect, it } from "vitest";
import type { RoomSummary } from "@commons/shared";
import {
  applyRoomDeleted, confirmMatches, deleteWarning, memberCountLabel, nextRoomPath, purgeLabel, withoutDeleted,
} from "./room-delete";
import { mockApi } from "../api/mock";
import { ApiRequestError } from "../api/errors";

const list: RoomSummary[] = [
  { id: "a", name: "alpha", visibility: "private", unread: 0, kind: "workspace" },
  { id: "d", name: "Sam", visibility: "private", unread: 0, dm: true, kind: "workspace" },
  { id: "b", name: "beta", visibility: "private", unread: 2, kind: "workspace" },
];

describe("confirmMatches: the API's rule", () => {
  it("trimmed, then exact (case and a missing or extra space count)", () => {
    expect(confirmMatches("alpha", "alpha")).toBe(true);
    expect(confirmMatches("  alpha \n", "alpha")).toBe(true);
    expect(confirmMatches("Alpha", "alpha")).toBe(false);
    expect(confirmMatches("al pha", "alpha")).toBe(false);
    expect(confirmMatches("", "alpha")).toBe(false);
  });
  it("the name as the page shows it matches (repair 2026-12-02): whitespace runs are one space, invisible characters out", () => {
    // The list, header and dialog show HTML-collapsed whitespace and no zero-width characters; typing that must work.
    expect(confirmMatches("two spaces 8475", "two  spaces 8475")).toBe(true);
    expect(confirmMatches("a b", "a\tb")).toBe(true);
    expect(confirmMatches("a b", "a\nb")).toBe(true);
    expect(confirmMatches("ab", "a​b")).toBe(true);
    expect(confirmMatches("twospaces", "two  spaces")).toBe(false);
  });
});

describe("applyRoomDeleted", () => {
  it("drops the room; leave only when it is the open room; the name for the notice", () => {
    expect(applyRoomDeleted(list, "b", "a")).toEqual({ rooms: [list[0], list[1]], leave: false, name: "beta" });
    expect(applyRoomDeleted(list, "a", "a")).toEqual({ rooms: [list[1], list[2]], leave: true, name: "alpha" });
  });
  it("is idempotent: a room already gone leaves the same array (the event after my own 204)", () => {
    const out = applyRoomDeleted(list, "zzz", "a");
    expect(out.rooms).toBe(list);
    expect(out.leave).toBe(false);
    expect(out.name).toBeUndefined();
    expect(applyRoomDeleted(undefined, "a", "a")).toEqual({ rooms: undefined, leave: true });
  });
});

describe("nextRoomPath", () => {
  it("first normal room, else a DM, else /", () => {
    expect(nextRoomPath([list[1], list[2]])).toBe("/r/b");
    expect(nextRoomPath([list[1]])).toBe("/r/d");
    expect(nextRoomPath([])).toBe("/");
    expect(nextRoomPath(undefined)).toBe("/");
  });
});

describe("wording", () => {
  it("the warning says everyone loses it now and it can be restored from the profile for 30 days", () => {
    const w = deleteWarning("alpha");
    expect(w).toContain("Everyone in #alpha loses the room now");
    expect(w).toContain("restore it from your profile for 30 days");
  });
  it("purge dates: the date, and days left (TODAY in the last day)", () => {
    const now = new Date("2026-12-02T12:00:00Z");
    expect(purgeLabel("2027-01-01T12:00:00Z", now)).toBe("GONE FOR GOOD JAN 1, 2027 (IN 30 DAYS)");
    expect(purgeLabel("2026-12-03T06:00:00Z", now)).toBe("GONE FOR GOOD DEC 3, 2026 (TODAY)");
  });
  it("member counts and the list after a restore", () => {
    expect(memberCountLabel(1)).toBe("1 member");
    expect(memberCountLabel(4)).toBe("4 members");
    const rows = [{ id: "x", name: "x", deletedAt: "", purgeAt: "", memberCount: 1 }, { id: "y", name: "y", deletedAt: "", purgeAt: "", memberCount: 2 }];
    expect(withoutDeleted(rows, "x").map((r) => r.id)).toEqual(["y"]);
  });
});

describe("mock mode: delete, list, restore like the API", () => {
  const status = async (p: Promise<unknown>) => {
    try { await p; return 200; } catch (e) { return e instanceof ApiRequestError ? e.status : -1; }
  };

  it("owner only (403 in a room I don't own), a DM 403, a wrong name 400; then the room is gone and listed; restore brings it back", async () => {
    const before = await mockApi.listRooms();
    const mine = before.find((r) => r.name === "planter-sage")!;
    const notMine = before.find((r) => r.name === "workroom")!;
    const dm = before.find((r) => r.dm)!;
    expect(await status(mockApi.deleteRoom(notMine.id, "workroom"))).toBe(403);
    expect(await status(mockApi.deleteRoom(dm.id, dm.name))).toBe(403);
    expect(await status(mockApi.deleteRoom(mine.id, "Planter-Sage"))).toBe(400);
    const msgs = (await mockApi.listMessages(mine.id)).messages.length;

    const events: string[] = [];
    const off = mockApi.subscribe([mine.id], (ev) => events.push(`${ev.event}:${ev.roomId}`));
    expect(await status(mockApi.deleteRoom(mine.id, " planter-sage "))).toBe(200);
    off();
    expect(events).toContain(`room.deleted:${mine.id}`);
    expect((await mockApi.listRooms()).some((r) => r.id === mine.id)).toBe(false);
    expect(await status(mockApi.getRoom(mine.id))).toBe(404);
    const deleted = await mockApi.listDeletedRooms();
    expect(deleted.map((r) => r.id)).toEqual([mine.id]);
    expect(Date.parse(deleted[0].purgeAt) - Date.parse(deleted[0].deletedAt)).toBe(30 * 86_400_000);
    expect(deleted[0].memberCount).toBe(2);

    const back = await mockApi.restoreRoom(mine.id);
    expect(back.id).toBe(mine.id);
    expect((await mockApi.listRooms()).some((r) => r.id === mine.id)).toBe(true);
    expect((await mockApi.listMessages(mine.id)).messages.length).toBe(msgs);
    expect(await mockApi.listDeletedRooms()).toEqual([]);
    expect(await status(mockApi.restoreRoom(mine.id))).toBe(404); // a live room: same value
  });
});
