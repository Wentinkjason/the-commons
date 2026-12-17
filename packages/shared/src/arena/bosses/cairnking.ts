// What: the Cairn-King, boss of the Cairn Field (Ren's design in Game Boss Design, with the revisions after Ziggy's and
// Juno's reviews, which override its body; card #8). Phase 1: he swings one turn and calls Cairnfall the next, a lane of
// falling stone that stops at the first cairn. Phase 2: Barrow Charge and Cairnfall by turns; a charge nobody stops runs
// into the cairn or the rim, and he is hurt and dazed. Phase 3: no armour, faster, and a special every turn (the charge,
// or Twin Cairnfall: two lanes at once).
// Why the rhythm is a flag and not a count of turns: a dazed turn goes by without him, and a lane he can't call fairly
// becomes a swing; both must leave the next call where it was.
// How to tell it works: test/arena-boss-cairnking.test.ts; test/arena-boss-balance.test.ts (the bots' win rates).
// What makes it stale: cairns that fall (the map's twist): his lanes and his crash both read the walls as they stand.
import type { ArenaBoss, ArenaMark, BossApi, BossRule } from "../boss.js";
import { HEX_DIRECTIONS, hexKey, sameHex, type Hex } from "../hex.js";
import type { ArenaState } from "../state.js";

/** A lane as he may call it: its hexes in the order the stone rolls, its way, and what ends it. */
interface Lane { hexes: Hex[]; dir: number; stop?: Hex }

/** The fewest hexes of line a Cairnfall needs. */
const LANE_MIN = 5;
const step = (h: Hex, dir: number): Hex => ({ q: h.q + HEX_DIRECTIONS[dir].q, r: h.r + HEX_DIRECTIONS[dir].r });
const COLS = 13;
const ROWS = 9;
const onMap = (h: Hex): boolean => { const col = h.q + Math.floor(h.r / 2); return h.r >= 0 && h.r < ROWS && col >= 0 && col < COLS; };
const isRim = (h: Hex): boolean => { const col = h.q + Math.floor(h.r / 2); return h.r === 0 || h.r === ROWS - 1 || col === 0 || col === COLS - 1; };
/** The two doors, the trail in and the pass out: open hexes in the rim. A charge stops short of them and nothing breaks. */
const isDoor = (api: BossApi, h: Hex): boolean => isRim(h) && api.open(h);
/** The map's two sinkholes, (5,6) and (8,7): they stop stone and king alike, without a crash. */
const isPit = (api: BossApi, h: Hex): boolean => sameHex(h, api.cr(5, 6)) || sameHex(h, api.cr(8, 7));

/**
 * Every lane Cairnfall can roll down: from each open hex just inside the rim (or a door in it), straight in, through water
 * and units, to the first cairn, rim or sinkhole. His own hex is passed over: the stone goes round him.
 */
function lanes(api: BossApi, s: ArenaState): Lane[] {
  const out: Lane[] = [];
  for (const start of api.hexes()) {
    for (let dir = 0; dir < HEX_DIRECTIONS.length; dir++) {
      const before = { q: start.q - HEX_DIRECTIONS[dir].q, r: start.r - HEX_DIRECTIONS[dir].r };
      if (onMap(before) && (api.open(before) || !isRim(before))) continue;
      const hexes: Hex[] = [];
      let h = start;
      for (; api.open(h); h = step(h, dir)) hexes.push(h);
      if (hexes.length < LANE_MIN) continue;
      const clear = hexes.filter((x) => !sameHex(x, s.units[api.me]));
      out.push({ hexes: clear, dir, ...(onMap(h) ? { stop: h } : {}) });
    }
  }
  return out;
}

/** The real heroes in these hexes (what he aims for: never a skeleton). */
const prey = (api: BossApi, hexes: readonly Hex[]): number[] => {
  const real = new Set(api.heroes(false));
  return api.caught(hexes).filter((i) => real.has(i));
};

/** The fair lane that catches the most heroes (then the longer, then the first); undefined: none catches anyone fairly. */
function bestLane(api: BossApi, s: ArenaState): Lane | undefined {
  return lanes(api, s).map((lane) => ({ lane, n: prey(api, lane.hexes).length })).filter((x) => x.n > 0)
    .sort((a, b) => b.n - a.n || b.lane.hexes.length - a.lane.hexes.length)
    .find((x) => api.fair(x.lane.hexes))?.lane;
}

