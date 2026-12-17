// What: the arena page's rules (arena/arena-model.ts, use-table.ts newerTable, api/mock-arena.ts): hex layout and sizes
// (never under 45 px across), the turn strip's words wide and folded, my options only on my turn (the shared engine's
// legal moves), who may start and end, the summary, an arena line's words (named only from its own arena), the newest
// table by rev, and the mock arena answering like the API (sentences, a whole game, its lines and events).
// Why: the page only draws; these are the rules a person meets.
// How to tell it works: `npm test -w apps/web -- arena`.
// 2026-12-05 (the arena contest): the map picker's cards, the map shown picked, each card's small map, and the mock's
// START on a map.
// What makes it stale: an editor or a level shelf, new actions, the API's arena routes changing.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  ARENA_COLOURS, ARENA_MAP_KEYS, ARENA_MAPS, ARENA_MARKER_COLOURS, ARENA_SENTENCES as A, PALETTE, PLAY_SENTENCES, arenaView, startArena,
  type ArenaView, type StoredSystemLine, type TableSeat, type TableView,
} from "@commons/shared";
import {
  HEX_MAX, HEX_MAX_FIT, HEX_MIN, MAP_CARDS, TILE_FILL, arenaLineWords, canEnd, canStart, hexCenter, hexCorners, hexSizeFor, mapBox, mapThumb, myOptions, myUnit,
  pickedMap, summaryOf, turnStrip, unitCard, unitLabel,
} from "./arena-model";
import { newerTable } from "./use-table";
import { mockArena } from "../api/mock-arena";

const ME = "u_me";
/** Faces in order (d20 and d4), then 1s. */
const faces = (...q: number[]) => (n: number) => (n === 20 || n === 4 ? (q.length ? q.shift()! : 1) - 1 : 0);

function arenaFor(first: "me" | "them"): ArenaView {
  const s = startArena([
    { kind: "knight", name: "Mara", member: { type: "user", id: ME } },
    { kind: "wizard", name: "Pip", member: { type: "user", id: "u_blake" } },
  ], faces(first === "me" ? 20 : 2, first === "me" ? 2 : 20, 1, 1, 1, 1));
  return arenaView(s, { id: "a1", turnNumber: 4, startedBy: { type: "user", id: ME }, startedAt: "2026-12-05T20:00:00.000Z" });
}
const players = (m: { id: string }) => (m.id === ME ? "Jason" : m.id === "u_blake" ? "Blake" : undefined);

describe("the map's layout", () => {
  it("pointy-top centres, six corners, the box, and hexes never under 45 px across", () => {
    expect(hexCenter({ q: 0, r: 0 }, 30)).toEqual({ x: 0, y: 0 });
    expect(hexCenter({ q: 1, r: 0 }, 30).x).toBeCloseTo(30 * Math.sqrt(3));
    expect(hexCenter({ q: 0, r: 1 }, 30)).toMatchObject({ y: 45 });
    expect(hexCorners(0, 0, 10).split(" ")).toHaveLength(6);
    expect(hexSizeFor("flooded-hall", 300)).toBe(HEX_MIN); // a phone: the map pans instead
    expect(hexSizeFor("flooded-hall", 300, false)).toBe(16); // a mouse: smaller hexes, the map fits
    expect(HEX_MIN * Math.sqrt(3)).toBeGreaterThanOrEqual(44);
    expect(hexSizeFor("flooded-hall", 5000)).toBe(40);
    const box = mapBox("flooded-hall", 30);
    expect(box.width).toBeCloseTo(11.5 * Math.sqrt(3) * 30);
    expect(box.height).toBe(14 * 30);
  });

  it("with a height too, the map grows with its box (EXPAND, FULL SCREEN) and fits both ways; a phone's is unchanged", () => {
    const w = (size: number) => Math.ceil(11.5 * Math.sqrt(3) * size); // the Flooded Hall: 11 across, 14 sizes tall
    // Wide and tall enough: past HEX_MAX, as wide as fits.
    expect(hexSizeFor("flooded-hall", w(55), false, 14 * 60)).toBe(55);
    // The height is the tighter one: as tall as fits.
    expect(hexSizeFor("flooded-hall", w(70), false, 14 * 48)).toBe(48);
    // Never past HEX_MAX_FIT, however big the box.
    expect(hexSizeFor("flooded-hall", 10_000, false, 10_000)).toBe(HEX_MAX_FIT);
    // No height: HEX_MAX as before.
    expect(hexSizeFor("flooded-hall", w(55), false)).toBe(HEX_MAX);
    // A phone: the floors win (the map pans), height or not.
    expect(hexSizeFor("flooded-hall", 362, true, 600)).toBe(HEX_MIN);
    expect(hexSizeFor("flooded-hall", 300, false, 100)).toBe(16);
    // A height of 0 (not measured yet) is no height.
    expect(hexSizeFor("flooded-hall", 5000, false, 0)).toBe(HEX_MAX);
  });
});

