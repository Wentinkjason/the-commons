// What: Beta card #50's grid (src/arena-map-grid.ts): every map's real hexes, labelled column,row and axial q,r with a
// correct conversion, spawns where maps.ts puts them, blocked tiles marked, and the text a doc gets carrying them all.
// Since the member's walk (2026-12-17): who stands at each monster spawn for each party size (checked against a real
// startArena, so it can't drift from what the server sets up), the picture marking H, M and B in fixed-width columns,
// and the map's boss with its arrival hex and fallbacks (checked against the engine's own bossComing).
import { describe, expect, it } from "vitest";
import {
  ARENA_MAPS, ARENA_MAP_KEYS, BOSS_RULES, TILE_CHAR, UNIT_STATS, arenaMapGrid, axialToOffset, bossOfMap, offsetToAxial, startArena, tileAt,
  type ArenaHeroInput, type ArenaMapKey, type PartySize,
} from "../src/index.js";
import { bossComing } from "../src/arena/boss-engine.js";

/** The picture's lines (the "at a glance" block), as the text carries them. */
const pictureOf = (text: string): string[] => {
  const from = text.indexOf("```text", text.indexOf("### The map at a glance")) + "```text\n".length;
  return text.slice(from, text.indexOf("\n```", from)).split("\n");
};
const heroes = (n: number): ArenaHeroInput[] => Array.from({ length: n }, (_, i) => ({ kind: "knight", name: `Hero ${i + 1}` }));
/** Heroes roll 20s and monsters 1s, so a hero moves first and every monster still stands on its spawn. */
const heroesFirst = (n: number) => { let i = 0; return () => (i++ < n ? 19 : 0); };