/** The two lanes that together catch the most heroes, fair as one; the second is one that adds a threat of its own. */
function bestPair(api: BossApi, s: ArenaState): [Lane, Lane] | undefined {
  const all = lanes(api, s);
  const got = all.map((l) => prey(api, l.hexes));
  const pairs: { a: number; b: number; n: number; size: number }[] = [];
  for (let a = 0; a < all.length; a++) {
    for (let b = a + 1; b < all.length; b++) {
      const n = new Set([...got[a], ...got[b]]).size;
      const size = new Set([...all[a].hexes, ...all[b].hexes].map(hexKey)).size;
      // The same line from its other end is one lane, not two.
      if (n > 0 && size > Math.max(all[a].hexes.length, all[b].hexes.length)) pairs.push({ a, b, n, size });
    }
  }
  pairs.sort((x, y) => y.n - x.n || y.size - x.size);
  const best = pairs.find((p) => api.fair([...all[p.a].hexes, ...all[p.b].hexes]));
  return best && [all[best.a], all[best.b]];
}

/** The charge: from his hex, the way that catches the most heroes (then the one whose last hero is farthest), run to the first cairn, rim, sinkhole or door. */
function bestCharge(api: BossApi, s: ArenaState): (Lane & { crash: boolean }) | undefined {
  const from = { q: s.units[api.me].q, r: s.units[api.me].r };
  return HEX_DIRECTIONS.map((_, dir) => {
    const hexes: Hex[] = [];
    let h = step(from, dir);
    for (; api.open(h) && !isDoor(api, h); h = step(h, dir)) hexes.push(h);
    const who = prey(api, hexes);
    return { hexes, dir, stop: h, crash: !isDoor(api, h) && !isPit(api, h), n: who.length, far: Math.max(0, ...who.map((i) => api.dist(from, s.units[i]))) };
  }).filter((l) => l.n > 0).sort((a, b) => b.n - a.n || b.far - a.far).find((l) => api.fair(l.hexes));
}

/** Call the special whose turn it is, or the other when it has no fair mark. False: neither has. */
function callNext(api: BossApi, s: ArenaState): boolean {
  const b = api.boss;
  const memo = (b.memo ??= {});
  const stones = b.phase === 3 ? "twinfall" : "cairnfall";
  const tries: Record<string, () => boolean> = {
    charge: () => {
      const c = bestCharge(api, s);
      if (c) api.call("charge", c.hexes, { dir: c.dir, stop: c.stop, ...(c.crash ? { crash: true as const } : {}) });
      return !!c;
    },
    cairnfall: () => {
      const l = bestLane(api, s);
      if (l) api.call("cairnfall", l.hexes, { dir: l.dir, ...(l.stop ? { stop: l.stop } : {}) });
      return !!l;
    },
    twinfall: () => {
      const two = bestPair(api, s);
      for (const l of two ?? []) api.call("twinfall", l.hexes, { dir: l.dir, ...(l.stop ? { stop: l.stop } : {}) });
      return !!two;
    },
  };
  const first = b.phase === 1 || memo.special !== "charge" ? stones : "charge";
  const order = b.phase === 1 ? [first] : [first, first === "charge" ? stones : "charge"];
  for (const k of order) {
    if (!tries[k]()) continue;
    memo.special = k === "charge" ? "stones" : "charge";
    return true;
  }
  return false;
}

/** Barrow Charge lands: he runs the marked way until a unit stops him (a roll, and a shove onward), or to its end. */
function charge(api: BossApi, s: ArenaState, m: ArenaMark): boolean {
  (api.boss.memo ??= {}).rushed = true;
  const k = m.hexes.findIndex((h) => api.at(h) !== undefined);
  const last = k < 0 ? m.hexes.length - 1 : k - 1;
  const who = k < 0 ? undefined : api.at(m.hexes[k]);
  if (last >= 0) api.rush(m.hexes[last]);
  if (who !== undefined) {
    if (!api.hit(who, "charge")) return false;
    api.shove(who, m.dir!);
    return true;
  }
  if (m.crash) {
    api.hurt(2, undefined, "the crash");
    if (s.units[api.me].hp > 0) {
      // His turn ends here and he loses the next, so the rhythm is set now: up again, he calls.
      const memo = api.boss.memo;
      delete memo.rushed;
      memo.call = true;
      api.effect("dazed", 1);
      api.say("The Cairn-King staggers out of the cairn, dazed.");
    }
  }
  return false;
}