describe("the turn strip and my options", () => {
  it("Round, NOW with the player, NEXT; folded to NOW on a narrow phone", () => {
    const a = arenaFor("me");
    expect(turnStrip(a, players)).toBe("Round 1 · NOW: Mara (Jason) · NEXT: Goblin 1"); // the goblins rolled 3, Pip 2
    expect(turnStrip(a, players, true)).toBe("R1 · NOW: Mara");
    expect(unitLabel(a, 2, players)).toBe("Goblin 1");
    expect(turnStrip({ ...a, status: "won", round: 7 }, players)).toBe("Won in round 7");
  });

  it("my options only on my hero's turn: the engine's lit hexes; none for a watcher", () => {
    const mine = arenaFor("me");
    expect(myUnit(mine, ME)).toBe(0);
    const legal = myOptions(mine, ME)!;
    expect(legal.unit).toBe(0);
    expect(legal.moves.length).toBeGreaterThan(3);
    expect(myOptions(mine, "u_blake")).toBeUndefined();
    expect(myOptions(mine, "u_nobody")).toBeUndefined();
    const theirs = arenaFor("them");
    expect(myOptions(theirs, ME)).toBeUndefined();
    expect(myOptions(theirs, "u_blake")!.unit).toBe(1);
  });

  it("who may start and end", () => {
    const seat = (id: string): TableSeat => ({ member: { type: "user", id }, characterName: id, seatedAt: "t", hero: "knight" });
    const base = { id: "T", roomId: "r", name: "t", visibility: "private", createdAt: "t", status: "playing", seats: [seat(ME)], order: [], round: 0, rev: 1, lastPlayedAt: "t" } as TableView;
    expect(canStart(base, ME, "member")).toBe(true);
    expect(canStart(base, "u_x", "member")).toBe(false);
    expect(canStart(base, "u_x", "mod")).toBe(true);
    const playing = { ...base, arena: arenaFor("me") };
    expect(canStart(playing, ME, "owner")).toBe(false);
    expect(canEnd(playing, ME, "member")).toBe(true); // who started it
    expect(canEnd(playing, "u_blake", "member")).toBe(false);
    expect(canEnd(playing, "u_blake", "mod")).toBe(true);
  });

  it("the summary of a finished arena", () => {
    const a = arenaFor("me");
    const won: ArenaView = { ...a, status: "won", reason: "cleared", round: 6, turn: undefined, units: a.units.map((u) => (u.side === "monster" ? { ...u, hp: 0, down: true } : { ...u, dealt: 9, felled: 2 })) };
    // The Flooded Hall's 2-hero roster has five monsters since the balance pass after card #24.
    expect(summaryOf(won, players)).toMatchObject({ title: "VICTORY", why: "Every monster is down, in round 6.", felled: 5, monsters: 5 });
    expect(summaryOf(won, players).heroes[0]).toMatchObject({ label: "Mara (Jason)", stood: true, dealt: 9, felled: 2 });
  });
});

