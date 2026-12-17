// @vitest-environment jsdom
// What: a boss on the FLAT map and the unit card (arena/BossArt.tsx, card #8): its 32x32 look about 1.5 hexes tall with
// its feet on its own hex; the art drawn after the lit hexes and before the units, taking no tap, with each lit hex it
// overlaps outlined over it (30% across the boss's own pixels); its own hex its token (ring, bar, a hit polygon, no 16x16 picture); the look following the
// view (phase 3, dazed); a regular's token as before; the unit card showing the boss's look and nothing for a regular.
// Why: the art must never take another hex's tap, and FLAT is the board a phone without WebGL plays on.
// How to tell it works: `npx vitest run src/arena/BossArt.test.tsx` in apps/web; e2e/arena-boss-art.mjs in a browser.
// What makes it stale: HexMap's layers or classes, BOSS_FLAT_TALL, the unit card's markup.
import { afterEach, describe, expect, it } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { BOSS_LOOKS, arenaView, hexKey, legalFor, startArena, type ArenaView, type BossKind } from "@commons/shared";
import { ArenaBoard } from "./ArenaBoard";
import { BOSS_FLAT_FOOT, BOSS_FLAT_TALL, LIT_OVER_BOSS, bossArtBox, bossCardLook, lookAnchor } from "./BossArt";
import { HexMap } from "./HexMap";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };
HTMLCanvasElement.prototype.getContext = (() => null) as unknown as HTMLCanvasElement["getContext"];
// jsdom draws nothing, so it has no screen matrix (BossLayer's mark card asks for one on a tap); every browser has it.
SVGSVGElement.prototype.getScreenCTM ??= () => null;

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
  localStorage.clear();
});

/**
 * A hero's turn on the Flooded Hall with its first monster made a boss (the Undertow unless asked), standing next to the
 * knight's lit hexes, and the view's boss its own, up, in `phase`.
 */
function bossTurn(kind: BossKind = "undertow", phase: 1 | 2 | 3 = 1, effects?: ArenaView["units"][number]["effects"]) {
  const faces = [19, 0, 0, 0, 0, 0, 0];
  let i = 0;
  const s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: "u1" } }], (n) => (i < faces.length ? faces[i++] % n : 0));
  const legal = legalFor(s)!;
  const view = arenaView(s, { id: "a", turnNumber: 1, startedBy: { type: "user", id: "u1" }, startedAt: "2026-12-17T09:00:00Z" });
  const b = view.units.findIndex((u) => u.side === "monster");
  // Stand it next to a lit hex, so the art overlaps one.
  const lit = legal.moves[0];
  view.units[b] = { ...view.units[b], kind, name: kind, hp: 18, q: lit.q, r: lit.r + 1, ...(effects ? { effects } : {}) };
  view.boss = { kind, status: "up", unit: b, phase, turn: 1, beat: 0, marks: [], seq: 0 };
  return { view, legal, b };
}

async function mount(node: JSX.Element) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root!.render(node); });
  return host;
}

