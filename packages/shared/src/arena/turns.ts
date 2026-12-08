// What: a new arena and its turns (moved verbatim from arena.ts in the 2026-12-07 split): startArena (the units,
// initiative, round 1), win and lose, the turn passing (effects, cooldowns, rounds, the round limit), and the monster
// rule (monsterPlan), played by runMonsters.
import { ARENA_EFFECTS } from "../arena-classes.js";
import { hexDistance, hexKey } from "./hex.js";
import { ARENA_MAPS, DEFAULT_ARENA_MAP, isArenaMapKey, type ArenaMapKey, type PartySize } from "./maps.js";
import { ARENA_LIMITS, UNIT_STATS, type MonsterKind } from "./units.js";
import { isActive, unitHex, type ArenaHeroInput, type ArenaReason, type ArenaState, type ArenaStatus, type ArenaUnit, type Draw } from "./state.js";
import { log } from "./events.js";
import { occupancy, pathCosts, pathTo, speedOf, type PathNode } from "./pathing.js";
import { canStrike, strike, walk } from "./combat.js";

/** Monster names: a kind met once is plain ("Ogre"); met more than once, numbered ("Goblin 1"). */
function monsterNames(roster: readonly MonsterKind[]): string[] {
  const seen = new Map<MonsterKind, number>();
  return roster.map((k) => {
    const n = (seen.get(k) ?? 0) + 1;
    seen.set(k, n);
    return roster.filter((x) => x === k).length > 1 ? `${UNIT_STATS[k].name} ${n}` : UNIT_STATS[k].name;
  });
}

/**
 * A new arena on `mapKey` (default the Flooded Hall): the heroes (1 to 5, in seat order) on the map's hero spawns, the
 * map's own roster for their number on its monster spawns, initiative rolled once for every unit (d20 + its bonus:
 * higher first; ties heroes first, then the lower unit number), round 1, and the monsters before the first hero already
 * played (runMonsters). Throws on a party size outside 1..5 or a map that isn't one (the caller checks first: a
 * programming error, never a member's).
 */
export function startArena(heroes: readonly ArenaHeroInput[], draw: Draw, mapKey: ArenaMapKey = DEFAULT_ARENA_MAP): ArenaState {
  if (heroes.length < ARENA_LIMITS.heroesMin || heroes.length > ARENA_LIMITS.heroesMax) throw new Error(`arena: 1 to ${ARENA_LIMITS.heroesMax} heroes`);
  if (!isArenaMapKey(mapKey)) throw new Error("arena: no such map");
  const map = ARENA_MAPS[mapKey];
  const roster = map.roster[heroes.length as PartySize];
  const names = monsterNames(roster);
  const tally = { dealt: 0, felled: 0, healed: 0 };
  const units: ArenaUnit[] = [
    ...heroes.map((h, i): ArenaUnit => ({
      kind: h.kind, side: "hero", name: h.name, ...(h.member ? { member: { type: h.member.type, id: h.member.id } } : {}),
      ...map.heroSpawns[i], hp: UNIT_STATS[h.kind].hp, ...tally,
    })),
    ...roster.map((k, i): ArenaUnit => ({ kind: k, side: "monster", name: names[i], ...map.monsterSpawns[i], hp: UNIT_STATS[k].hp, ...tally, facing: 1 })),
  ];
  const faces = units.map(() => draw(20) + 1);
  const mods = units.map((u) => UNIT_STATS[u.kind].init);
  const order = units.map((_, i) => i).sort((a, b) =>
    (faces[b] + mods[b]) - (faces[a] + mods[a])
    || (units[a].side === units[b].side ? 0 : units[a].side === "hero" ? -1 : 1)
    || a - b);
  const s: ArenaState = {
    v: 1, map: mapKey, status: "playing", round: 1, order, at: 0, moved: false, turns: 0, units,
    init: { faces, mods }, log: [], seq: 1,
  };
  log(s, { t: "start" });
  runMonsters(s, draw);
  return s;
}

// ---------------------------------------------------------------- turns

/** Win or lose by who is still standing. */
export function checkEnd(s: ArenaState): void {
  if (s.status !== "playing") return;
  if (s.units.every((u) => u.side !== "monster" || !isActive(u))) finish(s, "won", "cleared");
  else if (s.units.every((u) => u.side !== "hero" || !isActive(u))) finish(s, "lost", "fallen");
}

export function finish(s: ArenaState, result: Exclude<ArenaStatus, "playing">, reason: ArenaReason): void {
  s.status = result;
  s.reason = reason;
  log(s, { t: "end", result, reason });
}

/**
 * The turn passes to the next active unit in the order (past the last: round + 1; past round 20: lost on time). Every
 * pass is one turn (s.turns), so the table's turn number moves and a stale move or action is refused.
 */