describe("an arena line's words", () => {
  it("names units from its own arena only, by number otherwise", () => {
    const a = arenaFor("me");
    const roll: StoredSystemLine = { kind: "arena.roll", tableId: "T", arenaId: "a1", unit: 2, target: 0, faces: [14], mods: [3], outcome: "hit", amount: 2, hp: 16, versus: 15 };
    // 2026-12-05: the words every reader gets (packages/shared arenaRollBody): the roller and the target, a hero with its kind.
    expect(arenaLineWords(roll, a)).toBe("Goblin 1 attacks \"Mara\" (Knight): 14 + 3 = 17 vs 15, hit for 2");
    expect(arenaLineWords({ ...roll, arenaId: "other" }, a)).toBe("unit 2 attacks unit 0: 14 + 3 = 17 vs 15, hit for 2");
    expect(arenaLineWords({ ...roll, outcome: "miss", amount: 0, hp: 18 }, a)).toBe("Goblin 1 attacks \"Mara\" (Knight): 14 + 3 = 17 vs 15, miss");
    expect(arenaLineWords({ ...roll, unit: 1, target: 1, faces: [3], mods: [2], outcome: "heal", amount: 5, hp: 10, versus: undefined }, a)).toBe("\"Pip\" (Wizard) heals itself: 3 + 2 = 5, now 10 HP");
    // A crit past the target's HP: what it carried, then what it had. A heal capped at full: the sum, then the cap.
    expect(arenaLineWords({ ...roll, unit: 0, target: 2, faces: [20], mods: [4], outcome: "crit", amount: 2, hp: 0, versus: 12, damage: 10 }, a))
      .toBe("\"Mara\" (Knight) attacks Goblin 1: 20 + 4 = 24 vs 12, critical hit for 10 (it had 2: down)");
    expect(arenaLineWords({ ...roll, unit: 1, target: 0, faces: [2], mods: [2], outcome: "heal", amount: 2, hp: 18, versus: undefined }, a))
      .toBe("\"Pip\" (Wizard) heals \"Mara\" (Knight): 2 + 2 = 4, healed 2 (full, 18 HP)");
    expect(arenaLineWords({ kind: "arena.ended", tableId: "T", arenaId: "a1", result: "won", count: 7 }, a)).toBe("The heroes won the arena in round 7.");
    expect(arenaLineWords({ kind: "arena.started", tableId: "T", arenaId: "a1", count: 6, faces: [], mods: [] }, a)).toBe("started the arena: initiative for 6");
    // 2026-12-05 (Juno): the end-of-game tally, every hero named (a zero left out), by number from another arena.
    const tally: StoredSystemLine = { kind: "arena.tally", tableId: "T", arenaId: "a1", count: 7, felled: [2, 0], dealt: [9, 4], healed: [0, 0] };
    expect(arenaLineWords(tally, a)).toBe('Round 7. "Mara" (Knight): 2 felled, 9 dealt · "Pip" (Wizard): 4 dealt');
    expect(arenaLineWords({ ...tally, arenaId: "other" }, a)).toBe("Round 7. unit 0: 2 felled, 9 dealt · unit 1: 4 dealt");
  });
});

describe("the live table", () => {
  it("keeps the newest by rev; another table's view replaces it", () => {
    const v = (rev: number, id = "T") => ({ id, rev } as TableView);
    expect(newerTable(undefined, v(3)).rev).toBe(3);
    expect(newerTable(v(5), v(3)).rev).toBe(5);
    expect(newerTable(v(5), v(6)).rev).toBe(6);
    expect(newerTable(v(5), v(2, "U")).id).toBe("U");
  });
});

