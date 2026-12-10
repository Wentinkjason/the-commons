// @vitest-environment jsdom
// What: the board page (BoardView.tsx) in jsdom against the in-browser mock API, for Beta card #38: every card is
// draggable for a member; a drag over a column marks the column and the gap the card would land in; the drop sends
// the MOVE menu's intent (POST /cards/:id/move with a column and the card to land before, none for the end) and the
// card shows there; a drop that would change nothing shows no mark and sends nothing; a drag that did not start on a
// card (a file from the desktop) is left to the browser. The column's tools are one ⋮ menu (no row of buttons over the
// cards), and RENAME from it opens the column's name field. MOVE stays on every card. console.error is spied: no React
// warning. jsdom lays nothing out (every box is 0 high), so a pointer above 0 is "before the first card" and one
// below is "after the last" (card-drag.test.ts tests the gap rule with real boxes; e2e/board-drag.mjs with Chrome).
// How to tell it works: `npm test -w apps/web`. Stale when the mock's room r_hand goes or the board's classes change.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import type { BoardView as Board, Room } from "@commons/shared";
import { mockApi } from "../api/mock";
import { api } from "../api/client";
import { BoardView } from "./BoardView";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
let host: HTMLDivElement;
let errors: string[];
let room: Room;
let made: Board;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const settle = async (ms = 300) => { await act(async () => { await sleep(ms); }); };
async function until(cond: () => boolean, what: string, ms = 4000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await settle(50);
  }
}

const column = (name: string) => [...document.querySelectorAll<HTMLLIElement>(".board-col")].find((c) => c.querySelector(".col-name")?.textContent === name)!;
const titles = (name: string) => [...column(name).querySelectorAll(".card-chip-title")].map((e) => e.textContent);
const row = (title: string) => [...document.querySelectorAll<HTMLLIElement>(".col-card")].find((li) => li.querySelector(".card-chip-title")?.textContent === title)!;
/** A drag event as React reads it: a MouseEvent of the drag type (jsdom has no DragEvent), at height `y`. */
function fire(el: Element, type: string, y = 0): Event {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  act(() => { el.dispatchEvent(e); });
  return e;
}
/** The same for a drop or a click that writes: inside an async act until the mock has answered and the board drawn it. */
async function fireAndWait(el: Element, type: string, y = 0): Promise<Event> {
  const e = type === "click" ? new MouseEvent("click", { bubbles: true, cancelable: true }) : new MouseEvent(type, { bubbles: true, cancelable: true, clientY: y });
  await act(async () => { el.dispatchEvent(e); await sleep(400); });
  return e;
}

async function mount() {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(
    <MemoryRouter initialEntries={[`/r/${room.id}/board/${made.board.id}`]}>
      <BoardView room={room} boardId={made.board.id} members={[]} meId="u_jason" onOpenRooms={() => undefined} onOpenMembers={() => undefined} />
    </MemoryRouter>,
  ));
  await until(() => document.querySelectorAll(".col-card").length === 3, "the board's three cards");
}

beforeEach(async () => {
  errors = [];
  vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.map(String).join(" ")); });
  room = await mockApi.getRoom("r_hand");
  made = await mockApi.createBoard(room.id, { name: `Drag ${Math.random().toString(36).slice(2, 8)}` });
  const todo = made.columns[0].id;
  for (const title of ["One", "Two", "Three"]) await mockApi.createCard(made.board.id, { title, columnId: todo });
});
afterEach(async () => {
  act(() => root?.unmount());
  root = undefined;
  host?.remove();
  vi.restoreAllMocks();
  await mockApi.updateBoard(made.board.id, { archived: true }).catch(() => undefined); // the room's board cap
});

