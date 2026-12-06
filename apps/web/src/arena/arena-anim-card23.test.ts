// What: review card #23 (Scout, ruled 2026-12-06) on the arena's animations (arena-anim.ts), each ruling a test written
// red first: (1) a walk is the engine's own way as of that log entry (round the other side), or a snap, never an illegal
// shortcut; hit testing and legal moves never read the drawn units; (2) one registry of looks, the action first, then the
// class, else neutral, and unknown classes or actions never break playback; (3) a ring only for an explicit area (center
// and radius), a target list alone is a hit on each; (4) the game-ending blow is kept and played once, live only;
// (5) REDUCE MOTION mid-queue drops what waits at once.
// How to tell it works: `npm test -w apps/web`.
import { describe, expect, it } from "vitest";
import {
  ARENA_MAPS, actHero, cloneArena, currentUnit, hexKey, legalFor, mapHexes, moveHero, startArena, type ArenaState,
} from "@commons/shared";
import {
  createAnimQueue, drawnState, durationOf, effectVoxels, eventsFromLog, finaleFor, resolveLook, walkPath,
  type AnimEvent, type EffectPlaces,
} from "./arena-anim";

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
type Walk = Extract<AnimEvent, { kind: "walk" }>;
type LogIn = Parameters<typeof eventsFromLog>[0];

/** Mara (the knight) at h0 with a goblin on h1, the straight way to h2: the engine walks her round it (cost 3). */
function blockedWalk() {
  const floor = new Set(mapHexes(ARENA_MAPS["flooded-hall"]).filter((x) => x.tile === "floor").map((x) => hexKey(x.hex)));
  const dirs = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
  for (const k of floor) {
    const [q, r] = k.split(",").map(Number);
    for (const [dq, dr] of dirs) {
      const h0 = { q, r }, h1 = { q: q + dq, r: r + dr }, h2 = { q: q + 2 * dq, r: r + 2 * dr };
      if (!floor.has(hexKey(h1)) || !floor.has(hexKey(h2))) continue;
      const s = cloneArena(game().s);
      const g = s.units.findIndex((u) => u.kind === "goblin");
      s.units.forEach((u, i) => { if (i !== 0 && i !== g) u.down = true; });
      Object.assign(s.units[0], h0);
      Object.assign(s.units[g], h1);
      s.at = s.order.indexOf(0);
      s.moved = false;
      const before = lastN(s);
      if (moveHero(s, 0, h2) === null) return { s, before, h0, h1, h2, g };
    }
  }
  throw new Error("no blocked walk on the Flooded Hall");
}

describe("card #23 (1): a walk is the engine's own way as of its entry, or no walk at all", () => {
  it("never crosses a hex the other side stood on at that moment (red before: the straight way through the goblin)", () => {
    const { s, before, h0, h1, h2 } = blockedWalk();
    expect(walkPath("flooded-hall", h0, h2).map(hexKey)).toContain(hexKey(h1)); // the naive way goes through it
    const [walk] = eventsFromLog(s.log, before, s.units, s.map) as Walk[];
    expect(walk.kind).toBe("walk");
    expect(walk.snap).toBeFalsy();
    expect(walk.path.map(hexKey)).not.toContain(hexKey(h1));
    expect(walk.path[0]).toEqual(h0);
    expect(walk.path.at(-1)).toEqual(h2);
    expect(walk.path).toHaveLength(4); // cost 3: round the goblin
  });
  it("occupancy is rebuilt as of the entry: a blocker that walks off later in the batch still blocked it", () => {
    const { s, before, h1, g } = blockedWalk();
    const later = cloneArena(s);
    const away = mapHexes(ARENA_MAPS[s.map]).find((x) => x.tile === "floor" && !later.units.some((u) => !u.down && u.q === x.hex.q && u.r === x.hex.r))!.hex;
    const from = { q: later.units[g].q, r: later.units[g].r };
    later.units[g].q = away.q;
    later.units[g].r = away.r;
    later.log.push({ n: lastN(s) + 1, t: "move", round: s.round, unit: g, from, to: away, cost: 1 });
    const walks = eventsFromLog(later.log, before, later.units, later.map).filter((e) => e.kind === "walk") as Walk[];
    expect(walks[0].path.map(hexKey)).not.toContain(hexKey(h1));
    expect(walks[0].snap).toBeFalsy();
  });
  it("no way of the logged cost (the move doesn't fit what the board knows): a snap, no walk drawn", () => {
    const { s, before, h0, h2 } = blockedWalk();
    const odd = cloneArena(s);
    const m = odd.log.find((e) => e.n > before && e.t === "move") as Extract<ArenaState["log"][number], { t: "move" }>;
    m.cost = 1; // no way there costs 1
    const [walk] = eventsFromLog(odd.log, before, odd.units, odd.map) as Walk[];
    expect(walk.snap).toBe(true);
    expect(walk.path).toEqual([h0, h2]);
    expect(durationOf(walk, false)).toBe(0);
    const q = createAnimQueue();
    q.push([walk], 0);
    expect(q.step(0)).toBeUndefined(); // nothing to play: it is where the server says at once
    expect(drawnState(odd.units, undefined, q.waiting()).units[0]).toMatchObject(h2);
  });
  it("hit testing and legal moves never read the drawn (interpolated) units: drawnState leaves the scene's units alone", () => {
    const { s, before } = blockedWalk();
    const snapshot = JSON.stringify(s.units);
    const legal = JSON.stringify(legalFor(s));
    const [walk] = eventsFromLog(s.log, before, s.units, s.map);
    const d = drawnState(s.units, { event: walk, t: 0.5 }, []);
    expect(d.units[0].walk).toBeDefined();
    expect(d.units).not.toBe(s.units);
    expect(JSON.stringify(s.units)).toBe(snapshot);
    expect(JSON.stringify(legalFor(s))).toBe(legal);
  });
});

