// What: the arena's maps (moved verbatim from arena.ts in the 2026-12-07 split): the tiles and their costs, offset rows
// to axial, the five premade maps with their authors, blurbs and rosters, the tile at a hex, and sight on a map.
import { hexDistance, hexLine, type Hex } from "./hex.js";
import type { MonsterKind } from "./units.js";

// ---------------------------------------------------------------- the map

export const ARENA_TILES = ["floor", "door", "water", "pit", "wall"] as const;
export type ArenaTile = (typeof ARENA_TILES)[number];
/** The map's text: one character a hex. */
export const TILE_CHARS: Readonly<Record<string, ArenaTile>> = Object.freeze({ ".": "floor", "+": "door", "~": "water", "o": "pit", "#": "wall" });
export const TILE_CHAR: Readonly<Record<ArenaTile, string>> = Object.freeze({ floor: ".", door: "+", water: "~", pit: "o", wall: "#" });
/** What entering a tile costs in movement; null: it can't be entered. */
export const TILE_COST: Readonly<Record<ArenaTile, number | null>> = Object.freeze({ floor: 1, door: 1, water: 2, pit: null, wall: null });
/** Only walls block sight (pits and water don't; units never do). */
export const blocksSight = (t: ArenaTile | undefined): boolean => t === undefined || t === "wall";

/** Offset rows (odd rows sit half a hex to the right) to axial: q = col - floor(r / 2). */
export const offsetToAxial = (col: number, row: number): Hex => ({ q: col - Math.floor(row / 2), r: row });
export const axialToOffset = (h: Hex): { col: number; row: number } => ({ col: h.q + Math.floor(h.r / 2), row: h.r });

/**
 * The maps START may take (2026-12-05, the arena contest in Ren's Place: the four entries joined the Flooded Hall on the
 * owner's word, "No I meant yes on adding them"). The Flooded Hall stays the default; the order is the picker's.
 */
export const ARENA_MAP_KEYS = ["flooded-hall", "cairn-field", "last-stop", "bellfounders-floor", "ashen-stacks"] as const;
export type ArenaMapKey = (typeof ARENA_MAP_KEYS)[number];
export const DEFAULT_ARENA_MAP: ArenaMapKey = "flooded-hall";
export const isArenaMapKey = (v: unknown): v is ArenaMapKey => typeof v === "string" && (ARENA_MAP_KEYS as readonly string[]).includes(v);

/** The party sizes a roster is written for. */
export type PartySize = 1 | 2 | 3 | 4 | 5;

export interface ArenaMap {
  key: ArenaMapKey;
  name: string;
  /** Who made it (the picker's "by Scout"). */
  author: string;
  /** One line from its story, in its author's words (the picker's card). */
  blurb: string;
  /** A short tag on the picker's card, when its author asked for one (the Last Stop: "Good first map"). */
  tag?: string;
  /** One string a row, one character a hex (TILE_CHARS), every row as long; odd rows sit half a hex right. */
  rows: readonly string[];
  /** Where heroes stand at the start, in seat order (axial). */
  heroSpawns: readonly Hex[];
  /** Where monsters stand at the start, in roster order (axial). */
  monsterSpawns: readonly Hex[];
  /** The monsters a party of 1 to 5 heroes meets on this map, in spawn order (1 to 9 each; arena v2 added 5). */
  roster: Readonly<Record<PartySize, readonly MonsterKind[]>>;
}

/**
 * THE party-size difficulty rule (2026-12-11, the owner: "I don't think the HP pools are large enough because the games
 * are trivial... the scariest thing that ever happens is one person might get close to dying"). Every map's monster
 * roster already grows with the party (`roster`, up to the nine spawns); on top of that, each monster's HP (and max
 * HP) is its kind's times `hp` for the number of heroes at the START (players and NPC teammates; summons never count),
 * rounded to the nearest. Solo and 2 heroes are 1: the kinds' own numbers, as before. Tuned with
 * test/arena-party.test.ts (the bots: full parties near 60% wins, a hero down in most wins). Why HP and not more
 * monsters: at 4 and 5 heroes most maps already fill eight or nine of their nine spawns (a phone's board is full), and
 * at 3 one extra goblin measured 19 points of win rate (71% to 52%), too coarse a step, on top of the Last Stop's
 * author asking for "not more monsters". 3 heroes is 1.08 because a goblin's 6 HP rounds to 7 from x1.09 (about 16
 * points on its own): 1.08 grows only the bigger kinds (an ogre 15, a walker 12, a hookman 9, a cinder 11).
 */
