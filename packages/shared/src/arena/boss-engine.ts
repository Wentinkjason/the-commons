// What: the engine half of an arena boss (2026-12-17, card #8; the contract is boss.ts, a boss's own rules are its file in
// bosses/): it is coming, it rises, its turn (the ground ages, its marks land, a dazed turn goes by, a new phase begins,
// its rule plays the rest), a hero USING a prop, its fall, and the BossApi its rule plays through.
// Why one file: the five bosses share every moment but their own specials, so fairness (a mark names its hexes a turn
// ahead, everyone in it has a way out, a pending mark lands as marked) is kept here once, not five times.
// How to tell it works: test/arena-boss.test.ts (each promise in boss.ts's header).
// What makes it stale: a boss with adds or two bodies; a mark that lands on anything but the boss's own turn.
import { HEX_DIRECTIONS, hexDistance, hexKey, neighbours, sameHex, type Hex } from "./hex.js";
import { TILE_COST, lineOfSight, mapHexes, offsetToAxial, tileAt } from "./maps.js";
import { UNIT_STATS } from "./units.js";
import { currentUnit, facingToward, isActive, isSurvivor, mapOf, statsIn, statsOf, unitHex, type ArenaState, type ArenaUnit, type Draw } from "./state.js";
import { ARENA_EFFECTS } from "../arena-classes.js";
import { log } from "./events.js";
import { occupancy, pathCosts } from "./pathing.js";
import { flatHit, harm, strike, targetsFrom, walk } from "./combat.js";
import { monsterPlan } from "./turns.js";
import { BOSS_EXIT, BOSS_HP_PER_HERO, type ArenaMark, type BossApi } from "./boss.js";
import { BOSS_RULES } from "./bosses/index.js";
import { usableProp } from "./boss-state.js";

const openHex = (s: ArenaState, h: Hex): boolean => { const t = tileAt(mapOf(s), h); return t !== undefined && TILE_COST[t] !== null; };
const uniqueHexes = (hs: readonly Hex[]): Hex[] => [...new Map(hs.map((h) => [hexKey(h), { q: h.q, r: h.r }])).values()];

// ---------------------------------------------------------------- it comes

/** Where it rises: `first` (the marked one), then its rule's anchors in order, then the nearest free dry floor to the first of them. */
function pickAnchor(s: ArenaState, first?: Hex): Hex {
  const anchors = BOSS_RULES[s.boss!.kind].anchors.map(([c, r]) => offsetToAxial(c, r));
  const occ = occupancy(s);
  const free = (h: Hex) => openHex(s, h) && !occ.has(hexKey(h));
  const named = [...(first ? [first] : []), ...anchors].find(free);
  if (named) return named;
  // Reading order is kept by the sort (it is stable), so the same board always gives the same hex.
  const floor = mapHexes(mapOf(s)).filter(({ hex, tile }) => tile === "floor" && free(hex)).map((x) => x.hex);
  return floor.sort((a, b) => hexDistance(a, anchors[0]) - hexDistance(b, anchors[0]))[0] ?? anchors[0];
}

/** The last regular fell: it is coming. Its anchor and the open hexes round it are marked until the round turns. */
export function bossComing(s: ArenaState): void {
  const b = s.boss!;
  const at = pickAnchor(s);
  b.status = "coming";
  b.anchor = at;
  b.marks = [{ id: b.seq++, kind: "entrance", hexes: [at, ...neighbours(at).filter((h) => openHex(s, h))], round: s.round }];
  log(s, { t: "boss", beat: "coming", boss: b.kind, at, text: BOSS_RULES[b.kind].entrance[0] });
  if (!b.breather) return;
  let back = 0;
  for (const u of s.units) {
    if (!isSurvivor(u)) continue;
    const got = Math.ceil((statsOf(u).hp - u.hp) / 2);
    u.hp += got;
    back += got;
  }
  if (back) log(s, { t: "say", text: `The heroes catch their breath: each gets back half of the HP it had lost (${back} in all).` });
}

/** Push a unit one hex in a direction; false when a wall, a pit, a unit or the edge stops it. */
function push(s: ArenaState, unit: number, dir: number): boolean {
  const u = s.units[unit];
  const to = { q: u.q + HEX_DIRECTIONS[dir].q, r: u.r + HEX_DIRECTIONS[dir].r };
  if (!isActive(u) || !openHex(s, to) || occupancy(s).has(hexKey(to))) return false;
  walk(s, unit, { hex: to, cost: 0 }, "shove");
  return true;
}

