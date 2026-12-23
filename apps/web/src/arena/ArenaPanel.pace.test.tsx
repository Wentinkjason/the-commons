// @vitest-environment jsdom
// What: THE PACE on the table's page (arena/arena-pace.ts through arena/ArenaPanel.tsx and arena/ArenaBoard.tsx): a
// solo player with four NPC partners ends a turn, the server's answer brings the whole round (the NPCs' turns and the
// monsters'), and the page plays it before opening my next turn. Real games: the shared engine, its classes' own bots,
// the server's driveNpcs, a seeded die.
// Why: the owner, 2026-12-23 08:31: "as soon as I end my turn it's my turn again and everything in the arena teleports
// to the new position. We need to get that pacing in there so that you can actually see the other players making turns
// and moving." Each test here failed on 80ef4a1d (the turn opened at once, FLAT drew the final state, no SKIP).
// How to tell it works: `npm test -w apps/web`.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  arenaView, cloneArena, currentUnit, driveNpcs, npcHeroes, playBotTurn, startArena, type ArenaState, type HeroKind, type Room, type TableView,
} from "@commons/shared";
import type { Arena3DOptions, Arena3DScene } from "./arena3d";
import type { AnimEvent } from "./arena-anim";

const flags = vi.hoisted(() => ({ webgl: false }));
const stage = vi.hoisted(() => ({ boards: [] as { opts: Arena3DOptions; shown: Arena3DScene[]; events: AnimEvent[][] }[] }));
vi.mock("../model/rules", () => ({ webgl2Available: () => flags.webgl }));
vi.mock("./arena3d", () => ({
  createArena3D: (_canvas: HTMLCanvasElement, opts: Arena3DOptions) => {
    const b = { opts, shown: [] as Arena3DScene[], events: [] as AnimEvent[][] };
    stage.boards.push(b);
    return {
      show: (s: Arena3DScene, ev: AnimEvent[] = []) => { b.shown.push(s); b.events.push([...ev]); },
      setMotion() {}, pauseAt() {}, resume() {}, view() {}, resize() {}, screenPoint: () => undefined, hexPoints: () => [],
      pickAt: () => ({ kind: "none" }), coveredPoint: () => undefined, figureAt: () => undefined, placed: () => [],
      marks: () => ({ lit: [], targets: [] }), stats: () => undefined, dispose() {}, hexAt: () => undefined,
    };
  },
}));
const { ArenaPanel } = await import("./ArenaPanel");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
(globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} disconnect() {} };

let reduce = false;
let root: Root | undefined;
let host: HTMLDivElement;
beforeEach(() => {
  stage.boards.length = 0;
  reduce = false;
  flags.webgl = false;
  localStorage.clear();
  window.matchMedia = ((q: string) => ({ matches: q === "(prefers-reduced-motion: reduce)" ? reduce : false, addEventListener() {}, removeEventListener() {} })) as unknown as typeof window.matchMedia;
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date", "performance", "requestAnimationFrame", "cancelAnimationFrame"] });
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
function rng(seed: number) { let x = seed >>> 0; return (n: number) => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x % n; }; }
const tableOf = (s: ArenaState, rev: number): TableView => ({
  id: "t1", roomId: "r1", name: "Table", visibility: "private", createdAt: "2026-12-23T00:00:00Z", status: "playing",
  seats: [{ member: { type: "user", id: ME }, characterName: "Mara", hero: "knight" }], order: [], round: 1, rev, lastPlayedAt: "2026-12-23T00:00:00Z",
  arena: arenaView(s, { id: "a1", turnNumber: rev, startedBy: { type: "user", id: ME }, startedAt: "2026-12-23T00:00:00Z" }),
} as unknown as TableView);

/**
 * A solo knight (mine) with four NPC partners, played on (bots for everyone) until a write of mine brings a round in
 * which another unit walked: `before` my turn, `after` the server's answer (my turn again).
 */
function aRound(npcs: HeroKind[] = ["cleric", "wizard", "ranger", "rogue"]): { before: ArenaState; after: ArenaState; moved: number[] } {
  for (let seed = 1; seed < 40; seed++) {
    const draw = rng(seed);
    const s = startArena([{ kind: "knight", name: "Mara", member: { type: "user", id: ME } }, ...npcHeroes(npcs)], draw);
    driveNpcs(s, draw);
    for (let k = 0; k < 6 && s.status === "playing"; k++) {
      const before = cloneArena(s);
      const seq = s.seq;
      playBotTurn(s, draw); // my turn, as the server takes it
      driveNpcs(s, draw);
      const added = s.log.filter((e) => e.n >= seq);
      const moved = [...new Set(added.flatMap((e) => (e.t === "move" && e.unit !== 0 ? [e.unit] : [])))];
      if (s.status === "playing" && currentUnit(s) === 0 && moved.length >= 2 && added[0]?.n === seq) return { before, after: s, moved };
    }
  }
  throw new Error("no round found");
}
async function show(t: TableView) {
  await act(async () => { root!.render(<ArenaPanel room={room} table={t} take={() => {}} reload={async () => {}} meId={ME} members={[]} />); });
}
const myTurnOpen = () => !!host.querySelector('.arena-actions button[data-act="wait"]');
const skipBtn = () => host.querySelector<HTMLButtonElement>('button[data-act="skip"]');
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms); }); }

