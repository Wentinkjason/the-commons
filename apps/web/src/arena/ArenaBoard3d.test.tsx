// @vitest-environment jsdom
// What: the arena's 3D | FLAT board (arena/ArenaBoard.tsx) with the 3D board itself stood in for (arena3d.ts needs
// WebGL; e2e/arena.mjs drives the real one): review card #14's rulings. 2: in 3D the flat map stays in the page as the
// hidden twin (the .sr-only clip, no aria-hidden on the way to it) and its live line says each move. 3: WebGL that won't
// start, and the context lost mid-turn, both give the FLAT map (never a dead canvas), and a tap waiting for CONFIRM is
// dropped, never sent. 5: on a coarse pointer a 3D tap waits for CONFIRM for an attack and a heal as for a move; a mouse
// sends at once. 7: the flat map's target ring pulses only on my turn (only then is anything a target), never under
// reduced motion, never in the hidden twin; and the twin's hiding is Profiles.css's .sr-only, declaration for
// declaration.
// How to tell it works: `npm test -w apps/web`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { arenaView, cloneArena, legalFor, moveHero, startArena, type ArenaLegal, type ArenaState, type ArenaView } from "@commons/shared";
import type { Arena3DOptions, Arena3DScene } from "./arena3d";
import { HexMap } from "./HexMap";

const stage = vi.hoisted(() => ({
  boards: [] as { opts: Arena3DOptions; shown: Arena3DScene[]; disposed: boolean }[],
  failToStart: false,
}));
vi.mock("../model/rules", () => ({ webgl2Available: () => true }));
vi.mock("./arena3d", () => ({
  createArena3D: (_canvas: HTMLCanvasElement, opts: Arena3DOptions) => {
    if (stage.failToStart) throw new Error("no WebGL context after all");
    const b = { opts, shown: [] as Arena3DScene[], disposed: false };
    stage.boards.push(b);
    return {
      show: (s: Arena3DScene) => { b.shown.push(s); }, view() {}, resize() {}, screenPoint: () => undefined, hexPoints: () => [],
      pickAt: () => ({ kind: "none" }), coveredPoint: () => undefined, figureAt: () => undefined, placed: () => [],
      marks: () => ({ lit: [], targets: [] }), stats: () => undefined, dispose: () => { b.disposed = true; },
    };
  },
}));
const { ArenaBoard } = await import("./ArenaBoard");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

let coarse = false;
let root: Root | undefined;
beforeEach(() => {
  stage.boards.length = 0;
  stage.failToStart = false;
  coarse = false;
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: q === "(pointer: coarse)" ? coarse : false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
});
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

/** The Flooded Hall, the knight (mine, u1) first, Ren's cleric second; units 2.. Goblin 1, Goblin 2, Ogre, Archer. */
function fixture(): ArenaState {
  const faces = [19, 0, 0, 0, 0, 0];
  let i = 0;
  return startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: "u1" } }, { kind: "cleric", name: "Wren", member: { type: "agent", id: "a1" } }],
    (n) => (i < faces.length ? faces[i++] % n : 0));
}
const viewOf = (s: ArenaState): ArenaView => arenaView(s, { id: "a", turnNumber: 1, startedBy: { type: "user", id: "u1" }, startedAt: "2026-12-05T20:00:00Z" });

async function mount(view: ArenaView, legal: ArenaLegal, extra: { healing?: boolean; onMove?: (q: number, r: number) => void; onTarget?: (u: number) => void } = {}) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const render = async (v: ArenaView, l: ArenaLegal | undefined) => {
    await act(async () => { root!.render(<ArenaBoard arena={v} legal={l} {...extra} />); });
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); // the import() of the 3D board
  };
  await render(view, legal);
  return { host, render };
}
const confirmText = (host: HTMLElement) => host.querySelector(".arena-confirm-q")?.textContent;
const click = async (el: Element | null) => { await act(async () => { (el as HTMLElement).click(); }); };

describe("the 3D board's taps (rule 5: CONFIRM on a coarse pointer for every pick)", () => {
  it("a move, an attack and a heal each wait for CONFIRM on a phone; UNDO sends nothing", async () => {
    coarse = true;
    const s = fixture();
    const legal = legalFor(s)!;
    const withTargets: ArenaLegal = { ...legal, attack: [3], heal: [1] };
    const onMove = vi.fn();
    const onTarget = vi.fn();
    const { host, render } = await mount(viewOf(s), withTargets, { onMove, onTarget });
    expect(host.querySelector(".arena-board")?.getAttribute("data-mode")).toBe("3d");
    const board = stage.boards[0];
    const mv = legal.moves[0];
    await act(async () => { board.opts.onPick({ kind: "move", q: mv.q, r: mv.r }); });
    expect(confirmText(host)).toMatch(/^Move Mara here, \d steps?/);
    await click(host.querySelector('[data-confirm="undo"]'));
    expect(host.querySelector(".arena-confirm")).toBeNull();
    await act(async () => { board.opts.onPick({ kind: "target", unit: 3 }); });
    expect(confirmText(host)).toBe("Attack Goblin 2?");
    expect(onTarget).not.toHaveBeenCalled();
    await click(host.querySelector('[data-confirm="yes"]'));
    expect(onTarget).toHaveBeenCalledWith(3);
    // HEAL picked: the ringed heroes are the targets, and a heal waits too.
    await act(async () => { root!.render(<ArenaBoard arena={viewOf(s)} legal={withTargets} healing onMove={onMove} onTarget={onTarget} />); });
    await act(async () => { board.opts.onPick({ kind: "target", unit: 1 }); });
    expect(confirmText(host)).toBe("Heal Wren?");
    await click(host.querySelector('[data-confirm="yes"]'));
    expect(onTarget).toHaveBeenLastCalledWith(1);
    expect(onMove).not.toHaveBeenCalled();
    void render;
  });
  it("a mouse sends a pick at once, as FLAT; a pick that isn't lit or a target sends nothing", async () => {
    const s = fixture();
    const legal: ArenaLegal = { ...legalFor(s)!, attack: [3] };
    const onMove = vi.fn();
    const onTarget = vi.fn();
    const { host } = await mount(viewOf(s), legal, { onMove, onTarget });
    const board = stage.boards[0];
    await act(async () => { board.opts.onPick({ kind: "target", unit: 3 }); });
    expect(onTarget).toHaveBeenCalledWith(3);
    await act(async () => { board.opts.onPick({ kind: "target", unit: 4 }); }); // not in reach
    await act(async () => { board.opts.onPick({ kind: "move", q: 99, r: 99 }); }); // not lit
    expect(onTarget).toHaveBeenCalledTimes(1);
    expect(onMove).not.toHaveBeenCalled();
    expect(host.querySelector(".arena-confirm")).toBeNull();
  });
});

