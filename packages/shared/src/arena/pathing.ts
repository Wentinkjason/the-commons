// What: pathing (moved verbatim from arena.ts in the 2026-12-07 split): who stands where, the cheapest cost to every
// hex, where a unit may end a walk or a jump, its speed now, and the path to a hex.
import { ARENA_EFFECTS } from "../arena-classes.js";
import { hexDistance, hexKey, neighbours, type Hex } from "./hex.js";
import { TILE_COST, lineOfSight, mapHexes, tileAt } from "./maps.js";
import { isActive, mapOf, statsIn, unitHex, type ArenaState } from "./state.js";
import { burningAt, groundAt } from "./boss-state.js";

// ---------------------------------------------------------------- pathing

/** Who stands where: hex key to unit number, active units only. */
export function occupancy(s: ArenaState): Map<string, number> {
  const m = new Map<string, number>();
  s.units.forEach((u, i) => { if (isActive(u)) m.set(hexKey(u), i); });
  return m;
}

/** `burn` (2026-12-17): the way there enters burning ground. */
export interface PathNode { hex: Hex; cost: number; prev?: string; burn?: true }

/**
 * What entering a hex costs this unit: its tile's cost, changed by a boss's ground (ash and flooded 2, drained 1; a tile
 * that can't be entered stays so). A boss walks its own ground at the tile's cost: it never slows itself.
 */
function enterCost(s: ArenaState, unit: number, h: Hex): number | null {
  const tile = tileAt(mapOf(s), h);
  const base = tile === undefined ? null : TILE_COST[tile];
  if (base === null || !s.boss?.ground) return base;
  const g = groundAt(s, h)?.kind;
  if (g === "drained") return 1;
  return (g === "ash" || g === "flooded") && s.boss.unit !== unit ? 2 : base;
}

/**
 * The cheapest cost from a unit's hex to every hex it could walk to (Dijkstra; entering water costs 2, floor and doors 1,
 * pits and walls never): it may pass through hexes its own side stands on, never through the other side's. Ties are
 * settled in a fixed order (the neighbour order, then the hex key), so the same board always gives the same paths.
 * `limit` stops the search past that cost. Includes the unit's own hex at cost 0. `noFire`: never through burning ground.
 * Between two ways as cheap, the one that keeps out of the fire. `avoid`: hexes never entered (a boss keeping off a prop).
 */
export function pathCosts(s: ArenaState, unit: number, limit = Infinity, noFire = false, avoid?: ReadonlySet<string>): Map<string, PathNode> {
  const me = s.units[unit];
  const occ = occupancy(s);
  const start = unitHex(me);
  const best = new Map<string, PathNode>([[hexKey(start), { hex: start, cost: 0 }]]);
  const open: PathNode[] = [{ hex: start, cost: 0 }];
  const done = new Set<string>();
  while (open.length) {
    // The cheapest open node; ties by its key's order (q then r), so the walk is deterministic.
    let bi = 0;
    for (let i = 1; i < open.length; i++) {
      const a = open[i], b = open[bi];
      if (a.cost < b.cost || (a.cost === b.cost && (a.hex.q < b.hex.q || (a.hex.q === b.hex.q && a.hex.r < b.hex.r)))) bi = i;
    }
    const node = open.splice(bi, 1)[0];
    const key = hexKey(node.hex);
    if (done.has(key)) continue;
    done.add(key);
    for (const n of neighbours(node.hex)) {
      const step = enterCost(s, unit, n);
      if (step === null) continue;
      const hot = burningAt(s, n);
      if ((hot && noFire) || avoid?.has(hexKey(n))) continue;
      const burn = hot || !!best.get(key)!.burn;
      const who = occ.get(hexKey(n));
      if (who !== undefined && s.units[who].side !== me.side) continue; // the other side blocks
      const cost = node.cost + step;
      if (cost > limit) continue;
      const nk = hexKey(n);
      const had = best.get(nk);
      if (!had || cost < had.cost || (cost === had.cost && had.burn && !burn)) {
        const next: PathNode = { hex: n, cost, prev: key, ...(burn ? { burn: true as const } : {}) };
        best.set(nk, next);
        open.push(next);
      }
    }
  }
  return best;
}

/** Hexes the unit may END a move on this turn (within its speed, nobody standing there), with their costs; not its own. */
export function reachable(s: ArenaState, unit: number): Map<string, PathNode> {
  const occ = occupancy(s);
  const out = new Map<string, PathNode>();
  for (const [k, node] of pathCosts(s, unit, speedOf(s, unit))) {
    if (node.cost > 0 && !occ.has(k)) out.set(k, node);
  }
  // 2026-12-17: a hex it can also reach without entering the fire is reached that way, even when that way is longer.
  if ([...out.values()].some((n) => n.burn)) {
    for (const [k, node] of pathCosts(s, unit, speedOf(s, unit), true)) if (out.get(k)?.burn) out.set(k, node);
  }
  return out;
}

/** Arena v2: a unit's speed now: its kind's, changed by its effects (Pinned: 2 shorter, at least 1). */
export function speedOf(s: ArenaState, unit: number): number {
  const u = s.units[unit];
  let sp = statsIn(s, unit).speed;
  for (const e of u.effects ?? []) sp = ARENA_EFFECTS[e.kind]?.speed?.(sp) ?? sp;
  return sp;
}

/**
 * Arena v2: where a jump (Blink) may land: every hex within `reach` the unit can see, that can be stood on (floor, door,
 * water), with nobody on it; over pits, water and units alike. Cost: the hexes jumped.
 */
export function jumpable(s: ArenaState, unit: number, reach: number): Map<string, PathNode> {
  const map = mapOf(s);
  const me = unitHex(s.units[unit]);
  const occ = occupancy(s);
  const out = new Map<string, PathNode>();
  for (const { hex, tile } of mapHexes(map)) {
    const d = hexDistance(me, hex);
    if (d < 1 || d > reach || TILE_COST[tile] === null || occ.has(hexKey(hex)) || !lineOfSight(map, me, hex)) continue;
    // 2026-12-17: landing in the fire burns, and the lit hex says so (so a bot never jumps there).
    out.set(hexKey(hex), { hex, cost: d, ...(burningAt(s, hex) ? { burn: true as const } : {}) });
  }
  return out;
}

/** The hexes the hero whose turn it is may move to now: a granted extra move first (Dash, Blink), else its walk. */
export function movesNow(s: ArenaState, unit: number): Map<string, PathNode> {
  if (s.extraMove) return s.extraMove.reach !== undefined ? jumpable(s, unit, s.extraMove.reach) : reachable(s, unit);
  return s.moved ? new Map() : reachable(s, unit);
}

/** The path to `key` from a pathCosts result, start first. */
export function pathTo(costs: Map<string, PathNode>, key: string): PathNode[] {
  const out: PathNode[] = [];
  for (let k: string | undefined = key; k !== undefined; k = costs.get(k)?.prev) {
    const n = costs.get(k);
    if (!n) break;
    out.unshift(n);
  }
  return out;
}
