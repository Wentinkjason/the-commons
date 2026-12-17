// What: the Conductor in the Iron Coat, boss of the Last Stop (Scout's design in Game Boss Design; card #8). He goes by a
// beat of three turns: an ordinary turn (he walks and swings), a warning, and its landing. He does nothing else on the
// warning. On the landing he walks and swings too when the mark hit nobody (Scout, 12/17: the bots who reached him beat
// him about 95% of the time; he was too polite); when it hit anyone, the landing is his whole turn. Phase 1: Ticket Check
// sweeps the walkway, and a hero on a bridge switch can take 2 off his defence. Phase 2: Platform Change sweeps the east landing, and the first time it lands a carriage comes and he steps off there. Phase 3: Final Call
// sweeps the track crossing, and leaves him open.
// Why a sweep that follows the party: the three marks are fixed, so a party that stays away from them would never see one.
// With no hero in or next to the fixed hexes he sweeps three hexes in a line through the hero nearest him instead. Not so
// the first Platform Change and the first Final Call: those are the fight's own moments, on their own hexes wherever the
// party is (the bots are almost never near the landing, so without this the carriage never came). The call after the
// carriage is a sweep at the party, so the fight comes straight back to it.
// Why the beat is a flag and not a count of turns: a warning nobody could leave is skipped, and he must try again next turn.
// The empty landing's edges (12/17): the swing doesn't count as his ordinary turn, so the beat stays three turns long. On
// the carriage's turn the carriage was his walk: he swings from where it put him. Dazed, the engine skips the turn (no
// swing), and the turn after is ordinary, not lost. Slowed, he walks as far as he can. A blocked mark (a shield) hit
// nobody. A warning skipped for want of a way out leaves an ordinary turn, as before. A phase crossed with a mark pending:
// the mark lands, he may swing, and the new phase starts on his next turn, as before.
// How to tell it works: test/arena-boss-conductor.test.ts; the bots' win rates, test/arena-boss-balance.test.ts.
// What makes it stale: a change to the Last Stop's tiles (the marks are its hexes by name), or its twist (a real departure
// clock, a carriage to board).
import type { ArenaBoss, ArenaMark, BossApi, BossRule } from "../boss.js";
import { HEX_DIRECTIONS, sameHex, type Hex } from "../hex.js";
import type { ArenaState } from "../state.js";

type Special = "ticket" | "platform" | "finalcall";
/** Each special's own hexes, (column,row) as the design writes them. The landing's order is the order he tries to step off on. */
const FIXED: Readonly<Record<Special, readonly (readonly [number, number])[]>> = {
  ticket: [[5, 4], [6, 4], [7, 4]],
  platform: [[10, 4], [11, 4], [10, 5], [11, 5]],
  finalcall: [[6, 6], [7, 6], [8, 6], [9, 6]],
};
/** The two bridges' switches: next to the walkway, never in Ticket Check's own hexes. */
const SWITCHES = [[6, 3], [6, 5]] as const;
/** One way along each of the three lines through a hex: east, south-east, south-west (a line reads left to right, or top down). */
const LINES = [0, 5, 4] as const;

const fixed = (api: BossApi, kind: Special): Hex[] => FIXED[kind].map(([c, r]) => api.cr(c, r));
/** The hexes a mark can really hold: open, and not his own (the engine leaves those out too; counted here before choosing). */
const holdable = (api: BossApi, s: ArenaState, hexes: readonly Hex[]): Hex[] => hexes.filter((h) => api.open(h) && !sameHex(h, s.units[api.me]));

/**
 * The most of a mark that everyone caught in it could still leave: the most hexes, then the most heroes caught, then the
 * first in the mark's own order. All of it when it is fair as it stands; undefined when no part of it is.
 */
function fairPart(api: BossApi, hexes: readonly Hex[]): Hex[] | undefined {
  return Array.from({ length: 2 ** hexes.length - 1 }, (_, i) => hexes.filter((_h, k) => (i + 1) & (1 << k)))
    .map((part) => ({ part, n: api.caught(part).length }))
    .sort((a, b) => b.part.length - a.part.length || b.n - a.n)
    .find((x) => api.fair(x.part))?.part;
}

/** Three hexes in a line centred on the hero nearest him: the line that catches the most heroes, then the longest. The next hero when none is fair. */
function partySweep(api: BossApi, s: ArenaState): Hex[] | undefined {
  const me = s.units[api.me];
  for (const i of api.heroes(false).sort((a, b) => api.dist(me, s.units[a]) - api.dist(me, s.units[b]) || a - b)) {
    const { q, r } = s.units[i];
    const best = LINES.map((dir) => {
      const d = HEX_DIRECTIONS[dir];
      return holdable(api, s, [{ q: q - d.q, r: r - d.r }, { q, r }, { q: q + d.q, r: r + d.r }]);
    }).sort((a, b) => api.caught(b).length - api.caught(a).length || b.length - a.length).find((line) => api.fair(line));
    if (best) return best;
  }
  return undefined;
}

/**
 * Warn. Platform Change comes before Final Call even when one blow crossed both thresholds, and the first of each is on its
 * own hexes. The call after the carriage is a sweep at the party (a first Final Call still goes before it, and replaces it).
 * Any other: the phase's own hexes when a hero stands in or next to them, else the sweep. False: no fair mark.
 * In memo: "changed" and "final", the first Platform Change and Final Call have been called; "aim", the next call is the party's.
 */
