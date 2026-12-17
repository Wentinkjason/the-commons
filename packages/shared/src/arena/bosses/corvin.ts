// What: Corvin the Arsonist, boss of the Ashen Stacks (Ziggy's design in Game Boss Design; card #8). Phase 1: he swings
// his torch one turn and calls Shelf Fire the next, three hexes of one aisle. Phase 2: Crossdraft (the corridor through
// both gaps) and Shelf Fire by turns. Phase 3: easier to hit, faster, and two aisles in two chambers every turn. What his
// marks land on burns until his next turn, then is ash for two of his turns.
// Why the rhythm is a flag and not a count of turns: a line he can't call fairly becomes a swing, and the next call must
// stay where it was (as the Cairn-King).
// How to tell it works: test/arena-boss-corvin.test.ts (CORVIN_BALANCE=300 there prints the bots' win rates).
// What makes it stale: a change to the map's shelves (STACKS) or its aisles; a class that can put a hex out (the design's
// Frost Ray rule isn't here: no ability targets a hex).
import type { ArenaMark, BossApi, BossRule } from "../boss.js";
import { hexKey, sameHex, type Hex } from "../hex.js";
import type { ArenaState } from "../state.js";

/** The shelf walls inside the rim, and the two gaps the corridor runs through, as (col,row). */
const STACKS = [[4, 2], [4, 3], [4, 5], [4, 6], [8, 2], [8, 3], [8, 5], [8, 6]] as const;
const GAPS = [[4, 4], [8, 4]] as const;
/** The aisles' columns, each with its chamber: west, the reading room between the shelves, east. */
const AISLES = [[3, 0], [5, 1], [7, 1], [9, 2]] as const;
const CORRIDOR_ROW = 4;
/** Turns of his that fire lasts, and the ash after it. */
const FIRE = 1;
const ASH = 2;

/** A line he may call: how many heroes it catches, how far off the shelves it runs, and how far from the heroes (each summed over its hexes). */
interface Line { hexes: Hex[]; chamber: number; n: number; off: number; far: number }

/** Every line of Shelf Fire: three open hexes down an aisle, one at least beside a shelf, never his own hex. Best first. */
function lines(api: BossApi, s: ArenaState): Line[] {
  const real = api.heroes(false); // he aims at heroes, never at a skeleton
  const shelves = STACKS.map(([c, r]) => api.cr(c, r));
  const out: Line[] = [];
  for (const [col, chamber] of AISLES) {
    for (let row = 1; row <= 5; row++) {
      const hexes = [row, row + 1, row + 2].map((r) => api.cr(col, r));
      if (!hexes.every((h) => api.open(h) && !sameHex(h, s.units[api.me]))) continue;
      const gap = hexes.map((h) => Math.min(...shelves.map((w) => api.dist(h, w))));
      if (Math.min(...gap) > 1) continue;
      out.push({
        hexes, chamber, off: gap.reduce((a, b) => a + b, 0),
        n: real.filter((i) => hexes.some((h) => sameHex(h, s.units[i]))).length,
        far: hexes.reduce((n, h) => n + Math.min(...real.map((i) => api.dist(h, s.units[i]))), 0),
      });
    }
  }
  return out.sort(better);
}
/** The most heroes; then the nearest the stacks; then the nearest the heroes, so it lies across the one it's for (the sort keeps the aisles' order past that). */
const better = (a: Omit<Line, "hexes" | "chamber">, b: Omit<Line, "hexes" | "chamber">): number => b.n - a.n || a.off - b.off || a.far - b.far;

/** The best two lines in two chambers, fair as one. Aisles never cross, so no hex is in both. */
function pair(api: BossApi, s: ArenaState): [Line, Line] | undefined {
  const all = lines(api, s);
  return all.flatMap((a, i) => all.slice(i + 1).filter((b) => b.chamber !== a.chamber)
    .map((b) => ({ two: [a, b] as [Line, Line], n: a.n + b.n, off: a.off + b.off, far: a.far + b.far })))
    .sort(better).find(({ two: [a, b] }) => api.fair([...a.hexes, ...b.hexes]))?.two;
}

