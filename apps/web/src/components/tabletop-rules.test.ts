// What: SPACES-SPEC TT1's web rules (tabletop-rules.ts): dice only at a table (never a workspace room or a DM); a table
// room's workspace addresses go to its table page and nothing else is redirected; a table found by its short id in any
// case; the shell's lists read per kind (two calls, each naming its kind, the rows kept apart whatever an answer holds);
// WORK remembers workspace rooms only. And the mock: GET /rooms?kind= and GET /rooms/public?kind= keep the kinds apart,
// createTable makes a table room that lists only under TABLES, getTable's 404.
// Why: "a workspace list must never show a table and vice versa" (spec 2.3) and "onRoll by room kind" (2.1).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: T2a (turns), a third room kind.
import { describe, expect, it, vi } from "vitest";
import { TABLE_NOT_FOUND, roomsOfKind, type RoomSummary } from "@commons/shared";
import { diceShown, loadRoomLists, rememberable, tableRedirect, tableRoomOf } from "./tabletop-rules";
import { mockApi } from "../api/mock";

const work: RoomSummary = { id: "w1", name: "workroom", visibility: "private", unread: 0, kind: "workspace" };
const dm: RoomSummary = { id: "d1", name: "Sam", visibility: "private", unread: 0, kind: "workspace", dm: true };
const table: RoomSummary = { id: "t1", name: "The Sunken Library", visibility: "private", unread: 1, kind: "table", tableId: "7KQ2M9AB" };

describe("tabletop rules (SPACES-SPEC TT1)", () => {
  it("dice only at a table: never a workspace room, a DM, or a room with no kind", () => {
    expect(diceShown(table)).toBe(true);
    expect(diceShown(work)).toBe(false);
    expect(diceShown(dm)).toBe(false);
    expect(diceShown({})).toBe(false);
    expect(diceShown({ kind: "table", dm: true })).toBe(false);
  });

  it("a table room's /r/ addresses go to its table page; a workspace room's never move", () => {
    expect(tableRedirect("/r/t1", table)).toBe("/tabletop/7KQ2M9AB");
    expect(tableRedirect("/r/t1/board", table)).toBe("/tabletop/7KQ2M9AB");
    expect(tableRedirect("/r/t1/docs/abc", table)).toBe("/tabletop/7KQ2M9AB");
    expect(tableRedirect("/tabletop/7KQ2M9AB", table)).toBeUndefined();
    expect(tableRedirect("/r/w1", work)).toBeUndefined();
    expect(tableRedirect("/r/t1", undefined)).toBeUndefined();
    expect(tableRedirect("/r/t1", { ...table, tableId: undefined })).toBeUndefined();
  });

  it("tableRoomOf finds a table by its short id in any case, never a workspace room", () => {
    expect(tableRoomOf([work, table], "7kq2m9ab")?.id).toBe("t1");
    expect(tableRoomOf([work, table], "7KQ2M9AB")?.id).toBe("t1");
    expect(tableRoomOf([work, { ...work, tableId: "7KQ2M9AB" }], "7KQ2M9AB")).toBeUndefined();
    expect(tableRoomOf([work, table], "nope")).toBeUndefined();
    expect(tableRoomOf(undefined, "7KQ2M9AB")).toBeUndefined();
  });

  it("loadRoomLists asks once per kind and keeps the kinds apart even if an answer held the other kind", async () => {
    const listRooms = vi.fn(async (kind?: string) => (kind === "workspace" ? [work, dm, table] : [table, work]));
    const list = await loadRoomLists({ listRooms } as never);
    expect(listRooms.mock.calls.map((c) => c[0]).sort()).toEqual(["table", "workspace"]);
    expect(list.map((r) => r.id)).toEqual(["w1", "d1", "t1"]);
    expect(roomsOfKind(list, "workspace").map((r) => r.id)).toEqual(["w1", "d1"]);
  });

  it("WORK remembers a workspace room's /r/ address, never a table's", () => {
    expect(rememberable("/r/w1", work)).toBe(true);
    expect(rememberable("/r/w1/board", work)).toBe(true);
    expect(rememberable("/tabletop/7KQ2M9AB", table)).toBe(false);
    expect(rememberable("/r/t1", table)).toBe(false);
    expect(rememberable("/r/w1", undefined)).toBe(false);
  });
});

describe("the mock's room kinds (SPACES-SPEC TT1)", () => {
  it("lists by kind: WORK's never holds a table, TABLES' never a workspace room or a DM; public lists the same", async () => {
    const workspace = await mockApi.listRooms("workspace");
    const tables = await mockApi.listRooms("table");
    expect(workspace.some((r) => r.kind === "table")).toBe(false);
    expect(workspace.some((r) => r.dm)).toBe(true);
    expect(tables.map((r) => r.id)).toEqual(["r_table_sunken"]);
    expect(tables[0]).toMatchObject({ kind: "table", tableId: "7KQ2M9AB" });
    const browse = await mockApi.listPublicRooms({ limit: 100 });
    expect(browse.rooms.some((r) => r.tableId)).toBe(false);
    const open = await mockApi.listPublicRooms({ kind: "table", limit: 100 });
    expect(open.rooms.map((r) => [r.name, r.tableId, r.joined])).toEqual([["Open Road", "4F7HX2QD", false]]);
  });

  it("createTable makes a table room that lists only under TABLES; getTable reads it; an unknown id is 404", async () => {
    const t = await mockApi.createTable({ name: "Night Watch" });
    expect(t).toMatchObject({ name: "Night Watch", visibility: "private" });
    expect(t.id).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/);
    expect((await mockApi.listRooms("table")).map((r) => r.id)).toContain(t.roomId);
    expect((await mockApi.listRooms("workspace")).map((r) => r.id)).not.toContain(t.roomId);
    expect(await mockApi.getTable(t.id.toLowerCase())).toEqual(t);
    expect(await mockApi.getRoomTable(t.roomId)).toEqual(t);
    await expect(mockApi.getTable("ZZZZZZZZ")).rejects.toThrow(TABLE_NOT_FOUND);
  });
});
