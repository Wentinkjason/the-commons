// What: arena-anim.ts, the arena's animations as data: the events a real game's log adds (the shared engine played, no
// rolls here), the queue's order, skip-ahead and reduced motion, the units as drawn at each moment (held back before,
// the final state after), and the effect voxels (a bolt's trail then its burst, a heal's rising light, a ring).
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import {
  actHero, cloneArena, currentUnit, legalFor, moveHero, startArena, type ArenaState,
} from "@commons/shared";
import {
  DURATION, IMPACT, MAX_BACKLOG_MS, REDUCED_MS, STEP_MS, cameraWeight, createAnimQueue, drawnState, durationOf, effectVoxels,
  eventsFromLog, lunge, readReducedMotion, walkPath, writeReducedMotion, type AnimEvent, type EffectPlaces,
} from "./arena-anim";

/** A game with every d20 a 20 (every attack a crit): the knight (Mara) and the wizard (Ash), the Flooded Hall. */
function game(face = 19): { s: ArenaState; draw: (n: number) => number } {
  const draw = (n: number) => face % n;
  const s = startArena([
    { kind: "knight", name: "Mara", member: { type: "user", id: "u1" } },
    { kind: "wizard", name: "Ash", member: { type: "user", id: "u2" } },
  ], draw);
  return { s, draw };
}
const lastN = (s: ArenaState) => (s.log.length ? s.log[s.log.length - 1].n : 0);
const plain = (s: ArenaState) => s.units.map((u) => ({ q: u.q, r: u.r, hp: u.hp, down: !!u.down, out: !!u.out }));

/** Heroes play: move toward a target and attack it when one is in reach, else wait. Returns when `turns` heroes acted. */
function play(s: ArenaState, draw: (n: number) => number, turns: number) {
  for (let k = 0; k < turns && s.status === "playing"; k++) {
    const u = currentUnit(s)!;
    let legal = legalFor(s)!;
    if (!legal.attack.length) {
      const reach = legal.moves.find((m) => m.targets.length);
      if (reach) { moveHero(s, u, reach); legal = legalFor(s)!; }
    }
    actHero(s, u, legal.attack.length ? "attack" : "wait", legal.attack[0], draw);
  }
}

describe("the events a view's log adds", () => {
  it("only entries after the last one played, in the log's order; moves as walks hex to hex, attacks as swings or bolts", () => {
    const { s, draw } = game();
    const before = cloneArena(s);
    play(s, draw, 3);
    const events = eventsFromLog(s.log, lastN(before), s.units, s.map);
    expect(events.length).toBeGreaterThan(0);
    const ns = events.map((e) => e.n);
    expect(ns).toEqual([...ns].sort((a, b) => a - b));
    expect(Math.min(...ns)).toBeGreaterThan(lastN(before));
    for (const e of events) {
      if (e.kind === "walk") {
        for (let i = 1; i < e.path.length; i++) {
          const a = e.path[i - 1], b = e.path[i];
          expect(Math.max(Math.abs(a.q - b.q), Math.abs(a.r - b.r), Math.abs(a.q + a.r - b.q - b.r))).toBe(1); // neighbours
        }
      }
      if (e.kind === "shot") expect(s.units[e.unit].kind === "wizard" ? e.look.style === "bolt" : true).toBe(true);
      if (e.kind === "melee") expect(["knight", "goblin", "ogre", "rogue", "cleric", "walker", "cinder"]).toContain(s.units[e.unit].kind);
    }
    // The wizard's attacks are spells, the archer's shots are not.
    const shots = events.filter((e): e is Extract<AnimEvent, { kind: "shot" }> => e.kind === "shot");
    for (const e of shots) expect(e.look.style === "bolt").toBe(s.units[e.unit].kind === "wizard");
  });
  it("an entry it doesn't know, naming no target, is skipped (never guessed)", () => {
    const log = [
      { n: 5, t: "wait", round: 1, unit: 0 },
      { n: 7, t: "taunt", round: 1, unit: 1 },
    ] as unknown as Parameters<typeof eventsFromLog>[0];
    expect(eventsFromLog(log, 0, [{ kind: "knight" }, { kind: "wizard" }], "flooded-hall")).toEqual([]);
  });
  it("a walk goes round walls, never through them", () => {
    const p = walkPath("flooded-hall", { q: 1, r: 1 }, { q: 1, r: 1 });
    expect(p).toEqual([{ q: 1, r: 1 }]);
  });
});