describe("a boss drawn big", () => {
  it("stands on its own hex about 1.5 hexes tall, its feet's middle on the hex's middle", () => {
    const rows = BOSS_LOOKS.cairnking.base;
    const { foot, mid } = lookAnchor(rows);
    expect(foot).toBe(31);
    expect(mid).toBe(16);
    const b = bossArtBox(rows, 100, 200, 30);
    expect(b.h).toBeCloseTo(30 * BOSS_FLAT_TALL);
    expect(b.h / (2 * 30)).toBeGreaterThan(1.4); // a hex is 2 sizes corner to corner
    expect(b.h / (2 * 30)).toBeLessThan(1.6);
    expect(b.y + b.h).toBeCloseTo(200 + 30 * BOSS_FLAT_FOOT); // its feet just above its HP bar
    expect(b.x + (b.w * mid) / 32).toBeCloseTo(100);
    // Corvin's feet are left of his grid's middle (the torch is on the right): his feet still on the hex's middle.
    const c = lookAnchor(BOSS_LOOKS.corvin.base);
    expect(c.mid).toBeLessThan(16);
    expect(bossArtBox(BOSS_LOOKS.corvin.base, 100, 200, 30).x + (30 * BOSS_FLAT_TALL * c.mid) / 32).toBeCloseTo(100);
  });

  it("FLAT: the art after the lit hexes and before the units, taking no tap; its own hex its token; a regular as before", async () => {
    const { view, legal, b } = bossTurn();
    const host = await mount(<HexMap arena={view} legal={legal} />);
    const svg = host.querySelector("svg.hexmap")!;
    const art = svg.querySelector("[data-boss-art]")!;
    expect(art.getAttribute("data-boss-art")).toBe(String(b));
    expect(art.getAttribute("data-look")).toBe("base");
    expect(art.getAttribute("viewBox")).toBe("0 0 32 32");
    expect(art.closest(".boss-art")?.getAttribute("aria-hidden")).toBe("true");
    // Layer order: every lit hex before the art, every unit after it.
    const all = [...svg.querySelectorAll(".lit, [data-boss-art], .token")];
    const at = all.indexOf(art);
    expect(all.slice(0, at).every((e) => e.classList.contains("lit"))).toBe(true);
    expect(all.slice(at + 1).every((e) => e.classList.contains("token"))).toBe(true);
    // A lit hex the art overlaps is outlined again over it (never a button: the lit hex under it is).
    const over = [...svg.querySelectorAll(".boss-art .lit-over")].map((e) => e.getAttribute("data-lit-over"));
    expect(over).toContain(hexKey(legal.moves[0]));
    expect(svg.querySelectorAll(".boss-art [role=button], .boss-art [tabindex]")).toHaveLength(0);
    // Each outline twice: at full strength masked off the boss's own pixels, and at 30% clipped to them.
    const off = svg.querySelector("[data-lit-over-off]")!;
    const on = svg.querySelector("[data-lit-over-on]")!;
    expect(on.getAttribute("opacity")).toBe(String(LIT_OVER_BOSS));
    expect(LIT_OVER_BOSS).toBe(0.3);
    const maskId = off.getAttribute("mask")!.match(/url\(#(.+)\)/)![1];
    const clipId = on.getAttribute("clip-path")!.match(/url\(#(.+)\)/)![1];
    const mask = svg.querySelector(`mask[id="${maskId}"]`)!;
    const clip = svg.querySelector(`clipPath[id="${clipId}"]`)!;
    expect(mask.querySelector('rect[fill="white"]')).not.toBeNull();
    expect(mask.querySelectorAll('rect[fill="black"]').length).toBe(clip.querySelectorAll("rect").length);
    expect(clip.querySelectorAll("rect").length).toBeGreaterThan(30);
    expect(on.querySelectorAll(".lit-over").length).toBe(off.querySelectorAll(".lit-over").length);
    // Its token: the ring, the bar, a hit polygon; no 16x16 picture.
    const token = svg.querySelector(`.token[data-unit="${b}"]`)!;
    expect(token.querySelector(".boss-hit")).not.toBeNull();
    expect(token.querySelector("svg")).toBeNull();
    expect(token.querySelector(".token-ring")).not.toBeNull();
    expect(token.querySelector(".hp-bar")).not.toBeNull();
    // The knight is drawn as before.
    expect(svg.querySelector('.token[data-unit="0"] svg')?.getAttribute("viewBox")).toBe("0 0 16 16");
  });

  it("the look follows the view: phase 3, dazed; a boss down is not drawn", async () => {
    const p3 = bossTurn("cairnking", 3);
    let host = await mount(<HexMap arena={p3.view} legal={p3.legal} />);
    expect(host.querySelector("[data-boss-art]")?.getAttribute("data-look")).toBe("phase3");
    act(() => root?.unmount());
    const dz = bossTurn("cairnking", 3, [{ kind: "dazed", by: 0, turns: 1 }]);
    host = await mount(<HexMap arena={dz.view} legal={dz.legal} />);
    expect(host.querySelector("[data-boss-art]")?.getAttribute("data-look")).toBe("dazed");
    act(() => root?.unmount());
    const lamp = bossTurn("conductor", 2);
    host = await mount(<HexMap arena={lamp.view} legal={lamp.legal} />);
    expect(host.querySelector("[data-boss-art]")?.getAttribute("data-look")).toBe("phase2");
    act(() => root?.unmount());
    // The Undertow's rule names "phase3", which the art doesn't draw: base.
    const deep = bossTurn("undertow", 3);
    host = await mount(<HexMap arena={deep.view} legal={deep.legal} />);
    expect(host.querySelector("[data-boss-art]")?.getAttribute("data-look")).toBe("base");
    act(() => root?.unmount());
    const down = bossTurn();
    down.view.units[down.b] = { ...down.view.units[down.b], hp: 0, down: true };
    host = await mount(<HexMap arena={down.view} legal={down.legal} />);
    expect(host.querySelector("[data-boss-art]")).toBeNull();
  });

  it("the unit card shows the boss's look, and no picture for a regular", async () => {
    const { view, legal, b } = bossTurn();
    expect(bossCardLook(view, b)).toBe(BOSS_LOOKS.undertow.base);
    expect(bossCardLook(view, 0)).toBeUndefined();
    const host = await mount(<ArenaBoard arena={view} legal={legal} />);
    const hit = host.querySelector(`.token[data-unit="${b}"] .boss-hit`)!;
    await act(async () => { hit.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 })); });
    const card = host.querySelector(`.unit-card[data-unit-card="${b}"]`)!;
    expect(card).not.toBeNull();
    const art = card.querySelector("[data-card-art]")!;
    expect(art.getAttribute("viewBox")).toBe("0 0 32 32");
    expect(art.querySelectorAll("rect").length).toBeGreaterThan(50);
    const knight = host.querySelector('.token[data-unit="0"] svg')!;
    await act(async () => { knight.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10 })); });
    expect(host.querySelector('.unit-card[data-unit-card="0"]')).not.toBeNull();
    expect(host.querySelector(".unit-card [data-card-art]")).toBeNull();
  });
});
