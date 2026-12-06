// What: HEX-ARENA-SPEC on the web, the arena page's rules as plain functions (no React): where a hex sits on screen
// (pointy-top, axial), how big the hexes are for a box (never under 44 px across on a phone: the map pans instead), the
// tile colours, unit names with their players ("Mara (Blake)"), the turn strip's words ("Round 2 · NOW: Mara (Blake) ·
// NEXT: Goblin 1", folded on a narrow phone), what the reader may do now (my hero, my turn, the lit hexes and targets
// from the shared engine), the finished arena's summary, and an arena line's words in the story. 2026-12-05 (the arena
// contest): the map picker's cards (MAP_CARDS), the map shown picked (pickedMap) and each card's small drawn map
// (mapThumb: the map's own tiles in the board's flat colours).
// Why: the page draws, but the rules are tested here once (arena-model.test.ts), and the legal moves come from the same
// engine the server runs (packages/shared arena.ts legalFor), so a lit hex is a move the server takes.
// How to tell it works: `npm test -w apps/web` (arena/arena-model.test.ts); e2e/arena.mjs.
// What makes it stale: an editor or a level shelf (maps from the database), new actions, T2b's turn strip (it may take
// these words).
import {
  ARENA_HEROES, ARENA_MAP_KEYS, ARENA_MAPS, DEFAULT_ARENA_MAP, UNIT_STATS, arenaRollBody, arenaTallyBody, hexKey, isActive, isArenaMapKey, legalFor,
  logWords, mapHexes, nextActive, stateOfView,
  type ArenaLegal, type ArenaLogEntry, type ArenaMapKey, type ArenaTile, type ArenaView, type Hex, type HeroKind, type SeatMember,
  type StoredSystemLine, type TableView,
} from "@commons/shared";

export const SQRT3 = Math.sqrt(3);
/** The smallest hex a phone gets: 26 px from centre to corner, 45 px across (the 44 px tap rule). */
export const HEX_MIN = 26;
export const HEX_MAX = 40;

/** A hex's centre for hexes of `size` (centre to corner), pointy-top. */
export const hexCenter = (h: Hex, size: number) => ({ x: size * SQRT3 * (h.q + h.r / 2), y: size * 1.5 * h.r });

/** The six corners of a pointy-top hex as an SVG points string. */
export function hexCorners(cx: number, cy: number, size: number): string {
  const out: string[] = [];
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 180) * (60 * i - 30);
    out.push(`${(cx + size * Math.cos(a)).toFixed(2)},${(cy + size * Math.sin(a)).toFixed(2)}`);
  }
  return out.join(" ");
}

/** The map's box for hexes of `size`: its offset (so the first hex sits inside) and its width and height. */
export function mapBox(mapKey: ArenaView["map"], size: number) {
  const map = ARENA_MAPS[mapKey];
  const cols = Math.max(...map.rows.map((r) => r.length));
  const width = (cols + 0.5) * SQRT3 * size;
  const height = (map.rows.length * 1.5 + 0.5) * size;
  return { width, height, x0: (SQRT3 * size) / 2, y0: size };
}

/** The smallest hex for a mouse (a fine pointer on a wide screen): the map fits beside the story from 1280 px. */
export const HEX_MIN_FINE = 16;

/**
 * The hex size for a box `width` wide: as big as fits, up to HEX_MAX; never under HEX_MIN (45 px across) for a finger
 * (`touch`: a coarse pointer or a phone-wide window), never under HEX_MIN_FINE for a mouse.
 */
export function hexSizeFor(mapKey: ArenaView["map"], width: number, touch = true): number {
  const cols = Math.max(...ARENA_MAPS[mapKey].rows.map((r) => r.length));
  const fit = Math.floor(width / ((cols + 0.5) * SQRT3));
  return Math.max(touch ? HEX_MIN : HEX_MIN_FINE, Math.min(HEX_MAX, fit));
}

