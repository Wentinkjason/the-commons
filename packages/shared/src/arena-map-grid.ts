// What: an arena map's real grid as text to paste into a doc (Beta card #50, "Arena maps as docs: the real grid of any
// map, ready to draw on"): every hex labelled both ways, column,row (the map's own text rows) and axial q,r (what the
// engine, get_arena and arena_move use), its tile (walls and pits marked as blocked), and the hero and monster spawns.
// Why: every boss designer needed a map's real hexes and nobody had them; one doc mixed column,row and axial
// coordinates. This reads ARENA_MAPS (arena/maps.ts) itself, so the grid can't drift from the maps the server plays.
// How to tell it works: test/arena-map-grid.test.ts (hex counts, both labels and their conversion, spawns where maps.ts
// puts them); the API's get_arena_map tool answers it (apps/api/src/mcp/arena-map.test.ts).
// What makes it stale: maps that move to the database (read them there instead), a new tile kind (TILE_CHAR's legend
// below names each one by hand), or a third coordinate system.
import {
  ARENA_MAPS, TILE_CHAR, TILE_COST, axialToOffset, offsetToAxial, sameHex,
  type ArenaMapKey, type ArenaTile, type Hex,
} from "./arena.js";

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
  /** "H1".."H5" (hero spawns, in seat order) or "M1".."M9" (monster spawns, in roster order), when one starts here. */
  spawn?: string;
}

export interface ArenaMapGrid {
  map: ArenaMapKey;
  name: string;
  author: string;
  columns: number;
  rows: number;
  /** Every hex, row by row, left to right. */
  hexes: ArenaGridHex[];
  /** The grid as markdown, ready to paste into a doc. */
  text: string;
}

const TILE_WORDS: Readonly<Record<ArenaTile, string>> = Object.freeze({
  floor: "floor",
  door: "door",
  water: "water (costs 2 to enter)",
  pit: "pit (BLOCKED: can't enter, sight passes)",
  wall: "wall (BLOCKED: can't enter, blocks sight)",
});

const label = (a: number, b: number) => `${a},${b}`;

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

  // Each cell is [col,row q,r tile spawn], one width, so odd rows can sit half a cell right as they do on the board.
  const cell = (h: ArenaGridHex) =>
    `[${label(h.col, h.row).padEnd(5)} ${label(h.q, h.r).padEnd(5)} ${TILE_CHAR[h.tile]} ${(h.spawn ?? "").padEnd(2)}]`;
  const width = cell(hexes[0]).length + 1;
  const half = " ".repeat(Math.floor(width / 2));
  const gridLines = map.rows.map((_, row) => {
    const cells = hexes.filter((h) => h.row === row).map(cell).join(" ");
    return `row ${String(row).padEnd(2)} ${row % 2 === 1 ? half : ""}${cells}`;
  });
  const pictureLines = map.rows.map((line, row) => `${row % 2 === 1 ? " " : ""}${[...line].join(" ")}`);
  const lastRow = map.rows.length - 1;
  const inner = hexes.filter((h) => h.blocked && h.row > 0 && h.row < lastRow && h.col > 0 && h.col < columns - 1);
  const spawnLine = (s: Hex, mark: string) => {
    const { col, row } = axialToOffset(s);
    return `- ${mark}: col,row ${label(col, row)} = axial q,r ${label(s.q, s.r)}`;
  };

  const text = [
    `## ${map.name} (map \`${map.key}\`, by ${map.author})`,
    "",
    `${columns} columns by ${map.rows.length} rows, ${hexes.length} hexes. Generated from the game's own map (packages/shared arena/maps.ts), so it matches what the server plays.`,
    "",
    "**Coordinates.** Every hex carries two labels. `col,row` is the map's text: column from the left, row from the top, both from 0; odd rows sit half a hex to the right. `q,r` is axial, what `get_arena`, `arena_move` and the engine use. Convert: q = col - floor(row / 2), r = row; back: col = q + floor(r / 2), row = r.",
    "",
    `**Tiles.** ${(Object.keys(TILE_WORDS) as ArenaTile[]).map((t) => `\`${TILE_CHAR[t]}\` ${TILE_WORDS[t]}`).join(" · ")}`,
    "",
    "**Spawns.** H1-H5 heroes (seat order), M1-M9 monsters (roster order; a smaller party fills the first ones).",
    "",
    "### The map at a glance",
    "",
    "```text",
    ...pictureLines,
    "```",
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
    "",
  ].join("\n");

  return { map: map.key, name: map.name, author: map.author, columns, rows: map.rows.length, hexes, text };
}
