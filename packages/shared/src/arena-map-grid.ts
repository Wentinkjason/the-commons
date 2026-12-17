// What: an arena map's real grid as text to paste into a doc (Beta card #50, "Arena maps as docs: the real grid of any
// map, ready to draw on"): every hex labelled both ways, column,row (the map's own text rows) and axial q,r (what the
// engine, get_arena and arena_move use), its tile (walls and pits marked as blocked), and the hero and monster spawns.
// Since a member's walk (2026-12-17): who stands at each monster spawn for a party of 1 to 5 (`roster`: named and with
// the HP get_arena will show), the map's boss (`boss`: its name, the hex it rises on and its fallbacks, both ways), and
// a picture that marks H1-H5, M1-M9 and B, one fixed-width column a hex.
// Since her second walk (the same day): what a door is, in words, and the floor nobody can walk to (`unreachable`).
// Why: every boss designer needed a map's real hexes and nobody had them; one doc mixed column,row and axial
// coordinates. The walk: "Spawns say M1 to M9 but not which monster stands where, and the at-a-glance grid doesn't mark
// the spawns, so I'd still need get_arena to know who I'm healing against." This reads ARENA_MAPS (arena/maps.ts), the
// turns' own monsterNames and scaledMonsterHp, and the boss registry (bossOfMap) itself, so it can't drift from what the
// server plays.
// How to tell it works: test/arena-map-grid.test.ts (hex counts, both labels and their conversion, spawns where maps.ts
// puts them, the roster against a real startArena, B against the engine's own bossComing, every picture cell in its
// column); the API's get_arena_map tool and GET /api/v1/arena/maps/:map answer it (apps/api/src/mcp/arena-map.test.ts).
// What makes it stale: maps that move to the database (read them there instead), a new tile kind (TILE_CHAR's legend
// below names each one by hand), a third coordinate system, a second boss on a map, or a boss that rises somewhere its
// anchors don't say (arena/boss-engine.ts pickAnchor).
import {
  ARENA_MAPS, TILE_CHAR, TILE_COST, UNIT_STATS, axialToOffset, offsetToAxial, sameHex, scaledMonsterHp,
  type ArenaMapKey, type ArenaTile, type Hex, type MonsterKind, type PartySize,
} from "./arena.js";
import { monsterNames } from "./arena/turns.js";
import { bossOfMap } from "./arena/bosses/index.js";
import type { BossKind } from "./arena/boss.js";

/** One hex of a map's grid, labelled both ways. */
export interface ArenaGridHex {
  /** Column,row: the map's text rows (column from the left, row from the top; odd rows sit half a hex right). */
  col: number;
  row: number;
  /** Axial: q = col - floor(row / 2), r = row. */
  q: number;
  r: number;
  tile: ArenaTile;
  /** A wall or a pit: nothing can stand on it. */
  blocked: boolean;
  /** Open floor that no walk from a hero's spawn can get to (the Bellfounder's bell hangs over one). */
  unreachable?: true;
  /** "H1".."H5" (hero spawns, in seat order) or "M1".."M9" (monster spawns, in roster order), when one starts here. */
  spawn?: string;
}

/** A hex named both ways: column,row and axial q,r. */
export interface ArenaGridPlace { col: number; row: number; q: number; r: number }

/** One monster as a fight starts: the spawn it stands on, its kind, the name get_arena gives it, its HP for that party. */
export interface ArenaRosterMonster { spawn: string; kind: MonsterKind; name: string; hp: number }

/** Who stands where when a party of `heroes` starts (players and NPC teammates): the map's roster for that number. */
export interface ArenaRosterRow { heroes: PartySize; monsters: ArenaRosterMonster[] }

/** The map's boss (the registry's): it comes when the last monster falls, unless the arena was started without it. */
export interface ArenaGridBoss {
  kind: BossKind;
  name: string;
  /** Who designed it. */
  author: string;
  /** The hex it rises on (B in the picture). */
  arrives: ArenaGridPlace;
  /** Where it rises instead when that hex is taken, in order; past them, the nearest free dry floor to `arrives`. */
  fallbacks: ArenaGridPlace[];
}

export interface ArenaMapGrid {
  map: ArenaMapKey;
  name: string;
  author: string;
  columns: number;
  rows: number;
  /** Every hex, row by row, left to right. */
  hexes: ArenaGridHex[];
  /** Who stands at each monster spawn, for a party of 1 to 5. */
  roster: ArenaRosterRow[];
  boss: ArenaGridBoss;
  /** The grid as markdown, ready to paste into a doc. */
  text: string;
}