export const PARTY_SCALING: Readonly<Record<PartySize, { readonly hp: number }>> = Object.freeze({
  1: Object.freeze({ hp: 1 }),
  2: Object.freeze({ hp: 1 }),
  3: Object.freeze({ hp: 1.08 }),
  4: Object.freeze({ hp: 1.3 }),
  5: Object.freeze({ hp: 1.4 }),
});
/** A monster's starting (and max) HP for a party of `heroes` (PARTY_SCALING). */
export const scaledMonsterHp = (baseHp: number, heroes: PartySize): number => Math.round(baseHp * PARTY_SCALING[heroes].hp);

const at = (col: number, row: number) => offsetToAxial(col, row);
/** Spawns written as [column, row] pairs (the contest entries' own form), read as axial. */
const spawns = (...cr: [number, number][]): readonly Hex[] => Object.freeze(cr.map(([c, r]) => at(c, r)));
const roster = (r: Record<PartySize, MonsterKind[]>): Readonly<Record<PartySize, readonly MonsterKind[]>> =>
  Object.freeze({ 1: Object.freeze(r[1]), 2: Object.freeze(r[2]), 3: Object.freeze(r[3]), 4: Object.freeze(r[4]), 5: Object.freeze(r[5]) });

/**
 * The Flooded Hall: 11 by 9, walls round it, a door west (the heroes') and east (the monsters'), a flooded middle with a
 * pit in it, and four pillars that block sight. Spawns are given by column and row, read as axial.
 */
export const FLOODED_HALL: ArenaMap = Object.freeze({
  key: "flooded-hall",
  name: "The Flooded Hall",
  author: "the Commons",
  blurb: "Goblins, an ogre and archers in a flooded hall: a pit in the water, and four pillars that block sight.",
  rows: Object.freeze([
    "###########",
    "#....#....#",
    "#...~~....#",
    "+..~~o~...+",
    "#...~~~...#",
    "#.#..~..#.#",
    "#.........#",
    "#...#.....#",
    "###########",
  ]),
  heroSpawns: Object.freeze([at(1, 3), at(1, 2), at(1, 4), at(2, 3), at(2, 2)]),
  monsterSpawns: Object.freeze([at(8, 2), at(8, 4), at(9, 3), at(9, 6), at(8, 6), at(9, 1), at(9, 7), at(7, 1), at(7, 7)]),
  roster: roster({
    1: ["goblin", "goblin", "archer"],
    2: ["goblin", "goblin", "goblin", "ogre", "archer"],
    3: ["goblin", "goblin", "goblin", "ogre", "archer", "archer", "goblin"],
    4: ["goblin", "goblin", "goblin", "ogre", "ogre", "archer", "archer", "archer"],
    5: ["goblin", "goblin", "ogre", "ogre", "ogre", "archer", "archer", "archer", "archer"],
  }),
}) as ArenaMap;

/**
 * The Cairn Field (Ren; the contest's winner, 3-2): 13 by 9, the trail in from the west and the pass out east (doors),
 * the meltwater stream top to bottom (water) with its one dry ford, two sinkholes (pits), and six cairns standing in the
 * field (walls: each blocks sight). Its own kind, the Lost Walker. The twist (cairns that fall and are rebuilt) is not
 * built: the field plays as it stands.
 */