describe("card #23 (2): one registry of looks: the action first, then the class, else neutral", () => {
  it("resolves the action before the class, the class before its reach, and anything unknown to neutral", () => {
    // Arena v2's real ids: the Alchemist's basic attack ("vial") is a lob; its Fire Flask ("flask") is a blast.
    expect(resolveLook("alchemist", "vial").style).toBe("lob");
    expect(resolveLook("alchemist", "flask").style).toBe("blast");
    expect(resolveLook("wizard", "firebolt").style).toBe("bolt");
    expect(resolveLook("wizard", "frost").style).toBe("frost");
    expect(resolveLook("wizard").style).toBe("bolt");
    expect(resolveLook("archer").style).toBe("dart");
    expect(resolveLook("ranger").style).toBe("dart");
    expect(resolveLook("knight").style).toBe("swing");
    expect(resolveLook("wizard", "no-such-action").style).toBe("bolt");
    expect(resolveLook("no-such-class").style).toBe("neutral");
    expect(resolveLook("no-such-class", "no-such-action").style).toBe("neutral");
  });
  it("an attack by an unknown class and an unknown action kind both play through without breaking", () => {
    const log = [
      { n: 1, t: "attack", round: 1, unit: 0, target: 1, face: 12, mod: 2, versus: 10, outcome: "hit", amount: 3, hp: 3 },
      { n: 2, t: "zap", round: 1, unit: 1, target: 0 },
      { n: 3, t: "attack", round: 1, unit: 1, target: 0, face: 12, mod: 2, versus: 10, outcome: "miss", amount: 0, hp: 9, action: "vial" },
    ] as unknown as LogIn;
    const units = [{ kind: "no-such-class", side: "hero" as const, q: 1, r: 1, hp: 9 }, { kind: "alchemist", side: "monster" as const, q: 3, r: 1, hp: 3 }];
    const ev = eventsFromLog(log, 0, units, "flooded-hall");
    expect(ev.map((e) => e.kind)).toEqual(["melee", "hit", "shot"]);
    const style = (e: AnimEvent) => (e as { look: { style: string } }).look.style;
    expect(ev.map(style)).toEqual(["neutral", "neutral", "lob"]);
    const q = createAnimQueue({ maxBacklogMs: Infinity });
    q.push(ev, 0);
    const places: EffectPlaces = { from: [0, 10, 0], to: [40, 10, 0], floorFrom: [0, 0, 0], floorTo: [40, 0, 0], hex: 19, colour: 0x888888 };
    for (let t = 0; q.busy() && t < 10_000; t += 16) {
      const now = q.step(t);
      const d = drawnState(units, now, now ? q.waiting() : []);
      expect(d.units).toHaveLength(2);
      if (now) for (const v of effectVoxels(now.event, now.t, places)) expect(Number.isFinite(v.x + v.y + v.z + v.size)).toBe(true);
    }
    expect(q.busy()).toBe(false);
  });
});