describe("the board, dragging (Beta card #38)", () => {
  it("drags a card to another column: the column and the gap are marked, the drop sends the menu's intent", async () => {
    await mount();
    expect(made.columns.map((c) => c.name)).toEqual(["To do", "Doing", "Done"]);
    const move = vi.spyOn(api, "moveCard");
    expect(row("One").getAttribute("draggable")).toBe("true");
    expect(row("One").querySelector("a.board-card")!.getAttribute("draggable")).toBe("false");
    fire(row("One"), "dragstart");
    expect(row("One").classList.contains("dragging")).toBe(true);
    const over = fire(column("Doing"), "dragover", 5);
    expect(over.defaultPrevented).toBe(true); // the column takes the drop
    expect(column("Doing").classList.contains("drop-target")).toBe(true);
    expect(column("Doing").querySelectorAll(".drop-before, .drop-after")).toHaveLength(0); // an empty column: no bar, the border says it
    await fireAndWait(column("Doing"), "drop", 5);
    expect(move).toHaveBeenCalledWith(row("One").dataset.cardId, { columnId: made.columns[1].id });
    await until(() => titles("Doing").join() === "One", "One in Doing");
    expect(titles("To do")).toEqual(["Two", "Three"]);
    // The marks go with the drop.
    expect(document.querySelector(".dragging, .drop-target, .drop-before, .drop-after")).toBeNull();
    const read = await mockApi.getBoard(made.board.id);
    expect(read.cards.find((k) => k.title === "One")!.columnId).toBe(made.columns[1].id);
    expect(errors).toEqual([]);
  });

  it("reorders inside a column: dropped above the first card it lands before it", async () => {
    await mount();
    const move = vi.spyOn(api, "moveCard");
    const firstId = row("One").dataset.cardId;
    fire(row("Three"), "dragstart");
    fire(column("To do"), "dragover", -5);
    // The bar is over One, the first card; nothing else carries one.
    expect(row("One").classList.contains("drop-before")).toBe(true);
    expect(document.querySelectorAll(".drop-before, .drop-after")).toHaveLength(1);
    await fireAndWait(column("To do"), "drop", -5);
    expect(move).toHaveBeenCalledWith(row("Three").dataset.cardId, { columnId: made.columns[0].id, before: firstId });
    await until(() => titles("To do").join() === "Three,One,Two", "Three on top");
    expect(errors).toEqual([]);
  });

  it("a drop that changes nothing shows no mark and sends nothing; dragend clears the marks", async () => {
    await mount();
    const move = vi.spyOn(api, "moveCard");
    fire(row("Three"), "dragstart");
    fire(column("To do"), "dragover", 5); // after the last card: where Three already is
    expect(column("To do").querySelector(".drop-before, .drop-after")).toBeNull();
    expect(column("To do").classList.contains("drop-target")).toBe(false);
    await fireAndWait(column("To do"), "drop", 5);
    await settle();
    expect(move).not.toHaveBeenCalled();
    fire(row("Two"), "dragstart");
    fire(column("Done"), "dragover", 5);
    expect(column("Done").classList.contains("drop-target")).toBe(true);
    fire(row("Two"), "dragend");
    expect(document.querySelector(".dragging, .drop-target, .drop-before, .drop-after")).toBeNull();
    expect(move).not.toHaveBeenCalled();
    expect(errors).toEqual([]);
  });

  it("a drag that did not start on a card is left to the browser", async () => {
    await mount();
    const move = vi.spyOn(api, "moveCard");
    const over = fire(column("Doing"), "dragover", 5);
    expect(over.defaultPrevented).toBe(false);
    const drop = fire(column("Doing"), "drop", 5);
    expect(drop.defaultPrevented).toBe(false);
    expect(column("Doing").classList.contains("drop-target")).toBe(false);
    expect(move).not.toHaveBeenCalled();
  });

  it("the column's tools are one ⋮ menu; RENAME from it opens the name field; MOVE stays on every card", async () => {
    await mount();
    expect(document.querySelector(".col-actions")).toBeNull();
    expect(document.querySelectorAll(".col-menu-btn")).toHaveLength(3);
    expect(document.querySelectorAll(".card-move-toggle")).toHaveLength(3);
    // Move right from the menu reorders the columns.
    act(() => column("To do").querySelector<HTMLButtonElement>(".col-menu-btn")!.click());
    const right = [...column("To do").querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === "Move right")!;
    await fireAndWait(right, "click");
    await until(() => [...document.querySelectorAll(".board-col .col-name")].map((e) => e.textContent).join() === "Doing,To do,Done", "To do moved right");
    const doing = column("Doing");
    act(() => doing.querySelector<HTMLButtonElement>('button[aria-label="Column tools: Doing"]')!.click());
    const rename = [...doing.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')].find((b) => b.textContent === "Rename")!;
    act(() => rename.click());
    expect(doing.querySelector(".col-rename input")).not.toBeNull();
    expect(doing.querySelector(".col-menu-btn")).toBeNull(); // the name field has the head while it is open
    expect(errors).toEqual([]);
  });
});
