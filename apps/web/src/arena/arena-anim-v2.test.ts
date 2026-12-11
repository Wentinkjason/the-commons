// What: arena v2's looks on the board (arena-anim.ts), keyed to v2's real log fields (docs/HEX-ARENA-SPEC.md "The log
// for the animations"): every action's `action` id (packages/shared arena-classes.ts), the `area` entry (center, radius,
// hit) before an area's rolls or heals, the `swap` entry (Intercept), `outcome: "blocked"` with its `block` die (Raise
// Shield), `behind: true` (a backstab), a move's `how` (dash, blink), and a unit's `effects` and `facing`. One test a
// field shape, then RECORDED GAMES: the merged engine played by the classes' own bots (playBotTurn), every map, all six
// classes seated, and every v2 entry they log must play a non-neutral look; every ability key must come up.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import {
  ARENA_ABILITY_KEYS, ARENA_HEROES, ARENA_MAP_KEYS, HEX_DIRECTIONS, actionId, currentUnit, playBotTurn, startArena,
  type ArenaLogEntry, type Draw, type HeroKind,
} from "@commons/shared";
import {
  ACTION_LOOKS, DURATION, RISE_COLOUR, createAnimQueue, drawnState, effectLight, effectVoxels, eventsFromLog, facingOf, resolveLook, riseOf, statusLooks,
  type AnimEvent, type EffectPlaces,
} from "./arena-anim";

type LogIn = Parameters<typeof eventsFromLog>[0];
const units = [
  { kind: "knight", side: "hero" as const, q: 2, r: 2 }, { kind: "rogue", side: "hero" as const, q: 3, r: 2 },
  { kind: "wizard", side: "hero" as const, q: 2, r: 3 }, { kind: "cleric", side: "hero" as const, q: 3, r: 3 },
  { kind: "goblin", side: "monster" as const, q: 5, r: 2 }, { kind: "goblin", side: "monster" as const, q: 6, r: 2 },
];
const places: EffectPlaces = { from: [0, 10, 0], to: [40, 10, 0], floorFrom: [0, 0, 0], floorTo: [40, 0, 0], hex: 19, colour: 0x9b5de5, floorAt: [60, 0, 0], targets: [[50, 0, 0], [70, 0, 0]] };
const style = (e: AnimEvent) => ("look" in e ? e.look.style : e.kind);
const hp = units.map((u) => ({ ...u, hp: 9 }));
function playThrough(ev: AnimEvent[], us: { q: number; r: number; hp: number }[]) {
  const q = createAnimQueue({ maxBacklogMs: Infinity });
  q.push(ev, 0);
  let max = 0;
  for (let t = 0; q.busy() && t < 60_000; t += 16) {
    const now = q.step(t);
    drawnState(us, now, now ? q.waiting() : []);
    if (now) {
      const v = effectVoxels(now.event, now.t, places);
      max = Math.max(max, v.length);
      for (const x of v) expect(Number.isFinite(x.x + x.y + x.z)).toBe(true);
      effectLight(now.event, now.t, places);
    }
  }
  return max;
}

