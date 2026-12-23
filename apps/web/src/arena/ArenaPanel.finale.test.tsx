// @vitest-environment jsdom
// What: card #23 (4), the game-ending blow on the table's page (arena/ArenaPanel.tsx with arena/ArenaBoard.tsx; the 3D
// board stood in for, as ArenaBoard3d.test.tsx): an arena that ends LIVE keeps the same board mounted for its last blow
// (handed to the board exactly once), then the summary when the board says it has played, on SEE THE RESULT, on any
// key or press, or after FINALE_MAX_MS; a reconnect into an already-won arena shows the summary at once and plays
// nothing old; reduced motion shows it at once; a repeated view plays nothing twice; and the backlog never delays a
// legal turn (the action buttons and the board's picks come from the final state the moment it lands).
// 2026-12-23 (the owner: "as soon as I end my turn it's my turn again and everything in the arena teleports"): that last
// rule is turned round. The other units' turns now play first and my turn opens when they have (arena-pace.ts); the
// buttons still come from the final state, and the board's taps take the moment they show. The cap counts from when
// what was still to play has played.
// How to tell it works: `npm test -w apps/web`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  actHero, arenaView, cloneArena, currentUnit, legalFor, moveHero, startArena, type ArenaState, type Room, type TableView,
} from "@commons/shared";
import type { Arena3DOptions, Arena3DScene } from "./arena3d";
import type { AnimEvent } from "./arena-anim";

const stage = vi.hoisted(() => ({
  boards: [] as { opts: Arena3DOptions; shown: Arena3DScene[]; events: AnimEvent[][]; disposed: boolean }[],
}));
vi.mock("../model/rules", () => ({ webgl2Available: () => true }));
vi.mock("./arena3d", () => ({
  createArena3D: (_canvas: HTMLCanvasElement, opts: Arena3DOptions) => {
    const b = { opts, shown: [] as Arena3DScene[], events: [] as AnimEvent[][], disposed: false };
    stage.boards.push(b);
    return {
      show: (s: Arena3DScene, ev: AnimEvent[] = []) => { b.shown.push(s); b.events.push([...ev]); },
      setMotion() {}, pauseAt() {}, resume() {}, view() {}, resize() {}, screenPoint: () => undefined, hexPoints: () => [],
      pickAt: () => ({ kind: "none" }), coveredPoint: () => undefined, figureAt: () => undefined, placed: () => [],
      marks: () => ({ lit: [], targets: [] }), stats: () => undefined, dispose: () => { b.disposed = true; },
    };
  },
}));
const { ArenaPanel, FINALE_MAX_MS } = await import("./ArenaPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

let reduce = false;
let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  stage.boards.length = 0;
  reduce = false;
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" ? reduce : false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  vi.useRealTimers();
});