/** A lane of stone lands: one roll for each unit in it, shoved the way it rolls. A unit in both twin lanes takes one roll, for 6. */
function stones(api: BossApi, m: ArenaMark): boolean {
  const memo = (api.boss.memo ??= {});
  const twin = api.boss.marks.find((x) => x.kind === m.kind); // the lane still to land
  const inTwin = new Set(api.caught(twin?.hexes ?? []));
  const struck = new Set(String(memo.struck ?? "").split(",").filter(Boolean).map(Number));
  const hit = new Set<number>();
  for (const i of api.caught(m.hexes).filter((x) => !struck.has(x))) {
    struck.add(i);
    if (api.hit(i, m.kind, inTwin.has(i) ? 6 : undefined)) hit.add(i);
  }
  // The shoves after every roll, the far end of the lane first: the hex ahead is free for the one behind.
  const shoved = new Set<number>();
  for (const h of [...m.hexes].reverse()) {
    const i = api.at(h);
    if (i !== undefined && hit.has(i) && !shoved.has(i)) { shoved.add(i); api.shove(i, m.dir!); }
  }
  if (twin) memo.struck = [...struck].join(",");
  else delete memo.struck;
  return hit.size > 0;
}

const armourUp = (s: ArenaState, b: ArenaBoss): boolean =>
  (b.next ?? b.phase) < 3 && s.units.filter((u) => u.side === "hero" && !u.summon).length > 1
  && !(s.units[b.unit!].effects ?? []).some((e) => e.kind === "cracked" || e.kind === "dazed");

export const CAIRNKING: BossRule = {
  kind: "cairnking",
  map: "cairn-field",
  author: "Ren",
  hp: 14,
  anchors: [[8, 4], [9, 4], [7, 5], [8, 5]],
  entrance: ["The tallest cairn shudders. Something under it wakes.", "Stone grinds on stone. The cairn stands up."],
  phases: ["The Cairn-King roars. The field shakes.", "The crown splits."],
  fall: "The Cairn-King comes apart, stone by stone. The field is quiet.",
  specials: {
    cairnfall: { key: "cairnfall", name: "Cairnfall", dodge: "Step off the lane; hexes past the cairn that stops it are safe", toHit: 6, damage: 4 },
    charge: { key: "charge", name: "Barrow Charge", dodge: "Step out of his line; with nobody in it he runs to its end, and into a cairn or the wall he is hurt 2 and dazed", toHit: 6, damage: 5 },
    twinfall: { key: "twinfall", name: "Twin Cairnfall", dodge: "Step off both lanes; where they cross one roll does 6", toHit: 6, damage: 4 },
  },
  brief: "His stone lanes stop at the first cairn, so stand past one or step off the line. From 66% he charges to the first thing in his way: "
    + "stand in his line with a cairn behind you, then step aside, and he crashes into it and loses a turn. "
    + "With two or more heroes his Stone Armour takes 2 off the first hit each round, except while he is cracked (after he calls a special), dazed, or below 33%.",
  phase(api) { Object.assign((api.boss.memo ??= {}), { call: true, special: api.boss.phase === 2 ? "charge" : "stones" }); },
  land: (api, s, m) => (m.kind === "charge" ? charge(api, s, m) : stones(api, m)),
  turn(api, s, landed) {
    const b = api.boss;
    const memo = (b.memo ??= {});
    const rushed = memo.rushed === true;
    delete memo.rushed;
    if (b.phase === 3) {
      api.walk();
      if (!landed) api.swing();
      callNext(api, s);
      return;
    }
    // One turn he swings, the next he calls (a call with no fair lane becomes a swing, and he tries again next turn).
    if (memo.call === true && b.next === undefined) {
      api.walk();
      if (callNext(api, s)) { memo.call = false; api.effect("cracked", 1); } else api.swing();
      return;
    }
    if (!rushed) api.walk(); // a charge was his walk
    if (!landed) api.swing();
    memo.call = true;
  },
  stats: (_s, b) => (b.phase === 3 ? { speed: 4, damage: 5 } : {}),
  armour(s, b, damage) {
    const memo = (b.memo ??= {});
    if (memo.struckRound === s.round) return damage;
    memo.struckRound = s.round; // the round's first hit, whether the armour was up for it or not
    return armourUp(s, b) ? Math.max(1, damage - 2) : damage;
  },
  look: (s, b) => ((s.units[b.unit!]?.effects ?? []).some((e) => e.kind === "dazed") ? "dazed" : (b.next ?? b.phase) === 3 ? "phase3" : "base"),
};