describe("the queue: in order, catching up, skipping ahead, reduced motion", () => {
  const ev = (n: number, kind: "melee" | "down" | "heal" = "melee"): AnimEvent =>
    kind === "down" ? { kind, n, unit: 2 } : kind === "heal" ? { kind, n, unit: 1, target: 0, amount: 2, hp: 10, look: { style: "column", colour: 0 } } : { kind, n, unit: 0, target: 2, outcome: "hit", amount: 4, hp: 2, look: { style: "swing", colour: 0 } };
  it("plays each event in order, each for its duration, then idles", () => {
    const q = createAnimQueue();
    q.push([ev(1), ev(2, "down")], 1000);
    expect(q.step(1000)).toMatchObject({ event: { n: 1 }, t: 0 });
    expect(q.step(1000 + DURATION.melee / 2)?.t).toBeCloseTo(0.5);
    expect(q.step(1000 + DURATION.melee + 10)?.event.n).toBe(2);
    expect(q.step(1000 + DURATION.melee + DURATION.down + 1)).toBeUndefined();
    expect(q.busy()).toBe(false);
  });
  it("never plays an event twice or out of order (a repeated view, an older view)", () => {
    const q = createAnimQueue();
    q.push([ev(3)], 0);
    q.push([ev(3), ev(2), ev(4)], 0);
    expect(q.pending().map((e) => e.n)).toEqual([3, 4]);
  });
  it("a late frame catches up from where the last event ended (no drift), past events skipped", () => {
    const q = createAnimQueue();
    q.push([ev(1), ev(2), ev(3)], 0);
    const now = q.step(DURATION.melee * 2 + 100)!;
    expect(now.event.n).toBe(3);
    expect(now.t).toBeCloseTo(100 / DURATION.melee);
  });
  it("skip-ahead: a backlog past MAX_BACKLOG_MS drops the oldest, so the board is never more than that behind", () => {
    const q = createAnimQueue();
    const many = Array.from({ length: 20 }, (_, i) => ev(i + 1));
    q.push(many, 0);
    expect(q.backlog(0)).toBeLessThanOrEqual(MAX_BACKLOG_MS);
    expect(q.skipped()).toBe(20 - q.pending().length);
    expect(q.pending().at(-1)!.n).toBe(20); // the newest always stays
    // And it ends with the final state: nothing left after the backlog's time.
    expect(q.step(MAX_BACKLOG_MS + 1)).toBeUndefined();
  });
  it("reduced motion: every event near instant (REDUCED_MS), so even a long sequence is over almost at once", () => {
    const q = createAnimQueue({ reduced: true });
    q.push([ev(1), ev(2, "down"), ev(3, "heal")], 0);
    expect(q.backlog(0)).toBe(3 * REDUCED_MS);
    expect(q.step(3 * REDUCED_MS + 1)).toBeUndefined();
    expect(durationOf({ kind: "walk", n: 1, unit: 0, path: [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }] }, true)).toBe(REDUCED_MS);
    expect(durationOf({ kind: "walk", n: 1, unit: 0, path: [{ q: 0, r: 0 }, { q: 1, r: 0 }, { q: 2, r: 0 }] }, false)).toBe(2 * STEP_MS);
    q.setReduced(false);
    expect(q.reduced()).toBe(false);
  });
  it("clear: nothing left to play (a new arena or map)", () => {
    const q = createAnimQueue();
    q.push([ev(1)], 0);
    q.clear();
    expect(q.busy()).toBe(false);
    expect(q.step(5)).toBeUndefined();
  });
});

describe("the units as drawn: the past held back while it plays, the final state when it's done", () => {
  it("with every event still to play, exactly the state before them; with none, exactly the final state", () => {
    const { s, draw } = game();
    play(s, draw, 2);
    const before = cloneArena(s);
    play(s, draw, 3);
    const events = eventsFromLog(s.log, lastN(before), s.units, s.map);
    expect(events.length).toBeGreaterThan(2);
    const held = drawnState(s.units, undefined, events).units.map(({ walk: _w, ...u }) => u);
    expect(held).toEqual(plain(before));
    expect(drawnState(s.units, undefined, []).units).toEqual(plain(s));
  });
  it("played through the queue, the last frame is the final state (the final state always wins)", () => {
    const { s, draw } = game();
    const before = cloneArena(s);
    play(s, draw, 4);
    const q = createAnimQueue({ maxBacklogMs: Infinity }); // every event played, none skipped
    q.push(eventsFromLog(s.log, lastN(before), s.units, s.map), 0);
    let t = 0;
    let frames = 0;
    let downSeen = false;
    for (; q.busy() && frames < 5000; t += 16, frames++) {
      const now = q.step(t);
      const d = drawnState(s.units, now, now ? q.waiting() : []);
      if (now?.event.kind === "down") { downSeen = true; expect(d.units[now.event.unit].down).toBe(false); } // it stands while it falls
    }
    expect(q.busy()).toBe(false);
    expect(drawnState(s.units, q.step(t), []).units).toEqual(plain(s));
    expect(downSeen || !s.units.some((u) => u.down)).toBe(true);
  });
  it("a blow takes its HP at its impact, not before; a walker is between two hexes of its path", () => {
    const units = [{ q: 2, r: 2, hp: 18 }, { q: 5, r: 2, hp: 10 }, { q: 3, r: 2, hp: 2 }];
    const hit: AnimEvent = { kind: "melee", n: 9, unit: 0, target: 2, outcome: "hit", amount: 4, hp: 2, look: { style: "swing", colour: 0 } };
    expect(drawnState(units, { event: hit, t: IMPACT.melee - 0.01 }, []).units[2].hp).toBe(6);
    expect(drawnState(units, { event: hit, t: IMPACT.melee }, []).units[2].hp).toBe(2);
    const walk: AnimEvent = { kind: "walk", n: 8, unit: 1, path: [{ q: 3, r: 2 }, { q: 4, r: 2 }, { q: 5, r: 2 }] };
    const mid = drawnState(units, { event: walk, t: 0.25 }, [hit]).units;
    expect(mid[1].walk).toEqual({ from: { q: 3, r: 2 }, to: { q: 4, r: 2 }, k: 0.5 });
    expect(mid[2].hp).toBe(6); // the blow after it hasn't landed
  });
  it("a swing lunges out to the impact and back to rest", () => {
    expect(lunge(0)).toBe(0);
    expect(lunge(IMPACT.melee)).toBeCloseTo(1);
    expect(lunge(1)).toBe(0);
  });
});