const ME = "u1";
const room = { id: "r1", name: "Room", myRole: "member" } as unknown as Room;
/** The knight (mine) alone against the Flooded Hall's monsters, every d20 a 20. */
function start(): { s: ArenaState; draw: (n: number) => number } {
  const draw = (n: number) => 19 % n;
  return { s: startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: ME } }], draw), draw };
}
const tableOf = (s: ArenaState, rev: number): TableView => ({
  id: "t1", roomId: "r1", name: "Table", visibility: "private", createdAt: "2026-12-06T00:00:00Z", status: "playing",
  seats: [{ member: { type: "user", id: ME }, characterName: "Mara", hero: "knight" }], order: [], round: 1, rev, lastPlayedAt: "2026-12-06T00:00:00Z",
  arena: arenaView(s, { id: "a1", turnNumber: rev, startedBy: { type: "user", id: ME }, startedAt: "2026-12-06T00:00:00Z" }),
} as unknown as TableView);
/** Play my turns (into reach, attack) until the game is one action from over: returns the state before that action. */
function nearlyWon(): { before: ArenaState; after: ArenaState } {
  const { s, draw } = start();
  for (let k = 0; k < 400; k++) {
    if (s.status !== "playing") throw new Error("ended early");
    const u = currentUnit(s)!;
    let legal = legalFor(s)!;
    if (!legal.attack.length) {
      const reach = legal.moves.find((m) => m.targets.length);
      if (reach) { moveHero(s, u, reach); legal = legalFor(s)!; }
    }
    const next = cloneArena(s);
    actHero(next, u, legal.attack.length ? "attack" : "wait", legal.attack[0], draw);
    if (next.status !== "playing") return { before: s, after: next };
    actHero(s, u, legal.attack.length ? "attack" : "wait", legal.attack[0], draw);
  }
  throw new Error("never ended");
}
async function render(t: TableView) {
  await act(async () => { root!.render(<ArenaPanel room={room} table={t} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const state = () => host.querySelector("[data-arena]")?.getAttribute("data-arena");

describe("card #23 (4): the game-ending blow", () => {
  it("a live end: the same board stays for the last blow (handed once), then the summary when it has played", async () => {
    const { before, after } = nearlyWon();
    await render(tableOf(before, 1));
    expect(state()).toBe("playing");
    expect(stage.boards).toHaveLength(1);
    await render(tableOf(after, 2));
    expect(state()).toBe("finale");
    expect(stage.boards).toHaveLength(1); // the same board, not a new one
    expect(stage.boards[0].disposed).toBe(false);
    const handed = stage.boards[0].events.flat();
    const finalBlows = handed.filter((e) => e.keep);
    expect(finalBlows.length).toBeGreaterThan(0);
    await render(tableOf(after, 2)); // the same view again
    expect(stage.boards[0].events.flat().filter((e) => e.keep)).toHaveLength(finalBlows.length); // exactly once
    await act(async () => { stage.boards[0].opts.onIdle?.(); });
    expect(state()).toBe(after.status);
    expect(host.querySelector("[data-summary]")).not.toBeNull();
  });
  it("SEE THE RESULT, any press, or the cap: the summary", async () => {
    const { before, after } = nearlyWon();
    await render(tableOf(before, 1));
    await render(tableOf(after, 2));
    await act(async () => { (host.querySelector('[data-act="summary"]') as HTMLButtonElement).click(); });
    expect(host.querySelector("[data-summary]")).not.toBeNull();
    // A second arena: a press skips.
    act(() => root?.unmount());
    root = createRoot(host);
    await render(tableOf(before, 1));
    await render(tableOf(after, 2));
    expect(state()).toBe("finale");
    await act(async () => { document.dispatchEvent(new Event("pointerdown")); });
    expect(host.querySelector("[data-summary]")).not.toBeNull();
    // The cap.
    act(() => root?.unmount());
    root = createRoot(host);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date", "performance"] });
    await act(async () => { root!.render(<ArenaPanel room={room} table={tableOf(before, 1)} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
    await act(async () => { root!.render(<ArenaPanel room={room} table={tableOf(after, 2)} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
    expect(state()).toBe("finale");
    // (The mocked 3D board never says it has played: the cap, from when the blow's queue has run out.)
    const blow = stage.boards[0].events.flat().reduce((t, e) => t + (e.kind === "walk" ? 1200 : 1500), 0);
    await act(async () => { vi.advanceTimersByTime(FINALE_MAX_MS + blow + 10); });
    expect(host.querySelector("[data-summary]")).not.toBeNull();
  });
  it("a reconnect into an already-won arena: the summary at once, nothing old played", async () => {
    const { after } = nearlyWon();
    await render(tableOf(after, 2));
    expect(state()).toBe(after.status);
    expect(stage.boards.flatMap((b) => b.events.flat())).toEqual([]);
  });
  it("reduced motion: the summary at once", async () => {
    reduce = true;
    const { before, after } = nearlyWon();
    await render(tableOf(before, 1));
    await render(tableOf(after, 2));
    expect(state()).toBe(after.status);
  });
  it("2026-12-23: the monsters' turns play before mine opens; then my actions are there and the board's taps take", async () => {
    const { s, draw } = start();
    // Monsters' turns come first or after mine; play until it is my turn with a long batch just landed.
    const before = cloneArena(s);
    const u = currentUnit(s)!;
    actHero(s, u, "wait", undefined, draw); // the monsters play a round: a long batch of walks and blows
    while (s.status === "playing" && s.units[currentUnit(s)!].member?.id !== ME) actHero(s, currentUnit(s)!, "wait", undefined, draw);
    expect(s.status).toBe("playing");
    await render(tableOf(before, 1));
    await render(tableOf(s, 2));
    expect(stage.boards[0].events.at(-1)!.length).toBeGreaterThan(0); // a backlog handed to the board
    expect(host.querySelector('.arena-actions button[data-act="wait"]')).toBeNull(); // my turn waits while it plays
    expect(host.querySelector(".arena-strip.mine")).toBeNull();
    expect(stage.boards[0].shown.at(-1)!.moves.length + stage.boards[0].shown.at(-1)!.targets.length).toBe(0);
    await act(async () => { (host.querySelector('button[data-act="skip"]') as HTMLButtonElement).click(); }); // or it plays out
    expect(host.querySelector('.arena-actions button[data-act="wait"]')).not.toBeNull(); // and my turn is open
    expect(host.querySelector(".arena-strip.mine")).not.toBeNull();
    expect(stage.boards[0].shown.at(-1)!.moves.length + stage.boards[0].shown.at(-1)!.targets.length).toBeGreaterThan(0);
  });
});