describe("rule 3: the 3D board gone, FLAT and never a dead canvas", () => {
  it("the context lost mid-turn: the FLAT map, the waiting CONFIRM dropped and never sent; 3D again draws a fresh board", async () => {
    coarse = true;
    const s = fixture();
    const legal = legalFor(s)!;
    const onMove = vi.fn();
    const { host } = await mount(viewOf(s), legal, { onMove });
    const board = stage.boards[0];
    const mv = legal.moves[0];
    await act(async () => { board.opts.onPick({ kind: "move", q: mv.q, r: mv.r }); });
    expect(host.querySelector(".arena-confirm")).not.toBeNull();
    await act(async () => { board.opts.onContextLost(); });
    expect(host.querySelector(".arena-board")?.getAttribute("data-mode")).toBe("flat");
    expect(host.querySelector(".arena3d")).toBeNull();
    expect(host.querySelector(".arena-confirm")).toBeNull();
    expect(host.querySelector(".arena-note")?.textContent).toMatch(/^The 3D map stopped/);
    expect(board.disposed).toBe(true);
    // The FLAT map's lit hexes are buttons again, and nothing was sent.
    expect(host.querySelectorAll(".hexmap polygon.lit").length).toBe(legal.moves.length);
    expect(onMove).not.toHaveBeenCalled();
    await click(host.querySelector('.arena-tools button[data-view3d="3d"]'));
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    expect(stage.boards).toHaveLength(2);
    expect(host.querySelector(".arena-board")?.getAttribute("data-mode")).toBe("3d");
  });
  it("WebGL that won't start after all: the FLAT map with the reason said", async () => {
    stage.failToStart = true;
    const s = fixture();
    const { host } = await mount(viewOf(s), legalFor(s)!);
    expect(host.querySelector(".arena-board")?.getAttribute("data-mode")).toBe("flat");
    expect(host.querySelector(".arena-note")?.textContent).toBe("The 3D map wouldn't start here, so it's flat for now.");
    expect(host.querySelector(".hexmap-box")).not.toBeNull();
  });
});

describe("rule 2: the hidden flat map", () => {
  it("stays in the page under the 3D board, nothing aria-hidden on the way to it, and its live line says each move", async () => {
    const s = fixture();
    const legal = legalFor(s)!;
    const { host, render } = await mount(viewOf(s), legal);
    const twin = host.querySelector(".arena3d .arena-sr[data-twin='flat']")!;
    expect(twin.querySelector(".hexmap")).not.toBeNull();
    for (let e: Element | null = twin; e; e = e.parentElement) expect(e.getAttribute("aria-hidden"), e.className).toBeNull();
    const said = twin.querySelector("[data-said]")!;
    expect(said.getAttribute("aria-live")).toBe("polite");
    // Mara moves: the line names the hex as the flat map's buttons do.
    const mv = legal.moves[legal.moves.length - 1];
    const next = cloneArena(s);
    expect(moveHero(next, 0, { q: mv.q, r: mv.r })).toBeNull();
    await render(viewOf(next), legalFor(next));
    expect(said.textContent).toBe(`Mara moved to q ${mv.q}, r ${mv.r}.`);
  });
  // (Its hiding, the .sr-only clip declaration for declaration, is read from the CSS in arena-css.test.ts.)
});

describe("rule 7: the flat map's target ring pulses only on my turn, never under reduced motion, never unseen", () => {
  it("no target ring when it isn't my turn; ringed when it is", async () => {
    const s = fixture();
    const host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => { root!.render(<HexMap arena={viewOf(s)} />); });
    expect(host.querySelectorAll(".token.target")).toHaveLength(0);
    await act(async () => { root!.render(<HexMap arena={viewOf(s)} legal={{ ...legalFor(s)!, attack: [3] }} />); });
    expect([...host.querySelectorAll(".token.target")].map((e) => e.getAttribute("data-unit"))).toEqual(["3"]);
  });
  // (Arena.css: the pulse is the ring's alone, off under reduced motion and in the twin: arena-css.test.ts.)
});
