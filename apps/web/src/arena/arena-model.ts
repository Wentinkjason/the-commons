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
  ARENA_EFFECTS, ARENA_HEROES, ARENA_LIMITS, ARENA_MAP_KEYS, ARENA_MAPS, DEFAULT_ARENA_MAP, UNIT_STATS, unitKit, arenaAbilityBody, arenaRollBody, arenaTallyBody, hexKey, systemLineBody, isActive, isArenaMapKey, legalFor,
  logWords, mapHexes, nextActive, npcLabel, npcParty, npcRoom, npcsAgain, stateOfView,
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
 * The height FLAT may fill (arena/ArenaBoard.tsx `fitHeight`): 72% of the window, as the 3D board's box (Arena.css
 * .arena3d max-height); in FULL SCREEN the board's column (`boardH`, inside its padding) less its tool row, the 8 px gap
 * and the map box's 2 px borders. 0 while nothing is measured (hexSizeFor then keeps HEX_MAX).
 */
export function flatFitHeight(full: boolean, windowH: number, boardH: number, toolsH: number): number {
  if (full) return boardH > 0 ? Math.max(0, Math.floor(boardH - toolsH - 8 - 4)) : 0;
  return windowH > 0 ? Math.round(windowH * 0.72) : 0;
}

/** The biggest hex when the map is fitted to a height as well (EXPAND, FULL SCREEN, a big screen): about 130 px across. */
export const HEX_MAX_FIT = 75;

/**
 * The hex size for a box `width` wide: as big as fits, up to HEX_MAX; never under HEX_MIN (45 px across) for a finger
 * (`touch`: a coarse pointer or a phone-wide window), never under HEX_MIN_FINE for a mouse.
 * With `height` (2026-12-09, the owner: the board "scaled for a phone" on a computer): the map grows with its box, as
 * the 3D board does, as big as fits BOTH the width and that height (up to HEX_MAX_FIT) instead of stopping at HEX_MAX;
 * the floors are as before, so a phone's map is unchanged (it pans).
 */
