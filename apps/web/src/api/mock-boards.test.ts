// What: the mock's boards (api/mock-boards.ts) follow B2a's rules: three default columns, one rev per change and none
// for a same-value write, the caps, a guest and a DM refused, the creator's rights, the archived board read-only,
// column moves answering the whole order, the last column kept, and board events to the room's listeners.
// Why: the board page is clicked through against the mock as against the API; a rule only one of them keeps would show
// a page that works in one and fails in the other.
// B4b (2026-12-03): the mock's move follows B4a (the last describe): the same place for the same intent, nothing
// written for a move that lands where the card is, the refusals, the rewrite of a column's keys with board.reset.
// Review fix (2026-12-03): the mock's one allocator (place()) follows the API's boards/card-keys.ts (the last describe):
// creates and restores keep keys within the limit and send board.reset when they rewrite, an archived card holds no
// place, the column delete carries live cards through the same allocator.
// B5 (2026-12-03): the mock's assignees follow the API's boards/assignees.ts (the last describe): a current member only,
// one 404 for anyone else, a guest refused, the archived 409s, ten a card, a repeat writing nothing, my cards.
// B6 (2026-12-03): the mock's comments follow the API's boards/comments.ts (the last describe): the text rule and its
// sentences, mentions by id (shape, 20, never myself, members only, a guest only the assignees and the creator), edit
// and delete rights, tombstones, the history, paging on seq, the card's count and rev, and the events.
// How to tell it works: `npm test -w apps/web`. What makes it stale: B2a's rules changing (change mock-boards.ts too).
import { describe, expect, it } from "vitest";
import {
  MAX_ASSIGNEES, MAX_BOARDS_PER_ROOM, MAX_COLUMNS_PER_BOARD, POSITION_KEY_MAX, isPositionKey, keysSpread,
  type Author, type RoomMember, type RoomRole,
} from "@commons/shared";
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

// PHASE3-SPEC B3b: the mock's cards follow B3a (apps/api/src/boards/cards.ts): numbers per board never reused, a rev per
// change, the version check, archive and restore, the column delete that carries cards, the history for owner and mods.
describe("mock boards follow TEMPLATES-SPEC T1: a board from a site template", () => {
  it("plan-a-build: its five columns, six cards #1..#6 at rev 1 made by me, next card #7; board.created then board.reset", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Our build", template: "plan-a-build" });
    expect(v.board.rev).toBe(1);
    expect(v.columns.map((c) => [c.name, c.done])).toEqual([["Ideas", false], ["Planned", false], ["Building", false], ["Testing", false], ["Done", true]]);
    const byNumber = [...v.cards].sort((a, b) => a.number - b.number);
    expect(byNumber.map((c) => c.number)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(byNumber.map((c) => v.columns.find((k) => k.id === c.columnId)!.name)).toEqual(["Planned", "Planned", "Planned", "Planned", "Planned", "Ideas"]);
    expect(v.cards.every((c) => c.rev === 1 && c.version === 1 && c.createdBy.id === jason.id)).toBe(true);
    expect((await api.getCard(byNumber[1].id)).body).toBe("- [ ] parts\n- [ ] tools we already have\n- [ ] what we need to buy, and where");
    expect(await api.getBoard(v.board.id)).toEqual(v);
    expect(events.map((e) => e.event)).toEqual(["board.created", "board.reset"]);
    expect(events[1].data).toEqual({ boardId: v.board.id, rev: 1 });
    expect((await api.createCard(v.board.id, { title: "by hand" })).number).toBe(7);
  });

  it("an unknown key is the API's sentence (unknown, empty, mis-cased), after the name and before the cap; nothing made", async () => {
    const { api, events } = setup();
    for (const template of ["nope", "", "Plan-A-Build"]) {
      await expect(api.createBoard("r1", { name: "x", template })).rejects.toMatchObject({ status: 400, message: "Unknown template. Pick one from the list." });
    }
    await expect(api.createBoard("r1", { name: " ", template: "nope" })).rejects.toMatchObject({ status: 400, message: "Board name can't be empty" });
    expect(await api.listBoards("r1")).toEqual([]);
    expect(events).toEqual([]);
  });

  it('no template is Blank, and so is "blank": To do, Doing, Done, no cards, no board.reset', async () => {
    const { api, events } = setup();
    for (const req of [{ name: "Plain" }, { name: "Blank", template: "blank" }]) {
      const v = await api.createBoard("r1", req);
      expect(v.columns.map((c) => [c.name, c.done])).toEqual([["To do", false], ["Doing", false], ["Done", true]]);
      expect(v.cards).toEqual([]);
      expect((await api.createCard(v.board.id, { title: "first" })).number).toBe(1);
    }
    expect(events.filter((e) => e.event === "board.reset")).toEqual([]);
  });
});