describe("arena v2's looks, one test a real field shape", () => {
  it("every ability's action id (actionId of every ARENA_ABILITY_KEYS key) and every class's attack id has its own look", () => {
    for (const key of ARENA_ABILITY_KEYS) expect(ACTION_LOOKS[actionId(key)], `${key} as ${actionId(key)}`).toBeDefined();
    for (const id of ["firebolt", "shot", "vial", "heal"]) expect(ACTION_LOOKS[id], id).toBeDefined();
    expect(resolveLook("knight", "attack").style).toBe("swing"); // a plain attack: its class's
  });
  it("t: \"ability\" (rolls nothing): Raise Shield, Vanish, Dash, Blink on the unit; Mark Target on its target", () => {
    const ev = eventsFromLog([
      { n: 1, t: "ability", round: 1, unit: 0, ability: "shield", action: "shield" },
      { n: 2, t: "ability", round: 1, unit: 1, ability: "vanish", action: "vanish" },
      { n: 3, t: "ability", round: 1, unit: 1, ability: "dash", action: "bonus:dash" },
      { n: 4, t: "ability", round: 1, unit: 2, ability: "blink", action: "bonus:blink" },
      { n: 5, t: "ability", round: 1, unit: 3, ability: "mark", action: "bonus:mark", target: 4 },
    ] as unknown as LogIn, 0, units, "flooded-hall");
    expect(ev.map((e) => [e.kind, style(e)])).toEqual([["status", "shield"], ["status", "vanish"], ["status", "dash"], ["status", "blink"], ["hit", "mark"]]);
    expect(playThrough(ev, hp)).toBeGreaterThan(20);
  });
  it("a move's `how`: a blink is gone and there (no walk); a dash is a quick sprint", () => {
    const after = units.map((u, i) => (i === 2 ? { ...u, q: 4, r: 3 } : i === 1 ? { ...u, q: 4, r: 1 } : u));
    const ev = eventsFromLog([
      { n: 1, t: "move", round: 1, unit: 2, from: { q: 2, r: 3 }, to: { q: 4, r: 3 }, cost: 0, how: "blink" },
      { n: 2, t: "move", round: 1, unit: 1, from: { q: 3, r: 2 }, to: { q: 4, r: 1 }, cost: 1, how: "dash" },
    ] as unknown as LogIn, 0, after, "flooded-hall");
    expect(ev[0]).toEqual({ kind: "blink", n: 1, unit: 2, from: { q: 2, r: 3 }, to: { q: 4, r: 3 } });
    expect(ev[1]).toMatchObject({ kind: "walk", how: "dash" });
    const us = after.map((u) => ({ ...u, hp: 9 }));
    expect(drawnState(us, undefined, ev).units[2]).toMatchObject({ q: 2, r: 3 });
    expect(drawnState(us, { event: ev[0], t: 0.3 }, []).units[2]).toMatchObject({ q: 2, r: 3 });
    expect(drawnState(us, { event: ev[0], t: 0.7 }, []).units[2]).toMatchObject({ q: 4, r: 3 });
    expect(drawnState(us, { event: ev[0], t: 0.7 }, []).units[2].walk).toBeUndefined();
  });
  it("outcome \"blocked\" (the shield's `block` die won): a cold spark, no hit flash, the HP untouched", () => {
    const [e] = eventsFromLog([{ n: 3, t: "attack", round: 1, unit: 4, target: 0, face: 15, mod: 3, versus: 15, outcome: "blocked", amount: 0, hp: 18, block: 14, action: "attack" }] as unknown as LogIn, 0, units, "flooded-hall");
    expect(e).toMatchObject({ kind: "melee", blocked: true, outcome: "miss" });
    const cold = (v: { colour: number }) => (v.colour & 0xff) > ((v.colour >> 16) & 0xff) + 30;
    expect(effectVoxels(e, 0.6, places).filter((v) => v.glow && cold(v)).length).toBeGreaterThan(10);
    expect(effectLight(e, 0.45, places)?.colour).toBe(0x8fd8ff);
  });
  it("`behind: true`: a backstab's own strike", () => {
    const [e] = eventsFromLog([{ n: 13, t: "attack", round: 1, unit: 1, target: 4, face: 14, mod: 5, versus: 12, outcome: "hit", amount: 6, hp: 0, behind: true, action: "attack" }] as unknown as LogIn, 0, units, "flooded-hall");
    expect(e).toMatchObject({ kind: "melee", look: { style: "backstab" } });
    expect(effectVoxels(e, 0.6, places).length).toBeGreaterThan(10);
  });
  it("the area entry: a blast (Fireburst, Volley, Fire Flask, each its own missile) or Healing Circle's ring; its rolls and heals after it", () => {
    const area = (n: number, unit: number, action: string, radius = 1) => ({ n, t: "area", round: 1, unit, ability: action, action, center: { q: 5, r: 2 }, radius, hit: [4, 5] });
    const ev = eventsFromLog([
      area(1, 2, "burst"),
      { n: 2, t: "attack", round: 1, unit: 2, target: 4, face: 12, mod: 5, versus: 12, outcome: "hit", amount: 3, hp: 3, ability: "burst", action: "burst" },
      { n: 3, t: "attack", round: 1, unit: 2, target: 5, face: 12, mod: 5, versus: 12, outcome: "hit", amount: 3, hp: 3, ability: "burst", action: "burst" },
      area(4, 3, "circle", 2),
      { n: 5, t: "heal", round: 1, unit: 3, target: 0, face: 2, mod: 0, amount: 2, hp: 18, ability: "circle", action: "circle" },
      { n: 6, t: "heal", round: 1, unit: 3, target: 1, face: 2, mod: 0, amount: 2, hp: 12, ability: "circle", action: "circle" },
    ] as unknown as LogIn, 0, units, "flooded-hall");
    expect(ev.map((e) => [e.kind, style(e)])).toEqual([["area", "blast"], ["shot", "splash"], ["shot", "splash"], ["area", "healring"], ["heal", "healring"], ["heal", "healring"]]);
    expect(resolveLook("ranger", "volley")).toMatchObject({ style: "blast", via: "rain" });
    expect(resolveLook("alchemist", "flask")).toMatchObject({ style: "blast", via: "lob" });
    expect(resolveLook("wizard", "burst")).toMatchObject({ style: "blast", via: "bolt" });
    expect(playThrough(ev, hp)).toBeGreaterThan(80);
  });
  it("heals by action: heal a column, Healing Word a beam, Elixir a thrown bottle and a glow, Quaff a drink, Second Wind a surge", () => {
    const h = (n: number, unit: number, target: number, action: string) => ({ n, t: "heal", round: 1, unit, target, face: 2, mod: 2, amount: 2, hp: 10, action });
    const ev = eventsFromLog([h(1, 3, 0, "heal"), h(2, 3, 1, "bonus:healingword"), h(3, 2, 0, "elixir"), h(4, 2, 2, "bonus:quaff"), h(5, 0, 0, "bonus:secondwind")] as unknown as LogIn, 0, units, "flooded-hall");
    expect(ev.map(style)).toEqual(["column", "beam", "elixir", "quaff", "secondwind"]);
    expect(playThrough(ev, hp)).toBeGreaterThan(20);
  });
  it("attacks by action: Frost Ray an icy bolt and a frost ring, Pinning Shot an arrow and a stake left in the floor", () => {
    const a = (n: number, action: string) => ({ n, t: "attack", round: 1, unit: 2, target: 4, face: 12, mod: 5, versus: 12, outcome: "hit", amount: 2, hp: 4, ability: action, action });
    const ev = eventsFromLog([a(1, "frost"), a(2, "pin")] as unknown as LogIn, 0, units, "flooded-hall");
    expect(ev.map((e) => [e.kind, style(e)])).toEqual([["shot", "frost"], ["shot", "pin"]]);
    expect(effectVoxels(ev[0], 0.8, places).some((v) => v.glow && v.y < 2)).toBe(true); // the frost ring on the floor
    expect(effectVoxels(ev[1], 0.8, places).some((v) => !v.glow && v.y < 5)).toBe(true); // the stake
  });
  it("Intercept, `{t: \"swap\", unit, other, from, to}`: both move past each other; while it waits each stands where it was", () => {
    const after = units.map((u, i) => (i === 0 ? { ...u, q: 3, r: 2 } : i === 1 ? { ...u, q: 2, r: 2 } : u));
    const ev = eventsFromLog([{ n: 12, t: "swap", round: 1, unit: 0, other: 1, from: { q: 2, r: 2 }, to: { q: 3, r: 2 }, ability: "intercept", action: "intercept" }] as unknown as LogIn, 0, after, "flooded-hall");
    expect(ev).toEqual([{ kind: "swap", n: 12, unit: 0, other: 1 }]);
    const us = after.map((u) => ({ ...u, hp: 9 }));
    expect(drawnState(us, undefined, ev).units.slice(0, 2).map((u) => [u.q, u.r])).toEqual([[2, 2], [3, 2]]);
    const mid = drawnState(us, { event: ev[0], t: 0.5 }, []).units;
    expect(mid[0].walk).toEqual({ from: { q: 2, r: 2 }, to: { q: 3, r: 2 }, k: 0.5 });
    expect(mid[1].walk).toEqual({ from: { q: 3, r: 2 }, to: { q: 2, r: 2 }, k: 0.5 });
  });
  // 2026-12-09, the Necromancer: a `summon` entry is a raise (the red ring, the smoke, the rise); Life Tap a standing
  // green glow that clears with the effect, and a small pulse on its payout heal.
  it("a summon entry is a raise: not drawn before it plays, rising while it plays, a red ring and chunky smoke; Grave Bolt and Claw have looks", () => {
    const after: { kind: string; side: "hero" | "monster"; q: number; r: number; down?: boolean }[] = [...units, { kind: "necromancer", side: "hero", q: 1, r: 2 }, { kind: "skeleton", side: "hero", q: 5, r: 2 }];
    after[4] = { ...after[4], down: true };
    const ev = eventsFromLog([
      { n: 7, t: "summon", round: 1, unit: 7, by: 6, of: 4, at: { q: 5, r: 2 }, ability: "bones", action: "bones" },
      { n: 8, t: "attack", round: 1, unit: 7, target: 5, face: 15, mod: 3, versus: 12, outcome: "hit", amount: 2, hp: 4, action: "claw" },
    ] as unknown as LogIn, 6, after, "flooded-hall");
    expect(ev[0]).toEqual({ kind: "raise", n: 7, unit: 7, by: 6, at: { q: 5, r: 2 }, look: { style: "raise", colour: 0xc8141e } });
    expect(ev[1]).toMatchObject({ kind: "melee", look: { style: "swing" } });
    const us = after.map((u) => ({ ...u, hp: 9 }));
    expect(drawnState(us, undefined, ev).units[7].out).toBe(true); // still to rise: not drawn
    expect(drawnState(us, { event: ev[0], t: 0.4 }, [ev[1]]).units[7].out).toBe(false); // rising now
    expect(riseOf(0.1)).toBe(1);
    expect(riseOf(0.45)).toBeGreaterThan(0);
    expect(riseOf(0.8)).toBe(0);
    expect(riseOf(0.1, true)).toBe(0); // reduced motion: just there
    const red = (v: { colour: number }) => ((v.colour >> 16) & 0xff) > ((v.colour >> 8) & 0xff) + 60;
    // The ring: solid red (lit), never glow added on top (that read pink, Ren 12/9).
    expect(effectVoxels(ev[0], 0.3, places).filter((v) => !v.glow && red(v) && v.y < 2).length).toBeGreaterThan(10);
    expect(effectVoxels(ev[0], 0.3, places).filter((v) => v.glow && red(v)).length).toBe(0);
    expect(effectVoxels(ev[0], 0.4, places).filter((v) => !v.glow && v.size > 1).length).toBeGreaterThan(3); // chunky smoke
    expect(effectVoxels(ev[0], 0.95, places).filter((v) => red(v)).length).toBe(0); // the ring gone once it is up
    expect(resolveLook("necromancer", "gravebolt").style).toBe("bolt");
    expect(DURATION.raise).toBeLessThanOrEqual(DURATION.melee); // Scout: about a swing's length
  });
  it("Life Tap: a standing glow while the effect is on and none after; its ally's hit pays out as a small green pulse", () => {
    expect(statusLooks({ effects: [{ kind: "lifetap", by: 6 }] }).lifetap).toBe(true);
    expect(statusLooks({}).lifetap).toBe(false);
    const ev = eventsFromLog([
      { n: 1, t: "ability", round: 1, unit: 2, ability: "lifetap", action: "bonus:lifetap", target: 0 },
      { n: 2, t: "heal", round: 1, unit: 2, target: 0, face: 2, mod: 0, amount: 2, hp: 12, ability: "lifetap", action: "bonus:lifetap" },
    ] as unknown as LogIn, 0, units, "flooded-hall");
    expect(ev.map((e) => [e.kind, style(e)])).toEqual([["hit", "lifetap"], ["heal", "lifetap"]]);
    expect(effectVoxels(ev[1], 0.25, places).length).toBeGreaterThan(5);
    expect(playThrough(ev, hp)).toBeGreaterThan(5);
  });
  // 2026-12-10, the Warden: a `rise` entry is a raise of the fallen hero itself (lying down until it plays, a gold ring and
  // gold motes, never red); Bubble and Guard standing looks; Bubble's and Guard's ability entries are wards on the hero.
  it("a rise entry (Resurrection) is a gold raise of the fallen hero: lying down before it plays, standing after; Bubble and Guard looks", () => {
    const after: { kind: string; side: "hero" | "monster"; q: number; r: number; down?: boolean }[] = [...units, { kind: "warden", side: "hero", q: 1, r: 2 }];
    const ev = eventsFromLog([
      { n: 7, t: "rise", round: 1, unit: 0, by: 6, ability: "resurrect", action: "resurrect", hp: 3 },
    ] as unknown as LogIn, 6, after, "flooded-hall");
    expect(ev[0]).toMatchObject({ kind: "raise", n: 7, unit: 0, by: 6, at: { q: after[0].q, r: after[0].r }, look: { style: "raise", colour: RISE_COLOUR }, rise: true });
    const us = after.map((u) => ({ ...u, hp: 9 }));
    const before = drawnState(us, undefined, ev).units[0];
    expect([before.down, before.out, before.hp]).toEqual([true, false, 0]); // still lying there
    expect(drawnState(us, { event: ev[0], t: 0.4 }, []).units[0].down).toBe(false); // rising now
    expect(drawnState(us, undefined, []).units[0].down).toBe(false);
    const gold = (v: { colour: number }) => v.colour === RISE_COLOUR;
    const red = (v: { colour: number }) => ((v.colour >> 16) & 0xff) > ((v.colour >> 8) & 0xff) + 60;
    expect(effectVoxels(ev[0], 0.3, places).filter((v) => !v.glow && gold(v) && v.y < 2).length).toBeGreaterThan(10);
    expect(effectVoxels(ev[0], 0.3, places).filter(red).length).toBe(0);
    expect(statusLooks({ effects: [{ kind: "bubble", by: 6, pool: 3 }] })).toMatchObject({ bubble: true, guarded: false });
    expect(statusLooks({ effects: [{ kind: "guarded", by: 6 }] })).toMatchObject({ bubble: false, guarded: true });
    const fx = eventsFromLog([
      { n: 1, t: "ability", round: 1, unit: 6, ability: "bubble", action: "bonus:bubble", target: 0 },
      { n: 2, t: "ability", round: 1, unit: 6, ability: "guard", action: "guard", target: 0 },
    ] as unknown as LogIn, 0, after, "flooded-hall");
    expect(fx.map((e) => [e.kind, style(e)])).toEqual([["hit", "shield"], ["hit", "shield"]]);
    expect(resolveLook("warden").style).toBe("swing");
  });
  it("a unit's `effects` (by kind) and `facing` (a HEX_DIRECTIONS index, shared backHex)", () => {
    expect(statusLooks({ effects: [{ kind: "hidden", by: 1, turns: 2 }] })).toMatchObject({ vanished: true, shielded: false });
    expect(statusLooks({ effects: [{ kind: "shield", by: 0, turns: 4 }, { kind: "mark", by: 5 }] })).toMatchObject({ shielded: true, marked: true });
    expect(statusLooks({ effects: [{ kind: "pinned", by: 5 }, { kind: "chilled", by: 2 }, { kind: "elixir", by: 4 }] })).toMatchObject({ pinned: true, chilled: true, elixir: true });
    expect(statusLooks({ effects: [{ kind: "something-new", by: 1 }] })).toEqual({ vanished: false, shielded: false, pinned: false, chilled: false, marked: false, elixir: false, lifetap: false, bubble: false, guarded: false });
    for (let f = 0; f < 6; f++) {
      const d = HEX_DIRECTIONS[f];
      expect(facingOf({ q: 5, r: 2, facing: f })).toEqual({ dir: d, behind: { q: 5 - d.q, r: 2 - d.r } });
    }
    expect(facingOf({ q: 5, r: 2 })).toBeUndefined();
  });
});