describe("the round plays before my turn opens (the owner, 2026-12-23)", () => {
  it("FLAT: my turn waits while the NPCs and monsters play, the units start where they stood, then my turn opens", async () => {
    const { before, after, moved } = aRound();
    await show(tableOf(before, 1));
    expect(myTurnOpen()).toBe(true);
    await show(tableOf(after, 2));
    // Just landed: the round is playing, my turn is not open, the strip says so once.
    expect(myTurnOpen()).toBe(false);
    expect(host.querySelector(".your-turn")).toBeNull();
    expect(host.querySelector('[data-strip="arena"]')?.getAttribute("data-round")).toBe("playing");
    expect(skipBtn()).not.toBeNull();
    // FLAT draws a unit that walked this round on the hex it walked FROM, not where the server has it now.
    const u = moved[0];
    const token = () => host.querySelector(`.hexmap [data-unit="${u}"]`)?.getAttribute("data-hex");
    const from = (() => { for (const e of after.log) if (e.t === "move" && e.unit === u && e.n > (before.log.at(-1)?.n ?? 0)) return `${e.from.q},${e.from.r}`; return undefined; })();
    expect(token()).toBe(from);
    // LAST MOVES and the unit list follow the board, not the round's end (checked against the end below).
    const lastLines = () => [...host.querySelectorAll(".arena-last li")].map((li) => li.textContent ?? "").join(" | ");
    const nowLine = () => host.querySelector(".arena-units li.now .unit-name")?.textContent ?? "";
    const atLanding = lastLines();
    let otherNow = false;
    // Whose turn it is shows over the board while it plays.
    for (let i = 0; i < 400 && myTurnOpen() === false; i++) {
      await advance(100);
      if (!myTurnOpen()) expect(host.querySelector(".arena-acting")).not.toBeNull();
      if (!myTurnOpen() && nowLine() && !nowLine().includes("Mara")) otherNow = true;
    }
    // Played: my turn opens, every unit where the server says.
    expect(myTurnOpen()).toBe(true);
    expect(host.querySelector(".your-turn")).not.toBeNull();
    expect(token()).toBe(`${after.units[u].q},${after.units[u].r}`);
    expect(lastLines()).not.toBe(atLanding);
    expect(otherNow).toBe(true); // NOW in the unit list was on the units acting while it played
    expect(nowLine()).toContain("Mara");
    expect(skipBtn()).toBeNull();
  }, 30_000); // a whole round stepped 100 ms at a time: seconds under a full run's load

  it("nothing of a live round is dropped, a TURN pause comes between units, and it takes seconds, not a frame", async () => {
    const { before, after } = aRound();
    await show(tableOf(before, 1));
    await show(tableOf(after, 2));
    const pace = window.__commonsArena!.pace();
    expect(pace.holding).toBe(true);
    expect(pace.skipped).toBe(0);
    expect(pace.backlog).toBeGreaterThan(3000);
    let opened = 0;
    for (let t = 0; t < 60_000 && !myTurnOpen(); t += 100) { await advance(100); opened = t + 100; }
    expect(opened).toBeGreaterThan(3000);
    expect(window.__commonsArena!.pace().skipped).toBe(0);
  }, 30_000);

  it("SKIP (the button) and S (the key) jump to the end at once", async () => {
    const { before, after } = aRound();
    await show(tableOf(before, 1));
    await show(tableOf(after, 2));
    expect(myTurnOpen()).toBe(false);
    await act(async () => { skipBtn()!.click(); });
    expect(myTurnOpen()).toBe(true);
    // Again with the key.
    act(() => root?.unmount());
    root = createRoot(host);
    await show(tableOf(before, 1));
    await show(tableOf(after, 2));
    expect(myTurnOpen()).toBe(false);
    await act(async () => { document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", bubbles: true })); });
    expect(myTurnOpen()).toBe(true);
  });

  it("REDUCE MOTION (or the browser's setting): my turn opens at once, nothing held", async () => {
    reduce = true;
    const { before, after } = aRound();
    await show(tableOf(before, 1));
    await show(tableOf(after, 2));
    expect(myTurnOpen()).toBe(true);
    expect(skipBtn()).toBeNull();
    // Round 2 (arena-boss.mjs caught it): FLAT draws the server's final places at once, never a stale one beside my
    // lit hexes while it steps through the round.
    for (const [i, u] of after.units.entries()) {
      const g = host.querySelector(`.hexmap [data-unit="${i}"]`);
      if (g) expect(g.getAttribute("data-hex"), `unit ${i}`).toBe(`${u.q},${u.r}`);
    }
  });

  it("3D: the board is handed the round, the ring on the unit acting; my turn waits there too", async () => {
    flags.webgl = true;
    const { before, after } = aRound();
    await show(tableOf(before, 1));
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    await show(tableOf(after, 2));
    await act(async () => { await vi.advanceTimersByTimeAsync(5); });
    expect(stage.boards).toHaveLength(1);
    expect(stage.boards[0].opts.queue).toBeDefined(); // the panel's queue: 3D draws what the panel holds my turn on
    expect(myTurnOpen()).toBe(false);
    expect(stage.boards[0].shown.at(-1)!.moves).toEqual([]); // no lit hexes while it plays
    // My own blow plays first; then the ring moves to whoever acts (not on me), and the board is shown each change.
    for (let i = 0; i < 100 && window.__commonsArena!.pace().acting === 0; i++) await advance(100);
    const pace = window.__commonsArena!.pace();
    expect(pace.acting).not.toBe(0);
    expect(stage.boards[0].shown.at(-1)!.now).toBe(pace.acting);
    expect(stage.boards[0].shown.at(-1)!.moves).toEqual([]);
    await act(async () => { skipBtn()!.click(); });
    expect(myTurnOpen()).toBe(true);
    expect(stage.boards[0].shown.at(-1)!.moves.length).toBeGreaterThan(0);
  });

  // Round 3 (the lead, 2026-12-23: "SKIP and FAST must not move under a finger"): the bar's side is chosen when the
  // round starts and kept. jsdom draws nothing, so the board, the bar and the tokens get their places here: every
  // even-numbered unit stands in the bottom-left corner, where the bar sits; a bar that followed the unit acting flipped
  // sides as the turn passed between even and odd units.
  it("the bar (SKIP, FAST) keeps one side for the whole round, whoever acts", async () => {
    const box = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} }) as DOMRect;
    const spy = vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      if (this.classList.contains("arena-board")) return box(0, 0, 390, 760);
      if (this.classList.contains("arena-acting")) return box(8, 700, 300, 52);
      const u = this.getAttribute("data-unit");
      if (u !== null && this.closest(".hexmap")) return Number(u) % 2 === 0 ? box(30, 700, 40, 40) : box(200, 100, 40, 40);
      return box(0, 0, 0, 0);
    });
    try {
      const { before, after } = aRound();
      await show(tableOf(before, 1));
      await show(tableOf(after, 2));
      const sides = new Set<string>();
      const acting = new Set<number>();
      for (let i = 0; i < 400 && !myTurnOpen(); i++) {
        const bar = host.querySelector(".arena-acting");
        if (bar) sides.add(bar.getAttribute("data-side") ?? "");
        const a = window.__commonsArena?.pace().acting;
        if (a !== undefined) acting.add(a % 2);
        await advance(100);
      }
      expect(acting.size).toBe(2); // the turn passed between even and odd units: a following bar would have moved
      expect([...sides]).toHaveLength(1);
    } finally { spy.mockRestore(); }
  }, 30_000);

  it("FAST is remembered and plays the other units' turns in about half the time", async () => {
    const { before, after } = aRound();
    const timeIt = async () => {
      await show(tableOf(before, 1));
      await show(tableOf(after, 2));
      let t = 0;
      for (; t < 60_000 && !myTurnOpen(); t += 100) await advance(100);
      act(() => root?.unmount());
      root = createRoot(host);
      return t;
    };
    const normal = await timeIt();
    localStorage.setItem("commons.arena.pace", "fast");
    const fast = await timeIt();
    expect(fast).toBeLessThan(normal * 0.62);
    expect(fast).toBeGreaterThan(normal * 0.38);
  }, 30_000);
});
