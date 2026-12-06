// @vitest-environment jsdom
// What: the arena's 3D | FLAT switch (arena/ArenaBoard.tsx) where WebGL 2 doesn't start (jsdom, as a phone that can't
// draw 3D): FLAT is the flat map exactly as before (its lit hexes and targets the same buttons), 3D is offered but off
// with the reason said, and the flat map's keyboard hex is reported to the 3D board only when it asks (onFocusHex).
// How to tell it works: `npm test -w apps/web`. The 3D board itself is in e2e/arena.mjs (it needs WebGL).
// What makes it stale: the switch's words, the flat map's classes.
import { afterEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { arenaView, legalFor, startArena, type ArenaView } from "@commons/shared";
import { ArenaBoard } from "./ArenaBoard";
import { HexMap } from "./HexMap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
// jsdom has no ResizeObserver; the flat map measures its box with one.
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };
// A browser with no WebGL 2 (jsdom has no canvas at all; this keeps it from logging that).
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
  vi.restoreAllMocks();
});

/** An arena on the Flooded Hall whose first turn is a hero's (dice fixed so the knight rolls highest). */
function heroTurn(): { view: ArenaView; legal: NonNullable<ReturnType<typeof legalFor>> } {
  const faces = [19, 0, 0, 0, 0, 0, 0];
  let i = 0;
  const s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: "u1" } }, { kind: "cleric", name: "Wren", member: { type: "agent", id: "a1" } }],
    (n) => (i < faces.length ? faces[i++] % n : 0));
  const legal = legalFor(s);
  if (!legal) throw new Error("the first turn isn't a hero's");
  const view = arenaView(s, { id: "a", turnNumber: 1, startedBy: { type: "user", id: "u1" }, startedAt: "2026-12-05T20:00:00Z" });
  return { view, legal };
}

async function mount(node: JSX.Element) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  return host;
}

describe("the arena's 3D | FLAT switch with no WebGL", () => {
  it("shows the flat map as before, 3D off with the reason, and no hidden twin", async () => {
    const { view, legal } = heroTurn();
    const onMove = vi.fn();
    const host = await mount(<ArenaBoard arena={view} legal={legal} onMove={onMove} />);
    const board = host.querySelector(".arena-board")!;
    expect(board.getAttribute("data-mode")).toBe("flat");
    const [b3d, flat] = [...host.querySelectorAll(".arena-tools .seg button")] as HTMLButtonElement[];
    expect(b3d.textContent).toBe("3D");
    expect(b3d.disabled).toBe(true);
    expect(flat.getAttribute("aria-pressed")).toBe("true");
    expect(host.querySelector(".arena-note")?.textContent).toBe("This device can't draw 3D here, so the map is flat.");
    expect(host.querySelector(".arena-sr")).toBeNull();
    expect(host.querySelector(".arena3d")).toBeNull();
    // The flat map's lit hexes are the engine's moves, each a button that moves there.
    const lit = [...host.querySelectorAll(".hexmap polygon.lit")];
    expect(lit.map((p) => p.getAttribute("data-hex")).sort()).toEqual(legal.moves.map((m) => `${m.q},${m.r}`).sort());
    await act(async () => { (lit[0] as unknown as HTMLElement).dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    const [q, r] = lit[0].getAttribute("data-hex")!.split(",").map(Number);
    expect(onMove).toHaveBeenCalledWith(q, r);
    // No 3D board is reported to the browser check, only the mode.
    expect(window.__commonsArena?.mode).toBe("flat");
  });
  it("the flat map tells the 3D board its keyboard hex only when asked", async () => {
    const { view, legal } = heroTurn();
    const seen: (string | undefined)[] = [];
    const host = await mount(<HexMap arena={view} legal={legal} onFocusHex={(k) => seen.push(k)} />);
    const lit = host.querySelector(".hexmap polygon.lit") as unknown as SVGElement;
    await act(async () => { lit.dispatchEvent(new FocusEvent("focusin", { bubbles: true })); lit.dispatchEvent(new FocusEvent("focusout", { bubbles: true })); });
    expect(seen).toEqual([lit.getAttribute("data-hex"), undefined]);
    act(() => root?.unmount());
    // Without the prop: no focus handlers at all (the flat map as it was).
    const plain = await mount(<HexMap arena={view} legal={legal} />);
    const p = plain.querySelector(".hexmap polygon.lit") as unknown as SVGElement;
    expect(() => p.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))).not.toThrow();
  });
});