function seeded(seed: number): Draw {
  let a = seed >>> 0;
  return (n) => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n);
  };
}

describe("recorded v2 games: the merged engine played by its own bots, every entry a real look", () => {
  it("every action entry of every game plays a non-neutral look, and every ability comes up", () => {
    const seenActions = new Set<string>();
    const shapes = new Set<string>();
    let entries = 0;
    for (let g = 0; g < 40; g++) {
      const map = ARENA_MAP_KEYS[g % ARENA_MAP_KEYS.length];
      const party = Array.from({ length: 5 }, (_, i) => ({ kind: ARENA_HEROES[(g + i) % ARENA_HEROES.length] as HeroKind, name: `H${i}` }));
      const draw = seeded(77 + 13 * g);
      const s = startArena(party, draw, map);
      let seen = s.log.length ? s.log[s.log.length - 1].n : 0;
      for (let step = 0; step < 400 && s.status === "playing"; step++) {
        const before = seen;
        playBotTurn(s, draw);
        if (currentUnit(s) === undefined && s.status === "playing") break;
        // The view the client gets after this write: its log, its units as they stand now.
        const batch: ArenaLogEntry[] = s.log.filter((e) => e.n > before);
        if (!batch.length) break;
        seen = batch[batch.length - 1].n;
        const ev = eventsFromLog(s.log, before, s.units, s.map);
        for (const e of batch) {
          const action = (e as { action?: string }).action;
          if (!action || action === "wait") continue;
          entries++;
          seenActions.add(action);
          if (e.t === "area") shapes.add("area");
          if (e.t === "swap") shapes.add("swap");
          if (e.t === "attack" && e.outcome === "blocked") shapes.add("blocked");
          if (e.t === "attack" && e.behind) shapes.add("behind");
          const mine = ev.filter((x) => x.n === e.n);
          expect(mine.length, `${e.t} ${action} n${e.n} has no event`).toBeGreaterThan(0);
          for (const x of mine) expect(style(x), `${e.t} ${action} n${e.n}`).not.toBe("neutral");
        }
        for (const e of batch) if (e.t === "move" && e.how) shapes.add(`move:${e.how}`);
        for (const e of ev) if (e.kind === "blink") shapes.add("blink");
        playThrough(ev, s.units.map((u) => ({ q: u.q, r: u.r, hp: u.hp, ...(u.down ? { down: true } : {}) })));
      }
    }
    expect(entries).toBeGreaterThan(500);
    for (const key of ARENA_ABILITY_KEYS) expect([...seenActions], `ability ${key} never came up`).toContain(actionId(key));
    for (const shape of ["area", "swap", "blocked", "behind", "move:dash", "move:blink"]) expect([...shapes], shape).toContain(shape);
  }, 120_000);
});