describe("mock cards follow the API's B3a rules", () => {
  it("create: the first column by default, numbers 1, 2, 3, the board's rev on the card, card.created to the room", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Cards" });
    const [todo, doing] = v.columns;
    const c1 = await api.createCard(v.board.id, { title: "  First ", body: "- [ ] a task" });
    expect(c1).toMatchObject({ number: 1, title: "First", body: "- [ ] a task", columnId: todo.id, version: 1, rev: 2, assignees: [] });
    const c2 = await api.createCard(v.board.id, { title: "Second", columnId: doing.id });
    expect([c2.number, c2.columnId, c2.rev]).toEqual([2, doing.id, 3]);
    const c3 = await api.createCard(v.board.id, { title: "Third" });
    expect(c3.position > c1.position).toBe(true);
    expect(events.filter((e) => e.event === "card.created").map((e) => e.data.number)).toEqual([1, 2, 3]);
    expect(events.find((e) => e.event === "card.created")!.data).not.toHaveProperty("body");
    expect((await api.getBoard(v.board.id)).cards.map((c) => c.number).sort()).toEqual([1, 2, 3]);
    expect((await api.getBoard(v.board.id)).board.rev).toBe(4);
    expect(await api.getCard(c1.id)).toEqual(c1);
    await api.archiveCard(c3.id);
    expect((await api.createCard(v.board.id, { title: "Fourth" })).number).toBe(4); // never reused
    for (const req of [{ title: "" }, { title: "   " }, { title: "x".repeat(201) }, { title: "a\nb" }, { title: "ok", body: "b".repeat(10_001) }, { title: "ok", columnId: "elsewhere" }]) {
      expect(await status(api.createCard(v.board.id, req)), JSON.stringify(req).slice(0, 40)).toBe(400);
    }
    expect(await status(api.getCard("nope"))).toBe(404);
  });

  it("edit: the version check (409 This card changed, reload it), same values spend nothing, card.updated with the new rev", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Cards" });
    const c = await api.createCard(v.board.id, { title: "Old" });
    const e = await api.updateCard(c.id, { version: 1, title: "New" });
    expect([e.title, e.version, e.rev]).toEqual(["New", 2, 3]);
    await expect(api.updateCard(c.id, { version: 1, body: "late" })).rejects.toMatchObject({ status: 409, message: "This card changed, reload it" });
    const same = await api.updateCard(c.id, { version: 2, title: " New " });
    expect([same.version, same.rev]).toEqual([2, 3]);
    expect(events.filter((x) => x.event === "card.updated").map((x) => x.data.rev)).toEqual([3]);
    expect(await status(api.updateCard(c.id, { version: 2 }))).toBe(400);
    // History: the replaced title, to the owner and mods only.
    expect(await status(api.cardHistory(c.id))).toBe(403); // a member
  });

  it("archive and restore: idempotent, off the board, restore at the end; archived list newest first; an archived card's edit 409", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Cards" });
    const [a, b] = [await api.createCard(v.board.id, { title: "A" }), await api.createCard(v.board.id, { title: "B" })];
    const arch = await api.archiveCard(a.id);
    expect(arch.archived).toBe(true);
    await api.archiveCard(a.id);
    expect(events.filter((x) => x.event === "card.updated")).toHaveLength(1);
    expect((await api.getBoard(v.board.id)).cards.map((c) => c.id)).toEqual([b.id]);
    expect((await api.listArchivedCards(v.board.id)).cards.map((c) => c.id)).toEqual([a.id]);
    expect(await status(api.updateCard(a.id, { version: 1, title: "x" }))).toBe(409);
    const back = await api.restoreCard(a.id);
    expect([back.archived, back.position > b.position]).toEqual([undefined, true]);
    const act = await api.cardActivity(a.id);
    expect(act.events.map((x) => x.kind)).toEqual(["card.restored", "card.archived", "card.created"]);
  });

  it("a column holding a card: 409 without moveTo; with it the card goes to the end of the other column, board.reset", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Cards" });
    const [todo, doing] = v.columns;
    const c = await api.createCard(v.board.id, { title: "Moving" });
    await api.archiveCard((await api.createCard(v.board.id, { title: "Archived, still in the column" })).id);
    expect(await status(api.deleteColumn(todo.id))).toBe(409);
    await api.deleteColumn(todo.id, doing.id);
    const moved = await api.getCard(c.id);
    expect([moved.columnId, moved.version]).toEqual([doing.id, 1]); // a move leaves version alone
    expect(events.at(-1)!.event).toBe("board.reset");
  });

  it("who may: a guest reads but can't make, edit or archive; the owner and a mod read the history", async () => {
    const roles: Record<string, RoomRole> = { u_jason: "owner" };
    let who = jason;
    const api = mockBoards({
      wait: async () => undefined, requireSession: () => undefined, emit: () => undefined,
      me: () => who, room: (id) => ({ id, myRole: roles[who.id] }),
    });
    const v = await api.createBoard("r1", { name: "Owner's" });
    const c = await api.createCard(v.board.id, { title: "Before" });
    await api.updateCard(c.id, { version: 1, title: "After", body: "new body" });
    const h = await api.cardHistory(c.id);
    expect(h.revisions.map((r) => [r.field, r.oldText])).toEqual([["title", "Before"], ["body", ""]]);
    who = { ...jason, id: "u_guest", name: "Guest" };
    roles.u_guest = "guest";
    expect((await api.getCard(c.id)).title).toBe("After");
    expect(await status(api.createCard(v.board.id, { title: "no" }))).toBe(403);
    expect(await status(api.updateCard(c.id, { version: 2, title: "no" }))).toBe(403);
    expect(await status(api.archiveCard(c.id))).toBe(403);
    expect(await status(api.cardHistory(c.id))).toBe(403);
  });
});

