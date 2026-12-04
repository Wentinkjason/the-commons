// What: SPACES-SPEC TT1's shared rules (src/tables.ts): the two room kinds, a missing kind read as workspace, the one
// filter every web room list goes through (a workspace list never holds a table, a table list never a workspace room or
// a DM), and a table room's page address.
// Why: "a workspace list must never show a table and vice versa" is one rule; this pins it where every list reads it.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: a third room kind, TABLETOP-SPEC T2a's TableView.
import { describe, expect, it } from "vitest";
import { DICE_AT_A_TABLE, ROOM_KINDS, isRoomKind, roomKindOf, roomsOfKind, tableHref, type RoomKind } from "../src/index.js";

const rows: { id: string; kind?: RoomKind; dm?: boolean; tableId?: string }[] = [
  { id: "w1", kind: "workspace" },
  { id: "t1", kind: "table", tableId: "7KQ2M9AB" },
  { id: "dm", kind: "workspace", dm: true },
  { id: "old" }, // a list from before TT1 carries no kind: every room then was a workspace room
  { id: "t2", kind: "table", tableId: "ABCDEFGH" },
];

describe("room kinds (SPACES-SPEC TT1)", () => {
  it("two kinds, in the CHECK's order; isRoomKind refuses anything else", () => {
    expect(ROOM_KINDS).toEqual(["workspace", "table"]);
    for (const k of ROOM_KINDS) expect(isRoomKind(k)).toBe(true);
    for (const k of ["", "Table", "dm", null, undefined, 1]) expect(isRoomKind(k)).toBe(false);
  });

  it("roomsOfKind keeps the kinds apart and the order; a DM and a kind-less row are workspace", () => {
    expect(roomsOfKind(rows, "workspace").map((r) => r.id)).toEqual(["w1", "dm", "old"]);
    expect(roomsOfKind(rows, "table").map((r) => r.id)).toEqual(["t1", "t2"]);
    expect(roomKindOf({})).toBe("workspace");
  });

  it("tableHref: a table room's page by its short id; nothing for a workspace room or a table without its id", () => {
    expect(tableHref(rows[1])).toBe("/tabletop/7KQ2M9AB");
    expect(tableHref(rows[0])).toBeUndefined();
    expect(tableHref({ kind: "workspace", tableId: "7KQ2M9AB" })).toBeUndefined();
    expect(tableHref({ kind: "table" })).toBeUndefined();
  });

  it("the dice refusal's words (SPACES-SPEC 2.1)", () => {
    expect(DICE_AT_A_TABLE).toBe("Dice live at a table. Start one in TABLETOP.");
  });
});
