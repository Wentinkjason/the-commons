// What: hand-made ArenaViews of a boss fight, one per boss for each beat (waiting, coming, each phase, dazed, fallen),
// built to the contract (packages/shared boss.ts: ArenaView.boss, roundLimit, the BossLogEntry entries) on the real
// grids, with each pending mark where the five designs' before/after maps put it (C:\Users\jason\.ren\commons\bosses\,
// 12/17): a lane's cols and rows as the doc draws them, converted at one place (cr: q = col - floor(row/2), r = row).
// Each also says what my options are (the shared engine's legalFor on the view, plus a USE the engine lane will give);
// and "plays": a fixture's view, then the next with the log entries between them, so the board animates a beat.
// Why: the engine lane (boss-engine.ts) isn't merged; the web is built, tested and pictured against these, and they
// stay as the record of what the web expects the engine to send.
// How to tell it works: boss-model.test.ts and boss-anim.test.ts read them; e2e/arena-boss.mjs pictures every one
// (arena/boss-lab.tsx) at 390 and 1440 in FLAT and 3D.
// What makes it stale: the engine lane merging with different keys, shapes or lines (then these follow it, or go in
// favour of real recorded games), a map's grid changing.
import {
  ARENA_MAPS, BOSS_HP_PER_HERO, UNIT_STATS, hexDistance, hexKey, legalFor, mapHexes, neighbours, offsetToAxial, stateOfView,
  type ArenaBoss, type ArenaGround, type ArenaLegal, type ArenaLogEntry, type ArenaMapKey, type ArenaMark, type ArenaProp, type ArenaUnit,
  type ArenaView, type BossKind, type BossPhase, type Hex, type HeroKind, type MonsterKind,
} from "@commons/shared";

export const FIXTURE_ME = "u_me";
type CR = readonly [number, number];
const cr = ([c, r]: CR): Hex => offsetToAxial(c, r);

interface Fx { kind: string; turns?: number }
interface HeroSpec { kind: HeroKind; name: string; at: CR; hp?: number; me?: true; effects?: Fx[] }
interface MarkSpec { kind: string; hexes: (CR | Hex)[]; dir?: number; stop?: CR | Hex; crash?: true; target?: number }
interface BossSpec {
  kind: BossKind;
  status: ArenaBoss["status"];
  anchor: CR;
  /** Where it stands (once up). */
  at?: CR;
  hp?: number;
  phase: BossPhase;
  next?: BossPhase;
  effects?: Fx[];
  marks?: MarkSpec[];
  ground?: { kind: ArenaGround["kind"]; at: CR[]; left?: number }[];
  props?: { key: string; at: CR; spent?: true }[];
}
export interface FixtureSpec {
  key: string;
  /** What a player should see, in a line (the pictures' captions). */
  title: string;
  map: ArenaMapKey;
  round: number;
  heroes: HeroSpec[];
  /** The regulars, down but for the last `standing` of them (a boss still waiting). */
  regulars: MonsterKind[];
  standing?: number;
  boss: BossSpec;
  /** The prop under my hero's feet the engine would let me USE (legal.use). */
  use?: { key: string; label: string };
  /** The boss's own lines in the log (the entrance, a phase), oldest first. */
  lines?: { beat: "coming" | "rise" | "phase" | "say"; text: string; phase?: BossPhase }[];
  status?: ArenaView["status"];
}

const isHex = (x: CR | Hex): x is Hex => !Array.isArray(x);
const toHex = (x: CR | Hex): Hex => (isHex(x) ? { q: x.q, r: x.r } : cr(x));

/** The open hexes (floor, door, water) of a map. */
function openHexes(map: ArenaMapKey): Hex[] {
  return mapHexes(ARENA_MAPS[map]).filter((x) => x.tile !== "wall" && x.tile !== "pit").map((x) => x.hex);
}
/** The anchor and its open ring, as the entrance mark lists them (the anchor first). */
function ringOf(map: ArenaMapKey, anchor: CR): Hex[] {
  const a = cr(anchor);
  const open = new Set(openHexes(map).map(hexKey));
  return [a, ...neighbours(a).filter((h) => open.has(hexKey(h)))];
}
/** Hexes at distance lo..hi from a centre (the Bellfounder's notes), open, never `but`. */
function band(map: ArenaMapKey, centre: Hex, lo: number, hi: number, but?: Hex): Hex[] {
  return openHexes(map).filter((h) => { const d = hexDistance(h, centre); return d >= lo && d <= hi && (!but || hexKey(h) !== hexKey(but)); });
}
/** The Undertow's tide: every open hex in rows `rows` within one step of the hall's water (its own hex never). */
function tide(rows: [number, number], but: Hex): Hex[] {
  const map = ARENA_MAPS["flooded-hall"];
  const water = new Set(mapHexes(map).filter((x) => x.tile === "water").map((x) => hexKey(x.hex)));
  return openHexes("flooded-hall").filter((h) => h.r >= rows[0] && h.r <= rows[1] && hexKey(h) !== hexKey(but)
    && (water.has(hexKey(h)) || neighbours(h).some((n) => water.has(hexKey(n)))));
}
const FLOODED_WATER: CR[] = [[4, 2], [5, 2], [3, 3], [4, 3], [6, 3], [4, 4], [5, 4], [6, 4], [5, 5]];