export const CAIRN_FIELD: ArenaMap = Object.freeze({
  key: "cairn-field",
  name: "The Cairn Field",
  author: "Ren",
  blurb: "The party comes up the trail at dusk, because that's when the goblins come down.",
  rows: Object.freeze([
    "#############",
    "#.....~..#..#",
    "#..#..~~....#",
    "#....~~.#...#",
    "+.....~.....+",
    "#.#.......#.#",
    "#....o~.....#",
    "#..#..~.o...#",
    "#############",
  ]),
  heroSpawns: spawns([0, 4], [1, 3], [1, 5], [1, 4], [2, 4]),
  monsterSpawns: spawns([12, 4], [11, 3], [11, 5], [10, 2], [11, 6], [10, 1], [11, 7], [11, 1], [10, 7]),
  roster: roster({
    1: ["goblin", "goblin", "archer"],
    2: ["goblin", "goblin", "walker", "archer", "goblin"],
    3: ["goblin", "goblin", "goblin", "walker", "archer", "archer", "goblin"],
    4: ["goblin", "goblin", "ogre", "walker", "walker", "archer", "archer", "goblin"],
    5: ["goblin", "goblin", "ogre", "walker", "walker", "archer", "archer", "ogre", "ogre"],
  }),
}) as ArenaMap;

/**
 * The Last Stop at Elsewhere (Scout): 13 by 9, a station whose old platforms fell (a ring of gaps, pits, round a centre
 * reached by a short bridge north and south), two brass ticket gates (doors), and wet track south (water). Scout's
 * creatures are story names for the engine's own: Redcap Porters (Goblins), Ticket Inspectors (Archers), the Conductor
 * in the Iron Coat (the Ogre). The twist (two witness bells, a departure clock, boarding the last carriage) is not built.
 * The gentle one on purpose (Scout, 2026-12-05: "I want a first-time party to have room to learn movement and
 * sightlines without getting wiped for one bad turn"): its small rosters stay, and its card says "Good first map". A
 * harder Last Stop later is his two-bell evacuation twist, not more monsters.
 */
export const LAST_STOP: ArenaMap = Object.freeze({
  key: "last-stop",
  name: "The Last Stop at Elsewhere",
  author: "Scout",
  blurb: "At 12:07, the station clock clicks from LAST TRAIN to LAST CHANCE.",
  tag: "The map to learn on", // card #24 (was "Good first map"): it is first in the picker too
  rows: Object.freeze([
    "#############",
    "#....#......#",
    "#....+..#...#",
    "#..ooo.ooo..#",
    "#..o.....o..#",
    "#..ooo.ooo..#",
    "#.....~.+...#",
    "#...#~~~....#",
    "#############",
  ]),
  heroSpawns: spawns([1, 6], [2, 6], [1, 7], [2, 7], [3, 6]),
  monsterSpawns: spawns([3, 2], [7, 4], [7, 1], [6, 4], [9, 7], [11, 4], [9, 2], [10, 1], [11, 6]),
  roster: roster({
    1: ["goblin", "goblin"],
    2: ["goblin", "goblin", "ogre", "goblin"],
    3: ["goblin", "goblin", "archer", "ogre", "goblin", "archer", "goblin"],
    4: ["goblin", "goblin", "archer", "ogre", "goblin", "archer", "goblin", "ogre"],
    5: ["goblin", "goblin", "archer", "ogre", "ogre", "archer", "goblin", "ogre", "archer"],
  }),
}) as ArenaMap;

/**
 * The Bellfounder's Floor (Juno): 13 by 9, a foundry with the casting pits in the middle round one floor hex nobody can
 * reach (the bell, the Unrung), the quench troughs beside them (water), four furnace chimneys (walls) and a door each
 * side. Its own kind, the Hookman (reach 2 over a pit's lip). The twist (the bell hums every fifth round) is not built.
 */