/** The round turned (nextTurn): it stands up, last in the order, and whoever stands in the ring is shoved straight out. */
export function bossRise(s: ArenaState, draw: Draw): void {
  const b = s.boss!;
  const rule = BOSS_RULES[b.kind];
  const at = pickAnchor(s, b.anchor);
  const st = UNIT_STATS[b.kind];
  const heroes = s.units.filter((u) => u.side === "hero" && !u.summon).length;
  const hp = rule.hp + BOSS_HP_PER_HERO * (heroes - 1);
  const unit: ArenaUnit = {
    kind: b.kind, side: "monster", name: st.name, q: at.q, r: at.r, hp, ...(hp !== st.hp ? { maxHp: hp } : {}),
    dealt: 0, felled: 0, healed: 0, facing: 1,
  };
  s.units.push(unit);
  b.unit = s.units.length - 1;
  s.order.push(b.unit);
  b.status = "up";
  b.anchor = at;
  b.marks = [];
  log(s, { t: "boss", beat: "rise", boss: b.kind, at, unit: b.unit, text: rule.entrance[1] });
  HEX_DIRECTIONS.forEach((d, i) => {
    const who = occupancy(s).get(hexKey({ q: at.q + d.q, r: at.r + d.r }));
    if (who !== undefined) push(s, who, i);
  });
  rule.rise?.(bossApi(s, draw), s);
}

/** Its fall, said once: after its `down`, before the arena's end (checkEnd). An arena whose boss isn't up: nothing. */
export function bossFell(s: ArenaState): void {
  const b = s.boss;
  if (!b || b.status !== "up") return;
  b.status = "down";
  log(s, { t: "boss", beat: "fall", boss: b.kind, at: unitHex(s.units[b.unit!]), unit: b.unit, text: BOSS_RULES[b.kind].fall });
}

// ---------------------------------------------------------------- its turn

/** The ground ages as its turn begins: one turn less for each; at 0 it goes, or becomes what it leaves. */
function ageGround(s: ArenaState): void {
  const b = s.boss!;
  if (!b.ground) return;
  b.ground = b.ground.flatMap((g) => {
    if (g.left > 1) return [{ ...g, left: g.left - 1 }];
    return g.then ? [{ kind: g.then.kind, hex: g.hex, left: g.then.left }] : [];
  });
  if (!b.ground.length) delete b.ground;
}

/**
 * Its whole turn, in this order: the ground ages; every pending mark lands, exactly as marked; a dazed turn ends there; a
 * phase crossed since begins, but only on a turn no old mark landed in (so an old mark and a new special never share a
 * turn); its rule walks, swings and calls. It stops wherever the fight does: it fell, or the last hero did.
 */
export function bossTurn(s: ArenaState, draw: Draw): void {
  const b = s.boss!;
  const me = b.unit!;
  const rule = BOSS_RULES[b.kind];
  const api = bossApi(s, draw);
  const going = () => s.status === "playing" && isActive(s.units[me]) && s.units.some(isSurvivor);
  const dazed = () => (s.units[me].effects ?? []).some((e) => ARENA_EFFECTS[e.kind]?.skipsTurn);
  const seq = s.seq;
  ageGround(s);
  const wasDazed = dazed();
  const pending = [...b.marks];
  let landed = false;
  for (const m of pending) {
    if (!going()) break;
    if (!b.marks.some((x) => x.id === m.id)) continue; // one before it took it off the board
    b.marks = b.marks.filter((x) => x.id !== m.id);
    log(s, { t: "land", unit: me, id: m.id, kind: m.kind, hexes: m.hexes.map((h) => ({ ...h })), hit: api.caught(m.hexes) });
    if (rule.land(api, s, m)) landed = true;
  }
  if (going()) {
    if (wasDazed) log(s, { t: "dazed", unit: me });
    else if (!dazed()) {
      if (b.next !== undefined && !pending.length) {
        const phase = b.next;
        delete b.next;
        b.phase = phase;
        b.beat = 0;
        rule.phase?.(api, s, phase);
      }
      rule.turn(api, s, landed);
      if (s.seq === seq) log(s, { t: "wait", unit: me, action: "wait" });
    }
  }
  b.turn += 1;
  b.beat += 1;
}

/** A hero uses the prop it stands on (actHero checked it is usable): its rule runs with that hero as the hand behind it. */
export function useProp(s: ArenaState, hero: number, draw: Draw): void {
  const b = s.boss!;
  const { prop, label } = usableProp(s, s.units[hero])!;
  log(s, { t: "use", unit: hero, prop: prop.key, at: { ...prop.hex }, label });
  BOSS_RULES[b.kind].use!.run(bossApi(s, draw, hero), s, hero, prop);
}

// ---------------------------------------------------------------- the rule's hands

