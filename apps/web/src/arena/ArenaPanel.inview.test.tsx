// @vitest-environment jsdom
// What: the coordinator's read of arena-anim-areaheal-390.png (2026-12-06): on a phone the action menu sits under the
// board, so pressing an action (HEALING CIRCLE, ATTACK...) left the pane scrolled to the button and the board mostly
// above the pane's top: the action played out of sight. After an action pressed from the menu, the board is brought
// back into the pane when less than 60% of it is in view (at once since 2026-12-23: a smooth scroll moved SKIP under a finger); left alone when
// it is in view. (Not a layout bug: the board keeps its height; tested by e2e/arena-anim.mjs's pictures too.)
// How to tell it works: `npm test -w apps/web`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { arenaView, currentUnit, legalFor, startArena, type ArenaState, type Room, type TableView } from "@commons/shared";

const calls = vi.hoisted(() => ({ act: 0 }));
vi.mock("../model/rules", () => ({ webgl2Available: () => true }));
vi.mock("./arena3d", () => ({
  createArena3D: () => ({
    show() {}, setMotion() {}, pauseAt() {}, resume() {}, view() {}, resize() {}, screenPoint: () => undefined, hexPoints: () => [],
    pickAt: () => ({ kind: "none" }), coveredPoint: () => undefined, figureAt: () => undefined, placed: () => [],
    marks: () => ({ lit: [], targets: [] }), stats: () => undefined, dispose() {},
  }),
}));
let tableNow: TableView;
vi.mock("../api/client", () => ({ api: { arenaAct: async () => { calls.act++; return tableNow; } } }));
const { ArenaPanel } = await import("./ArenaPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

const ME = "u1";
const room = { id: "r1", name: "Room", myRole: "member" } as unknown as Room;
let root: Root | undefined;
let host: HTMLDivElement;
let reduce = false;
beforeEach(() => {
  calls.act = 0;
  reduce = false;
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" ? reduce : false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  host.className = "arena-pane";
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function myTurnTable(): TableView {
  const draw = (n: number) => 19 % n;
  let s: ArenaState = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: ME } }], draw);
  // The knight's turn first, or played to it (monsters move on their own inside the engine).
  for (let i = 0; i < 5 && s.units[currentUnit(s)!].member?.id !== ME; i++) s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: ME } }], (n) => (19 + i) % n);
  expect(legalFor(s)).toBeDefined();
  return {
    id: "t1", roomId: "r1", name: "Table", visibility: "private", createdAt: "2026-12-06T00:00:00Z", status: "playing",
    seats: [{ member: { type: "user", id: ME }, characterName: "Mara", hero: "knight" }], order: [], round: 1, rev: 1, lastPlayedAt: "2026-12-06T00:00:00Z",
    arena: arenaView(s, { id: "a1", turnNumber: 1, startedBy: { type: "user", id: ME }, startedAt: "2026-12-06T00:00:00Z" }),
  } as unknown as TableView;
}

/** The pane at 420..844 on a 844-tall phone; the board's box where `boardTop` says (it is 380 tall). */
function layout(boardTop: number) {
  const rect = (top: number, h: number) => ({ top, bottom: top + h, left: 0, right: 390, width: 390, height: h, x: 0, y: top, toJSON() {} }) as DOMRect;
  host.getBoundingClientRect = () => rect(420, 424);
  const board = host.querySelector<HTMLElement>(".arena3d")!;
  board.getBoundingClientRect = () => rect(boardTop, 380);
  const spy = vi.fn();
  board.scrollIntoView = spy;
  Object.defineProperty(window, "innerHeight", { value: 844, configurable: true });
  return spy;
}

async function mountAndPress() {
  tableNow = myTurnTable();
  await act(async () => { root!.render(<ArenaPanel room={room} table={tableNow} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const press = async () => {
  await act(async () => { (host.querySelector('.arena-actions button[data-act="wait"]') as HTMLButtonElement).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
};

describe("the board back in view after an action pressed from the menu (390, the areaheal picture)", () => {
  // 2026-12-23 (round 3 of the pace): at once, no longer smoothly: a smooth scroll still running when the round's SKIP
  // appeared slid it away under a finger.
  it("scrolled so the board is mostly above the pane: brought back, centred, at once", async () => {
    await mountAndPress();
    const spy = layout(150); // 150..530: only 110 of its 380 px below the pane's top at 420
    await press();
    expect(calls.act).toBe(1);
    expect(spy).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  });
  it("in view: left alone", async () => {
    await mountAndPress();
    const spy = layout(440);
    await press();
    expect(spy).not.toHaveBeenCalled();
  });
  it("reduced motion: brought back at once", async () => {
    reduce = true;
    await mountAndPress();
    const spy = layout(100);
    await press();
    expect(spy).toHaveBeenCalledWith({ block: "center", behavior: "auto" });
  });
});