function callShelfFire(api: BossApi, s: ArenaState): boolean {
  const line = lines(api, s).find((l) => api.fair(l.hexes));
  if (line) api.call("shelffire", line.hexes);
  return !!line;
}

/** The corridor, through both gaps (the engine leaves his own hex out). Called whether or not anyone stands in it. */
function callCrossdraft(api: BossApi): boolean {
  const hexes = [3, 4, 5, 6, 7, 8, 9].map((c) => api.cr(c, CORRIDOR_ROW));
  if (!api.fair(hexes)) return false;
  api.call("crossdraft", hexes);
  return true;
}

/** Phases 1 and 2: the special whose turn it is, or the other when it has no fair mark. False: neither has. */
function callNext(api: BossApi, s: ArenaState): boolean {
  const memo = (api.boss.memo ??= {});
  if (api.boss.phase === 1) return callShelfFire(api, s);
  const order = memo.special === "shelffire" ? ["shelffire", "crossdraft"] : ["crossdraft", "shelffire"];
  for (const k of order) {
    if (!(k === "crossdraft" ? callCrossdraft(api) : callShelfFire(api, s))) continue;
    memo.special = k === "crossdraft" ? "shelffire" : "crossdraft";
    return true;
  }
  return false;
}

/** A mark lands: a roll for each unit in it, then the fire. Crossdraft leaves only the gaps burning, the rest ash at once. */
function land(api: BossApi, m: ArenaMark): boolean {
  const hit = api.caught(m.hexes).map((i) => api.hit(i, m.kind)).some(Boolean);
  const gaps = new Set(GAPS.map(([c, r]) => hexKey(api.cr(c, r))));
  const burns = (h: Hex) => m.kind !== "crossdraft" || gaps.has(hexKey(h));
  api.ground("burning", m.hexes.filter(burns), FIRE, { kind: "ash", left: ASH });
  api.ground("ash", m.hexes.filter((h) => !burns(h)), ASH);
  return hit;
}

export const CORVIN: BossRule = {
  kind: "corvin",
  map: "ashen-stacks",
  author: "Ziggy",
  hp: 18,
  anchors: [[10, 4], [11, 4], [10, 3], [10, 5]],
  entrance: ["Somewhere east, a stack catches all at once. A man walks out of it, unhurried.", "Corvin steps out of the burning stacks, a torch in his hand."],
  phases: ["The corridor breathes in.", "His coat catches. He laughs."],
  fall: "Corvin goes down, and the fire goes with him. The stacks smoke, and stand.",
  specials: {
    shelffire: { key: "shelffire", name: "Shelf Fire", dodge: "Step out of the marked aisle; what it leaves burns for a turn", toHit: 6, damage: 3 },
    crossdraft: { key: "crossdraft", name: "Crossdraft", dodge: "Leave the central corridor; the north and south rows are the free way round", toHit: 6, damage: 4 },
  },
  brief: "He marks an aisle or the corridor a full turn before it burns. Burning hexes do 2 to whoever enters or stays; ash after them costs 2 to enter. "
    + "Below 33% he is easier to hit (defence 10), but faster, and he marks two aisles every turn.",
  phase(api) { Object.assign((api.boss.memo ??= {}), { call: true, special: "crossdraft" }); },
  land: (api, _s, m) => land(api, m),
  turn(api, s, landed) {
    const b = api.boss;
    const memo = (b.memo ??= {});
    api.walk();
    if (b.phase === 3) {
      if (!landed) api.swing();
      for (const l of pair(api, s) ?? []) api.call("shelffire", l.hexes);
      return;
    }
    // One turn he swings, the next he calls (with no fair mark he swings, and tries again next turn).
    if (memo.call === true && b.next === undefined && callNext(api, s)) { memo.call = false; return; }
    if (!landed) api.swing();
    memo.call = true;
  },
  stats: (_s, b) => (b.phase === 3 ? { defense: 10, speed: 4, damage: 5 } : {}),
  look: (_s, b) => ((b.next ?? b.phase) === 3 ? "phase3" : "base"),
};