describe("mock cards follow the API's B4a rules: the move", () => {
  const order = async (api: ReturnType<typeof setup>["api"], boardId: string, columnId: string) =>
    (await api.getBoard(boardId)).cards.filter((c) => c.columnId === columnId).map((c) => c.title);

  it("to another column (the end), before a card, after a card; one rev each, card.updated, version untouched, the activity row", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Moves" });
    const [todo, doing] = v.columns;
    const a = await api.createCard(v.board.id, { title: "A" });
    const b = await api.createCard(v.board.id, { title: "B" });
    const c = await api.createCard(v.board.id, { title: "C" });
    const moved = await api.moveCard(a.id, { columnId: doing.id });
    expect([moved.columnId, moved.version, moved.rev]).toEqual([doing.id, 1, 5]);
    await api.moveCard(b.id, { columnId: doing.id, before: a.id });
    await api.moveCard(c.id, { columnId: doing.id, after: b.id });
    expect(await order(api, v.board.id, doing.id)).toEqual(["B", "C", "A"]);
    await api.moveCard(a.id, { columnId: doing.id, before: b.id, after: c.id }); // before wins when it is there
    expect(await order(api, v.board.id, doing.id)).toEqual(["A", "B", "C"]);
    expect(await order(api, v.board.id, todo.id)).toEqual([]);
    expect((await api.getBoard(v.board.id)).board.rev).toBe(8);
    const updates = events.filter((e) => e.event === "card.updated");
    expect(updates.map((e) => [e.data.title, e.data.columnId, e.data.rev])).toEqual([["A", doing.id, 5], ["B", doing.id, 6], ["C", doing.id, 7], ["A", doing.id, 8]]);
    expect(updates.every((e) => !("body" in e.data))).toBe(true);
    expect((await api.cardActivity(a.id)).events.map((e) => [e.kind, e.data])).toEqual([
      ["card.moved", { fromColumnId: doing.id, toColumnId: doing.id }],
      ["card.moved", { fromColumnId: todo.id, toColumnId: doing.id }],
      ["card.created", { columnId: todo.id }],
    ]);
  });

  it("a stale hint lands at the end; a move that lands where the card is spends nothing and sends nothing", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Moves" });
    const [todo, doing] = v.columns;
    const a = await api.createCard(v.board.id, { title: "A" });
    const b = await api.createCard(v.board.id, { title: "B" });
    const c = await api.createCard(v.board.id, { title: "C" });
    const d = await api.createCard(v.board.id, { title: "D", columnId: doing.id });
    await api.moveCard(a.id, { columnId: todo.id, before: d.id }); // D is in another column
    expect(await order(api, v.board.id, todo.id)).toEqual(["B", "C", "A"]);
    await api.moveCard(b.id, { columnId: todo.id, after: "gone" });
    expect(await order(api, v.board.id, todo.id)).toEqual(["C", "A", "B"]);
    const rev = (await api.getBoard(v.board.id)).board.rev;
    const sent = events.length;
    for (const req of [
      { columnId: todo.id }, { columnId: todo.id, after: a.id }, { columnId: todo.id, before: "gone" }, { columnId: todo.id, before: "gone", after: a.id },
    ]) {
      const same = await api.moveCard(b.id, req);
      expect([same.rev, same.position]).toEqual([(await api.getCard(b.id)).rev, (await api.getCard(b.id)).position]);
    }
    await api.moveCard(c.id, { columnId: todo.id, before: a.id });
    // An archived card between two live ones is not a place.
    await api.archiveCard(a.id);
    const mid = (await api.getBoard(v.board.id)).board.rev;
    const midSent = events.length;
    await api.moveCard(b.id, { columnId: todo.id, after: c.id });
    await api.moveCard(c.id, { columnId: todo.id, before: b.id });
    await api.moveCard(b.id, { columnId: todo.id, before: a.id }); // the archived card as a hint: a card that left
    expect((await api.getBoard(v.board.id)).board.rev).toBe(mid);
    expect(events.length).toBe(midSent);
    expect(mid).toBe(rev + 1); // only the archive wrote
    expect(sent).toBe(midSent - 1);
  });

  it("refusals in the API's order and words: 400 column or hint, 404, 403 guest, 409 archived board or card", async () => {
    const rooms: Record<string, { myRole: RoomRole }> = { r1: { myRole: "member" } };
    const { api } = setup(rooms);
    const v = await api.createBoard("r1", { name: "Moves" });
    const other = await api.createBoard("r1", { name: "Other" });
    const [, doing] = v.columns;
    const a = await api.createCard(v.board.id, { title: "A" });
    const gone = await api.createCard(v.board.id, { title: "Gone" });
    await expect(api.moveCard(a.id, { columnId: other.columns[0].id })).rejects.toMatchObject({ status: 400, message: "columnId must name a column on this board" });
    await expect(api.moveCard(a.id, { columnId: "" })).rejects.toMatchObject({ status: 400, message: "columnId must name a column on this board" });
    await expect(api.moveCard(a.id, { columnId: doing.id, before: "" })).rejects.toMatchObject({ status: 400, message: "before and after must be card ids" });
    await expect(api.moveCard(a.id, { columnId: doing.id, after: 7 as never })).rejects.toMatchObject({ status: 400 });
    await expect(api.moveCard("nope", { columnId: doing.id })).rejects.toMatchObject({ status: 404, message: "Card not found" });
    await api.archiveCard(gone.id);
    await expect(api.moveCard(gone.id, { columnId: doing.id })).rejects.toMatchObject({ status: 409, message: "This card is archived" });
    rooms.r1.myRole = "guest";
    await expect(api.moveCard(a.id, { columnId: other.columns[0].id })).rejects.toMatchObject({ status: 403, message: "You can't change boards or docs in this room" });
    rooms.r1.myRole = "owner";
    await api.updateBoard(v.board.id, { archived: true });
    await expect(api.moveCard(a.id, { columnId: doing.id })).rejects.toMatchObject({ status: 409, message: "This board is archived" });
    await expect(api.moveCard(gone.id, { columnId: doing.id })).rejects.toMatchObject({ status: 409, message: "This board is archived" });
  });

  it("many inserts into one gap: keys stay within the limit; a rewrite gives the column fresh keys, one rev, and board.reset", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Gap" });
    const [todo, doing] = v.columns;
    const first = await api.createCard(v.board.id, { title: "first", columnId: doing.id });
    const last = await api.createCard(v.board.id, { title: "last", columnId: doing.id });
    const want = [first.title, last.title];
    let resets = 0;
    for (let i = 0; i < 300; i++) {
      const c = await api.createCard(v.board.id, { title: `gap ${i}`, columnId: todo.id });
      const sent = events.length;
      const moved = await api.moveCard(c.id, { columnId: doing.id, before: last.id });
      want.splice(want.length - 1, 0, c.title);
      const now = (await api.getBoard(v.board.id)).cards.filter((x) => x.columnId === doing.id);
      expect(now.map((x) => x.title), `insert ${i}`).toEqual(want);
      expect(now.every((x) => x.position.length <= POSITION_KEY_MAX), `insert ${i}`).toBe(true);
      expect(new Set(now.map((x) => x.position)).size).toBe(now.length);
      const fresh = events.slice(sent).map((e) => e.event);
      if (fresh.includes("board.reset")) {
        resets++;
        expect(fresh).toEqual(["card.updated", "board.reset"]);
        expect(events.at(-1)!.data).toEqual({ boardId: v.board.id, rev: moved.rev });
        expect(now.map((x) => x.position)).toEqual(keysSpread(now.length));
        expect(now.every((x) => x.rev === moved.rev)).toBe(true);
      } else {
        expect(fresh).toEqual(["card.updated"]);
      }
    }
    expect(resets).toBeGreaterThanOrEqual(1);
  });
});