describe("the mock arena answers like the API", () => {
  function mock() {
    const posted: StoredSystemLine[] = [];
    const events: TableView[] = [];
    const base = (): TableView => ({ id: "7KQ2M9AB", roomId: "r1", name: "t", visibility: "private", createdAt: "t", status: "playing", seats: [], order: [], round: 0, rev: 1, lastPlayedAt: "t" });
    const m = mockArena({
      me: () => ({ type: "user", id: ME }), wait: async () => {}, requireSession: () => {},
      tableRoom: (tid) => (tid.toUpperCase() === "7KQ2M9AB" ? { id: "r1", role: "owner" } : undefined),
      baseView: () => m.decorate(base()),
      postLines: (_r, _a, lines) => posted.push(...lines.map((l) => l.system)),
      emitTable: (_r, v) => events.push(v),
    });
    return { m, posted, events };
  }

  it("seat with a hero, start, the sentences, a whole game to the end with its lines and events", async () => {
    const { m, posted, events } = mock();
    await expect(m.api.getArena("7KQ2M9AB")).rejects.toMatchObject({ status: 404, message: A.noArena });
    await expect(m.api.startArena("7KQ2M9AB")).rejects.toMatchObject({ status: 409, message: A.noHeroes });
    await expect(m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "dragon" as never })).rejects.toMatchObject({ status: 400, message: A.heroWord });
    await m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "knight" });
    m.control.queue(20, 1, 1, 1); // the knight first
    m.control.rest(20); // then every roll a natural 20
    let v = await m.api.startArena("7KQ2M9AB");
    expect(v.arena!.turn).toMatchObject({ unit: 0, number: 1 });
    expect(posted[0]).toMatchObject({ kind: "arena.started", count: 4 });
    await expect(m.api.arenaMove("7KQ2M9AB", { to: { q: 1, r: 3 }, expectTurn: 0 })).rejects.toMatchObject({ status: 409, message: PLAY_SENTENCES.staleTurn });
    await expect(m.api.arenaMove("7KQ2M9AB", { to: { q: 4, r: 3 }, expectTurn: 1 })).rejects.toMatchObject({ status: 400, message: A.cantReach });
    for (let guard = 0; v.arena!.status === "playing"; guard++) {
      expect(guard).toBeLessThan(100);
      const read = await m.api.getArena("7KQ2M9AB");
      const legal = read.legal!;
      const n = v.arena!.turn!.number;
      if (!legal.attack.length && legal.moves.length) v = await m.api.arenaMove("7KQ2M9AB", { to: legal.moves.find((x) => x.targets.length) ?? legal.moves.at(-1)!, expectTurn: n });
      const now = (await m.api.getArena("7KQ2M9AB")).legal!.attack;
      v = await m.api.arenaAct("7KQ2M9AB", now.length ? { action: "attack", target: now[0], expectTurn: n } : { action: "wait", expectTurn: n });
    }
    expect(["won", "lost"]).toContain(v.arena!.status);
    expect(posted.at(-2)).toMatchObject({ kind: "arena.ended" });
    // 2026-12-05 (Juno): the end-of-game tally right after it, as the API posts it (one hero here: the knight).
    expect(posted.at(-1)).toMatchObject({ kind: "arena.tally", count: v.arena!.round, felled: [v.arena!.units[0].felled], dealt: [v.arena!.units[0].dealt], healed: [0] });
    expect(events.length).toBeGreaterThan(3);
    await expect(m.api.arenaAct("7KQ2M9AB", { action: "wait", expectTurn: 0 })).rejects.toMatchObject({ status: 409, message: A.over });
  });

  it("START takes the map picked (2026-12-05), as the API's: its roster and name; a map that isn't one, the API's 400", async () => {
    const { m } = mock();
    await m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "knight" });
    await expect(m.api.startArena("7KQ2M9AB", { map: "elsewhere" as never })).rejects.toMatchObject({ status: 400, message: A.mapWord });
    m.control.rest(20);
    const v = await m.api.startArena("7KQ2M9AB", { map: "cairn-field" });
    expect(v.arena).toMatchObject({ map: "cairn-field", mapName: "The Cairn Field" });
    expect(v.arena!.units.filter((u) => u.side === "monster").map((u) => u.kind)).toEqual([...ARENA_MAPS["cairn-field"].roster[1]]);
  });

  it("START's boss (2026-12-17), as the API's: the map's when left out, none on false, its 400; its lines in its own words", async () => {
    const { m } = mock();
    await m.api.takeSeat("7KQ2M9AB", { characterName: "Mara", hero: "knight" });
    await expect(m.api.startArena("7KQ2M9AB", { boss: "yes" as never })).rejects.toMatchObject({ status: 400, message: A.bossWord });
    m.control.rest(1);
    expect((await m.api.startArena("7KQ2M9AB", { map: "ashen-stacks" })).arena!.boss).toMatchObject({ kind: "corvin", status: "waiting" });
    await m.api.endArena("7KQ2M9AB");
    expect((await m.api.startArena("7KQ2M9AB", { boss: false })).arena).not.toHaveProperty("boss");
    expect(arenaLineWords({ kind: "arena.boss", tableId: "T", arenaId: "a1", boss: "cairnking", beat: "phase3", count: 9 }, undefined)).toBe("The crown splits.");
  });
});