/** Each tile's colour: flat 16-bit tones in the site's navy family. */
export const TILE_FILL: Readonly<Record<ArenaTile, string>> = Object.freeze({
  floor: "#3b4489", door: "#8a6d55", water: "#2f5f9e", pit: "#0b0e24", wall: "#1d2350",
});
export const TILE_WORDS: Readonly<Record<ArenaTile, string>> = Object.freeze({
  floor: "floor", door: "door", water: "water (costs 2)", pit: "pit", wall: "wall",
});

/** A seat's player's name, by member (from the room's member list). */
export type PlayerName = (m: SeatMember) => string | undefined;

/** A unit's name for people: a hero's character with its player ("Mara (Blake)"), a monster's own. */
export function unitLabel(a: Pick<ArenaView, "units">, i: number, player?: PlayerName, withPlayer = true): string {
  const u = a.units[i];
  if (!u) return `unit ${i}`;
  if (u.side !== "hero" || !withPlayer || !u.member) return u.name;
  const who = player?.(u.member);
  return who && who !== u.name ? `${u.name} (${who})` : u.name;
}

/** The turn strip: the round, who is NOW and who is NEXT; `narrow` folds it to NOW only (344 px). */
export function turnStrip(a: ArenaView, player?: PlayerName, narrow = false): string {
  if (a.status !== "playing" || !a.turn) {
    return a.status === "won" ? `Won in round ${a.round}` : a.status === "lost" ? `Lost in round ${a.round}` : `Ended in round ${a.round}`;
  }
  const now = unitLabel(a, a.turn.unit, player, !narrow);
  if (narrow) return `R${a.round} · NOW: ${now}`;
  const at = a.order.indexOf(a.turn.unit);
  const next = nextActive(stateOfView(a), at);
  const nextName = next !== undefined && next !== a.turn.unit ? unitLabel(a, next, player, false) : undefined;
  return `Round ${a.round} · NOW: ${now}${nextName ? ` · NEXT: ${nextName}` : ""}`;
}

/** My hero's unit number in this arena, or undefined. */
export function myUnit(a: ArenaView, meId: string): number | undefined {
  const i = a.units.findIndex((u) => u.side === "hero" && u.member?.type === "user" && u.member.id === meId);
  return i < 0 ? undefined : i;
}

/** What I may do now: my hero's legal moves and targets while it is my turn, else undefined. */
export function myOptions(a: ArenaView, meId: string): ArenaLegal | undefined {
  if (a.status !== "playing" || !a.turn) return undefined;
  const mine = myUnit(a, meId);
  if (mine === undefined || a.turn.unit !== mine) return undefined;
  const legal = legalFor(stateOfView(a));
  return legal && legal.unit === mine ? legal : undefined;
}

/** Who may start: someone seated, or the room's owner or a mod; and only with at least one hero picked. */
export function canStart(t: TableView, meId: string, role: string | undefined): boolean {
  if (t.arena?.status === "playing") return false;
  const seated = t.seats.some((s) => s.member.type === "user" && s.member.id === meId);
  return seated || role === "owner" || role === "mod";
}

/** Who may end: who started it, the GM, the owner or a mod. */
export function canEnd(t: TableView, meId: string, role: string | undefined): boolean {
  const a = t.arena;
  if (!a || a.status !== "playing") return false;
  const gm = t.gm?.type === "user" && t.gm.id === meId;
  return (a.startedBy.type === "user" && a.startedBy.id === meId) || gm || role === "owner" || role === "mod";
}

/** The four heroes with their numbers, for the cards. */
export const HERO_CARDS = ARENA_HEROES.map((k: HeroKind) => ({ kind: k, ...UNIT_STATS[k] }));

/** The map picker's cards (2026-12-05, the arena contest): each map in the picker's order, its name, author and blurb. */
export const MAP_CARDS = ARENA_MAP_KEYS.map((k: ArenaMapKey) => {
  const m = ARENA_MAPS[k];
  return { key: k, name: m.name, author: m.author, blurb: m.blurb, ...(m.tag ? { tag: m.tag } : {}) };
});