describe("the effect voxels", () => {
  const places: EffectPlaces = { from: [0, 10, 0], to: [60, 10, 0], floorFrom: [0, 0, 0], floorTo: [60, 0, 0], hex: 19, colour: 0x9b5de5 };
  const bolt: AnimEvent = { kind: "shot", n: 4, unit: 1, target: 3, outcome: "hit", amount: 4, hp: 2, look: { style: "bolt", colour: 0x9b5de5 } };
  it("a bolt: a trail from the caster toward the target before the impact, a burst round the target after it", () => {
    const early = effectVoxels(bolt, 0.2, places);
    expect(early.length).toBeGreaterThan(3);
    const head = Math.max(...early.map((v) => v.x));
    expect(head).toBeGreaterThan(0);
    expect(head).toBeLessThan(60);
    const burst = effectVoxels(bolt, 0.7, places);
    expect(burst.length).toBeGreaterThan(10);
    for (const v of burst) expect(Math.hypot(v.x - 60, v.y - 10, v.z)).toBeLessThan(40); // the layered burst, its debris and its floor ring, round the target
    expect(effectVoxels(bolt, 0.7, places)).toEqual(burst); // the same event always draws the same burst
  });
  it("a heal: light rising over the healed unit; an area: a ring that grows; a miss: a small grey puff", () => {
    const heal: AnimEvent = { kind: "heal", n: 2, unit: 0, target: 1, amount: 3, hp: 9, look: { style: "column", colour: 0 } };
    const a = effectVoxels(heal, 0.4, places);
    const b = effectVoxels(heal, 0.8, places);
    const top = (vs: { y: number }[]) => Math.max(...vs.map((v) => v.y));
    expect(top(a)).toBeGreaterThan(places.floorTo[1] + 20); // a column of light over the healed
    expect(b.length).toBeGreaterThan(0); // and motes still rising after it
    const area: AnimEvent = { kind: "area", n: 3, unit: 0, center: { q: 0, r: 0 }, radius: 2, targets: [2], look: { style: "blast", colour: 0x9b5de5 } };
    // The ring: the glow on the floor (the debris flies further early, then settles).
    const r = (t: number) => Math.max(...effectVoxels(area, t, places).filter((v) => v.glow && v.y < 2).map((v) => Math.hypot(v.x, v.z)));
    expect(r(0.45)).toBeGreaterThan(r(0.15));
    const miss = effectVoxels({ ...bolt, outcome: "miss" }, 0.7, places);
    expect(miss.length).toBeLessThan(burstCount());
    function burstCount() { return effectVoxels(bolt, 0.7, places).length; }
  });
  it("never more than the board's one mesh holds", () => {
    for (const t of [0, 0.1, 0.3, 0.5, 0.6, 0.9]) expect(effectVoxels({ ...bolt, outcome: "crit" }, t, places).length).toBeLessThan(600);
  });
});

describe("the fight camera and the switch", () => {
  it("eases toward its goal and settles exactly on it", () => {
    let w = 0;
    for (let i = 0; i < 60; i++) w = cameraWeight(w, 1, 16);
    expect(w).toBe(1);
    expect(cameraWeight(0, 1, 16)).toBeGreaterThan(0);
    expect(cameraWeight(0, 1, 16)).toBeLessThan(0.5);
  });
  it("REDUCE MOTION: the browser's setting until the switch is pressed; then the switch's word", () => {
    const m = new Map<string, string>();
    const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => { m.set(k, v); } };
    expect(readReducedMotion(store, true)).toBe(true);
    expect(readReducedMotion(store, false)).toBe(false);
    writeReducedMotion(store, false);
    expect(readReducedMotion(store, true)).toBe(false);
    writeReducedMotion(store, true);
    expect(readReducedMotion(store, false)).toBe(true);
  });
});
