// What: the Undertow, boss of the Flooded Hall (Juno's design in Game Boss Design, with its two revisions, which override
// its body; card #8). One turn it calls, the next the mark lands (and it lashes when that caught nobody). Phase 1: Rising
// Tide on one shore of the pool. Phase 2: the Drowned Lantern burns at (4,3) (the tide does 4 and floods a round longer, it
// heals every turn) until a hero stands there and drowns it; the Pull and the tide by turns. Phase 3: it opens the gate
// once, the hall is dry for a round and it stands exposed, and it never heals again; then the Pull and the plain tide.
// Why the Lantern Tide is a special of its own: a mark lands as it was called, so what it does is in the mark, and the
// text board and the web print its 4 without asking whether the lantern still burns.
// Why the rhythm is a flag and not a count of turns: the gate, a lost special and a turn with no fair mark all move it.
// How to tell it works: test/arena-boss-undertow.test.ts.
// What makes it stale: a change to the Flooded Hall's grid (POOL is its nine water hexes), or to Juno's doc.
import type { ArenaMark, BossApi, BossRule } from "../boss.js";
import { HEX_DIRECTIONS, sameHex, type Hex } from "../hex.js";
import type { ArenaState } from "../state.js";

/** The hall's nine water hexes, (col,row). */
const POOL: readonly (readonly [number, number])[] = [[4, 2], [5, 2], [3, 3], [4, 3], [6, 3], [4, 4], [5, 4], [6, 4], [5, 5]];
/** Where the lantern is planted: the far side of the pit from where it rises. */
const LANTERN = [4, 3] as const;
const HP = 18;
const LANE = 3;
const PULL = 2;

const pool = (api: BossApi): Hex[] => POOL.map(([c, r]) => api.cr(c, r));
const memoOf = (api: BossApi) => (api.boss.memo ??= {});
const step = (h: Hex, dir: number): Hex => ({ q: h.q + HEX_DIRECTIONS[dir].q, r: h.r + HEX_DIRECTIONS[dir].r });
/** The lantern while it burns. */
const burning = (api: BossApi) => api.boss.props?.find((p) => p.key === "lantern" && !p.spent);
const isNorth = (h: Hex): boolean => h.r <= 3;

/** One half of the pool's shore: every open hex on that side within one step of the water, the water there included. */
const shore = (api: BossApi, north: boolean): Hex[] => {
  const water = pool(api);
  return api.hexes().filter((h) => isNorth(h) === north && water.some((w) => api.dist(w, h) <= 1));
};

/** Rising Tide: the half with more heroes in it (even: the one whose shore holds more, then the north), or the other when that isn't fair. */
function callTide(api: BossApi, s: ArenaState): boolean {
  const heroes = api.heroes(false);
  const halves = [true, false].map((north) => {
    const hexes = shore(api, north);
    const on = heroes.filter((i) => isNorth(s.units[i]) === north);
    return { hexes, n: on.length, wet: on.filter((i) => hexes.some((h) => sameHex(h, s.units[i]))).length };
  }).sort((a, b) => b.n - a.n || b.wet - a.wet);
  const half = halves.find((x) => api.fair(x.hexes));
  if (half) api.call(burning(api) ? "lanterntide" : "tide", half.hexes);
  return !!half;
}

/**
 * Undertow Pull: the hero farthest down a straight open lane of up to 3 hexes (then the weakest) with nobody between; not
 * one beside him (it would move nobody), nor a vanished one. Walls and the pit end a lane, so a hero in one is in sight.
 */
function callPull(api: BossApi, s: ArenaState): boolean {
  const me = s.units[api.me];
  const prey = new Set(api.heroes(false).filter((i) => !(s.units[i].effects ?? []).some((e) => e.kind === "hidden")));
  const lanes = HEX_DIRECTIONS.flatMap((d, dir) => {
    const hexes: Hex[] = [];
    let h = step(me, dir);
    for (; hexes.length < LANE && api.open(h); h = step(h, dir)) {
      hexes.unshift(h); // the hero's end first: the way the water runs
      const who = api.at(h);
      if (who === undefined) continue;
      const back = HEX_DIRECTIONS.findIndex((x) => x.q === -d.q && x.r === -d.r);
      return prey.has(who) && hexes.length > 1 ? [{ hexes, target: who, dir: back }] : [];
    }
    return [];
  }).sort((a, b) => b.hexes.length - a.hexes.length || s.units[a.target].hp - s.units[b.target].hp || a.target - b.target);
  const lane = lanes.find((l) => api.fair(l.hexes));
  if (lane) api.call("pull", lane.hexes, { target: lane.target, dir: lane.dir });
  return !!lane;
}

/** Call the special whose turn it is, or the other when it has no fair mark (phase 1 has only the tide). False: none. */
function callNext(api: BossApi, s: ArenaState): boolean {
  const memo = memoOf(api);
  const order = api.boss.phase === 1 ? ["tide"] : memo.special === "tide" ? ["tide", "pull"] : ["pull", "tide"];
  for (const k of order) {
    if (!(k === "tide" ? callTide(api, s) : callPull(api, s))) continue;
    memo.special = k === "tide" ? "pull" : "tide";
    if (k === "tide") memo.sip = true;
    return true;
  }
  return false;
}