/** The BossApi over this arena. `by`: the hero whose act this is (a `use`), so a cancel and a hurt are its own. */
export function bossApi(s: ArenaState, draw: Draw, by?: number): BossApi {
  const b = s.boss!;
  const me = b.unit!;
  const rule = BOSS_RULES[b.kind];
  const self = () => s.units[me];
  const inside = (hexes: readonly Hex[]) => { const k = new Set(hexes.map(hexKey)); return (h: Hex) => k.has(hexKey(h)); };
  const heroes = (summons = true) => s.units.flatMap((u, i) => (u.side === "hero" && isActive(u) && (summons || !u.summon) ? [i] : []));
  const caught = (hexes: readonly Hex[]) => { const on = inside(hexes); return heroes().filter((i) => on(s.units[i])); };
  return {
    draw, me, boss: b, heroes, caught,
    dist: hexDistance,
    sees: (a, c) => lineOfSight(mapOf(s), a, c),
    open: (h) => openHex(s, h),
    at: (h) => occupancy(s).get(hexKey(h)),
    hexes: () => mapHexes(mapOf(s)).filter(({ tile }) => TILE_COST[tile] !== null).map((x) => x.hex),
    cr: offsetToAxial,
    fair(hexes) {
      const on = inside(hexes);
      const occ = occupancy(s);
      // Whoever a person plays: a hero, or a risen skeleton. A caster's bones can't choose to step, so they don't count.
      return caught(hexes).filter((i) => s.units[i].summon?.control !== "caster")
        .every((i) => [...pathCosts(s, i, BOSS_EXIT, true)].some(([k, n]) => !on(n.hex) && !occ.has(k)));
    },
    call(kind, hexes, more = {}) {
      if (b.next !== undefined) return;
      const marked = uniqueHexes(hexes).filter((h) => openHex(s, h) && !sameHex(h, self()));
      if (!marked.length) return;
      const mark: ArenaMark = { id: b.seq++, kind, hexes: marked, round: s.round, ...more };
      b.marks.push(mark);
      log(s, { t: "mark", unit: me, mark: JSON.parse(JSON.stringify(mark)) as ArenaMark });
    },
    cancel(id) {
      const m = b.marks.find((x) => x.id === id);
      if (!m) return;
      b.marks = b.marks.filter((x) => x !== m);
      log(s, { t: "cancel", unit: me, id, kind: m.kind, ...(by !== undefined ? { by } : {}) });
    },
    hit(target, kind, damage) {
      if (!isActive(s.units[target])) return false;
      const sp = rule.specials[kind];
      const amount = damage ?? sp?.damage ?? 0;
      if (sp?.toHit === undefined) return flatHit(s, me, target, amount, kind, draw);
      return strike(s, me, target, draw, { ability: kind, toHit: sp.toHit - statsIn(s, me).attack, damage: amount }).hit;
    },
    shove: (target, dir) => push(s, target, dir),
    pull(target, lane, steps) {
      const from = unitHex(s.units[target]);
      let at = from;
      let n = 0;
      const occ = occupancy(s);
      while (n < steps) {
        const next = lane.find((h) => hexDistance(h, at) === 1 && hexDistance(h, self()) < hexDistance(at, self()) && openHex(s, h) && !occ.has(hexKey(h)));
        if (!next) break;
        at = next;
        n++;
      }
      if (n) walk(s, target, { hex: { q: at.q, r: at.r }, cost: 0 }, "pull");
      return n;
    },
    walk(avoid) {
      const plan = monsterPlan(s, me, avoid && new Set(avoid.map(hexKey)));
      if (plan.to) walk(s, me, plan.to);
    },
    swing() {
      const t = targetsFrom(s, me).sort((x, y) => s.units[x].hp - s.units[y].hp || x - y)[0];
      if (t === undefined) return false;
      strike(s, me, t, draw);
      return true;
    },
    rush(to, how = "charge") {
      if (sameHex(to, self())) return;
      const way = facingToward(self(), to);
      walk(s, me, { hex: { q: to.q, r: to.r }, cost: 0 }, how);
      if (way !== undefined) self().facing = way;
    },
    effect(kind, turns) {
      const u = self();
      // As ArenaApi.addEffect: put on during its own turn, that turn's end doesn't count.
      const fresh = currentUnit(s) === me;
      u.effects = [...(u.effects ?? []).filter((e) => e.kind !== kind), { kind, by: me, turns, ...(fresh ? { fresh: true as const } : {}) }];
    },
    has: (kind) => (self().effects ?? []).some((e) => e.kind === kind),
    hurt: (amount, whose = by, cause = "hurt") => harm(s, me, amount, cause, whose),
    mend(amount) {
      const u = self();
      const got = Math.max(0, Math.min(amount, statsOf(u).hp - u.hp));
      if (!got || !isActive(u)) return;
      u.hp += got;
      log(s, { t: "harm", unit: me, amount: -got, hp: u.hp, cause: "mend" });
    },
    ground(kind, hexes, left, then) {
      const laid = uniqueHexes(hexes).filter((h) => openHex(s, h));
      const on = inside(laid);
      b.ground = [...(b.ground ?? []).filter((g) => !on(g.hex)), ...laid.map((hex) => ({ kind, hex, left, ...(then ? { then: { ...then } } : {}) }))];
      if (!b.ground.length) delete b.ground;
    },
    prop(key, hexes) {
      b.props = [...(b.props ?? []).filter((p) => p.key !== key), ...uniqueHexes(hexes).map((hex) => ({ key, hex }))];
      if (!b.props.length) delete b.props;
    },
    spend(key, hex) {
      const p = b.props?.find((x) => x.key === key && sameHex(x.hex, hex));
      if (p) p.spent = true;
    },
    say(text) { log(s, { t: "say", unit: me, text }); },
  };
}