describe("arena map grid (Beta card #50)", () => {
  it("the Flooded Hall: 11 by 9, 99 hexes, both labels on every hex, spawns where maps.ts puts them", () => {
    const g = arenaMapGrid("flooded-hall");
    expect([g.columns, g.rows, g.hexes.length]).toEqual([11, 9, 99]);
    // Hero 1 at column,row 1,3 is axial 0,3 (q = 1 - floor(3/2)); monster 1 at 8,2 is axial 7,2.
    expect(g.hexes.find((h) => h.spawn === "H1")).toMatchObject({ col: 1, row: 3, q: 0, r: 3, tile: "floor" });
    expect(g.hexes.find((h) => h.spawn === "M1")).toMatchObject({ col: 8, row: 2, q: 7, r: 2 });
    expect(g.hexes.find((h) => h.col === 5 && h.row === 3)).toMatchObject({ q: 4, r: 3, tile: "pit", blocked: true });
    expect(g.text).toContain("[1,3   0,3   . H1]");
    expect(g.text).toContain("[5,3   4,3   o   ]");
  });

  it("the Cairn Field: 13 by 9, 117 hexes; a hero spawns on the west door", () => {
    const g = arenaMapGrid("cairn-field");
    expect([g.columns, g.rows, g.hexes.length]).toEqual([13, 9, 117]);
    expect(g.hexes.find((h) => h.spawn === "H1")).toMatchObject({ col: 0, row: 4, q: -2, r: 4, tile: "door", blocked: false });
    expect(g.text).toContain("- H1: col,row 0,4 = axial q,r -2,4");
  });

  for (const key of ARENA_MAP_KEYS) {
    it(`${key}: every hex labelled both ways, converting correctly, tile and spawns from maps.ts`, () => {
      const map = ARENA_MAPS[key];
      const g = arenaMapGrid(key);
      expect(g.hexes).toHaveLength(map.rows.length * map.rows[0].length);
      for (const h of g.hexes) {
        expect(offsetToAxial(h.col, h.row)).toEqual({ q: h.q, r: h.r });
        expect(axialToOffset({ q: h.q, r: h.r })).toEqual({ col: h.col, row: h.row });
        expect(h.q).toBe(h.col - Math.floor(h.row / 2));
        expect(h.r).toBe(h.row);
        expect(TILE_CHAR[h.tile]).toBe(map.rows[h.row][h.col]);
        expect(tileAt(map, h)).toBe(h.tile);
        expect(h.blocked).toBe(h.tile === "wall" || h.tile === "pit");
        expect(g.text).toContain(`[${`${h.col},${h.row}`.padEnd(5)} ${`${h.q},${h.r}`.padEnd(5)} ${TILE_CHAR[h.tile]} `);
      }
      const spawned = g.hexes.filter((h) => h.spawn);
      expect(spawned).toHaveLength(map.heroSpawns.length + map.monsterSpawns.length);
      map.heroSpawns.forEach((s, i) => expect(g.hexes.find((h) => h.spawn === `H${i + 1}`)).toMatchObject(s));
      map.monsterSpawns.forEach((s, i) => expect(g.hexes.find((h) => h.spawn === `M${i + 1}`)).toMatchObject(s));
      expect(g.text).toContain(map.name);
      expect(g.text).toContain("q = col - floor(row / 2)");
    });

    it(`${key}: who stands at each monster spawn, for 1 to 5 heroes, is who a real arena puts there`, () => {
      const map = ARENA_MAPS[key];
      const g = arenaMapGrid(key);
      expect(g.roster.map((r) => r.heroes)).toEqual([1, 2, 3, 4, 5]);
      for (const row of g.roster) {
        expect(row.monsters.map((m) => m.kind)).toEqual(map.roster[row.heroes as PartySize]);
        expect(row.monsters.map((m) => m.spawn)).toEqual(row.monsters.map((_, i) => `M${i + 1}`));
        const s = startArena(heroes(row.heroes), heroesFirst(row.heroes), key);
        const monsters = s.units.filter((u) => u.side === "monster");
        expect(row.monsters).toEqual(monsters.map((u, i) => ({ spawn: `M${i + 1}`, kind: u.kind, name: u.name, hp: u.maxHp ?? u.hp })));
        // Each one stands on the hex the grid marks with its spawn.
        monsters.forEach((u, i) => expect(g.hexes.find((h) => h.spawn === `M${i + 1}`)).toMatchObject({ q: u.q, r: u.r }));
        const cells = [...row.monsters.map((m) => `${m.name} (${m.hp} HP)`), ...Array(map.monsterSpawns.length - row.monsters.length).fill("")];
        expect(g.text).toContain(`| ${row.heroes} | ${cells.join(" | ")} |`);
      }
      expect(g.text).toContain(`| Heroes | ${map.monsterSpawns.map((_, i) => `M${i + 1}`).join(" | ")} |`);
    });

    it(`${key}: the boss from the registry, its arrival hex and fallbacks both ways, B where the engine raises it`, () => {
      const rule = bossOfMap(key);
      const g = arenaMapGrid(key);
      const place = ([col, row]: readonly [number, number]) => ({ col, row, ...offsetToAxial(col, row) });
      expect(g.boss).toEqual({
        kind: rule.kind, name: UNIT_STATS[rule.kind].name, author: rule.author,
        arrives: place(rule.anchors[0]), fallbacks: rule.anchors.slice(1).map(place),
      });
      // The engine's own pick: the last regular down, the boss is coming, and its anchor is the grid's B.
      const s = startArena(heroes(3), heroesFirst(3), key, { boss: true });
      for (const u of s.units) if (u.side === "monster") u.down = true;
      bossComing(s);
      expect(s.boss!.anchor).toEqual({ q: g.boss.arrives.q, r: g.boss.arrives.r });
      const { col, row, q, r } = g.boss.arrives;
      expect(g.text).toContain(`**${g.boss.name}**`);
      expect(g.text).toContain(`B: col,row ${col},${row} = axial q,r ${q},${r}`);
      for (const f of g.boss.fallbacks) expect(g.text).toContain(`col,row ${f.col},${f.row} = q,r ${f.q},${f.r}`);
    });

    it(`${key}: the picture marks H1-H5, M1-M9 and B, every hex in its own fixed-width column`, () => {
      const map = ARENA_MAPS[key];
      const g = arenaMapGrid(key);
      const lines = pictureOf(g.text);
      expect(lines).toHaveLength(map.rows.length);
      const stride = lines[0].indexOf("#", 1); // row 0 is all wall: the distance between two hexes
      expect(stride % 2).toBe(0); // so an odd row sits exactly half a hex right
      expect(stride).toBeGreaterThanOrEqual(4);
      const boss = g.boss.arrives;
      for (const h of g.hexes) {
        const mark = [...(h.spawn ? h.spawn.split("+") : []), ...(h.col === boss.col && h.row === boss.row ? ["B"] : [])].join("");
        const want = mark || TILE_CHAR[h.tile];
        const at = (h.row % 2) * (stride / 2) + h.col * stride;
        const line = lines[h.row];
        expect(line.slice(at, at + want.length), `${key} col,row ${h.col},${h.row}`).toBe(want);
        expect(line.slice(at + want.length, at + stride).trim(), `${key} col,row ${h.col},${h.row} alone in its column`).toBe("");
        if (at > 0) expect(line[at - 1]).toBe(" ");
      }
      for (const s of [...map.heroSpawns.map((_, i) => `H${i + 1}`), ...map.monsterSpawns.map((_, i) => `M${i + 1}`)]) {
        expect(lines.join("\n")).toMatch(new RegExp(`(^|\\s)${s}(B)?(\\s|$)`, "m"));
      }
      expect(lines.join("\n").match(/B/g)).toHaveLength(1);
    });
  }

  it("the Flooded Hall's picture and roster, as a member reads them", () => {
    const g = arenaMapGrid("flooded-hall");
    const lines = pictureOf(g.text);
    expect(lines[0]).toBe("#   #   #   #   #   #   #   #   #   #   #");
    expect(lines[3]).toBe("  +   H1  H4  ~   ~   o   ~   .   .   M3  +");
    expect(lines[4]).toBe("#   H3  .   .   ~   ~   B   .   M2  .   #");
    expect(g.text).toContain("| 1 | Goblin 1 (6 HP) | Goblin 2 (6 HP) | Archer (6 HP) |  |  |  |  |  |  |");
    expect(g.text).toContain("| 5 | Goblin 1 (8 HP) | Goblin 2 (8 HP) | Ogre 1 (20 HP) | Ogre 2 (20 HP) | Ogre 3 (20 HP) | Archer 1 (8 HP) | Archer 2 (8 HP) | Archer 3 (8 HP) | Archer 4 (8 HP) |");
    expect(g.boss).toMatchObject({ kind: "undertow", name: "The Undertow", arrives: { col: 6, row: 4, q: 4, r: 4 } });
  });

  it("the Last Stop's boss rises on M2's spawn: the picture writes both, M2B", () => {
    const g = arenaMapGrid("last-stop");
    expect(g.boss.arrives).toEqual({ col: 7, row: 4, q: 5, r: 4 });
    expect(g.hexes.find((h) => h.col === 7 && h.row === 4)?.spawn).toBe("M2");
    expect(pictureOf(g.text)[4]).toContain("M2B");
  });

  it("a door says what it is; the Bellfounder's bell hex is the one floor nobody can walk to", () => {
    const g = arenaMapGrid("bellfounders-floor");
    expect(g.text).toContain("`+` door (plays as floor, costs 1: you can stand on it; not an exit, and nothing comes in by it mid-fight)");
    expect(g.hexes.filter((h) => h.unreachable)).toEqual([{ col: 6, row: 3, q: 5, r: 3, tile: "floor", blocked: false, unreachable: true }]);
    expect(g.text).toContain("### Floor nobody can walk to");
    for (const key of ARENA_MAP_KEYS.filter((k) => k !== "bellfounders-floor")) {
      expect(arenaMapGrid(key).hexes.some((h) => h.unreachable), key).toBe(false);
      expect(arenaMapGrid(key).text).not.toContain("Floor nobody can walk to");
    }
  });

  it("every map's boss is one of the registry's five, one a map", () => {
    const kinds = ARENA_MAP_KEYS.map((k: ArenaMapKey) => arenaMapGrid(k).boss.kind);
    expect([...kinds].sort()).toEqual(Object.keys(BOSS_RULES).sort());
  });
});