/** The map the lobby shows picked: the one I picked, else the last arena's, else the Flooded Hall. */
export function pickedMap(mine: ArenaMapKey | undefined, last: Pick<ArenaView, "map"> | undefined): ArenaMapKey {
  return mine ?? (last && isArenaMapKey(last.map) ? last.map : DEFAULT_ARENA_MAP);
}

/** The small drawn map on a picker's card: one hex `size` px centre to corner (the same flat tiles as the board). */
export const THUMB_HEX = 5;
export function mapThumb(mapKey: ArenaMapKey, size = THUMB_HEX) {
  const { width, height, x0, y0 } = mapBox(mapKey, size);
  const hexes = mapHexes(ARENA_MAPS[mapKey]).map(({ hex, tile }) => {
    const c = hexCenter(hex, size);
    return { key: hexKey(hex), tile, points: hexCorners(c.x + x0, c.y + y0, size), fill: TILE_FILL[tile] };
  });
  return { width, height, hexes };
}

/** The last `n` log entries worth reading (no "round began" noise), newest last, in words. */
export function lastWords(a: ArenaView, n = 5): { key: number; text: string; t: ArenaLogEntry["t"] }[] {
  return a.log.filter((e) => e.t !== "round").slice(-n).map((e) => ({ key: e.n, text: logWords(a, e), t: e.t }));
}

/** The finished arena's summary: the outcome in words, each hero's tally, monsters left standing. */
export function summaryOf(a: ArenaView, player?: PlayerName) {
  const heroes = a.units.flatMap((u, i) => (u.side === "hero" ? [{ i, label: unitLabel(a, i, player), stood: isActive(u), out: !!u.out, dealt: u.dealt, felled: u.felled, healed: u.healed, kind: u.kind }] : []));
  const monsters = a.units.filter((u) => u.side === "monster");
  const title = a.status === "won" ? "VICTORY" : a.status === "lost" ? "DEFEAT" : "ENDED";
  const why = a.reason === "cleared" ? `Every monster is down, in round ${a.round}.`
    : a.reason === "time" ? `Round ${a.roundLimit} ended with monsters still standing.`
      : a.reason === "fallen" ? `Every hero fell or left, in round ${a.round}.` : `Stopped in round ${a.round}.`;
  return { title, why, heroes, felled: monsters.filter((u) => u.down).length, monsters: monsters.length };
}

/**
 * An arena line's words in the story, from its fields only (B1's rule) and the arena this page loaded (by `arenaId`). A
 * roll reads as every reader reads it (packages/shared arenaRollBody, 2026-12-05): `Goblin 1 attacks "Mara" (Knight): 14 + 3
 * = 17 vs 15, hit for 2` (a hero's name in double quotes, one line, at most 40), a hit past the target's HP with what it carried and what it had ("critical hit for 8 (it had
 * 2: down)"), a heal with its sum and its cap ("2 + 2 = 4, healed 2 (full, 12 HP)"). A line from another arena names
 * units by number.
 */
export function arenaLineWords(s: StoredSystemLine, a: ArenaView | undefined): string {
  const named = a && s.arenaId === a.id ? a : undefined;
  if (s.kind === "arena.started") return `started the arena: initiative for ${s.count}`;
  if (s.kind === "arena.ended") {
    return s.result === "won" ? `The heroes won the arena in round ${s.count}.`
      : s.result === "lost" ? `The heroes lost the arena in round ${s.count}.` : `ended the arena in round ${s.count}`;
  }
  // 2026-12-05 (Juno in Ren's Place): the end-of-game tally, every hero's felled, dealt and healed, as every reader reads it.
  if (s.kind === "arena.tally") return arenaTallyBody(s, named?.units);
  return arenaRollBody(s, named?.units);
}