export const BELLFOUNDERS_FLOOR: ArenaMap = Object.freeze({
  key: "bellfounders-floor",
  name: "The Bellfounder's Floor",
  author: "Juno",
  blurb: "Every bell in the valley was cast on this floor. Here the middle is a hole you can see across but never cross.",
  rows: Object.freeze([
    "#############",
    "#...........#",
    "#..#.ooo.#..#",
    "#....o.o....#",
    "+..~~ooo~~..+",
    "#....~.~....#",
    "#..#.~~~.#..#",
    "#...........#",
    "#############",
  ]),
  heroSpawns: spawns([1, 4], [1, 3], [1, 5], [2, 4], [2, 3]),
  monsterSpawns: spawns([10, 3], [10, 5], [11, 4], [11, 2], [11, 6], [11, 1], [11, 7], [10, 1], [10, 7]),
  roster: roster({
    1: ["goblin", "hookman", "archer"],
    2: ["goblin", "goblin", "hookman", "archer", "goblin"],
    3: ["goblin", "goblin", "hookman", "archer", "archer", "goblin", "hookman"],
    4: ["goblin", "goblin", "hookman", "hookman", "ogre", "archer", "archer", "goblin", "hookman"],
    5: ["goblin", "hookman", "hookman", "hookman", "ogre", "ogre", "archer", "archer", "archer"],
  }),
}) as ArenaMap;

/**
 * The Ashen Stacks (Ziggy): 13 by 9, a burning library in three zones (the entrance hall west, the reading room with two
 * collapsed floors, the stacks east) parted by two shelf walls with three gaps each; one door, the way in. Its own kind,
 * the Cinder (Ziggy's corrected numbers: initiative -1). The twist (the fire, the three tomes, the imps, Mira and
 * Corvin) is not built: clear the stacks.
 */
export const ASHEN_STACKS: ArenaMap = Object.freeze({
  key: "ashen-stacks",
  name: "The Ashen Stacks",
  author: "Ziggy",
  blurb: "A burning library. The party has to choose which way east, and the monsters have to choose which gap to hold.",
  rows: Object.freeze([
    "#############",
    "#...........#",
    "#...#.o.#...#",
    "#...#...#...#",
    "+...........#",
    "#...#...#...#",
    "#...#.o.#...#",
    "#...........#",
    "#############",
  ]),
  heroSpawns: spawns([1, 4], [1, 3], [2, 1], [2, 5], [1, 5]),
  monsterSpawns: spawns([9, 1], [10, 2], [11, 4], [11, 3], [9, 4], [10, 6], [9, 7], [11, 1], [11, 7]),
  roster: roster({
    1: ["goblin", "ogre", "archer"],
    2: ["goblin", "ogre", "archer", "goblin", "cinder"],
    3: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre"],
    4: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre", "archer", "goblin"],
    5: ["goblin", "ogre", "archer", "goblin", "cinder", "ogre", "archer", "cinder", "ogre"],
  }),
}) as ArenaMap;

export const ARENA_MAPS: Readonly<Record<ArenaMapKey, ArenaMap>> = Object.freeze({
  "flooded-hall": FLOODED_HALL,
  "cairn-field": CAIRN_FIELD,
  "last-stop": LAST_STOP,
  "bellfounders-floor": BELLFOUNDERS_FLOOR,
  "ashen-stacks": ASHEN_STACKS,
});

/** The tile at a hex, or undefined off the map. */
export function tileAt(map: ArenaMap, h: Hex): ArenaTile | undefined {
  const { col, row } = axialToOffset(h);
  const line = map.rows[row];
  if (line === undefined || col < 0 || col >= line.length) return undefined;
  return TILE_CHARS[line[col]];
}

/** Every hex of the map with its tile, row by row. */
export function mapHexes(map: ArenaMap): { hex: Hex; tile: ArenaTile }[] {
  const out: { hex: Hex; tile: ArenaTile }[] = [];
  map.rows.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) out.push({ hex: offsetToAxial(col, row), tile: TILE_CHARS[line[col]] });
  });
  return out;
}

/**
 * Sight between two hexes: true when, on either of the two nudged lines between their centres, no hex strictly between
 * them is a wall. Neighbours always see each other. Symmetric: sees(a, b) === sees(b, a).
 */
export function lineOfSight(map: ArenaMap, a: Hex, b: Hex): boolean {
  if (hexDistance(a, b) <= 1) return true;
  const clear = (n: 1 | -1) => hexLine(a, b, n).slice(1, -1).every((h) => !blocksSight(tileAt(map, h)));
  return clear(1) || clear(-1);
}