const MARA = (at: CR, extra: Partial<HeroSpec> = {}): HeroSpec => ({ kind: "knight", name: "Mara", at, ...extra });
const PIP = (at: CR, extra: Partial<HeroSpec> = {}): HeroSpec => ({ kind: "wizard", name: "Pip", at, ...extra });
const WREN = (at: CR, extra: Partial<HeroSpec> = {}): HeroSpec => ({ kind: "cleric", name: "Wren", at, ...extra });
const NYX = (at: CR, extra: Partial<HeroSpec> = {}): HeroSpec => ({ kind: "rogue", name: "Nyx", at, ...extra });

/** The boss's HP for a party: its solo HP and BOSS_HP_PER_HERO for each hero more (the owner's +8). */
export const bossMax = (kind: BossKind, heroes: number) => UNIT_STATS[kind].hp + BOSS_HP_PER_HERO * (heroes - 1);

// ---------------------------------------------------------------- the fixtures

export const FIXTURES: readonly FixtureSpec[] = [
  // ---- The Cairn-King (Ren): the Cairn Field, lanes of falling stone and a charge the cairns can stop.
  {
    key: "cairnking-waiting", title: "The Cairn-King waits: one goblin still stands", map: "cairn-field", round: 9, standing: 1,
    heroes: [MARA([7, 4], { me: true }), PIP([4, 3]), WREN([5, 5])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: { kind: "cairnking", status: "waiting", anchor: [8, 4], phase: 1 },
  },
  {
    key: "cairnking-coming", title: "Cairnrise: the tallest cairn shudders; Mara stands in the ring", map: "cairn-field", round: 9,
    heroes: [MARA([7, 4], { me: true }), PIP([4, 3]), WREN([5, 5])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: { kind: "cairnking", status: "coming", anchor: [8, 4], phase: 1, marks: [{ kind: "entrance", hexes: ringOf("cairn-field", [8, 4]) }] },
    lines: [{ beat: "coming", text: "The tallest cairn shudders. Something under it wakes." }],
  },
  {
    key: "cairnking-p1", title: "Phase 1, Cairnfall: the lane down row 3 stops at the cairn; Pip is in it", map: "cairn-field", round: 11,
    heroes: [PIP([3, 3], { me: true }), WREN([6, 3]), MARA([8, 4])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: {
      kind: "cairnking", status: "up", anchor: [8, 4], at: [9, 4], hp: 26, phase: 1, effects: [{ kind: "cracked", turns: 1 }],
      marks: [{ kind: "cairnfall", hexes: [[1, 3], [2, 3], [3, 3], [4, 3], [5, 3], [6, 3], [7, 3]], dir: 0, stop: [8, 3] }],
    },
    lines: [{ beat: "coming", text: "The tallest cairn shudders. Something under it wakes." }, { beat: "rise", text: "Stone grinds on stone. The cairn stands up." }],
  },
  {
    key: "cairnking-p2", title: "Phase 2, Barrow Charge: his line runs into the cairn at (10,5); Wren is in it", map: "cairn-field", round: 14,
    heroes: [WREN([9, 5], { me: true }), MARA([4, 4]), PIP([6, 2])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: {
      kind: "cairnking", status: "up", anchor: [8, 4], at: [5, 5], hp: 17, phase: 2, effects: [{ kind: "cracked", turns: 1 }],
      marks: [{ kind: "charge", hexes: [[6, 5], [7, 5], [8, 5], [9, 5]], dir: 0, stop: [10, 5], crash: true }],
    },
    lines: [{ beat: "phase", phase: 2, text: "The Cairn-King roars. The field shakes." }],
  },
  {
    key: "cairnking-dazed", title: "Crashed into the cairn: dazed, he loses his turn", map: "cairn-field", round: 15,
    heroes: [WREN([9, 4], { me: true }), MARA([6, 4]), PIP([6, 2])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: { kind: "cairnking", status: "up", anchor: [8, 4], at: [9, 5], hp: 15, phase: 2, effects: [{ kind: "dazed", turns: 1 }] },
    lines: [{ beat: "say", text: "The Cairn-King staggers out of the cairn, dazed." }],
  },
  {
    key: "cairnking-p3", title: "Phase 3, Twin Cairnfall: two lanes at once; Mara is in the east one", map: "cairn-field", round: 18,
    heroes: [MARA([8, 5], { me: true }), PIP([2, 3]), WREN([9, 4])], regulars: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    boss: {
      kind: "cairnking", status: "up", anchor: [8, 4], at: [7, 5], hp: 8, phase: 3,
      marks: [
        { kind: "twinfall", hexes: [[1, 1], [2, 2], [2, 3], [3, 4], [3, 5], [4, 6], [4, 7]], dir: 5, stop: { q: 1, r: 8 } },
        { kind: "twinfall", hexes: [[10, 1], [10, 2], [9, 3], [9, 4], [8, 5], [8, 6], [7, 7]], dir: 4, stop: { q: 3, r: 8 } },
      ],
    },
    lines: [{ beat: "phase", phase: 3, text: "The crown splits." }],
  },

  // ---- The Undertow (Juno): the Flooded Hall, the tide on one shore, a pull toward the water, the drowned lantern.
  {
    key: "undertow-p1", title: "Phase 1, Rising Tide (north): Pip at (3,1) must step west", map: "flooded-hall", round: 10,
    heroes: [PIP([3, 1], { me: true }), MARA([7, 2]), WREN([5, 6])], regulars: ["goblin", "goblin", "goblin", "ogre", "archer", "archer", "goblin"],
    boss: { kind: "undertow", status: "up", anchor: [6, 4], at: [6, 4], hp: 30, phase: 1, marks: [{ kind: "tide", hexes: tide([1, 3], cr([6, 4])) }] },
    lines: [{ beat: "coming", text: "The lanterns along the walls go out, one by one." }],
  },
  {
    key: "undertow-p2", title: "Phase 2, the Drowned Lantern and the Pull: Nyx stands on the lantern", map: "flooded-hall", round: 13,
    heroes: [NYX([4, 3], { me: true }), MARA([8, 3]), WREN([7, 7])], regulars: ["goblin", "goblin", "goblin", "ogre", "archer", "archer", "goblin"],
    boss: {
      kind: "undertow", status: "up", anchor: [6, 4], at: [6, 4], hp: 20, phase: 2,
      marks: [{ kind: "pull", hexes: [[7, 7], [7, 6], [6, 5]], dir: 2, target: 2 }],
      ground: [{ kind: "flooded", at: [[3, 2], [6, 2], [7, 3], [3, 1]], left: 1 }],
      props: [{ key: "lantern", at: [4, 3] }],
    },
    use: { key: "lantern", label: "Drown the lantern" },
    lines: [{ beat: "phase", phase: 2, text: "The Undertow plants its lantern in the shallows. The water darkens." }],
  },
  {
    key: "undertow-p3", title: "Phase 3, low water: the gate drained the hall, it stands exposed; the south tide", map: "flooded-hall", round: 16,
    heroes: [WREN([5, 6], { me: true }), MARA([8, 4]), PIP([2, 2])], regulars: ["goblin", "goblin", "goblin", "ogre", "archer", "archer", "goblin"],
    boss: {
      kind: "undertow", status: "up", anchor: [6, 4], at: [7, 4], hp: 9, phase: 3, effects: [{ kind: "exposed", turns: 1 }],
      marks: [{ kind: "tide", hexes: tide([4, 7], cr([7, 4])) }],
      ground: [{ kind: "drained", at: FLOODED_WATER, left: 1 }],
      props: [{ key: "lantern", at: [4, 3], spent: true }],
    },
    lines: [{ beat: "phase", phase: 3, text: "The east gate grinds open. The hall drains." }],
  },

  // ---- The Conductor (Scout): the Last Stop, the headlamp's sweeps, the bridge switches.
  {
    key: "conductor-p1", title: "Phase 1, Ticket Check: the headlamp sweeps the middle; Mara is on it", map: "last-stop", round: 9,
    heroes: [MARA([6, 4], { me: true }), WREN([6, 3]), PIP([3, 6])], regulars: ["goblin", "goblin", "archer", "ogre", "goblin", "archer", "goblin"],
    boss: {
      kind: "conductor", status: "up", anchor: [7, 4], at: [10, 4], hp: 33, phase: 1,
      marks: [{ kind: "ticket", hexes: [[5, 4], [6, 4], [7, 4]], dir: 0 }],
      props: [{ key: "switch", at: [6, 3] }, { key: "switch", at: [6, 5] }],
    },
    lines: [{ beat: "rise", text: "The station clock flips from LAST TRAIN to LAST CHANCE." }],
  },
  {
    key: "conductor-p2", title: "Phase 2, Platform Change: the east landing; Pip must clear it", map: "last-stop", round: 13,
    heroes: [PIP([11, 4], { me: true }), MARA([7, 4]), WREN([10, 6])], regulars: ["goblin", "goblin", "archer", "ogre", "goblin", "archer", "goblin"],
    boss: {
      kind: "conductor", status: "up", anchor: [7, 4], at: [8, 4], hp: 20, phase: 2,
      marks: [{ kind: "platform", hexes: [[10, 4], [11, 4], [10, 5], [11, 5]] }],
      props: [{ key: "switch", at: [6, 3], spent: true }, { key: "switch", at: [6, 5] }],
    },
    lines: [{ beat: "phase", phase: 2, text: "A carriage horn, far off. The headlamp burns orange." }],
  },
  {
    key: "conductor-p3", title: "Phase 3, Final Call: the wet track; Wren stands on it", map: "last-stop", round: 17,
    heroes: [WREN([7, 6], { me: true }), MARA([6, 5]), PIP([9, 7])], regulars: ["goblin", "goblin", "archer", "ogre", "goblin", "archer", "goblin"],
    boss: {
      kind: "conductor", status: "up", anchor: [7, 4], at: [10, 5], hp: 7, phase: 3,
      marks: [{ kind: "finalcall", hexes: [[6, 6], [7, 6], [8, 6], [9, 6]], dir: 0 }],
      props: [{ key: "switch", at: [6, 3], spent: true }, { key: "switch", at: [6, 5] }],
    },
    lines: [{ beat: "phase", phase: 3, text: "FINAL CALL. The lamp goes white." }],
  },

  // ---- The Bellfounder (Sunny): the two notes, the plates that damp them, the Bell coming down.
  {
    key: "bellfounder-coming", title: "First Peal: the Bell swings once without a sound; Mara is in the ring", map: "bellfounders-floor", round: 8,
    heroes: [MARA([10, 5], { me: true }), PIP([8, 1]), WREN([4, 5])], regulars: ["goblin", "goblin", "hookman", "archer", "archer", "goblin", "hookman"],
    boss: { kind: "bellfounder", status: "coming", anchor: [10, 4], phase: 1, marks: [{ kind: "entrance", hexes: ringOf("bellfounders-floor", [10, 4]) }] },
    lines: [{ beat: "coming", text: "Every shadow on the floor leans toward the pit. Above it, the Great Bell swings once and makes no sound." }],
  },
  {
    key: "bellfounder-p1", title: "Phase 1, the Low note: the rim rings; Wren on the north plate can damp it", map: "bellfounders-floor", round: 10,
    heroes: [WREN([6, 1], { me: true }), MARA([8, 3]), PIP([10, 5])], regulars: ["goblin", "goblin", "hookman", "archer", "archer", "goblin", "hookman"],
    boss: {
      kind: "bellfounder", status: "up", anchor: [10, 4], at: [10, 3], hp: 34, phase: 1,
      marks: [{ kind: "lownote", hexes: band("bellfounders-floor", cr([6, 3]), 2, 3) }],
      props: [{ key: "plate", at: [6, 1] }, { key: "plate", at: [6, 5] }],
    },
    use: { key: "plate", label: "Damp the Toll" },
    lines: [{ beat: "rise", text: "ONE. TWO. THREE. The Bell tolls, and the east door answers. The Bellfounder walks out of the molten dark with his hammer on his shoulder." }],
  },
  {
    key: "bellfounder-p2", title: "Phase 2, Clapper Swing: the fan beside him; Wren stays in it", map: "bellfounders-floor", round: 13,
    heroes: [WREN([10, 4], { me: true }), MARA([9, 3]), PIP([8, 1])], regulars: ["goblin", "goblin", "hookman", "archer", "archer", "goblin", "hookman"],
    boss: {
      kind: "bellfounder", status: "up", anchor: [10, 4], at: [10, 3], hp: 20, phase: 2, effects: [{ kind: "rattled", turns: 1 }],
      marks: [{ kind: "swing", hexes: [[10, 2], [9, 3], [10, 4]] }],
      props: [{ key: "plate", at: [6, 1], spent: true }, { key: "plate", at: [6, 5] }],
    },
    lines: [{ beat: "phase", phase: 2, text: "The Bellfounder raps the Bell with his hammer. The note is wrong." }],
  },
  {
    key: "bellfounder-p3", title: "Phase 3, the Bell-Shell's Near note: everything 1 to 2 from him rings", map: "bellfounders-floor", round: 16,
    heroes: [MARA([9, 5], { me: true }), PIP([6, 5]), WREN([4, 3])], regulars: ["goblin", "goblin", "hookman", "archer", "archer", "goblin", "hookman"],
    boss: {
      kind: "bellfounder", status: "up", anchor: [10, 4], at: [8, 5], hp: 9, phase: 3, effects: [{ kind: "ringing", turns: 1 }],
      marks: [{ kind: "near", hexes: band("bellfounders-floor", cr([8, 5]), 1, 2, cr([8, 5])) }],
      props: [{ key: "plate", at: [6, 1], spent: true }, { key: "plate", at: [6, 5] }],
    },
    lines: [{ beat: "say", text: "The chain snaps. The Great Bell comes down, and he catches it on his shoulders and puts it on like a helm." }],
  },

  // ---- Corvin the Arsonist (Ziggy): the Ashen Stacks, fire down the aisles, ash after it.
  {
    key: "corvin-coming", title: "The east stacks flare: Mara stands in the ring", map: "ashen-stacks", round: 8,
    heroes: [MARA([9, 4], { me: true }), PIP([2, 3]), WREN([2, 5])], regulars: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre"],
    boss: { kind: "corvin", status: "coming", anchor: [10, 4], phase: 1, marks: [{ kind: "entrance", hexes: ringOf("ashen-stacks", [10, 4]) }] },
    lines: [{ beat: "coming", text: "Somewhere east, a stack catches all at once. A man walks out of it, unhurried." }],
  },
  {
    key: "corvin-p1", title: "Phase 1, Shelf Fire: the aisle west of the east stacks; Pip is in it", map: "ashen-stacks", round: 10,
    heroes: [PIP([7, 4], { me: true }), WREN([7, 5]), MARA([9, 3])], regulars: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre"],
    boss: { kind: "corvin", status: "up", anchor: [10, 4], at: [10, 4], hp: 30, phase: 1, marks: [{ kind: "shelffire", hexes: [[7, 3], [7, 4], [7, 5]], dir: 5 }] },
  },
  {
    key: "corvin-p2", title: "Phase 2, Crossdraft: the corridor end to end; Wren must pick a side", map: "ashen-stacks", round: 13,
    heroes: [WREN([9, 4], { me: true }), MARA([3, 4]), PIP([5, 4])], regulars: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre"],
    boss: {
      kind: "corvin", status: "up", anchor: [10, 4], at: [10, 4], hp: 19, phase: 2,
      marks: [{ kind: "crossdraft", hexes: [[3, 4], [4, 4], [5, 4], [6, 4], [7, 4], [8, 4], [9, 4]], dir: 0 }],
      ground: [{ kind: "ash", at: [[7, 3], [7, 5]], left: 2 }],
    },
    lines: [{ beat: "phase", phase: 2, text: "The corridor breathes in." }],
  },
  {
    key: "corvin-p3", title: "Phase 3, Twin Shelf Fire: two aisles, burning gaps; Wren is in the east one", map: "ashen-stacks", round: 17,
    heroes: [WREN([9, 5], { me: true }), MARA([6, 4]), PIP([3, 4])], regulars: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre"],
    boss: {
      kind: "corvin", status: "up", anchor: [10, 4], at: [10, 4], hp: 8, phase: 3,
      marks: [{ kind: "shelffire", hexes: [[3, 3], [3, 4], [3, 5]], dir: 5 }, { kind: "shelffire", hexes: [[9, 3], [9, 4], [9, 5]], dir: 5 }],
      ground: [{ kind: "burning", at: [[4, 4], [8, 4]], left: 1 }, { kind: "ash", at: [[5, 4], [6, 4], [7, 4], [7, 3]], left: 2 }],
    },
    lines: [{ beat: "phase", phase: 3, text: "His coat catches. He laughs." }],
  },
];

// ---------------------------------------------------------------- the views

const SEEN = { startedBy: { type: "user" as const, id: FIXTURE_ME }, startedAt: "2026-12-17T20:00:00.000Z" };

/** A fixture's ArenaView: heroes, the regulars (down), the boss last; the log as the engine would have written it. */
export function fixtureView(f: FixtureSpec): ArenaView {
  const map = ARENA_MAPS[f.map];
  const n = f.heroes.length;
  const tally = { dealt: 0, felled: 0, healed: 0 };
  const units: ArenaUnit[] = f.heroes.map((h, i) => ({
    kind: h.kind, side: "hero", name: h.name, member: { type: "user", id: h.me ? FIXTURE_ME : `u_${h.name.toLowerCase()}` },
    ...cr(h.at), hp: h.hp ?? UNIT_STATS[h.kind].hp, ...tally, ...(h.effects ? { effects: h.effects.map((e) => ({ ...e, by: i })) } : {}),
  }));
  f.regulars.forEach((k, i) => {
    const at = map.monsterSpawns[i];
    const up = i >= f.regulars.length - (f.standing ?? 0);
    units.push({ kind: k, side: "monster", name: `${UNIT_STATS[k].name} ${i + 1}`, q: at.q, r: at.r, hp: up ? UNIT_STATS[k].hp : 0, ...(up ? {} : { down: true as const }), ...tally, facing: 1 });
  });
  const b = f.boss;
  const max = bossMax(b.kind, n);
  let bossUnit: number | undefined;
  if (b.status === "up" || b.status === "down") {
    bossUnit = units.length;
    const at = cr(b.at ?? b.anchor);
    units.push({
      kind: b.kind, side: "monster", name: UNIT_STATS[b.kind].name, q: at.q, r: at.r, hp: b.status === "down" ? 0 : b.hp ?? max, maxHp: max,
      ...(b.status === "down" ? { down: true as const } : {}), ...tally, facing: 1,
      ...(b.effects ? { effects: b.effects.map((e) => ({ ...e, by: bossUnit! })) } : {}),
    });
  }
  let id = 0;
  const marks: ArenaMark[] = (b.marks ?? []).map((m) => ({
    id: ++id, kind: m.kind, hexes: m.hexes.map(toHex), round: f.round - (m.kind === "entrance" ? 0 : 1),
    ...(m.dir !== undefined ? { dir: m.dir } : {}), ...(m.stop ? { stop: toHex(m.stop) } : {}), ...(m.crash ? { crash: true as const } : {}),
    ...(m.target !== undefined ? { target: m.target } : {}),
  }));
  const ground: ArenaGround[] = (b.ground ?? []).flatMap((g) => g.at.map((c) => ({ kind: g.kind, hex: cr(c), left: g.left ?? 1, ...(g.kind === "burning" ? { then: { kind: "ash" as const, left: 2 } } : {}) })));
  const props: ArenaProp[] = (b.props ?? []).map((p) => ({ key: p.key, hex: cr(p.at), ...(p.spent ? { spent: true as const } : {}) }));
  const boss: ArenaBoss = {
    kind: b.kind, status: b.status, ...(bossUnit !== undefined ? { unit: bossUnit } : {}), anchor: cr(b.anchor), phase: b.phase, ...(b.next ? { next: b.next } : {}),
    turn: b.status === "up" ? 4 : 0, beat: b.status === "up" ? 1 : 0, marks, seq: id + 1,
    ...(ground.length ? { ground } : {}), ...(props.length ? { props } : {}),
  };
  // The log: the start, the regulars falling, the boss's lines, then a `mark` for each pending mark (the entrance has
  // none: the `coming` beat announces it).
  const log: ArenaLogEntry[] = [];
  let seq = 1;
  log.push({ n: seq++, t: "start", round: 1 });
  f.regulars.forEach((_, i) => { if (i < f.regulars.length - (f.standing ?? 0)) log.push({ n: seq++, t: "down", round: Math.max(1, f.round - 3), unit: n + i }); });
  const anchor = cr(b.anchor);
  for (const l of f.lines ?? []) {
    if (l.beat === "coming") log.push({ n: seq++, round: f.round - 1, t: "boss", beat: "coming", boss: b.kind, at: anchor, text: l.text });
    else if (l.beat === "rise") log.push({ n: seq++, round: f.round - 1, t: "boss", beat: "rise", boss: b.kind, at: anchor, ...(bossUnit !== undefined ? { unit: bossUnit } : {}), text: l.text });
    else if (l.beat === "phase") log.push({ n: seq++, round: f.round - 1, t: "phase", boss: b.kind, unit: bossUnit ?? 0, phase: l.phase ?? 2, text: l.text });
    else log.push({ n: seq++, round: f.round, t: "say", ...(bossUnit !== undefined ? { unit: bossUnit } : {}), text: l.text });
  }
  log.push({ n: seq++, t: "round", round: f.round });
  for (const m of marks) if (m.kind !== "entrance" && bossUnit !== undefined) log.push({ n: seq++, round: f.round - 1, t: "mark", unit: bossUnit, mark: { ...m, hexes: m.hexes.map((h) => ({ ...h })) } });
  const me = f.heroes.findIndex((h) => h.me);
  const order = [...f.heroes.map((_, i) => i), ...f.regulars.map((_, i) => n + i), ...(bossUnit !== undefined ? [bossUnit] : [])];
  const status = f.status ?? "playing";
  return {
    id: `fx-${f.key}`, map: f.map, mapName: map.name, status, ...(status === "won" ? { reason: "cleared" as const } : {}),
    round: f.round, roundLimit: b.status === "up" || b.status === "down" ? 30 : 20, order,
    ...(status === "playing" ? { turn: { unit: Math.max(0, me), number: 40 + f.round, moved: false } } : {}),
    units, boss, init: { faces: units.map(() => 10), mods: units.map(() => 0) }, log, ...SEEN,
  };
}

/** My options on a fixture: the shared engine's own (legalFor), plus the USE the engine lane will give on a prop. */
export function fixtureLegal(f: FixtureSpec, v: ArenaView = fixtureView(f)): ArenaLegal | undefined {
  if (v.status !== "playing") return undefined;
  const legal = legalFor(stateOfView(v));
  if (!legal) return undefined;
  return f.use ? { ...legal, use: { ...f.use } } : legal;
}

export const fixtureByKey = (key: string): FixtureSpec | undefined => FIXTURES.find((f) => f.key === key);

// ---------------------------------------------------------------- the plays (a beat, animated)

/**
 * A beat to watch: the `from` fixture's view, then `to`'s with the log entries `entries` wrote between them (n going on
 * from the first view's), so the board plays them (the lab freezes one for a picture).
 */
/** A log entry before the log's one writer numbers it (distributed over the union, so each kind keeps its fields). */
type Unnumbered<E = ArenaLogEntry> = E extends unknown ? Omit<E, "n"> : never;
/** A moment to freeze the 3D board at for a picture: the first event of `kind`, `t` (0..1) into it. */
export interface Freeze { kind: "stage" | "raise" | "walk" | "down"; t: number }
/** `freeze`: one moment, or several in the order they play (the rise: the floor breaking, then the figure coming up). */
export interface FixturePlay { key: string; title: string; from: string; to: FixtureSpec; entries: (from: ArenaView, to: ArenaView) => Unnumbered[]; freeze: Freeze | Freeze[] }
/** The fall beat: `boss` with beat "fall" and its line, after the boss's `down` and before `end`. */
const fallEntry = (round: number, unit: number, at: Hex, text: string): Unnumbered => ({ t: "boss", round, beat: "fall", boss: "cairnking", at, unit, text });

const with_ = (key: string, patch: (f: FixtureSpec) => FixtureSpec): FixtureSpec => {
  const base = fixtureByKey(key)!;
  return patch(JSON.parse(JSON.stringify(base)) as FixtureSpec);
};
const unitAt = (v: ArenaView, name: string) => v.units.findIndex((u) => u.name === name);
const hexOf = (v: ArenaView, name: string): Hex => { const u = v.units[unitAt(v, name)]; return { q: u.q, r: u.r }; };

export const PLAYS: readonly FixturePlay[] = [
  {
    key: "cairnking-coming", title: "The last goblin falls: the board dims, the line, the ring marked round the tallest cairn", from: "cairnking-waiting",
    to: fixtureByKey("cairnking-coming")!,
    entries: (_a, b) => [
      { t: "down", round: 9, unit: b.units.findIndex((u) => u.name === "Goblin 7") },
      { t: "boss", round: 9, beat: "coming", boss: "cairnking", at: offsetToAxial(8, 4), text: "The tallest cairn shudders. Something under it wakes." },
    ],
    freeze: { kind: "stage", t: 0.5 },
  },
  {
    key: "cairnking-rise", title: "Cairnrise: he stands up out of the anchor; Mara is shoved into the stream", from: "cairnking-coming",
    to: with_("cairnking-coming", (f) => ({ ...f, key: "cairnking-risen", round: 10, heroes: [MARA([6, 4], { me: true }), PIP([4, 3]), WREN([5, 5])],
      boss: { kind: "cairnking", status: "up", anchor: [8, 4], at: [8, 4], phase: 1 },
      lines: [...(f.lines ?? []), { beat: "rise", text: "Stone grinds on stone. The cairn stands up." }] })),
    entries: (a, b) => [
      { t: "round", round: 10 },
      { t: "boss", round: 10, beat: "rise", boss: "cairnking", at: offsetToAxial(8, 4), unit: b.boss!.unit, text: "Stone grinds on stone. The cairn stands up." },
      { t: "move", round: 10, unit: 0, from: hexOf(a, "Mara"), to: offsetToAxial(6, 4), cost: 0, how: "shove" },
    ],
    freeze: [{ kind: "stage", t: 0.45 }, { kind: "raise", t: 0.55 }],
  },
  {
    key: "cairnking-land", title: "Cairnfall lands: stone down the lane; Wren stayed to heal, is hit and shoved", from: "cairnking-p1",
    to: with_("cairnking-p1", (f) => ({ ...f, key: "cairnking-p1-landed", heroes: [PIP([3, 4], { me: true }), WREN([7, 3], { hp: 7 }), MARA([8, 4])], boss: { ...f.boss, marks: [], effects: [] } })),
    entries: (a, b) => [
      { t: "move", round: 11, unit: 0, from: hexOf(a, "Pip"), to: offsetToAxial(3, 4), cost: 1 },
      { t: "land", round: 11, unit: b.boss!.unit!, id: 1, kind: "cairnfall", hexes: a.boss!.marks[0].hexes, hit: [1] },
      { t: "attack", round: 11, unit: b.boss!.unit!, target: 1, face: 14, mod: 6, versus: 13, outcome: "hit", amount: 4, hp: 7, ability: "cairnfall", action: "cairnfall" },
      { t: "move", round: 11, unit: 1, from: hexOf(a, "Wren"), to: offsetToAxial(7, 3), cost: 0, how: "shove" },
    ],
    freeze: { kind: "stage", t: 0.42 },
  },
  {
    key: "cairnking-phase", title: "66%: he roars; the phase banner and the board's flash", from: "cairnking-p1",
    to: with_("cairnking-p1", (f) => ({ ...f, key: "cairnking-p1-phase", boss: { ...f.boss, hp: 18, next: 2 }, lines: [...(f.lines ?? []), { beat: "phase", phase: 2, text: "The Cairn-King roars. The field shakes." }] })),
    entries: (_a, b) => [
      { t: "attack", round: 11, unit: 2, target: b.boss!.unit!, face: 17, mod: 4, versus: 13, outcome: "hit", amount: 8, hp: 18, action: "attack" },
      { t: "phase", round: 11, boss: "cairnking", unit: b.boss!.unit!, phase: 2, text: "The Cairn-King roars. The field shakes." },
    ],
    freeze: { kind: "stage", t: 0.35 },
  },
  {
    key: "cairnking-crash", title: "Barrow Charge: Wren steps aside, he runs into the cairn and crashes", from: "cairnking-p2",
    to: with_("cairnking-dazed", (f) => f),
    entries: (a, b) => [
      { t: "move", round: 14, unit: 0, from: hexOf(a, "Wren"), to: offsetToAxial(9, 4), cost: 1 },
      { t: "land", round: 14, unit: b.boss!.unit!, id: 1, kind: "charge", hexes: a.boss!.marks[0].hexes, hit: [] },
      { t: "move", round: 14, unit: b.boss!.unit!, from: offsetToAxial(5, 5), to: offsetToAxial(9, 5), cost: 0, how: "charge" },
      { t: "harm", round: 14, unit: b.boss!.unit!, amount: 2, hp: 15, cause: "crash" },
      { t: "say", round: 14, unit: b.boss!.unit!, text: "The Cairn-King staggers out of the cairn, dazed." },
    ],
    freeze: { kind: "stage", t: 0.6 },
  },
  {
    key: "undertow-land", title: "Rising Tide lands on the north shore: Pip stepped west, nobody caught", from: "undertow-p1",
    to: with_("undertow-p1", (f) => ({ ...f, key: "undertow-p1-landed", heroes: [PIP([1, 1], { me: true }), MARA([8, 2]), WREN([5, 6])],
      boss: { ...f.boss, marks: [], ground: [{ kind: "flooded", at: [[3, 2], [4, 1], [6, 2], [7, 3], [2, 3]], left: 1 }] } })),
    entries: (a, b) => [
      { t: "move", round: 10, unit: 0, from: hexOf(a, "Pip"), to: offsetToAxial(1, 1), cost: 2 },
      { t: "land", round: 10, unit: b.boss!.unit!, id: 1, kind: "tide", hexes: a.boss!.marks[0].hexes, hit: [] },
    ],
    freeze: { kind: "stage", t: 0.5 },
  },
  {
    key: "conductor-land", title: "Ticket Check: the headlamp sweeps the middle row", from: "conductor-p1",
    to: with_("conductor-p1", (f) => ({ ...f, key: "conductor-p1-landed", heroes: [MARA([4, 4], { me: true }), WREN([6, 3]), PIP([3, 6])], boss: { ...f.boss, marks: [] } })),
    entries: (a, b) => [
      { t: "move", round: 9, unit: 0, from: hexOf(a, "Mara"), to: offsetToAxial(4, 4), cost: 2 },
      { t: "land", round: 9, unit: b.boss!.unit!, id: 1, kind: "ticket", hexes: a.boss!.marks[0].hexes, hit: [] },
    ],
    freeze: { kind: "stage", t: 0.5 },
  },
  {
    key: "bellfounder-land", title: "The Low note rings across the rim, out from the Bell", from: "bellfounder-p1",
    to: with_("bellfounder-p1", ({ use: _use, ...f }) => ({ ...f, key: "bellfounder-p1-landed", heroes: [WREN([3, 1], { me: true }), MARA([10, 2]), PIP([10, 5])], boss: { ...f.boss, marks: [] } })),
    entries: (a, b) => [
      { t: "move", round: 10, unit: 0, from: hexOf(a, "Wren"), to: offsetToAxial(3, 1), cost: 3 },
      { t: "land", round: 10, unit: b.boss!.unit!, id: 1, kind: "lownote", hexes: a.boss!.marks[0].hexes, hit: [] },
      { t: "say", round: 10, unit: b.boss!.unit!, text: "A low note rolls across the rim." },
    ],
    freeze: { kind: "stage", t: 0.5 },
  },
  {
    key: "corvin-land", title: "Shelf Fire: the aisle burns; Wren stayed and is caught", from: "corvin-p1",
    to: with_("corvin-p1", (f) => ({ ...f, key: "corvin-p1-landed", heroes: [PIP([6, 4], { me: true }), WREN([7, 5], { hp: 6 }), MARA([9, 3])],
      boss: { ...f.boss, marks: [], ground: [{ kind: "burning", at: [[7, 3], [7, 4], [7, 5]], left: 1 }] } })),
    entries: (a, b) => [
      { t: "move", round: 10, unit: 0, from: hexOf(a, "Pip"), to: offsetToAxial(6, 4), cost: 1 },
      { t: "land", round: 10, unit: b.boss!.unit!, id: 1, kind: "shelffire", hexes: a.boss!.marks[0].hexes, hit: [1] },
      { t: "attack", round: 10, unit: b.boss!.unit!, target: 1, face: 12, mod: 6, versus: 13, outcome: "hit", amount: 3, hp: 9, ability: "shelffire", action: "shelffire" },
      { t: "harm", round: 10, unit: 1, amount: 3, hp: 6, cause: "burning", by: b.boss!.unit! },
    ],
    freeze: { kind: "stage", t: 0.45 },
  },
  {
    key: "cairnking-fall", title: "The fall: the last blow, the crown comes apart, the arena is won", from: "cairnking-p3",
    to: with_("cairnking-p3", (f) => ({ ...f, key: "cairnking-fallen", status: "won", boss: { ...f.boss, status: "down", marks: [] } })),
    entries: (_a, b) => [
      { t: "attack", round: 18, unit: 0, target: b.boss!.unit!, face: 20, mod: 4, versus: 13, outcome: "crit", amount: 8, hp: 0, damage: 10, action: "attack" },
      { t: "down", round: 18, unit: b.boss!.unit! },
      fallEntry(18, b.boss!.unit!, offsetToAxial(7, 5), "The crown falls first. Then the rest of him, stone by stone, back into the field."),
      { t: "end", round: 18, result: "won", reason: "cleared" },
    ],
    freeze: { kind: "stage", t: 0.4 },
  },
];

/** A play's two views: `from`'s, then `to`'s with the play's entries after `from`'s log (n going on). */
export function playViews(p: FixturePlay): { from: ArenaView; to: ArenaView } {
  const from = fixtureView(fixtureByKey(p.from)!);
  const to0 = fixtureView(p.to);
  let n = from.log[from.log.length - 1].n;
  const added = p.entries(from, to0).map((e) => ({ ...e, n: ++n }) as ArenaLogEntry);
  const to: ArenaView = { ...to0, id: from.id, log: [...from.log, ...added], ...(to0.turn ? { turn: { ...to0.turn, number: (from.turn?.number ?? 0) + 1 } } : {}) };
  return { from, to };
}