describe("card #23 (3): a ring only for an area entry (center, radius, hit); a target list alone is hits", () => {
  const four = [{ kind: "knight" }, { kind: "wizard" }, { kind: "goblin" }, { kind: "goblin" }];
  it("targets without an area: a hit on each, no ring", () => {
    const ev = eventsFromLog([{ n: 6, t: "blast", round: 1, unit: 1, targets: [2, 3] }] as unknown as LogIn, 0, four, "flooded-hall");
    expect(ev.map((e) => e.kind)).toEqual(["hit", "hit"]);
    expect(ev.map((e) => (e as { target: number }).target)).toEqual([2, 3]);
  });
  it("arena v2's area entry (`{t: 'area', center, radius, hit}`): one ring there, of that radius; its rolls are splashes", () => {
    const ev = eventsFromLog([
      { n: 6, t: "area", round: 1, unit: 1, ability: "burst", action: "burst", center: { q: 4, r: 2 }, radius: 2, hit: [2, 3] },
      { n: 7, t: "attack", round: 1, unit: 1, target: 2, face: 9, mod: 5, versus: 12, outcome: "hit", amount: 3, hp: 3, ability: "burst", action: "burst" },
      { n: 8, t: "attack", round: 1, unit: 1, target: 3, face: 2, mod: 5, versus: 12, outcome: "miss", amount: 0, hp: 6, ability: "burst", action: "burst" },
    ] as unknown as LogIn, 0, four, "flooded-hall");
    expect(ev.map((e) => e.kind)).toEqual(["area", "shot", "shot"]);
    expect(ev[0]).toMatchObject({ kind: "area", unit: 1, center: { q: 4, r: 2 }, radius: 2, targets: [2, 3], look: { style: "blast", via: "bolt" } });
    expect(ev.slice(1).map((e) => (e as { look: { style: string } }).look.style)).toEqual(["splash", "splash"]);
    const places: EffectPlaces = { from: [0, 10, 0], to: [0, 10, 0], floorFrom: [0, 0, 0], floorTo: [0, 0, 0], floorAt: [100, 0, 0], hex: 19, colour: 0x888888 };
    const far = Math.max(...effectVoxels(ev[0], 0.7, places).filter((v) => v.glow && v.y < 2).map((v) => Math.hypot(v.x - 100, v.z)));
    expect(far).toBeGreaterThan(19 * 1.6);
    expect(far).toBeLessThan(19 * 2.4);
  });
  it("an attack entry carrying no area entry before it is its own blow, never a ring", () => {
    const ev = eventsFromLog([{ n: 6, t: "attack", round: 1, unit: 1, target: 2, face: 9, mod: 5, versus: 12, outcome: "hit", amount: 3, hp: 3, action: "firebolt" }] as unknown as LogIn, 0, four, "flooded-hall");
    expect(ev.map((e) => e.kind)).toEqual(["shot"]);
  });
});

describe("card #23 (4): the game-ending blow", () => {
  it("the decisive blow and its fall are kept through any trimming, and a repeated batch plays them once", () => {
    const { s, draw } = game();
    for (let k = 0; k < 400 && s.status === "playing"; k++) play(s, draw, 1);
    expect(s.status).not.toBe("playing");
    const ev = eventsFromLog(s.log, s.log[0].n - 1, s.units, s.map);
    const last = ev.filter((e) => e.kind === "melee" || e.kind === "shot").at(-1)!;
    expect(last.keep).toBe(true);
    const kept = ev.filter((e) => e.keep);
    const q = createAnimQueue({ maxBacklogMs: 300 });
    q.push(ev, 0);
    for (const k of kept) expect(q.pending()).toContain(k);
    q.push(ev, 0);
    expect(q.pending().filter((e) => e === last)).toHaveLength(1);
  });
  it("a kept blow in the middle survives a backlog of later events too", () => {
    const hit = (n: number, keep = false): AnimEvent => ({ kind: "melee", n, unit: 0, target: 2, outcome: "hit", amount: 1, hp: 1, look: { style: "swing", colour: 0 }, ...(keep ? { keep: true as const } : {}) });
    const q = createAnimQueue({ maxBacklogMs: 600 });
    q.push([hit(1), hit(2, true), ...Array.from({ length: 12 }, (_, i) => hit(3 + i))], 0);
    expect(q.pending().map((e) => e.n)).toContain(2);
  });
  it("finaleFor: only a live change from playing to over, once, never under reduced motion", () => {
    const won = { id: "a", status: "won" as const };
    expect(finaleFor(undefined, won, false)).toBe(false); // a reconnect into a won game: the summary at once
    expect(finaleFor({ id: "a", status: "playing" }, won, false)).toBe(true);
    expect(finaleFor({ id: "a", status: "won" }, won, false)).toBe(false); // the same view again: once only
    expect(finaleFor({ id: "b", status: "playing" }, won, false)).toBe(false); // another arena
    expect(finaleFor({ id: "a", status: "playing" }, won, true)).toBe(false); // reduced motion: at once
    expect(finaleFor({ id: "a", status: "playing" }, { id: "a", status: "playing" }, false)).toBe(false);
  });
});

describe("card #23 (5): REDUCE MOTION mid-queue", () => {
  it("clear() drops everything at once: the final state drawn, nothing waiting", () => {
    const { s, draw } = game();
    const before = cloneArena(s);
    play(s, draw, 3);
    const q = createAnimQueue();
    q.push(eventsFromLog(s.log, lastN(before), s.units, s.map), 0);
    expect(q.busy()).toBe(true);
    q.clear();
    expect(q.step(1)).toBeUndefined();
    expect(drawnState(s.units, undefined, q.waiting()).units).toEqual(plain(s));
  });
});