/** Phase 3's one gate: the pool and any flood left on the floor are dry for a round, and it stands exposed that long. */
function openGate(api: BossApi): void {
  const lit = burning(api);
  if (lit) api.spend("lantern", lit.hex);
  const wet = (api.boss.ground ?? []).filter((g) => g.kind === "flooded").map((g) => g.hex);
  api.ground("drained", [...pool(api), ...wet], 1);
  api.effect("exposed", 1);
  api.say(`The east door stands open and the water runs out of the hall.${lit ? " The lantern gutters out." : ""} The Undertow is exposed.`);
}

/** The end of its turn, one heal at most: 1 while the lantern burns; in phase 1, 1 in the water, once a tide. */
function drink(api: BossApi, s: ArenaState): void {
  const me = s.units[api.me];
  const memo = memoOf(api);
  if (burning(api)) return api.mend(1);
  if (api.boss.phase !== 1 || memo.sip !== true || !pool(api).some((w) => sameHex(w, me))) return;
  if (me.hp >= (me.maxHp ?? HP)) return; // nothing to heal: the tide's one sip keeps
  delete memo.sip;
  api.mend(1);
}

export const UNDERTOW: BossRule = {
  kind: "undertow",
  map: "flooded-hall",
  author: "Juno",
  hp: HP,
  anchors: [[6, 4], [6, 3], [5, 4], [4, 4]],
  entrance: ["The lanterns along the walls go out, one by one.", "The drains gurgle, the water rises one shade darker, and the Undertow surfaces with the only light left."],
  phases: ["The Undertow plants its lantern in the shallows. The tide leans toward it.", "The gate grinds open. The hall begins to drain."],
  fall: "The Undertow sinks back into the drains. The wall lanterns relight, one by one.",
  specials: {
    tide: { key: "tide", name: "Rising Tide", dodge: "Stand on the shore it didn't mark, or two hexes from the water; what it marks costs 2 to enter for a round after", damage: 2 },
    lanterntide: { key: "lanterntide", name: "Lantern Tide", dodge: "Stand on the shore it didn't mark, or two hexes from the water; what it marks costs 2 to enter for two rounds after. Drown the lantern and the next tides do 2", damage: 4 },
    pull: { key: "pull", name: "Undertow Pull", dodge: "Leave the marked lane, or put another unit between you and it; it drags you up to 2 hexes and does no damage" },
    gate: { key: "gate", name: "Open the Gate", dodge: "Nothing to dodge: the water is floor for a round and it stands exposed" },
  },
  brief: "It is slow, and its lash reaches 2 hexes. The tide floods one shore of the pool at a time, so the other is always safe. "
    + "From 66% its lantern burns in the water: the tide does 4 and it heals 1 every turn, until a hero stands on the lantern's hex and uses it, which does 4 to it and costs it its next special. "
    + "At 33% it opens the gate: for one round the water is dry floor and its defence is 11, and it never heals again.",
  rise(api) { memoOf(api).call = true; },
  phase(api, _s, phase) {
    const memo = memoOf(api);
    memo.call = true;
    if (phase === 2) {
      memo.special = "pull";
      api.prop("lantern", [api.cr(...LANTERN)]);
    } else memo.gate = true;
  },
  land(api, s, m: ArenaMark) {
    if (m.kind === "pull") {
      const t = m.target!;
      return api.caught(m.hexes).includes(t) && api.pull(t, m.hexes, PULL) > 0;
    }
    const hit = api.caught(m.hexes).map((i) => api.hit(i, m.kind)).some(Boolean);
    if (s.status === "playing") api.ground("flooded", m.hexes, m.kind === "lanterntide" ? 2 : 1);
    return hit;
  },
  turn(api, s, landed) {
    const memo = memoOf(api);
    if (memo.gate === true) { // the whole turn goes on the gate: no step, no lash, and the next turn he calls
      delete memo.gate;
      openGate(api);
      return;
    }
    const lantern = burning(api);
    api.walk(lantern && [lantern.hex]);
    let called = false;
    if (memo.call === true && api.boss.next === undefined) {
      if (memo.lost === true) { // the special the drowned lantern cost it: its turn in the rhythm goes by
        delete memo.lost;
        memo.special = memo.special === "tide" ? "pull" : "tide";
        memo.call = false;
      } else {
        called = callNext(api, s);
        if (called) memo.call = false; // none is fair: a lash, and it tries again next turn
      }
    } else memo.call = true;
    if (!called && !landed) api.swing();
    drink(api, s);
  },
  use: {
    label: (_s, _b, p) => (p.key === "lantern" ? "Drown the lantern" : undefined),
    run(api, _s, _hero, p) {
      api.spend(p.key, p.hex);
      memoOf(api).lost = true;
      api.say("The lantern goes under. The Undertow screams and dives for the light.");
      api.hurt(4, undefined, "the drowned lantern");
    },
    // Four sure damage beats every class's swing, and it stops the healing.
    worth: () => true,
  },
  look: (_s, b) => ((b.next ?? b.phase) === 3 ? "phase3" : "base"),
};