export function nextTurn(s: ArenaState): void {
  if (s.status !== "playing") return;
  // Arena v2: the turn that ends takes its own-turn effects with it (Pinned), and its bonus and extra move.
  const ending = s.units[s.order[s.at]];
  if (ending?.effects) {
    ending.effects = ending.effects.flatMap((e) => {
      if (ARENA_EFFECTS[e.kind]?.lasts !== "own") return [e];
      if (e.fresh) { const { fresh: _f, ...rest } = e; return [rest]; } // put on this turn: this end doesn't count
      const left = (e.turns ?? 1) - 1;
      return left > 0 ? [{ ...e, turns: left }] : [];
    });
    if (!ending.effects.length) delete ending.effects;
  }
  delete s.bonus;
  delete s.extraMove;
  for (let tries = 0; tries <= s.order.length; tries++) {
    s.at += 1;
    if (s.at >= s.order.length) {
      s.at = 0;
      s.round += 1;
      if (s.round > ARENA_LIMITS.roundLimit) {
        s.round = ARENA_LIMITS.roundLimit;
        finish(s, "lost", "time");
        s.turns += 1;
        return;
      }
      log(s, { t: "round" });
    }
    if (isActive(s.units[s.order[s.at]])) break;
  }
  s.moved = false;
  s.turns += 1;
  beginTurn(s, s.order[s.at]);
}

/**
 * Arena v2: a unit's turn begins: its cooldowns count down one, and the effects it gave that last "until the giver's
 * next turn" (Mark, Elixir) end, on every unit.
 */
function beginTurn(s: ArenaState, unit: number): void {
  const u = s.units[unit];
  if (!u || !isActive(u)) return;
  if (u.cooldowns) {
    for (const k of Object.keys(u.cooldowns)) if (--u.cooldowns[k] <= 0) delete u.cooldowns[k];
    if (!Object.keys(u.cooldowns).length) delete u.cooldowns;
  }
  for (const x of s.units) {
    if (!x.effects) continue;
    x.effects = x.effects.filter((e) => !(e.by === unit && ARENA_EFFECTS[e.kind]?.lasts === "giver"));
    if (!x.effects.length) delete x.effects;
  }
}

/** While it is a monster's turn (or a gone unit's), play it and pass on, until a hero's turn or the end. */
export function runMonsters(s: ArenaState, draw: Draw): void {
  for (let guard = 0; s.status === "playing" && guard < 10_000; guard++) {
    const u = s.order[s.at];
    if (!isActive(s.units[u])) { nextTurn(s); continue; }
    if (s.units[u].side === "hero") return;
    monsterTurn(s, u, draw);
    checkEnd(s);
    nextTurn(s);
  }
}

/**
 * What a monster will do (the monster rule, without dice): its target, and where it walks first (null: it stays).
 * Exported for the tests and the text board; monsterTurn carries it out.
 */
export function monsterPlan(s: ArenaState, m: number): { target?: number; to: PathNode | null } {
  const me = s.units[m];
  // Arena v2: a vanished hero isn't a monster's to go for (the owner's Vanish).
  const heroes = s.units.flatMap((u, i) => (u.side === "hero" && isActive(u) && !(u.effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.untargetable) ? [i] : []));
  if (!heroes.length) return { to: null };
  const costs = pathCosts(s, m);
  const occ = occupancy(s);
  const endable = (k: string) => !occ.has(k) || occ.get(k) === m;
  // The cheapest attack position for each hero (a hex it may stand on, from which that hero is in its reach).
  let best: { target: number; node: PathNode } | undefined;
  for (const h of heroes) {
    let mine: PathNode | undefined;
    for (const [k, node] of costs) {
      if (!endable(k) || !canStrike(s, m, h, node.hex)) continue;
      if (!mine || node.cost < mine.cost || (node.cost === mine.cost && hexKey(node.hex) < hexKey(mine.hex))) mine = node;
    }
    if (!mine) continue;
    const better = !best || mine.cost < best.node.cost
      || (mine.cost === best.node.cost && (s.units[h].hp < s.units[best.target].hp || (s.units[h].hp === s.units[best.target].hp && h < best.target)));
    if (better) best = { target: h, node: mine };
  }
  const speed = speedOf(s, m); // arena v2: a pinned monster walks 2 hexes less
  if (best) {
    if (best.node.cost === 0) return { target: best.target, to: null };
    // Walk the path toward it as far as the speed allows, ending on a hex nobody stands on.
    const path = pathTo(costs, hexKey(best.node.hex));
    let stop: PathNode | null = null;
    for (const n of path) if (n.cost > 0 && n.cost <= speed && endable(hexKey(n.hex))) stop = n;
    return { target: best.target, to: stop };
  }
  // No attack position anywhere: close in on the nearest hero (by hexes; ties lower HP, then lower number).
  const near = heroes.slice().sort((a, b) =>
    hexDistance(unitHex(me), unitHex(s.units[a])) - hexDistance(unitHex(me), unitHex(s.units[b]))
    || s.units[a].hp - s.units[b].hp || a - b)[0];
  const goal = unitHex(s.units[near]);
  let stop: PathNode | null = null;
  let bestD = hexDistance(unitHex(me), goal);
  for (const [k, node] of costs) {
    if (node.cost === 0 || node.cost > speed || !endable(k)) continue;
    const d = hexDistance(node.hex, goal);
    const tie = stop !== null && d === bestD && (node.cost < stop.cost || (node.cost === stop.cost && k < hexKey(stop.hex)));
    if (d < bestD || tie) { bestD = d; stop = node; }
  }
  return { to: stop };
}

function monsterTurn(s: ArenaState, m: number, draw: Draw): void {
  const plan = monsterPlan(s, m);
  if (plan.to) walk(s, m, plan.to);
  if (plan.target !== undefined && canStrike(s, m, plan.target)) strike(s, m, plan.target, draw);
  else if (!plan.to) log(s, { t: "wait", unit: m, action: "wait" });
}