// Review fix 2026-12-03 (apps/api/src/boards/card-keys.ts, and place() in the mock): one allocator for every write of
// a card's key, and an archived card holds no place.
describe("mock cards follow the API's key rules: one allocator, archived cards hold no place", () => {
  /** After a write: the column's live cards are `want`, on valid keys within the limit, no two on one key. */
  async function check(api: ReturnType<typeof setup>["api"], boardId: string, columnId: string, want: string[], at: string) {
    const now = (await api.getBoard(boardId)).cards.filter((x) => x.columnId === columnId);
    expect(now.map((x) => x.id), at).toEqual(want);
    expect(now.every((x) => isPositionKey(x.position) && x.position.length <= POSITION_KEY_MAX), at).toBe(true);
    expect(new Set(now.map((x) => x.position)).size, at).toBe(now.length);
    return now;
  }

  it("300 creates into one column, then 300 rounds of create, archive, restore: keys within the limit, board.reset for each rewrite", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Keys" });
    let id = v.board.id;
    const doing = v.columns[1];
    const shelved = await api.createCard(id, { title: "shelved", columnId: doing.id });
    const archived = await api.archiveCard(shelved.id);
    const want: string[] = [];
    const resets = { create: 0, restore: 0 };
    const wrote = async (first: "card.created" | "card.updated", rev: number, columnId: string, sent: number, at: string) => {
      const now = await check(api, id, columnId, want, at);
      const fresh = events.slice(sent).map((e) => e.event);
      if (!fresh.includes("board.reset")) {
        expect(fresh, at).toEqual([first]);
        return;
      }
      expect(fresh, at).toEqual([first, "board.reset"]);
      expect(events.at(-1)!.data, at).toEqual({ boardId: id, rev });
      expect(now.map((x) => x.position), at).toEqual(keysSpread(now.length));
      expect(now.every((x) => x.rev === rev), at).toBe(true);
      resets[first === "card.created" ? "create" : "restore"]++;
    };
    for (let i = 0; i < 300; i++) {
      const sent = events.length;
      const c = await api.createCard(id, { title: `c ${i}`, columnId: doing.id });
      want.push(c.id);
      await wrote("card.created", c.rev, doing.id, sent, `create ${i}`);
    }
    expect(resets.create).toBeGreaterThanOrEqual(1);
    // The archived card in that column was never rewritten: its key, rev and time are its archive's.
    expect(await api.getCard(shelved.id)).toEqual(archived);
    // Rounds on a second board (a board holds 500 live cards): a new card, then the column's first card archived and
    // restored (it lands at the end).
    const second = await api.createBoard("r1", { name: "Rounds" });
    id = second.board.id;
    const todo = second.columns[0];
    want.length = 0;
    for (let i = 0; i < 300; i++) {
      let sent = events.length;
      const c = await api.createCard(id, { title: `r ${i}`, columnId: todo.id });
      want.push(c.id);
      await wrote("card.created", c.rev, todo.id, sent, `round ${i} create`);
      const first = want.shift()!;
      await api.archiveCard(first);
      sent = events.length;
      const back = await api.restoreCard(first);
      want.push(first);
      await wrote("card.updated", back.rev, todo.id, sent, `round ${i} restore`);
    }
    expect(resets.create + resets.restore).toBeGreaterThanOrEqual(3);
  });

  it("restore lands after the last LIVE card; an archived card may share a live card's key; a move ignores archived cards", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Live only" });
    const id = v.board.id;
    const [todo] = v.columns;
    const [a, b, c] = [await api.createCard(id, { title: "a" }), await api.createCard(id, { title: "b" }), await api.createCard(id, { title: "c" })];
    await api.archiveCard(c.id); // the column's last card, on its highest key
    await api.archiveCard(a.id);
    const backA = await api.restoreCard(a.id);
    await check(api, id, todo.id, [b.id, a.id], "restore a");
    expect(backA.position).toBe(c.position); // the key an append after b gives: the one c holds in the archive
    expect((await api.listArchivedCards(id)).cards.map((x) => [x.id, x.position])).toEqual([[c.id, c.position]]);
    const d = await api.createCard(id, { title: "d" });
    expect(d.position > backA.position).toBe(true);
    await api.moveCard(d.id, { columnId: todo.id, before: a.id });
    await check(api, id, todo.id, [b.id, d.id, a.id], "move d");
    const rev = (await api.getBoard(id)).board.rev;
    await api.moveCard(a.id, { columnId: todo.id, before: c.id }); // an archived card is not there: the end, where a is
    expect((await api.getBoard(id)).board.rev).toBe(rev);
    const sent = events.length;
    const backC = await api.restoreCard(c.id);
    await check(api, id, todo.id, [b.id, d.id, a.id, c.id], "restore c");
    expect(backC.position > backA.position).toBe(true);
    expect(events.slice(sent).map((e) => e.event)).toEqual(["card.updated"]);
  });

  it("a column deleted with moveTo: live cards join the end of the live cards, archived ones change column and keep their key", async () => {
    const { api, events } = setup();
    const v = await api.createBoard("r1", { name: "Carry" });
    const id = v.board.id;
    const [todo, doing] = v.columns;
    const stay = await api.createCard(id, { title: "stay", columnId: doing.id });
    const [x, y, z] = [await api.createCard(id, { title: "x" }), await api.createCard(id, { title: "y" }), await api.createCard(id, { title: "z" })];
    const shelved = await api.archiveCard(y.id);
    const sent = events.length;
    await api.deleteColumn(todo.id, doing.id);
    expect(events.slice(sent).map((e) => e.event)).toEqual(["board.updated", "board.reset"]);
    const now = await check(api, id, doing.id, [stay.id, x.id, z.id], "carried");
    expect([now[0].position, now[0].rev]).toEqual([stay.position, stay.rev]); // no rewrite: what was there is untouched
    const moved = await api.getCard(y.id);
    expect([moved.columnId, moved.position, moved.archived, moved.rev]).toEqual([doing.id, shelved.position, true, now[1].rev]);
  });
});