const TILE_WORDS: Readonly<Record<ArenaTile, string>> = Object.freeze({
  floor: "floor",
  door: "door (plays as floor, costs 1: you can stand on it; not an exit, and nothing comes in by it mid-fight)",
  water: "water (costs 2 to enter)",
  pit: "pit (BLOCKED: can't enter, sight passes)",
  wall: "wall (BLOCKED: can't enter, blocks sight)",
});

const label = (a: number, b: number) => `${a},${b}`;
const place = ([col, row]: readonly [number, number]): ArenaGridPlace => ({ col, row, ...offsetToAxial(col, row) });

/** The real grid of an arena map, from ARENA_MAPS: each hex labelled column,row and axial q,r, spawns and blocks marked. */
export function arenaMapGrid(key: ArenaMapKey): ArenaMapGrid {
  const map = ARENA_MAPS[key];
  const spawnAt = (h: Hex): string | undefined => {
    const marks = [
      ...map.heroSpawns.flatMap((s, i) => (sameHex(s, h) ? [`H${i + 1}`] : [])),
      ...map.monsterSpawns.flatMap((s, i) => (sameHex(s, h) ? [`M${i + 1}`] : [])),
    ];
    return marks.length ? marks.join("+") : undefined;
  };
  const hexes: ArenaGridHex[] = [];
  map.rows.forEach((line, row) => {
    for (let col = 0; col < line.length; col++) {
      const { q, r } = offsetToAxial(col, row);
      const tile = (Object.keys(TILE_CHAR) as ArenaTile[]).find((t) => TILE_CHAR[t] === line[col])!;
      const spawn = spawnAt({ q, r });
      hexes.push({ col, row, q, r, tile, blocked: TILE_COST[tile] === null, ...(spawn ? { spawn } : {}) });
    }
  });
  const columns = map.rows[0].length;

  // Floor nobody can walk to: not blocked, but every way in is. Walked from the hero spawns over open tiles.
  const open = new Map(hexes.filter((h) => !h.blocked).map((h) => [label(h.q, h.r), h]));
  const reached = new Set(map.heroSpawns.map((s) => label(s.q, s.r)));
  for (const at of reached) { // a Set read while it grows: each new hex is visited once
    const { q, r } = open.get(at)!;
    for (const [dq, dr] of [[1, 0], [-1, 0], [0, -1], [1, -1], [-1, 1], [0, 1]]) {
      if (open.has(label(q + dq, r + dr))) reached.add(label(q + dq, r + dr));
    }
  }
  const cutOff = [...open.values()].filter((h) => !reached.has(label(h.q, h.r)));
  for (const h of cutOff) h.unreachable = true;

  // Who stands where: the map's roster for each party size, named and scaled as startArena (arena/turns.ts) does it.
  const roster: ArenaRosterRow[] = (Object.keys(map.roster).map(Number) as PartySize[]).sort((a, b) => a - b).map((heroes) => {
    const kinds = map.roster[heroes];
    const names = monsterNames(kinds);
    return {
      heroes,
      monsters: kinds.map((kind, i) => ({ spawn: `M${i + 1}`, kind, name: names[i], hp: scaledMonsterHp(UNIT_STATS[kind].hp, heroes) })),
    };
  });

  // The boss: the registry's rule for this map; it rises on its first anchor, else the next free one (pickAnchor).
  const rule = bossOfMap(key);
  const [arrives, ...fallbacks] = rule.anchors.map(place);
  const boss: ArenaGridBoss = { kind: rule.kind, name: UNIT_STATS[rule.kind].name, author: rule.author, arrives, fallbacks };
  const isB = (h: ArenaGridHex) => h.col === arrives.col && h.row === arrives.row;

  // Each cell is [col,row q,r tile spawn], one width, so odd rows can sit half a cell right as they do on the board.
  const cell = (h: ArenaGridHex) =>
    `[${label(h.col, h.row).padEnd(5)} ${label(h.q, h.r).padEnd(5)} ${TILE_CHAR[h.tile]} ${(h.spawn ?? "").padEnd(2)}]`;
  const width = cell(hexes[0]).length + 1;
  const half = " ".repeat(Math.floor(width / 2));
  const gridLines = map.rows.map((_, row) => {
    const cells = hexes.filter((h) => h.row === row).map(cell).join(" ");
    return `row ${String(row).padEnd(2)} ${row % 2 === 1 ? half : ""}${cells}`;
  });

  // The picture: a spawn's mark (H1, M2) and B where the boss rises (after a spawn's on the same hex: M2B), else the
  // tile. Every hex gets one column, as wide as the longest mark plus a space and even, so an odd row sits exactly half
  // a hex right in any fixed-width font.
  const mark = (h: ArenaGridHex) => [...(h.spawn ? h.spawn.split("+") : []), ...(isB(h) ? ["B"] : [])].join("") || TILE_CHAR[h.tile];
  const longest = Math.max(...hexes.map((h) => mark(h).length));
  const stride = longest + 1 + ((longest + 1) % 2);
  const pictureLines = map.rows.map((_, row) =>
    `${row % 2 === 1 ? " ".repeat(stride / 2) : ""}${hexes.filter((h) => h.row === row).map((h) => mark(h).padEnd(stride)).join("")}`.trimEnd());

  const spawnCols = map.monsterSpawns.map((_, i) => `M${i + 1}`);
  const rosterLines = [
    `| Heroes | ${spawnCols.join(" | ")} |`,
    `|${"---|".repeat(spawnCols.length + 1)}`,
    ...roster.map(({ heroes, monsters }) =>
      `| ${heroes} | ${spawnCols.map((_, i) => (monsters[i] ? `${monsters[i].name} (${monsters[i].hp} HP)` : "")).join(" | ")} |`),
  ];

  const lastRow = map.rows.length - 1;
  const inner = hexes.filter((h) => h.blocked && h.row > 0 && h.row < lastRow && h.col > 0 && h.col < columns - 1);
  const spawnLine = (s: Hex, m: string) => {
    const { col, row } = axialToOffset(s);
    return `- ${m}: col,row ${label(col, row)} = axial q,r ${label(s.q, s.r)}`;
  };
  const onB = hexes.find(isB)!;

  const text = [
    `## ${map.name} (map \`${map.key}\`, by ${map.author})`,
    "",
    `${columns} columns by ${map.rows.length} rows, ${hexes.length} hexes. Generated from the game's own map (packages/shared arena/maps.ts), so it matches what the server plays.`,
    "",
    "**Coordinates.** Every hex carries two labels. `col,row` is the map's text: column from the left, row from the top, both from 0; odd rows sit half a hex to the right. `q,r` is axial, what `get_arena`, `arena_move` and the engine use. Convert: q = col - floor(row / 2), r = row; back: col = q + floor(r / 2), row = r.",
    "",
    `**Tiles.** ${(Object.keys(TILE_WORDS) as ArenaTile[]).map((t) => `\`${TILE_CHAR[t]}\` ${TILE_WORDS[t]}`).join(" · ")}`,
    "",
    "**Spawns.** H1-H5 heroes (seat order), M1-M9 monsters (roster order; a smaller party fills the first ones: who stands where is the table below). B is where the boss rises.",
    "",
    "### The map at a glance",
    "",
    `Each hex is a column ${stride} characters wide; odd rows sit half a hex right. A spawn, or B, stands in place of its tile.`,
    "",
    "```text",
    ...pictureLines,
    "```",
    "",
    "### Who stands at each monster spawn",
    "",
    "By the number of heroes at the start (NPC teammates count): each monster named as `get_arena` names it, with its HP for that party.",
    "",
    ...rosterLines,
    "",
    "### The boss",
    "",
    `**${boss.name}** (\`${boss.kind}\`, by ${boss.author}) comes when the last monster falls, unless the arena was started without it.`,
    "",
    `- B: col,row ${label(arrives.col, arrives.row)} = axial q,r ${label(arrives.q, arrives.r)}, where it rises${onB.spawn ? ` (${onB.spawn}'s spawn too: the picture writes ${mark(onB)})` : ""}.`,
    `- If B is taken, it rises on ${[...fallbacks.map((f) => `col,row ${label(f.col, f.row)} = q,r ${label(f.q, f.r)}`), "the nearest free dry floor to B"].join(", else ")}.`,
    "",
    "### Every hex: [col,row q,r tile spawn]",
    "",
    "```text",
    ...gridLines,
    "```",
    "",
    "### Spawns",
    "",
    ...map.heroSpawns.map((s, i) => spawnLine(s, `H${i + 1}`)),
    ...map.monsterSpawns.map((s, i) => spawnLine(s, `M${i + 1}`)),
    "",
    "### Blocked hexes inside the outer wall",
    "",
    ...inner.map((h) => `- ${h.tile}: col,row ${label(h.col, h.row)} = axial q,r ${label(h.q, h.r)}`),
    ...(cutOff.length ? [
      "", "### Floor nobody can walk to", "", "On purpose: open floor with no way in.", "",
      ...cutOff.map((h) => `- ${h.tile}: col,row ${label(h.col, h.row)} = axial q,r ${label(h.q, h.r)}`),
    ] : []),
    "",
  ].join("\n");

  return { map: map.key, name: map.name, author: map.author, columns, rows: map.rows.length, hexes, roster, boss, text };
}