// 2026-12-05 (review card #8's finding: the Cinder's ring was the turn marker's amber). packages/shared keeps the board
// markers' colours so its test can hold every ring off them; these are the site's own, so they're held to styles.css,
// and the map draws NOW and a target with exactly those variables.
describe("the board's markers and the rings", () => {
  it("ARENA_MARKER_COLOURS are styles.css's --accent and --pink, and Arena.css rings NOW and a target with them", () => {
    const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    const arena = readFileSync(new URL("./Arena.css", import.meta.url), "utf8");
    const varOf = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
    expect(varOf("accent")).toBe(ARENA_MARKER_COLOURS.turn);
    expect(varOf("pink")).toBe(ARENA_MARKER_COLOURS.target);
    expect(arena).toMatch(/\.token\.now \.token-ring \{ stroke: var\(--accent\)/);
    expect(arena).toMatch(/\.token\.target \.token-ring \{ stroke: var\(--pink\)/);
    for (const [k, letter] of Object.entries(ARENA_COLOURS)) {
      expect(Object.values(ARENA_MARKER_COLOURS), k).not.toContain(PALETTE[letter].hex.toLowerCase());
    }
  });
});

describe("the map picker (2026-12-05, the arena contest)", () => {
  // Card #24 (Ziggy's review): the Last Stop, the easy map, comes first in the picker and says it is the map to learn on;
  // the Flooded Hall stays the default (picked when nothing else is).
  it("five cards in order, each with its name, its author and its blurb; the Last Stop first, the map to learn on", () => {
    expect(MAP_CARDS.map((c) => [c.key, c.name, c.author])).toEqual([
      ["last-stop", "The Last Stop at Elsewhere", "Scout"],
      ["flooded-hall", "The Flooded Hall", "the Commons"],
      ["cairn-field", "The Cairn Field", "Ren"],
      ["bellfounders-floor", "The Bellfounder's Floor", "Juno"],
      ["ashen-stacks", "The Ashen Stacks", "Ziggy"],
    ]);
    for (const c of MAP_CARDS) expect(c.blurb).toBe(ARENA_MAPS[c.key].blurb);
    // Scout's Last Stop is the gentle one on purpose: its card alone carries "The map to learn on".
    expect(MAP_CARDS.filter((c) => c.tag).map((c) => [c.key, c.tag])).toEqual([["last-stop", "The map to learn on"]]);
    expect(pickedMap(undefined, undefined)).toBe("flooded-hall");
  });

  it("the map shown picked: mine, else the last arena's (PLAY AGAIN on the same map), else the Flooded Hall", () => {
    expect(pickedMap(undefined, undefined)).toBe("flooded-hall");
    expect(pickedMap(undefined, { map: "ashen-stacks" })).toBe("ashen-stacks");
    expect(pickedMap("cairn-field", { map: "ashen-stacks" })).toBe("cairn-field");
    expect(pickedMap(undefined, { map: "gone" as never })).toBe("flooded-hall");
  });

  it("each card's small map: one hex for every tile of the map's rows, in the board's colours, inside its box", () => {
    for (const k of ARENA_MAP_KEYS) {
      const t = mapThumb(k);
      const m = ARENA_MAPS[k];
      expect(t.hexes).toHaveLength(m.rows.length * m.rows[0].length);
      expect(new Set(t.hexes.map((h) => h.fill))).toEqual(new Set(t.hexes.map((h) => TILE_FILL[h.tile])));
      expect(t.hexes.filter((h) => h.tile === "wall").length).toBe(m.rows.join("").split("#").length - 1);
      for (const h of t.hexes) for (const p of h.points.split(" ")) {
        const [x, y] = p.split(",").map(Number);
        expect(x).toBeGreaterThanOrEqual(-0.01);
        expect(x).toBeLessThanOrEqual(t.width + 0.01);
        expect(y).toBeGreaterThanOrEqual(-0.01);
        expect(y).toBeLessThanOrEqual(t.height + 0.01);
      }
      // Small: a thumb, never wider than a phone's card can hold beside its words.
      expect(t.width).toBeLessThanOrEqual(140);
    }
  });
});

describe("the unit card's data (2026-12-06, hover or tap a unit)", () => {
  it("name with its player, kind, HP of max with the bar's share, defence, attack, damage, reach, move, what is on it", () => {
    const a = arenaFor("me");
    const me = unitCard(a, 0, players)!;
    expect(me).toMatchObject({ unit: 0, name: "Mara (Jason)", kind: "Knight", side: "hero", hp: 15, max: 15, frac: 1, low: false, defense: 14, attack: "+4", damage: 5, reach: "next to it", speed: 3 });
    expect(me.effects).toContain("Its turn");
    const pip = unitCard(a, 1, players)!;
    expect(pip.reach).toBe("4 hexes");
    const gob = a.units.findIndex((u) => u.kind === "goblin");
    const hurt: ArenaView = { ...a, units: a.units.map((u, i) => (i === gob ? { ...u, hp: 2 } : u)) };
    expect(unitCard(hurt, gob)).toMatchObject({ name: "Goblin 1", kind: "Goblin", side: "monster", hp: 2, max: 6, low: true });
    expect(unitCard(hurt, gob)!.frac).toBeCloseTo(2 / 6);
    const down: ArenaView = { ...a, units: a.units.map((u, i) => (i === gob ? { ...u, hp: 0, down: true as const } : u)) };
    expect(unitCard(down, gob)!.effects).toContain("Down");
    expect(unitCard(a, 99)).toBeUndefined();
  });
  it("arena v2: its effects in ARENA_EFFECTS' words with the turns left, its kit's abilities, and an effect kind it doesn't know by its kind", () => {
    const a = arenaFor("me");
    const odd = { ...a, units: a.units.map((u, i) => (i === 1 ? { ...u, kind: "ranger", effects: [{ kind: "shield", by: 1, turns: 2 }, { kind: "brand-new", by: 0 }], cooldowns: { volley: 2 }, used: {} } : u)) } as unknown as ArenaView;
    const c = unitCard(odd, 1)!;
    expect(c.effects).toEqual(expect.arrayContaining(["shield raised (each hit: a d20, 11+ blocks it), 2 turns left", "brand-new", "Volley: ready in 2", "Pinning Shot: ready", "Mark Target (bonus): ready"]));
    expect(c.kind).toBe("Ranger");
  });
});
