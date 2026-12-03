// What: the mock's boards (api/mock-boards.ts) follow B2a's rules: three default columns, one rev per change and none
// for a same-value write, the caps, a guest and a DM refused, the creator's rights, the archived board read-only,
// column moves answering the whole order, the last column kept, and board events to the room's listeners.
// Why: the board page is clicked through against the mock as against the API; a rule only one of them keeps would show
// a page that works in one and fails in the other.
// How to tell it works: `npm test -w apps/web`. What makes it stale: B2a's rules changing (change mock-boards.ts too).
import { describe, expect, it } from "vitest";
import { MAX_BOARDS_PER_ROOM, MAX_COLUMNS_PER_BOARD, type Author, type RoomRole } from "@commons/shared";
import { mockBoards } from "./mock-boards";

const jason: Author = { type: "user", id: "u_jason", name: "Jason", isAgent: false };

function setup(rooms: Record<string, { dm?: boolean; myRole: RoomRole }> = { r1: { myRole: "member" } }, me = jason) {
  const events: { event: string; roomId: string; data: any }[] = [];
  const api = mockBoards({
    wait: async () => undefined,
    requireSession: () => undefined,
    me: () => me,
    room: (id) => { const r = rooms[id]; if (!r) throw new Error("not found"); return { id, ...r }; },
    emit: (event, roomId, data) => events.push({ event, roomId, data }),
  });
  return { api, events, rooms };
}

const status = async (p: Promise<unknown>) => p.then(() => 0, (e: { status: number }) => e.status);

describe("mock boards follow the API's B2a rules", () => {
  it("a new board: three columns (Done last, done), rev 1, board.created to the room", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "  Plan ", description: "words" });
    expect(v.board).toMatchObject({ name: "Plan", description: "words", rev: 1, roomId: "r1" });
    expect(v.columns.map((c) => [c.name, c.done])).toEqual([["To do", false], ["Doing", false], ["Done", true]]);
    expect(events.map((e) => e.event)).toEqual(["board.created"]);
    expect(await api.listBoards("r1")).toHaveLength(1);
    expect(await status(api.listBoards("nowhere"))).toBe(404);
  });

  it("columns: add before/after, rename, done, move (the whole order), delete; one rev each; same values spend none", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Plan" });
    const [todo, doing, done] = v.columns;
    const later = await api.addColumn(v.board.id, { name: "Later", after: done.id });
    await api.addColumn(v.board.id, { name: "Ideas", before: todo.id });
    await api.updateColumn(doing.id, { name: "In progress" });
    await api.updateColumn(doing.id, { name: "In progress" }); // same value
    const order = await api.moveColumn(todo.id, { after: later.id });
    expect(order.map((c) => c.name)).toEqual(["Ideas", "In progress", "Done", "Later", "To do"]);
    await api.moveColumn(todo.id, { after: later.id }); // lands where it is
    await api.deleteColumn(later.id);
    const now = await api.getBoard(v.board.id);
    expect(now.board.rev).toBe(1 + 5);
    expect(now.columns.map((c) => c.name)).toEqual(["Ideas", "In progress", "Done", "To do"]);
    expect(events.filter((e) => e.event === "board.updated").map((e) => e.data.board.rev)).toEqual([2, 3, 4, 5, 6]);
    expect(await status(api.moveColumn(todo.id, {}))).toBe(400);
    expect(await status(api.addColumn(v.board.id, { name: "x", before: "elsewhere" }))).toBe(400);
    expect(await status(api.deleteColumn(todo.id, todo.id))).toBe(400);
  });

  it("caps: 20 live boards, 12 columns; the last column stays", async () => {
    const { api } = setup();
    for (let i = 0; i < MAX_BOARDS_PER_ROOM; i++) await api.createBoard("r1", { name: `B${i}` });
    expect(await status(api.createBoard("r1", { name: "one more" }))).toBe(409);
    const v = await api.getBoard((await api.listBoards("r1"))[0].id);
    for (let i = 3; i < MAX_COLUMNS_PER_BOARD; i++) await api.addColumn(v.board.id, { name: `C${i}` });
    expect(await status(api.addColumn(v.board.id, { name: "13th" }))).toBe(409);
    const cols = (await api.getBoard(v.board.id)).columns;
    for (const c of cols.slice(1)) await api.deleteColumn(c.id);
    expect(await status(api.deleteColumn(cols[0].id))).toBe(409);
  });

  it("who may: a guest and a DM are refused; another member may not rename someone else's board; archived is read-only", async () => {
    const guest = setup({ r1: { myRole: "guest" }, d: { dm: true, myRole: "member" } });
    expect(await status(guest.api.createBoard("r1", { name: "x" }))).toBe(403);
    expect(await status(guest.api.createBoard("d", { name: "x" }))).toBe(403);
    const mine = setup();
    const v = await mine.api.createBoard("r1", { name: "Mine" });
    expect(await status(mine.api.createBoard("r1", { name: "" }))).toBe(400);
    await mine.api.updateBoard(v.board.id, { archived: true }); // rev 2
    expect(await status(mine.api.addColumn(v.board.id, { name: "x" }))).toBe(409);
    expect(await status(mine.api.updateBoard(v.board.id, { name: "x" }))).toBe(409);
    // A restore with a rename in the same call is one write: one rev, as the API counts it.
    const back = await mine.api.updateBoard(v.board.id, { archived: false, name: "Back" });
    expect(back).toMatchObject({ name: "Back", rev: 3 });
    expect(await status(mine.api.updateBoard(v.board.id, {}))).toBe(400);
    expect(await status(mine.api.createBoard("r1", { name: "a\nb" }))).toBe(400);
    expect(await status(mine.api.createBoard("r1", { name: "x".repeat(81) }))).toBe(400);
  });

  it("the creator's rights: a member who didn't make the board can't rename it; a mod can", async () => {
    const roles: Record<string, RoomRole> = { u_jason: "member", u_sam: "member" };
    let who = jason;
    const api = mockBoards({
      wait: async () => undefined, requireSession: () => undefined, emit: () => undefined,
      me: () => who, room: (id) => ({ id, myRole: roles[who.id] }),
    });
    const v = await api.createBoard("r1", { name: "Jason's" });
    who = { ...jason, id: "u_sam", name: "Sam" };
    expect(await status(api.updateBoard(v.board.id, { name: "Sam's now" }))).toBe(403);
    await api.addColumn(v.board.id, { name: "Sam's column" }); // columns: any member who may work
    roles.u_sam = "mod";
    expect((await api.updateBoard(v.board.id, { name: "Mod's call" })).name).toBe("Mod's call");
  });
});