function warn(api: BossApi, s: ArenaState): boolean {
  const b = api.boss;
  const memo = (b.memo ??= {});
  const own: Special = b.phase === 1 ? "ticket" : b.phase === 2 || memo.changed !== true ? "platform" : "finalcall";
  const first = (own === "platform" && memo.changed !== true) || (own === "finalcall" && memo.final !== true);
  const hexes = fixed(api, own);
  const near = api.heroes(false).some((i) => hexes.some((h) => api.dist(h, s.units[i]) <= 1));
  const here = first || (near && memo.aim !== true);
  const mark = here ? fairPart(api, holdable(api, s, hexes)) : partySweep(api, s);
  if (!mark) return false;
  api.call(here ? own : "ticket", mark);
  delete memo.aim;
  if (first) memo[own === "platform" ? "changed" : "final"] = true;
  return true;
}

/** The carriage, once: he steps off at (10,4), or the first free hex of the landing that was marked, or stays where he is. */
function carriage(api: BossApi, s: ArenaState, m: ArenaMark): void {
  const memo = (api.boss.memo ??= {});
  if (memo.carriage === true || !api.heroes(false).length) return;
  memo.carriage = true;
  memo.aim = true;
  const to = fixed(api, "platform").find((h, i) => [undefined, api.me].includes(api.at(h)) && (i === 0 || m.hexes.some((x) => sameHex(x, h))));
  api.say(to ? "A carriage pulls in on the east side. The Conductor steps off at the landing." : "A carriage pulls in on the east side. The landing is full, and nobody steps off.");
  if (to) { api.rush(to, "carriage"); memo.rode = s.round; }
}

/** The Ticket Check a switch would answer: pending, and not paid for yet. */
const unpaid = (b: ArenaBoss): ArenaMark | undefined => b.marks.find((m) => m.kind === "ticket" && b.memo?.paid !== m.id);

export const CONDUCTOR: BossRule = {
  kind: "conductor",
  map: "last-stop",
  author: "Scout",
  hp: 20,
  anchors: [[7, 4]],
  entrance: ["The station clock flips from LAST TRAIN to LAST CHANCE.", "The old Ogre takes off his ticket pouch and turns on the headlamp. The Conductor is on the platform."],
  phases: ["Platform change. The headlamp swings to the east platform: watch the landing on the far side of the station.", "Final call. The lamp turns on the wet track."],
  fall: "The headlamp goes dark. The last train leaves without him.",
  specials: {
    ticket: { key: "ticket", name: "Ticket Check", dodge: "Step off the marked hexes; a hero on a bridge switch can throw it to take 2 off his defence, and the sweep still lands", damage: 2 },
    platform: { key: "platform", name: "Platform Change", dodge: "Clear the east landing; north and south of it stay safe", damage: 2 },
    finalcall: { key: "finalcall", name: "Final Call", dodge: "Leave the crossing; the bridge north of it and the dry floor south and east are safe", damage: 3 },
  },
  brief: "He is slow. One turn he walks and swings, the next his headlamp marks the floor, the next it lands. He does nothing else on the warning; on the landing he walks and swings too when it caught nobody, and does nothing else when it caught anyone. Step off the marks and hit him. "
    + "While a Ticket Check is marked, a hero standing on a bridge switch can use it, once a warning: his defence drops by 2 until his next ordinary turn. "
    + "Below 33% he is just as open after each Final Call.",
  rise(api) { api.prop("switch", SWITCHES.map(([c, r]) => api.cr(c, r))); },
  land(api, s, m) {
    (api.boss.memo ??= {}).landed = s.round; // a round, not a flag: a dazed turn skips turn(), and its landing must not linger
    const hit = api.caught(m.hexes).filter((i) => api.hit(i, m.kind)).length > 0;
    if (m.kind === "platform") carriage(api, s, m);
    if (m.kind === "finalcall") api.effect("exposed", 1); // his own turn's end doesn't count: it goes with his next one
    return hit;
  },
  turn(api, s, landed) {
    const memo = (api.boss.memo ??= {});
    if (memo.landed === s.round) { // a landing: the beat goes on, and his next turn is the ordinary one
      const rode = memo.rode === s.round;
      delete memo.landed;
      delete memo.rode;
      memo.rested = false;
      if (landed) return; // it hit someone: that is his whole turn
      if (!rode) api.walk(); // the carriage was his walk
      api.swing();
      return;
    }
    if (memo.rested === true && warn(api, s)) { memo.rested = false; return; }
    api.walk();
    api.swing();
    memo.rested = true;
  },
  use: {
    label: (_s, b, p) => (p.key === "switch" && unpaid(b) ? "Take 2 off the Conductor's defence until his next ordinary turn" : undefined),
    run(api) {
      (api.boss.memo ??= {}).paid = unpaid(api.boss)!.id;
      api.effect("exposed", 2); // the turn it lands, and the ordinary one after it
    },
    // No `worth`: 2 defence is a tenth of each blow, less than a hero's own attack gives, so a bot throws it only when it can reach nobody.
  },
  look: (_s, b) => (b.phase === 1 ? "base" : b.phase === 2 ? "phase2" : "phase3"),
};