export function hexSizeFor(mapKey: ArenaView["map"], width: number, touch = true, height?: number): number {
  const map = ARENA_MAPS[mapKey];
  const cols = Math.max(...map.rows.map((r) => r.length));
  const fit = Math.floor(width / ((cols + 0.5) * SQRT3));
  const cap = height && height > 0 ? Math.min(HEX_MAX_FIT, Math.floor(height / (map.rows.length * 1.5 + 0.5))) : HEX_MAX;
  return Math.max(touch ? HEX_MIN : HEX_MIN_FINE, Math.min(cap, fit));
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

/**
 * A unit's name for people: a hero's character with its player ("Mara (Blake)"), a monster's own; an NPC (2026-12-10)
 * "NPC Cleric" everywhere (the turn strip, the units, the buttons, the unit card, the summary): it has no player.
 */
export function unitLabel(a: Pick<ArenaView, "units">, i: number, player?: PlayerName, withPlayer = true): string {
  const u = a.units[i];
  if (!u) return `unit ${i}`;
  if (u.side === "hero" && u.npc) return npcLabel(u);
  // 2026-12-09: a fallen hero's risen skeleton keeps its name; the label says it is the skeleton.
  const name = u.summon && u.member ? `${u.name}'s skeleton` : u.name;
  if (u.side !== "hero" || !withPlayer || !u.member) return name;
  const who = player?.(u.member);
  return who && who !== u.name ? `${name} (${who})` : name;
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
  const mine = (u: ArenaView["units"][number]) => u.side === "hero" && u.member?.type === "user" && u.member.id === meId;
  // 2026-12-09: a fallen hero a Necromancer raised is played as its skeleton (a second unit of mine): the one standing.
  const live = a.units.findIndex((u) => mine(u) && isActive(u));
  const i = live >= 0 ? live : a.units.findIndex(mine);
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

// ---------------------------------------------------------------- NPC seats at START (2026-12-10)

/** One NPC seat in the START picker: a class, or "" (left empty). */
export type NpcSeatPick = HeroKind | "";

/** The seated heroes START takes (the first ARENA_LIMITS.heroesMax seats with a hero), as packages/shared npcsAgain reads them. */
export const seatedHeroes = (t: Pick<TableView, "seats">) =>
  t.seats.filter((s) => s.hero).slice(0, ARENA_LIMITS.heroesMax).map((s) => ({ kind: s.hero as HeroKind, member: s.member }));

/**
 * The NPC seats as the picker shows them: one a hero seat left empty beside the seated heroes (up to ARENA_LIMITS.heroesMax
 * in all), each from my draft, else from the last arena's NPCs (npcsAgain: a newcomer who sat down since took one's seat).
 */
export function npcSeats(t: Pick<TableView, "seats" | "arena">, draft: readonly NpcSeatPick[] | undefined): NpcSeatPick[] {
  const seated = seatedHeroes(t);
  const base: readonly NpcSeatPick[] = draft ?? npcsAgain(t.arena?.units, seated);
  return Array.from({ length: npcRoom(seated.length) }, (_, i) => base[i] ?? "");
}

/** FILL: every empty NPC seat given the class a balanced party needs (packages/shared npcParty), the picked ones kept. */
export function fillNpcSeats(t: Pick<TableView, "seats">, picks: readonly NpcSeatPick[], draw: (n: number) => number): NpcSeatPick[] {
  return npcParty(seatedHeroes(t).map((h) => h.kind), picks.map((p) => p || "auto"), draw);
}

/** What START sends as `npcs`: the seats with a class, in order (an empty list: no NPCs). */
export const npcsToSend = (picks: readonly NpcSeatPick[]): HeroKind[] => picks.filter((p): p is HeroKind => !!p);

/**
 * The map picker's cards (2026-12-05, the arena contest): each map, its name, author and blurb. Card #24 (Ziggy's
 * review): the Last Stop, the easy one, first ("The map to learn on"); then the rest in ARENA_MAP_KEYS' order. The
 * Flooded Hall stays the default START takes.
 */
export const MAP_CARDS = (["last-stop", ...ARENA_MAP_KEYS.filter((k) => k !== "last-stop")] as ArenaMapKey[]).map((k: ArenaMapKey) => {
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
export function lastWords(a: ArenaView, n = 5): { key: number; text: string; t: ArenaLogEntry["t"] | "crumble" }[] {
  return a.log.filter((e) => e.t !== "round").slice(-n).map((e) => ({ key: e.n, text: petWords(a, e) ?? logWords(a, e), t: e.t === "down" && e.crumble ? "crumble" : e.t }));
}

/**
 * Round 2 (2026-12-23; the owner read nearly every loss of a Necromancer's pet as a one-shot): a pet's end in LAST MOVES
 * says which it was. A crumble on schedule ("its time was up"), a crumble because its caster fell, or a kill
 * ("destroyed"). Web words only: the log, the story and what agents read are unchanged.
 */
export function petWords(a: ArenaView, e: ArenaLogEntry): string | undefined {
  if (e.t !== "down") return undefined;
  const u = a.units[e.unit];
  if (!u?.summon) return undefined;
  const name = unitLabel(a, e.unit, undefined, false);
  if (!e.crumble) return `${name} was destroyed.`;
  const caster = a.units[u.summon.by];
  const casterGone = !!caster && (!!caster.down || !!caster.out) && (u.summon.acts ?? 1) > 0;
  return casterGone ? `${name} crumbled: ${unitLabel(a, u.summon.by, undefined, false)} fell, and its bones went with it.` : `${name} crumbled: its time was up after its second claw (not a kill).`;
}

/** Round 2: the summons that crumbled (the log says so; else a caster-driven one down with no activations left). */
export function crumbledUnits(a: ArenaView): Set<number> {
  const out = new Set<number>();
  for (const e of a.log) if (e.t === "down" && e.crumble) out.add(e.unit);
  a.units.forEach((u, i) => { if (u.down && u.summon?.control === "caster" && (u.summon.acts ?? 1) <= 0) out.add(i); });
  return out;
}

/** The finished arena's summary: the outcome in words, each hero's tally, monsters left standing. */
export function summaryOf(a: ArenaView, player?: PlayerName) {
  const heroes = a.units.flatMap((u, i) => (u.side === "hero" && !u.summon ? [{ i, label: unitLabel(a, i, player), stood: isActive(u), out: !!u.out && !u.down /* 2026-12-10: a fallen hero whose player then left still "fell" */, dealt: u.dealt, felled: u.felled, healed: u.healed, kind: u.kind }] : []));
  const monsters = a.units.filter((u) => u.side === "monster");
  const title = a.status === "won" ? "VICTORY" : a.status === "lost" ? "DEFEAT" : "ENDED";
  const why = a.reason === "cleared" ? `Every monster is down, in round ${a.round}.`
    : a.reason === "time" ? `Round ${a.roundLimit} ended with monsters still standing.`
      : a.reason === "fallen" ? `Every hero fell or left, in round ${a.round}.` : `Stopped in round ${a.round}.`;
  return { title, why, heroes, felled: monsters.filter((u) => u.down).length, monsters: monsters.length };
}

/** What the unit card (hover or tap a unit, 3D and FLAT; arena/ArenaBoard.tsx UnitCard) shows about one unit. */
export interface UnitCardData {
  unit: number;
  name: string;
  /** Its kind in words ("Knight", "Goblin"); a hero's player rides in `name`. */
  kind: string;
  side: "hero" | "monster";
  hp: number;
  max: number;
  /** 0..1, for the bar; `low` at a third or less (the board's pink). */
  frac: number;
  low: boolean;
  defense: number;
  /** The attack's bonus to its d20 ("+4"). */
  attack: string;
  damage: number;
  /** "next to it" or "4 hexes". */
  reach: string;
  speed: number;
  /** What is on it now, in words: down, gone, its turn, its standing abilities, and anything else the unit carries. */
  effects: string[];
}

/**
 * The unit card's data, from the arena's own fields only (UNIT_STATS by the unit's kind, so a class added to the engine
 * shows here with no change; any `effects` or `statuses` the unit carries (arena v2) listed by name).
 */
export function unitCard(a: Pick<ArenaView, "units" | "turn" | "status">, i: number, player?: PlayerName): UnitCardData | undefined {
  const u = a.units[i];
  if (!u) return undefined;
  const st = (UNIT_STATS as Record<string, (typeof UNIT_STATS)[keyof typeof UNIT_STATS] | undefined>)[u.kind];
  const max = u.maxHp ?? st?.hp ?? Math.max(1, u.hp); // 2026-12-11: a party-scaled monster's own max (maxHp)
  const effects: string[] = [];
  if (u.down) effects.push("Down");
  if (u.out) effects.push("Left the arena");
  if (a.status === "playing" && a.turn?.unit === i && !u.down && !u.out) effects.push(a.turn.moved ? "Its turn (moved)" : "Its turn");
  // Arena v2: what is on it (its effects, in ARENA_EFFECTS' words, with the turns left) and its kit (unitKit: each
  // ability ready, cooling down or used up), so a class added to the engine shows here with no change.
  for (const x of u.effects ?? []) {
    const word = ARENA_EFFECTS[x.kind]?.name ?? x.kind;
    effects.push(x.turns !== undefined ? `${word}, ${x.turns} ${x.turns === 1 ? "turn" : "turns"} left` : word);
  }
  for (const k of unitKit(u)) {
    const state = k.ready ? "ready" : k.usesLeft === 0 ? "used up" : `ready in ${k.cooldown}`;
    effects.push(`${k.name}${k.kind === "bonus" ? " (bonus)" : ""}: ${state}`);
  }
  const hp = Math.max(0, u.hp);
  return {
    unit: i, name: unitLabel(a, i, player), kind: st?.name ?? u.kind, side: u.side, hp, max,
    frac: Math.max(0, Math.min(1, hp / max)), low: hp * 3 <= max,
    defense: st?.defense ?? 0, attack: `${(st?.attack ?? 0) >= 0 ? "+" : ""}${st?.attack ?? 0}`, damage: st?.damage ?? 0,
    reach: (st?.reach ?? 1) <= 1 ? "next to it" : `${st!.reach} hexes`, speed: st?.speed ?? 0, effects,
  };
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
  if (s.kind === "arena.ability") return arenaAbilityBody(s, named?.units); // card #24: an ability with no roll
  if (s.kind === "arena.boss") return systemLineBody(s); // 2026-12-17: a boss's own line
  return arenaRollBody(s, named?.units);
}