describe("mock assignees follow the API's B5 rules", () => {
  const member = (type: "user" | "agent", id: string, name: string): RoomMember =>
    ({ type, id, name, role: "member", isAgent: type === "agent", ...(type === "agent" ? { ownerName: "Jason", ownerId: "u_jason" } : {}) });
  const sam = member("user", "u_sam", "Sam");
  const ren = member("agent", "a_ren", "Ren");
  function world(rooms: Record<string, { dm?: boolean; myRole: RoomRole }> = { r1: { myRole: "member" }, r2: { myRole: "member" } }) {
    const events: { event: string; roomId: string; data: any }[] = [];
    let clock = Date.parse("2026-12-03T10:00:00Z");
    const members: Record<string, RoomMember[]> = { r1: [member("user", "u_jason", "Jason"), sam, ren], r2: [member("user", "u_jason", "Jason")] };
    const api = mockBoards({
      wait: async () => undefined, requireSession: () => undefined, me: () => jason,
      room: (id) => { const r = rooms[id]; if (!r) throw new Error("not found"); return { id, ...r }; },
      members: (id) => members[id] ?? [],
      emit: (event, roomId, data) => events.push({ event, roomId, data }),
      now: () => (clock += 1000),
    });
    return { api, events, rooms, members };
  }

  it("assign and unassign a member: one rev each, card.updated, an activity row, version untouched; a repeat writes nothing", async () => {
    const { api, events } = world();
    const v = await api.createBoard("r1", { name: "Plan" });
    const card = await api.createCard(v.board.id, { title: "Hand it over" });
    events.length = 0;
    const one = await api.assignCard(card.id, "user", "u_sam");
    expect(one.assignees).toEqual([{ type: "user", id: "u_sam", name: "Sam", isAgent: false }]);
    expect([one.rev, one.version]).toEqual([card.rev + 1, card.version]);
    const two = await api.assignCard(card.id, "agent", "a_ren");
    expect(two.assignees.map((a) => [a.name, a.isAgent, a.ownerName])).toEqual([["Sam", false, undefined], ["Ren", true, "Jason"]]);
    const again = await api.assignCard(card.id, "user", "u_sam"); // a repeat
    expect([again.rev, again.updatedAt]).toEqual([two.rev, two.updatedAt]);
    const off = await api.unassignCard(card.id, "user", "u_sam");
    expect(off.assignees.map((a) => a.name)).toEqual(["Ren"]);
    expect((await api.unassignCard(card.id, "user", "u_sam")).rev).toBe(off.rev); // not on it: nothing written
    expect(events.map((e) => [e.event, e.data.rev, e.data.assignees.length])).toEqual([
      ["card.updated", card.rev + 1, 1], ["card.updated", card.rev + 2, 2], ["card.updated", card.rev + 3, 1],
    ]);
    expect(events.every((e) => !("body" in e.data))).toBe(true);
    expect((await api.getBoard(v.board.id)).board.rev).toBe(card.rev + 3);
    expect((await api.cardActivity(card.id)).events.map((e) => [e.kind, e.data])).toEqual([
      ["card.unassigned", { memberType: "user", memberId: "u_sam" }],
      ["card.assigned", { memberType: "agent", memberId: "a_ren" }],
      ["card.assigned", { memberType: "user", memberId: "u_sam" }],
      ["card.created", { columnId: card.columnId }],
    ]);
  });

  it("refusals in the API's order and words: the card's 404, No such member, a guest's 403, the archived 409s, ten a card", async () => {
    const { api, rooms, members } = world();
    const v = await api.createBoard("r1", { name: "Plan" });
    const card = await api.createCard(v.board.id, { title: "Rules" });
    const said = async (p: Promise<unknown>) => p.then(() => "", (e: { status: number; message: string }) => `${e.status} ${e.message}`);
    expect(await said(api.assignCard("nope", "user", "u_sam"))).toBe("404 Card not found");
    for (const [type, id] of [["user", "u_stranger"], ["robot", "u_sam"], ["agent", "u_sam"], ["user", ""]] as const) {
      expect(await said(api.assignCard(card.id, type as "user", id))).toBe("404 No such member");
      expect(await said(api.unassignCard(card.id, type as "user", id))).toBe("404 No such member");
    }
    rooms.r1.myRole = "guest";
    expect(await said(api.assignCard(card.id, "user", "u_stranger"))).toBe("404 No such member"); // the member's 404 first
    expect(await said(api.assignCard(card.id, "user", "u_sam"))).toBe("403 You can't change boards or docs in this room");
    expect(await said(api.unassignCard(card.id, "user", "u_sam"))).toBe("403 You can't change boards or docs in this room");
    rooms.r1.myRole = "member";
    await api.assignCard(card.id, "user", "u_sam");
    await api.archiveCard(card.id);
    expect(await said(api.assignCard(card.id, "agent", "a_ren"))).toBe("409 This card is archived");
    expect(await said(api.unassignCard(card.id, "user", "u_sam"))).toBe("409 This card is archived");
    await api.restoreCard(card.id);
    await api.updateBoard(v.board.id, { archived: true });
    expect(await said(api.assignCard(card.id, "agent", "a_ren"))).toBe("409 This board is archived");
    await api.updateBoard(v.board.id, { archived: false });
    // Ten a card; someone already on it still answers; someone who left the room but is on the card can be taken off.
    for (let i = 0; i < MAX_ASSIGNEES; i++) members.r1.push(member("user", `u_x${i}`, `Extra ${i}`));
    for (let i = 0; i < MAX_ASSIGNEES - 1; i++) await api.assignCard(card.id, "user", `u_x${i}`);
    expect(await said(api.assignCard(card.id, "agent", "a_ren"))).toBe(`409 A card holds at most ${MAX_ASSIGNEES} assignees`);
    expect((await api.assignCard(card.id, "user", "u_sam")).assignees).toHaveLength(MAX_ASSIGNEES);
    members.r1 = members.r1.filter((m) => m.id !== "u_sam");
    expect(await said(api.assignCard(card.id, "user", "u_sam"))).toBe("404 No such member");
    expect((await api.unassignCard(card.id, "user", "u_sam")).assignees).toHaveLength(MAX_ASSIGNEES - 1);
    expect(await said(api.unassignCard(card.id, "user", "u_sam"))).toBe("404 No such member");
  });

  it("my cards: assigned to me, live, on a live board, in a room I am in; newest change first; one room on request", async () => {
    const { api, rooms } = world();
    const [b1, b2] = [await api.createBoard("r1", { name: "One" }), await api.createBoard("r1", { name: "Shelved" })];
    const b3 = await api.createBoard("r2", { name: "Elsewhere" });
    const [first, second, archived] = [
      await api.createCard(b1.board.id, { title: "first" }), await api.createCard(b1.board.id, { title: "second" }),
      await api.createCard(b1.board.id, { title: "archived" }),
    ];
    const shelved = await api.createCard(b2.board.id, { title: "on a shelved board" });
    const elsewhere = await api.createCard(b3.board.id, { title: "elsewhere" });
    const notMine = await api.createCard(b1.board.id, { title: "Sam's" });
    for (const c of [first, second, archived, shelved, elsewhere]) await api.assignCard(c.id, "user", "u_jason");
    await api.assignCard(notMine.id, "user", "u_sam");
    await api.archiveCard(archived.id);
    await api.updateBoard(b2.board.id, { archived: true });
    await api.updateCard(first.id, { version: 1, body: "touched last" });
    expect((await api.myCards()).map((c) => c.title)).toEqual(["first", "elsewhere", "second"]);
    expect((await api.myCards("r1")).map((c) => c.title)).toEqual(["first", "second"]);
    expect((await api.myCards("r2")).map((c) => c.title)).toEqual(["elsewhere"]);
    expect("body" in (await api.myCards())[0]).toBe(false);
    expect(await status(api.myCards("nowhere"))).toBe(404);
    delete rooms.r2; // I left that room
    expect((await api.myCards()).map((c) => c.title)).toEqual(["first", "second"]);
  });
});

