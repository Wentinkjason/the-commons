// What: pathing (moved verbatim from arena.ts in the 2026-12-07 split): who stands where, the cheapest cost to every
// hex, where a unit may end a walk or a jump, its speed now, and the path to a hex.
import { ARENA_EFFECTS } from "../arena-classes.js";
import { hexDistance, hexKey, neighbours, type Hex } from "./hex.js";
import { TILE_COST, lineOfSight, mapHexes, tileAt } from "./maps.js";
import { isActive, mapOf, statsOf, unitHex, type ArenaState } from "./state.js";

// ---------------------------------------------------------------- pathing

/** Who stands where: hex key to unit number, active units only. */
export function occupancy(s: ArenaState): Map<string, number> {
  const m = new Map<string, number>();
  s.units.forEach((u, i) => { if (isActive(u)) m.set(hexKey(u), i); });
  return m;
}

export interface PathNode { hex: Hex; cost: number; prev?: string }

/**
 * The cheapest cost from a unit's hex to every hex it could walk to (Dijkstra; entering water costs 2, floor and doors 1,
 * pits and walls never): it may pass through hexes its own side stands on, never through the other side's. Ties are
 * settled in a fixed order (the neighbour order, then the hex key), so the same board always gives the same paths.
 * `limit` stops the search past that cost. Includes the unit's own hex at cost 0.
 */
export function pathCosts(s: ArenaState, unit: number, limit = Infinity): Map<string, PathNode> {
  const map = mapOf(s);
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
      const tile = tileAt(map, n);
      const step = tile === undefined ? null : TILE_COST[tile];
      if (step === null) continue;
      const who = occ.get(hexKey(n));
      if (who !== undefined && s.units[who].side !== me.side) continue; // the other side blocks
      const cost = node.cost + step;
      if (cost > limit) continue;
      const nk = hexKey(n);
      const had = best.get(nk);
      if (!had || cost < had.cost) {
        const next = { hex: n, cost, prev: key };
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
  return out;
}

/** Arena v2: a unit's speed now: its kind's, changed by its effects (Pinned: 2 shorter, at least 1). */
export function speedOf(s: ArenaState, unit: number): number {
  const u = s.units[unit];
  let sp = statsOf(u).speed;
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
    out.set(hexKey(hex), { hex, cost: d });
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