describe("mock comments follow the API's B6 rules", () => {
  const member = (type: "user" | "agent", id: string, name: string, role: RoomRole = "member"): RoomMember =>
    ({ type, id, name, role, isAgent: type === "agent", ...(type === "agent" ? { ownerName: "Jason", ownerId: "u_jason" } : {}) });
  const sam = member("user", "u_sam", "Sam");
  const ren = member("agent", "a_ren", "Ren");
  const samAuthor: Author = { type: "user", id: "u_sam", name: "Sam", isAgent: false };
  function world(myRole: RoomRole = "member", who: Author = jason) {
    const events: { event: string; roomId: string; data: any }[] = [];
    let clock = Date.parse("2026-12-03T10:00:00Z");
    let me = who;
    const rooms: Record<string, { myRole: RoomRole }> = { r1: { myRole } };
    const api = mockBoards({
      wait: async () => undefined, requireSession: () => undefined, me: () => me,
      room: (id) => { const r = rooms[id]; if (!r) throw new Error("not found"); return { id, ...r }; },
      members: () => [member("user", "u_jason", "Jason"), sam, ren],
      emit: (event, roomId, data) => events.push({ event, roomId, data }),
      now: () => (clock += 1000),
    });
    return { api, events, rooms, as: (a: Author, role: RoomRole) => { me = a; rooms.r1.myRole = role; } };
  }
  const said = async (p: Promise<unknown>) => p.then(() => "ok", (e: { status: number; message: string }) => `${e.status} ${e.message}`);
  async function card(w: ReturnType<typeof world>) {
    const v = await w.api.createBoard("r1", { name: "Plan" });
    return { board: v, card: await w.api.createCard(v.board.id, { title: "Talked about" }) };
  }

  it("post: the comment back, its mentions kept as ids, one rev for the card with its count, comment.created then card.updated", async () => {
    const w = world();
    const { card: k } = await card(w);
    w.events.length = 0;
    const made = await w.api.postCardComment(k.id, { body: "  over to you  ", mentions: [{ type: "agent", id: "a_ren" }, { type: "user", id: "u_sam" }] });
    expect(made).toMatchObject({ cardId: k.id, roomId: "r1", seq: 1, body: "over to you", author: jason, mentions: [{ type: "agent", id: "a_ren" }, { type: "user", id: "u_sam" }] });
    expect(made).not.toHaveProperty("editedAt");
    expect(w.events.map((e) => e.event)).toEqual(["comment.created", "card.updated"]);
    expect(w.events[0].data).toEqual(made);
    expect(w.events[1].data).toMatchObject({ id: k.id, rev: k.rev + 1, commentCount: 1, version: k.version, updatedAt: k.updatedAt });
    const two = await w.api.postCardComment(k.id, { body: "and again" });
    expect(two).not.toHaveProperty("mentions");
    expect((await w.api.getCard(k.id)).commentCount).toBe(2);
    expect((await w.api.getBoard(k.boardId)).cards[0].commentCount).toBe(2);
    expect((await w.api.listCardComments(k.id)).comments.map((c) => c.body)).toEqual(["and again", "over to you"]); // newest first
  });

  it("post refusals, in the API's words and order: the card, the text, the mentions, archived, then the members", async () => {
    const w = world();
    const { board, card: k } = await card(w);
    expect(await said(w.api.postCardComment("nope", { body: "" }))).toBe("404 Card not found");
    for (const empty of ["", "   ", "\u200b"]) expect(await said(w.api.postCardComment(k.id, { body: empty }))).toBe("400 Comment is empty");
    expect(await said(w.api.postCardComment(k.id, { body: "x".repeat(4001) }))).toBe("400 Comments max out at 4000 characters");
    expect(await said(w.api.postCardComment(k.id, { body: `  ${"x".repeat(4000)}  ` }))).toBe("ok");
    expect(await said(w.api.postCardComment(k.id, { body: `cmn_${"0".repeat(12)}_${"a".repeat(43)}` }))).toBe("400 Text can't carry an agent key. Take it out and try again.");
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: "all" as never }))).toMatch(/^400 mentions: a list of/);
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: [{ type: "user", id: "u_sam", name: "Sam" } as never] }))).toBe("400 Unknown field: mentions[0].name");
    const many = Array.from({ length: 21 }, (_, i) => ({ type: "user" as const, id: `u${i}` }));
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: many }))).toBe("400 mentions: at most 20");
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: [{ type: "user", id: "u_jason" }] }))).toBe("400 You can't mention yourself");
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: [{ type: "user", id: "u_stranger" }] }))).toBe("400 Not in this room: u_stranger");
    await w.api.archiveCard(k.id);
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: [{ type: "user", id: "u_stranger" }] }))).toBe("409 This card is archived");
    await w.api.restoreCard(k.id);
    await w.api.updateBoard(board.board.id, { archived: true });
    expect(await said(w.api.postCardComment(k.id, { body: "x" }))).toBe("409 This board is archived");
    expect((await w.api.listCardComments(k.id)).comments).toHaveLength(1); // only the 4000-character one was written
  });

  it("a guest comments; its mentions reach only the card's assignees and creator, and are not kept", async () => {
    const w = world();
    const { card: k } = await card(w); // Jason made the card
    await w.api.assignCard(k.id, "agent", "a_ren");
    w.as(samAuthor, "guest");
    expect(await said(w.api.postCardComment(k.id, { body: "plain" }))).toBe("ok");
    const made = await w.api.postCardComment(k.id, { body: "to the two I may name", mentions: [{ type: "user", id: "u_jason" }, { type: "agent", id: "a_ren" }] });
    expect(made).not.toHaveProperty("mentions");
    await w.api.unassignCard(k.id, "agent", "a_ren").catch(() => undefined); // a guest can't work: Ren stays assigned
    w.as(jason, "member");
    await w.api.unassignCard(k.id, "agent", "a_ren");
    w.as(samAuthor, "guest");
    expect(await said(w.api.postCardComment(k.id, { body: "x", mentions: [{ type: "agent", id: "a_ren" }] }))).toBe("400 Guests can mention only this card's assignees and creator");
    expect(await said(w.api.moveCard(k.id, { columnId: "anything" }))).toBe("403 You can't change boards or docs in this room"); // comments, cannot move
  });

  it("edit: mine only, the same text writes nothing, the replaced text kept, comment.edited and no rev; never removed or archived", async () => {
    const w = world();
    const { card: k } = await card(w);
    const made = await w.api.postCardComment(k.id, { body: "first words", mentions: [{ type: "user", id: "u_sam" }] });
    const rev = (await w.api.getCard(k.id)).rev;
    w.events.length = 0;
    expect(await w.api.editCardComment(made.id, "  first words ")).toEqual(made); // the same text
    expect(w.events).toEqual([]);
    const edited = await w.api.editCardComment(made.id, "second words");
    expect(edited).toMatchObject({ id: made.id, body: "second words", mentions: [{ type: "user", id: "u_sam" }] });
    expect(typeof edited.editedAt).toBe("string");
    expect(w.events.map((e) => e.event)).toEqual(["comment.edited"]);
    expect((await w.api.getCard(k.id)).rev).toBe(rev);
    expect(await said(w.api.editCardComment(made.id, " "))).toBe("400 Comment is empty (delete it instead)");
    expect(await said(w.api.editCardComment("nope", "x"))).toBe("404 Comment not found");
    w.as(samAuthor, "owner");
    expect(await said(w.api.editCardComment(made.id, "not mine"))).toBe("403 You can only edit your own comments");
    expect((await w.api.cardCommentHistory(made.id)).revisions.map((r) => [r.field, r.oldText, r.cause])).toEqual([["body", "first words", "edit"]]);
    w.as(jason, "member");
    expect(await said(w.api.cardCommentHistory(made.id))).toBe("403 Only the room owner or a mod can read a comment's history");
    await w.api.archiveCard(k.id);
    expect(await said(w.api.editCardComment(made.id, "after the archive"))).toBe("409 This card is archived");
    await w.api.deleteCardComment(made.id); // removing is still allowed on an archived card
    expect(await said(w.api.editCardComment(made.id, "after the delete"))).toBe("409 That comment was deleted");
  });

  it("delete: mine, or anyone's for the owner and mods; a tombstone; one rev and the count; a repeat writes nothing", async () => {
    const w = world();
    const { card: k } = await card(w);
    const mine = await w.api.postCardComment(k.id, { body: "mine", mentions: [{ type: "agent", id: "a_ren" }] });
    const other = await w.api.postCardComment(k.id, { body: "also mine" });
    w.as(samAuthor, "member");
    expect(await said(w.api.deleteCardComment(mine.id))).toBe("403 Only the author, the room owner or a mod can delete this");
    w.as(samAuthor, "mod");
    const rev = (await w.api.getCard(k.id)).rev;
    w.events.length = 0;
    await w.api.deleteCardComment(mine.id);
    expect(w.events.map((e) => e.event)).toEqual(["comment.deleted", "card.updated"]);
    expect(w.events[0].data).toEqual({ id: mine.id, cardId: k.id, roomId: "r1", seq: mine.seq, author: jason, body: "", createdAt: mine.createdAt, deleted: true });
    expect(w.events[1].data).toMatchObject({ rev: rev + 1, commentCount: 1 });
    await w.api.deleteCardComment(mine.id); // a repeat
    expect(w.events).toHaveLength(2);
    expect((await w.api.listCardComments(k.id)).comments.map((c) => [c.body, c.deleted === true])).toEqual([["also mine", false], ["", true]]);
    expect((await w.api.cardCommentHistory(mine.id)).revisions.map((r) => [r.oldText, r.cause, r.by.id])).toEqual([["mine", "delete", "u_sam"]]);
    w.as(jason, "member");
    await w.api.deleteCardComment(other.id);
    expect(await w.api.getCard(k.id)).not.toHaveProperty("commentCount"); // none left: the field is gone
  });

  it("paging: newest first on seq, `before` a seq, 50 by default, no comment twice", async () => {
    const w = world();
    const { card: k } = await card(w);
    for (let i = 1; i <= 55; i++) await w.api.postCardComment(k.id, { body: `n${i}` });
    const first = await w.api.listCardComments(k.id);
    expect([first.comments.length, first.hasMore, first.comments[0].body, first.comments[49].body]).toEqual([50, true, "n55", "n6"]);
    const rest = await w.api.listCardComments(k.id, { before: String(first.comments[49].seq), limit: 50 });
    expect([rest.comments.map((c) => c.body), rest.hasMore]).toEqual([["n5", "n4", "n3", "n2", "n1"], false]);
    expect(await said(w.api.listCardComments("nope"))).toBe("404 Card not found");
  });
});
