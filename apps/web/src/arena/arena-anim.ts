// What: the arena's animations as plain data (no three, no React): the server's log entries a view adds, turned into
// things to play (a walk hex to hex along its path, a melee swing, a shot or a spell bolt, a heal, a unit going down,
// an area, an ability), a queue that plays them one after another on the board's clock, the units as they should be
// drawn while it plays (where each stands and its HP before the blows still to come), and the voxels of the effects
// (trails, layered bursts, rising light, rings), each at a moment of its event.
// Why: the owner, 2026-12-06: "We really got to focus on the animations... that's what's going to make or break it...
// spell graphics". The room's rule stands: one board, never a second combat system. Nothing here rolls or decides: every
// event is a log entry the server already wrote (packages/shared arena.ts), and the queue only says when to show it. The
// final state always wins: the queue undoes nothing in the arena, it only holds the drawing back for the blows still to
// play, and a client that falls behind (a backlog past MAX_BACKLOG_MS, a tab hidden for a while) skips ahead.
// Card #23 (Scout, 2026-12-06): a walk is the engine's own way (pathCosts) as of its entry, else a snap; looks resolve by
// the entry's action id first (ACTION_LOOKS), then the class (CLASS_LOOKS), else neutral; a ring only for an explicit
// area entry; the game-ending blow is `keep` (never trimmed) and plays once, live only (finaleFor).
// Arena v2 (merged 2026-12-06, keyed to its real fields, docs/HEX-ARENA-SPEC.md "The log for the animations"): every
// action's entry carries `action` (a class's basic attack id, `heal`, an ability key, `bonus:<key>`, `wait`); an area
// is its own `{t: "area", center, radius, hit}` entry before its rolls or heals; Intercept is `{t: "swap", unit, other,
// from, to}`; a shield's block is `outcome: "blocked"` with its die in `block`; a backstab is `behind: true`; a dash or a
// blink move carries `how`; units carry `effects` ({kind, by, turns}) and `facing` (shared backHex).
// How to tell it works: arena-anim.test.ts, arena-anim-card23.test.ts, arena-anim-v2.test.ts (a real v2 game played by
// the classes' bots: every entry plays a non-neutral look); e2e/arena-anim.mjs (in the browser).
// What makes it stale: a new class, ability or action id (add its look to ACTION_LOOKS; until then it is neutral), a new
// log entry kind, a map whose walking rules aren't the engine's pathCosts.
import {
  ARENA_COLOURS, ARENA_MAPS, HEX_DIRECTIONS, PALETTE, TILE_COST, UNIT_STATS, backHex, hexKey, mapHexes, pathCosts,
  type ArenaLogEntry, type ArenaMapKey, type ArenaState, type ArenaUnitKind, type Hex,
} from "@commons/shared";
// 2026-12-17 (card #8, the arena bosses): a boss fight's log entries are stage events (boss-anim.ts): the entrance, the
// rise, a phase, a mark called and landing, a crash, a daze, a USE, the fall. Its forced moves (a shove, the charge, a
// drag) walk a straight line; a mark's own rolls are splashes on each hero it caught, never the boss lunging across.
import {
  BOSS_COLOUR, FORCED_MOVES, STAGE_MS, bossStageEvents, hexLine, isBossEntry, isSpecialAttack, landingColour, landingStyle, type StageEvent,
} from "./boss-anim";

export type AnimOutcome = "hit" | "miss" | "crit";
/**
 * How an action looks (card #23 (2)): attacks (a swing, a bolt, a dart, a lob, a frost ray, a backstab, a splash for
 * each unit an area caught, neutral for what this board doesn't know); an area (a blast, or a heal ring); heals (a
 * column, a beam, a thrown elixir, a quaffed potion, a second wind); what an ability does to a unit (a shield raised,
 * vanishing, a dash, a blink, a pin, a mark).
 */
export type LookStyle =
  | "swing" | "bolt" | "dart" | "lob" | "frost" | "backstab" | "splash" | "pin" | "neutral"
  | "blast" | "healring"
  | "column" | "beam" | "elixir" | "quaff" | "secondwind"
  | "shield" | "vanish" | "dash" | "blink" | "mark"
  // 2026-12-09 (the Necromancer): Life Tap (a thin green pulse: put on an ally, and paid out on its hit) and a raise.
  | "lifetap" | "raise";
/** `via`: how an area's missile gets to its center (a fire bolt, a thrown flask, a rain of arrows). */
export interface Look { style: LookStyle; colour: number; via?: "bolt" | "lob" | "rain" }
/** `keep`: the game-ending blow (and its fall): never dropped by the backlog rule (card #23 (4)). */
type Kept = { keep?: true };
export type AnimEvent = Kept & (
  /** `snap`: no route of the logged cost as of this entry: no walk drawn. `how: "dash"`: a quick sprint. */
  | { kind: "walk"; n: number; unit: number; path: Hex[]; snap?: true; how?: string }
  /** A blink: gone from `from`, there at `to`. */
  | { kind: "blink"; n: number; unit: number; from: Hex; to: Hex }
  /** `blocked`: the target's shield die won (outcome "blocked"): a cold spark, no hit. */
  | { kind: "melee"; n: number; unit: number; target: number; outcome: AnimOutcome; amount: number; hp: number; look: Look; blocked?: true }
  | { kind: "shot"; n: number; unit: number; target: number; outcome: AnimOutcome; amount: number; hp: number; look: Look; blocked?: true }
  /** A heal (an area heal's: `look.style` "healring", a glow on each unit; the area entry drew the ring). */
  | { kind: "heal"; n: number; unit: number; target: number; amount: number; hp: number; look: Look }
  /** `crumble` (round 2, 2026-12-23): a summon falling apart (its time up, or its caster down), never a blow's kill. */
  | { kind: "down"; n: number; unit: number; crumble?: true; hp?: number }
  /** An ability that rolls nothing (Raise Shield, Vanish, Dash, Blink): its look on its unit. */
  | { kind: "status"; n: number; unit: number; look: Look }
  /** An ability on a target that rolls nothing (Mark Target), or an action this board doesn't know: a look there. */
  | { kind: "hit"; n: number; unit: number; target: number; look: Look }
  /** An area entry: a ring of `radius` hexes round `center`, `targets` the units it caught. */
  | { kind: "area"; n: number; unit: number; center: Hex; radius: number; targets: number[]; look: Look }
  /** Intercept: two units trade hexes, passing each other. */
  | { kind: "swap"; n: number; unit: number; other: number }
  /**
   * 2026-12-09, a unit added mid-fight (a `summon` entry: Borrow Bones, Raise Ally): `unit` the new unit rising at `at`
   * (a red ring opens, chunky smoke, it rises through it, the ring fades once it is up); `by` its caster.
   */
  | { kind: "raise"; n: number; unit: number; by: number; at: Hex; look: Look; rise?: true }
  // 2026-12-10 (the Warden's Resurrection, a `rise` entry): the same raise, `rise` set: the fallen hero itself stands up
  // through a gold ring (lying there, down, until it plays).
  /** 2026-12-17: a boss fight's beat (boss-anim.ts). `unit` -1 before the boss stands. */
  | StageEvent
  /**
   * 2026-12-23 (arena-pace.ts withTurnBeats): a pause before another unit's turn, that unit marked as the one acting. It
   * draws nothing of its own (no effect, no move): the board rings `unit` and names it while it holds.
   */
  | { kind: "turn"; n: number; unit: number }
);

/** Ms a walk takes a hex, and each other event's length; the impact's moment in a swing or a shot (0..1). */
export const STEP_MS = 190;
export const DURATION: Readonly<Record<Exclude<AnimEvent["kind"], "walk">, number>> = Object.freeze({
  melee: 560, shot: 760, heal: 900, down: 620, area: 1000, hit: 620, status: 800, swap: 420, blink: 460,
  raise: 560, // Scout (12/9): about a swing's length, so it never holds up the next move
  stage: 900, // 2026-12-17: each beat its own (boss-anim.ts STAGE_MS); this is the fallback
  turn: 480, // 2026-12-23 (arena-pace.ts): the pause between units' turns, long enough to see whose turn it is
});
/** A splash (an area's blow on each unit it caught, after the area itself) and a heal of an area's run: short. */
const SHORT_MS = 340;
export const IMPACT = Object.freeze({ melee: 0.38, shot: 0.5, hit: 0.3 });
/** Under reduced motion every event is this short (near instant), and the camera stays where it is. */
export const REDUCED_MS = 90;
/** More than this still to play and the oldest events are dropped (shown at once): the board never lags far behind. */
export const MAX_BACKLOG_MS = 4000;
/** A walk longer than this many hexes is shown faster. */
const LONG_WALK = 6;

const statsOf = (kind: string) => (UNIT_STATS as Record<string, (typeof UNIT_STATS)[ArenaUnitKind] | undefined>)[kind];

// ---------------------------------------------------------------- the looks (card #23 (2): one registry)

/**
 * Keyed by arena v2's action ids (packages/shared arena-classes.ts: a class's `attackAction`, `heal`, each ability's
 * key, `bonus:` and a bonus ability's key). `colour` 0: the acting unit's kind's colour. An id not here: the class's look
 * for an attack, else neutral.
 */
export const ACTION_LOOKS: Readonly<Record<string, Look>> = Object.freeze({
  // Basic attacks.
  firebolt: { style: "bolt", colour: 0xff8a3d },
  shot: { style: "dart", colour: 0xc9a77c },
  vial: { style: "lob", colour: 0x7bd389 },
  // Heals.
  heal: { style: "column", colour: 0x9dffb0 },
  "bonus:healingword": { style: "beam", colour: 0x9dffb0 },
  elixir: { style: "elixir", colour: 0xf2c94c },
  "bonus:quaff": { style: "quaff", colour: 0x7bd389 },
  "bonus:secondwind": { style: "secondwind", colour: 0xffb86b },
  // Areas (their area entry); `via` how the missile gets there.
  burst: { style: "blast", colour: 0xff7a3d, via: "bolt" },
  flask: { style: "blast", colour: 0xff9a3d, via: "lob" },
  volley: { style: "blast", colour: 0xe8d6a8, via: "rain" },
  circle: { style: "healring", colour: 0x9dffb0 },
  // Abilities that roll an attack.
  frost: { style: "frost", colour: 0x9fe6ff },
  pin: { style: "pin", colour: 0xc9a77c },
  // Abilities that roll nothing.
  shield: { style: "shield", colour: 0x8fd8ff },
  // Intercept logs a swap entry, played as the two units passing each other (a swap event, no look of its own); its
  // colour here is the knight's shield light for anything that does read it.
  intercept: { style: "shield", colour: 0x8fd8ff },
  vanish: { style: "vanish", colour: 0x9a7dff },
  "bonus:dash": { style: "dash", colour: 0xf3e9d2 },
  "bonus:blink": { style: "blink", colour: 0xb9a3ff },
  "bonus:mark": { style: "mark", colour: 0xef6f8c },
  // The Necromancer (2026-12-09): Grave Bolt a mint bolt; its skeletons' Claw a swing; Life Tap a thin green pulse (put
  // on an ally, and paid out as a heal on that ally's hit); a raise (Borrow Bones, Raise Ally) a red ring and smoke.
  gravebolt: { style: "bolt", colour: 0x59ff94 },
  claw: { style: "swing", colour: 0xf3e9d2 },
  "bonus:lifetap": { style: "lifetap", colour: 0x59ff94 },
  bones: { style: "raise", colour: 0xc8141e },
  raise: { style: "raise", colour: 0xc8141e },
  // A Borrow Bones skeleton with nobody to claw guards its hex (a wait entry, action "guard"): a pale ward rising round it.
  // 2026-12-10: the Warden's Guard (an ability entry on the hero it guards) has the same id and the same pale ward, there.
  guard: { style: "shield", colour: 0xd8d0c0 },
  // The Warden (2026-12-10): Bubble a pale sky ward on its hero; Resurrection a gold ring the fallen hero rises through.
  "bonus:bubble": { style: "shield", colour: 0x9fe6ff },
  resurrect: { style: "raise", colour: 0xffd86b },
});
/** Resurrection's ring colour (a rise: gold, where a Necromancer's raise is red). */
export const RISE_COLOUR = 0xffd86b;
/** A class's basic attack when its entry names none (monsters' `attack`, entries from before v2). */
export const CLASS_LOOKS: Readonly<Record<string, LookStyle>> = Object.freeze({
  wizard: "bolt", cinder: "bolt", alchemist: "lob", archer: "dart", hookman: "dart", ranger: "dart",
  knight: "swing", rogue: "swing", cleric: "swing", goblin: "swing", ogre: "swing", walker: "swing",
  necromancer: "bolt", skeleton: "swing", risen: "swing", warden: "swing",
});
export const NEUTRAL_COLOUR = 0xd9dcef;
/** Attacks whose look is a missile (a shot), not a lunge (a melee). */
const MISSILE = new Set<LookStyle>(["bolt", "dart", "lob", "frost", "pin", "splash"]);

/** The look of `kind`'s action `action`: the action's own (a known id), else the class's attack, else neutral. */
export function resolveLook(kind: string, action?: string): Look {
  const colour = kindColour(kind, NEUTRAL_COLOUR);
  const byAction = action ? ACTION_LOOKS[action] : undefined;
  if (byAction) return { ...byAction, colour: byAction.colour || colour };
  const byClass = CLASS_LOOKS[kind];
  if (byClass) return { style: byClass, colour };
  const st = statsOf(kind);
  if (st) return { style: st.reach > 1 ? "dart" : "swing", colour };
  return { style: "neutral", colour: NEUTRAL_COLOUR };
}
const actionOf = (e: unknown): string | undefined => {
  const x = e as { action?: unknown };
  return typeof x.action === "string" ? x.action : undefined;
};

/**
 * The shortest walk from `from` to `to` over the map's floor (water costs 2, walls and pits can't be walked), hex by hex,
 * ignoring who stands where: the naive way (card #23's test shows why a walk doesn't use it: eventsFromLog asks the
 * engine). No way found: the two ends.
 */
export function walkPath(map: ArenaMapKey, from: Hex, to: Hex): Hex[] {
  if (from.q === to.q && from.r === to.r) return [from];
  const tiles = new Map(mapHexes(ARENA_MAPS[map]).map(({ hex, tile }) => [hexKey(hex), tile]));
  const dist = new Map<string, number>([[hexKey(from), 0]]);
  const prev = new Map<string, string>();
  const open: { k: string; h: Hex; d: number }[] = [{ k: hexKey(from), h: from, d: 0 }];
  const goal = hexKey(to);
  while (open.length) {
    open.sort((a, b) => a.d - b.d);
    const cur = open.shift()!;
    if (cur.d > (dist.get(cur.k) ?? Infinity)) continue;
    if (cur.k === goal) break;
    for (const dir of HEX_DIRECTIONS) {
      const h = { q: cur.h.q + dir.q, r: cur.h.r + dir.r };
      const k = hexKey(h);
      const tile = tiles.get(k);
      const cost = tile ? TILE_COST[tile] : null;
      if (cost == null) continue;
      const d = cur.d + cost;
      if (d < (dist.get(k) ?? Infinity)) { dist.set(k, d); prev.set(k, cur.k); open.push({ k, h, d }); }
    }
  }
  if (!prev.has(goal)) return [from, to];
  const out: Hex[] = [];
  for (let k: string | undefined = goal; k; k = prev.get(k)) {
    const [q, r] = k.split(",").map(Number);
    out.push({ q, r });
    if (k === hexKey(from)) break;
  }
  return out.reverse();
}

/** What eventsFromLog reads of a unit: its kind, and (for the walks' occupancy) its side, hex and whether it stands. */
export interface LogUnit { kind: string; side?: "hero" | "monster"; q?: number; r?: number; down?: boolean; out?: boolean }

/**
 * A move as the engine walked it (card #23 (1)): the units as they stood at that entry, the engine's own pathCosts
 * (packages/shared: through its own side, never the other's, the same tie order), its way to `to`. If that way doesn't
 * cost what the log says (the board knows too little: an earlier entry fell out of the log's window), undefined: a snap.
 */
function engineWalk(map: ArenaMapKey, at: readonly LogUnit[], unit: number, e: { from: Hex; to: Hex; cost: number }): Hex[] | undefined {
  if (at.some((u) => u.q === undefined || u.r === undefined || !u.side)) return undefined;
  const units = at.map((u, i) => ({
    kind: u.kind, side: u.side!, q: i === unit ? e.from.q : u.q!, r: i === unit ? e.from.r : u.r!, hp: 1,
    ...(u.down ? { down: true as const } : {}), ...(u.out ? { out: true as const } : {}),
  }));
  if (!statsOf(units[unit]?.kind ?? "")) return undefined;
  let costs;
  try { costs = pathCosts({ map, units } as unknown as ArenaState, unit, e.cost); } catch { return undefined; }
  const end = costs.get(hexKey(e.to));
  if (!end || end.cost !== e.cost) return undefined;
  const out: Hex[] = [];
  for (let k: string | undefined = hexKey(e.to); k !== undefined; k = costs.get(k)?.prev) {
    const node = costs.get(k);
    if (!node) return undefined;
    out.unshift(node.hex);
  }
  return out[0] && out[0].q === e.from.q && out[0].r === e.from.r ? out : undefined;
}

type Entry = ArenaLogEntry;
type AreaEntry = Extract<Entry, { t: "area" }>;

/**
 * The events a view's log holds after entry `after` (its `n`), oldest first. `units` are the arena's units as the view
 * has them (the final state); `map` lays the walks. Card #23's rulings, on arena v2's real fields:
 * (1) a move walks the engine's own way as of its entry (the units' places rebuilt back from the final state), else it
 * snaps; a `how: "blink"` move is a blink, a `how: "dash"` one a quick sprint; (2) a look is its entry's `action`'s,
 * else its class's, else neutral; (3) a ring only for an `area` entry (center, radius, hit); the rolls and heals after
 * it with its action are short splashes and glows on each unit; (4) when the batch ends the arena, its last blow (an
 * area's with all its splashes) and the falls it caused are `keep`.
 */
export function eventsFromLog(log: readonly ArenaLogEntry[], after: number, units: readonly LogUnit[], map: ArenaMapKey): AnimEvent[] {
  const batch = log.filter((e) => e.n > after);
  // The units as they stood before the batch: the final state with the batch's moves, swaps, falls and exits undone.
  const at: LogUnit[] = units.map((u) => ({ ...u }));
  const swapAt = (a: number, b: number) => {
    const ua = at[a], ub = at[b];
    if (!ua || !ub) return;
    [ua.q, ub.q] = [ub.q, ua.q];
    [ua.r, ub.r] = [ub.r, ua.r];
  };
  for (let i = batch.length - 1; i >= 0; i--) {
    const e = batch[i];
    if (e.t === "swap") { swapAt(e.unit, e.other); continue; }
    const u = "unit" in e && typeof e.unit === "number" ? at[e.unit] : undefined;
    if (!u) continue;
    if (e.t === "move") { u.q = e.from.q; u.r = e.from.r; }
    else if (e.t === "summon") u.out = true; // 2026-12-09: raised in this batch: not on the board before it
    else if (e.t === "boss" && e.beat === "rise") u.out = true; // 2026-12-17: a boss that rose in this batch, likewise
    else if (e.t === "rise") u.down = true; // 2026-12-10: resurrected in this batch: lying there before it
    else if (e.t === "down") u.down = false;
    else if (e.t === "out") u.out = false;
  }
  const out: AnimEvent[] = [];
  /** The area whose rolls and heals are landing now (its action), and whether its first heal has had its ring. */
  let area: { action: string; unit: number; look: Look } | undefined;
  /** 2026-12-17: the boss's marks by id, as called (the log's earlier ones too): a landing reads its lane's way. */
  const marks = new Map<number, { dir?: number; stop?: Hex; crash?: true }>();
  for (const e of log) if (e.t === "mark" && e.n <= after) marks.set(e.mark.id, e.mark);
  for (const e of batch) {
    const action = actionOf(e);
    if (area && (action !== area.action || !("unit" in e) || e.unit !== area.unit) && e.t !== "down") area = undefined;
    if (e.t === "swap") {
      if (at[e.unit] && at[e.other]) out.push({ kind: "swap", n: e.n, unit: e.unit, other: e.other });
      swapAt(e.unit, e.other);
    } else if (e.t === "move") {
      if (e.how === "blink") out.push({ kind: "blink", n: e.n, unit: e.unit, from: e.from, to: e.to });
      else if (e.how && FORCED_MOVES.has(e.how)) {
        // 2026-12-17: a shove, the charge, the Undertow's drag: pushed in a straight line, never a walk of its own choosing.
        out.push({ kind: "walk", n: e.n, unit: e.unit, path: hexLine(e.from, e.to), how: e.how });
      } else {
        const path = engineWalk(map, at, e.unit, e);
        const how = e.how ? { how: e.how } : {};
        out.push(path ? { kind: "walk", n: e.n, unit: e.unit, path, ...how } : { kind: "walk", n: e.n, unit: e.unit, path: [e.from, e.to], snap: true, ...how });
      }
      if (at[e.unit]) { at[e.unit].q = e.to.q; at[e.unit].r = e.to.r; }
    } else if (e.t === "area") {
      const a = e as AreaEntry;
      const look = resolveLook(units[a.unit]?.kind ?? "", action);
      const shown: Look = look.style === "blast" || look.style === "healring" ? look : { style: "neutral", colour: NEUTRAL_COLOUR };
      out.push({ kind: "area", n: a.n, unit: a.unit, center: a.center, radius: a.radius, targets: [...a.hit], look: shown });
      area = { action: action ?? "", unit: a.unit, look: shown };
    } else if (e.t === "attack") {
      const blocked = e.outcome === "blocked";
      const outcome: AnimOutcome = e.outcome === "hit" || e.outcome === "crit" ? e.outcome : "miss";
      let look = area ? { style: "splash" as const, colour: area.look.colour } : resolveLook(units[e.unit]?.kind ?? "", action);
      if (e.behind) look = { style: "backstab", colour: 0x9a7dff };
      // 2026-12-17: a boss's mark landing rolls against each hero it caught (action: the special's key): a splash on
      // each, in the special's colour; its own swing (action: its attackAction) stays a swing.
      if (!area && isSpecialAttack(units[e.unit]?.kind ?? "", action)) {
        look = { style: "splash", colour: landingColour(landingStyle(units[e.unit]?.kind, action), action) };
      }
      const base = { n: e.n, unit: e.unit, target: e.target, outcome, amount: e.amount, hp: e.hp, look, ...(blocked ? { blocked: true as const } : {}) };
      out.push(MISSILE.has(look.style) ? { kind: "shot", ...base } : { kind: "melee", ...base });
    } else if (e.t === "heal") {
      const resolved = resolveLook(units[e.unit]?.kind ?? "", action);
      const healLook: Look = area ? { style: "healring", colour: area.look.colour }
        : ["column", "beam", "elixir", "quaff", "secondwind", "lifetap"].includes(resolved.style) ? resolved : { style: "column", colour: 0x9dffb0 };
      out.push({ kind: "heal", n: e.n, unit: e.unit, target: e.target, amount: e.amount, hp: e.hp, look: healLook });
    } else if (e.t === "ability") {
      const look = resolveLook(units[e.unit]?.kind ?? "", action);
      const known = action ? ACTION_LOOKS[action] : undefined;
      const shown: Look = known ? look : { style: "neutral", colour: NEUTRAL_COLOUR };
      if (e.target !== undefined && e.target !== e.unit) out.push({ kind: "hit", n: e.n, unit: e.unit, target: e.target, look: shown });
      else out.push({ kind: "status", n: e.n, unit: e.unit, look: shown });
    } else if (e.t === "wait" && action === "guard") {
      out.push({ kind: "status", n: e.n, unit: e.unit, look: resolveLook(units[e.unit]?.kind ?? "", action) });
    } else if (e.t === "summon") {
      // 2026-12-09: a unit added mid-fight rises on its hex.
      out.push({ kind: "raise", n: e.n, unit: e.unit, by: e.by, at: e.at, look: resolveLook(units[e.by]?.kind ?? "", action) });
      if (at[e.unit]) at[e.unit].out = false;
    } else if (e.t === "rise") {
      // 2026-12-10: the Warden's Resurrection: the fallen hero stands up on its own hex through a gold ring.
      const u = at[e.unit];
      const hex = u && u.q !== undefined && u.r !== undefined ? { q: u.q, r: u.r } : { q: units[e.unit]?.q ?? 0, r: units[e.unit]?.r ?? 0 };
      out.push({ kind: "raise", n: e.n, unit: e.unit, by: e.by, at: hex, look: resolveLook(units[e.by]?.kind ?? "", action), rise: true });
      if (u) u.down = false;
    } else if (isBossEntry(e)) {
      // 2026-12-17: a boss fight's beat. The rise is a stage beat (the floor breaking, the camera pushed in), then the
      // board's own raise: the boss comes up out of its hex (not drawn before it, as a summon).
      if (e.t === "mark") marks.set(e.mark.id, e.mark);
      const stage = bossStageEvents(e, units, marks);
      out.push(...stage);
      if (e.t === "boss" && e.beat === "rise" && e.unit !== undefined && units[e.unit]) {
        const colour = BOSS_COLOUR[e.boss];
        out.push({ kind: "raise", n: e.n, unit: e.unit, by: e.unit, at: { ...e.at }, look: { style: "raise", colour } });
        if (at[e.unit]) at[e.unit].out = false;
      }
    } else if (e.t === "down") {
      // A crumble sets HP to 0 with no blow: `hp` is what it had (its last roll's, else its full), drawn until it crumbles.
      let hp: number | undefined;
      if (e.crumble) {
        for (const x of log) if (x.n < e.n && (x.t === "attack" || x.t === "heal") && x.target === e.unit) hp = x.hp;
        hp ??= units[e.unit] ? ((units[e.unit] as { maxHp?: number }).maxHp ?? statsOf(units[e.unit].kind)?.hp) : undefined;
      }
      out.push({ kind: "down", n: e.n, unit: e.unit, ...(e.crumble ? { crumble: true as const } : {}), ...(hp !== undefined ? { hp } : {}) });
      if (at[e.unit]) at[e.unit].down = true;
    }
    else if (e.t === "out") { if (at[e.unit]) at[e.unit].out = true; }
    else if (e.t === "end") {
      // The game-ending blow: the last attack (or hit) before the end, with its area and its other splashes, and the
      // falls after it.
      for (let i = out.length - 1; i >= 0; i--) {
        const x = out[i];
        if (x.kind === "down") { x.keep = true; continue; }
        if (x.kind === "stage") { x.keep = true; continue; } // 2026-12-17: the boss's fall line, kept with its last blow
        if (x.kind === "melee" || x.kind === "shot" || x.kind === "hit" || x.kind === "area") {
          x.keep = true;
          if (x.kind !== "area" && "look" in x && x.look.style === "splash") {
            for (let j = i - 1; j >= 0; j--) {
              const y = out[j];
              if (y.kind === "down") { y.keep = true; continue; }
              if ((y.kind !== "shot" && y.kind !== "area") || y.unit !== x.unit) break;
              y.keep = true;
              if (y.kind === "area") break;
            }
          }
          break;
        }
        if (x.kind !== "walk") break;
      }
    } else if (e.t !== "start" && e.t !== "round" && e.t !== "wait") {
      // An entry kind this board doesn't know: a neutral look on its target, if it names one; else nothing.
      // A list of targets alone is a hit on each (card #23 (3): only an area entry draws a ring).
      const x = e as unknown as { n: number; unit?: unknown; target?: unknown; targets?: unknown };
      const neutral: Look = { style: "neutral", colour: NEUTRAL_COLOUR };
      const list = Array.isArray(x.targets) && x.targets.every((v) => Number.isInteger(v)) ? (x.targets as number[]) : Number.isInteger(x.target) ? [x.target as number] : [];
      if (typeof x.unit === "number") for (const t of list) out.push({ kind: "hit", n: x.n, unit: x.unit, target: t, look: neutral });
    }
  }
  return out;
}

/** How long an event plays (ms). */
export function durationOf(e: AnimEvent, reduced: boolean): number {
  if (e.kind === "walk" && e.snap) return 0; // no walk drawn: it is where the server says at once
  if (e.kind === "stage" && !STAGE_MS[e.beat]) return 0; // 2026-12-17: a boss's `say` is words only (the DOM banner)
  if (e.kind === "turn" && reduced) return 0; // 2026-12-23: no pause under reduced motion
  if (reduced) return REDUCED_MS;
  if (e.kind === "stage") return STAGE_MS[e.beat];
  if (e.kind === "walk") {
    const steps = Math.max(1, e.path.length - 1);
    // A dash is quick; a charge quicker still (it rushes his whole line); a shove or a drag a short jolt.
    const step = e.how === "dash" ? STEP_MS * 0.55 : e.how === "charge" ? STEP_MS * 0.42 : e.how === "shove" || e.how === "pull" ? STEP_MS * 0.7 : STEP_MS;
    return Math.min(steps, LONG_WALK) * step;
  }
  if ((e.kind === "shot" && e.look.style === "splash") || (e.kind === "heal" && e.look.style === "healring")) return SHORT_MS;
  return DURATION[e.kind];
}

/**
 * A raise (2026-12-09): how far under the floor the rising figure still is at `t`, 1 (all of it, while the ring opens)
 * to 0 (standing, by 70%: the ring then fades); 0 under reduced motion (it is just there).
 */
export function riseOf(t: number, reduced = false): number {
  if (reduced) return 0;
  if (t <= 0.2) return 1;
  if (t >= 0.7) return 0;
  const k = (t - 0.2) / 0.5;
  return 1 - k * k * (3 - 2 * k);
}

/** An event with its attacker and its target (the fight camera frames these). */
export const isExchange = (e: AnimEvent): e is Extract<AnimEvent, { target: number }> =>
  (e.kind === "melee" || e.kind === "shot" || e.kind === "heal" || e.kind === "hit") && e.unit !== e.target;

/**
 * Card #23 (4): hold the finished arena's board for its last blow before the summary? Only on a live change of THIS
 * arena from playing to over (never a reconnect into a finished game, never the same view twice), never under reduced
 * motion.
 */
export function finaleFor(prev: { id: string; status: string } | undefined, next: { id: string; status: string }, reduced: boolean): boolean {
  return !reduced && !!prev && prev.id === next.id && prev.status === "playing" && next.status !== "playing";
}

export interface AnimNow { event: AnimEvent; t: number }

export interface AnimQueue {
  /**
   * New events (oldest first) at time `now`; past the backlog the oldest are dropped. `allowance`: this push's backlog
   * (2026-12-23: a live round's is arena-pace.ts ROUND_BACKLOG_MS); else the queue's own (MAX_BACKLOG_MS).
   */
  push(events: readonly AnimEvent[], now: number, allowance?: number): void;
  /** The event playing at `now` and how far in (0..1), advancing past those that finished; undefined when idle. */
  step(now: number): AnimNow | undefined;
  /** The events still to play after the current one. */
  waiting(): readonly AnimEvent[];
  /** Everything still to play, the current first. */
  pending(): readonly AnimEvent[];
  busy(): boolean;
  setReduced(on: boolean): void;
  reduced(): boolean;
  /** Drop everything (a new arena, a new map): the final state is drawn at once. */
  clear(): void;
  /** Events dropped by the backlog rule so far (the browser check reads it). */
  skipped(): number;
  /** Ms of animation still to play from `now`. */
  backlog(now: number): number;
  /** Push the current event's start `ms` later (a pause for a picture: what was playing goes on from where it stood). */
  delay(ms: number): void;
  /**
   * 2026-12-23 (the owner's pacing report, arena-pace.ts): the speed (1 normal, 0.5 twice as fast; never under reduced
   * motion, which is REDUCED_MS a beat), how long an event plays at it, how long from `now` until `e` starts (undefined:
   * not queued), and the backlog cut to `ms` now (a tab shown again: the oldest dropped, never the game-ending blow).
   */
  setSpeed(k: number): void;
  lengthOf(e: AnimEvent): number;
  startsIn(e: AnimEvent, now: number): number | undefined;
  trimTo(now: number, ms: number): void;
}

export function createAnimQueue(opts: { reduced?: boolean; maxBacklogMs?: number } = {}): AnimQueue {
  let reduced = !!opts.reduced;
  const maxBacklog = opts.maxBacklogMs ?? MAX_BACKLOG_MS;
  const queue: AnimEvent[] = [];
  /** When the head of the queue started (undefined: it starts at the next step). */
  let start: number | undefined;
  let dropped = 0;
  let speed = 1;
  const len = (e: AnimEvent) => (reduced ? durationOf(e, true) : durationOf(e, false) * speed);

  const remaining = (now: number) => {
    let ms = 0;
    queue.forEach((e, i) => {
      const d = len(e);
      ms += i === 0 && start !== undefined ? Math.max(0, d - (now - start)) : d;
    });
    return ms;
  };

  /** Past the backlog: the oldest events that aren't `keep` go first (never the game-ending blow, never the newest). */
  function trim(now: number, limit: number = maxBacklog) {
    while (queue.length > 1 && remaining(now) > limit) {
      const i = queue.findIndex((e, k) => !e.keep && k < queue.length - 1);
      if (i < 0) break;
      queue.splice(i, 1);
      if (i === 0) start = now;
      dropped++;
    }
  }

  return {
    push(events, now, allowance) {
      if (!events.length) return;
      const last = queue.length ? queue[queue.length - 1].n : -Infinity;
      for (const e of events) if (e.n > last) queue.push(e); // never twice, never out of order
      if (start === undefined && queue.length) start = now;
      trim(now, allowance ?? maxBacklog);
    },
    step(now) {
      if (!queue.length) { start = undefined; return undefined; }
      if (start === undefined) start = now;
      // Finished ones give way to the next, which starts where they ended (so a late frame catches up, never drifts).
      while (queue.length && now - start >= len(queue[0])) {
        start += len(queue[0]);
        queue.shift();
      }
      if (!queue.length) { start = undefined; return undefined; }
      const d = len(queue[0]);
      return { event: queue[0], t: d > 0 ? Math.max(0, Math.min(1, (now - start) / d)) : 1 };
    },
    waiting: () => queue.slice(1),
    pending: () => queue.slice(),
    busy: () => queue.length > 0,
    setReduced(on) { reduced = on; },
    reduced: () => reduced,
    clear() { queue.length = 0; start = undefined; },
    skipped: () => dropped,
    backlog: (now) => remaining(now),
    delay(ms) { if (start !== undefined && ms > 0) start += ms; },
    setSpeed(k) { if (k > 0 && Number.isFinite(k)) speed = k; },
    lengthOf: len,
    startsIn(e, now) {
      const i = queue.indexOf(e);
      if (i < 0) return undefined;
      let ms = start !== undefined ? start - now : 0;
      for (let k = 0; k < i; k++) ms += len(queue[k]);
      return Math.max(0, ms);
    },
    trimTo(now, ms) { trim(now, ms); },
  };
}

export interface DrawnUnit { q: number; r: number; hp: number; down: boolean; out: boolean }
/** Where a unit is drawn this moment: on a hex, or between two on a walk (`from`, `to`, `k` 0..1 between them). */
export interface DrawnState { units: (DrawnUnit & { walk?: { from: Hex; to: Hex; k: number } })[] }

/**
 * The units as they should be drawn at this moment: the final state (the arena as the server answered) with what is
 * still to play held back (a unit still to walk stands where it started; a blow still to land hasn't taken its HP; a
 * unit still to fall stands), and the current event played to `t` (a walker between two hexes of its path, a blow's HP
 * taken from its impact on). With nothing playing, exactly the final state.
 */
export function drawnState(
  units: readonly { q: number; r: number; hp: number; down?: boolean; out?: boolean }[],
  now: AnimNow | undefined,
  waiting: readonly AnimEvent[],
): DrawnState {
  const out = units.map((u) => ({ q: u.q, r: u.r, hp: u.hp, down: !!u.down, out: !!u.out } as DrawnState["units"][number]));
  const all = now ? [now.event, ...waiting] : [...waiting];
  // Undo, newest first, what is still to play.
  for (let i = all.length - 1; i >= 0; i--) {
    const e = all[i];
    if (e.kind === "swap") {
      const a = out[e.unit], b = out[e.other];
      if (a && b) { [a.q, b.q] = [b.q, a.q]; [a.r, b.r] = [b.r, a.r]; }
      continue;
    }
    if (e.kind === "stage") {
      // 2026-12-17: a harm still to play (a burn, an unrolled special, the crash, the lantern's heal) hasn't taken its HP.
      const t = e.target !== undefined ? out[e.target] : undefined;
      if (t && e.hp !== undefined && e.amount !== undefined) t.hp = e.hp + e.amount;
      continue;
    }
    const u = out[e.kind === "melee" || e.kind === "shot" || e.kind === "heal" ? e.target : e.unit];
    if (!u) continue;
    if (e.kind === "walk") { const h = e.path[0]; u.q = h.q; u.r = h.r; }
    else if (e.kind === "blink") { u.q = e.from.q; u.r = e.from.r; }
    else if (e.kind === "melee" || e.kind === "shot") u.hp = e.hp + e.amount;
    else if (e.kind === "heal") u.hp = e.hp - e.amount;
    else if (e.kind === "down") { u.down = false; if (e.crumble) { u.out = false; if (e.hp !== undefined) u.hp = e.hp; } } // a crumbled summon is drawn gone after, at its HP before
    else if (e.kind === "raise" && e !== now?.event) {
      // Still to rise: a summon not drawn yet; a resurrected hero still lying down (rising now: drawn, arena3d lifts it).
      if (e.rise) { u.down = true; u.hp = 0; } else u.out = true;
    }
  }
  if (now) {
    const e = now.event;
    if (e.kind === "walk" && out[e.unit]) {
      const steps = e.path.length - 1;
      if (steps <= 0) { /* stays */ } else {
        const at = now.t * steps;
        const i = Math.min(steps - 1, Math.floor(at));
        const k = Math.min(1, at - i);
        const a = e.path[i];
        const b = e.path[i + 1];
        const u = out[e.unit];
        // The hex it stands on is the nearer one; the walk says where between the two it is drawn.
        const h = k < 0.5 ? a : b;
        u.q = h.q; u.r = h.r;
        u.walk = { from: a, to: b, k };
      }
    } else if (e.kind === "blink" && out[e.unit]) {
      // A blink: where it was until the middle, then where it lands (no walk between).
      const h = now.t < 0.5 ? e.from : e.to;
      out[e.unit].q = h.q; out[e.unit].r = h.r;
    } else if (e.kind === "swap" && out[e.unit] && out[e.other]) {
      // Both move past each other: each from its hex to the other's (they stand where they started until halfway).
      const a = out[e.unit], b = out[e.other];
      const ha = { q: a.q, r: a.r }, hb = { q: b.q, r: b.r };
      const k = easeInOut(now.t);
      a.walk = { from: ha, to: hb, k };
      b.walk = { from: hb, to: ha, k };
      if (k >= 0.5) { a.q = hb.q; a.r = hb.r; b.q = ha.q; b.r = ha.r; }
    } else if ((e.kind === "melee" || e.kind === "shot") && out[e.target] && now.t >= IMPACT[e.kind]) out[e.target].hp = e.hp;
    else if (e.kind === "heal" && out[e.target] && now.t >= 0.35) out[e.target].hp = e.hp;
    else if (e.kind === "stage" && e.target !== undefined && e.hp !== undefined && out[e.target] && now.t >= 0.4) out[e.target].hp = e.hp;
  }
  return { units: out };
}

// ---------------------------------------------------------------- the moves of the figures

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
const easeOut = (k: number) => 1 - (1 - k) ** 3;

/** A swing: how far the attacker has lunged toward its target (0..1): out fast to the impact, back after it. */
export function lunge(t: number, impact: number = IMPACT.melee): number {
  if (t <= 0 || t >= 1) return 0;
  return t < impact ? easeOut(t / impact) : 1 - easeInOut((t - impact) / (1 - impact));
}
/** A hit's flinch on the target (0..1), from the impact for a third of the event. */
export function flinch(t: number, impact: number): number {
  const k = (t - impact) / 0.32;
  return k <= 0 || k >= 1 ? 0 : Math.sin(Math.PI * k);
}
/** A walk's hop height (0..1) between two hexes, `k` 0..1 between them. */
export const hop = (k: number) => Math.sin(Math.PI * Math.max(0, Math.min(1, k)));
/** A fall: how far over (0..1, 1 lying) a unit going down is. */
export const topple = (t: number) => easeInOut(Math.max(0, Math.min(1, t / 0.7)));

// ---------------------------------------------------------------- the voxels of the effects

export type P3 = [number, number, number];
/**
 * One effect cube: `glow` ones are drawn added to what is behind them (a fade is a darker colour, a trail fades by
 * going dark), the rest solid (debris, droplets, dust that arcs and settles). Two instanced meshes, two draw calls.
 */
export interface Voxel { x: number; y: number; z: number; size: number; colour: number; glow?: boolean }
/** The light of an impact: a point light at `at`, `strength` 0..1 (the board scales it). */
export interface EffectLight { at: P3; colour: number; strength: number }

/** A small, stable random in [0, 1) for voxel `i` of event `n` (the same event always draws the same burst). */
export function rand01(n: number, i: number, salt = 0): number {
  let h = Math.imul(n ^ 0x9e3779b9, 2654435761) ^ Math.imul(i + 1, 40503) ^ Math.imul(salt + 7, 2246822519);
  h ^= h >>> 15; h = Math.imul(h, 2246822507); h ^= h >>> 13; h = Math.imul(h, 3266489909); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** A kind's colour as a number (its palette letter's), for its bolts and bursts. */
export function kindColour(kind: string, fallback = 0x9ad7ff): number {
  const ch = (ARENA_COLOURS as Record<string, string | undefined>)[kind];
  const hex = ch ? PALETTE[ch]?.hex : undefined;
  return hex ? parseInt(hex.slice(1), 16) : fallback;
}

const lighten = (c: number, k: number) => {
  const r = (c >> 16) & 255, g = (c >> 8) & 255, b = c & 255;
  const f = (x: number) => Math.round(x + (255 - x) * k);
  return (f(r) << 16) | (f(g) << 8) | f(b);
};
/** `c` at brightness `k` (0..1): an added (glow) voxel fades out by going dark. */
const dim = (c: number, k: number) => {
  const q = Math.max(0, Math.min(1, k));
  return (Math.round(((c >> 16) & 255) * q) << 16) | (Math.round(((c >> 8) & 255) * q) << 8) | Math.round((c & 255) * q);
};

export const HEAL_COLOURS = [0x9dffb0, 0xf3e9d2, 0x7bd389] as const;
export const MISS_COLOUR = 0xb9bdd6;
export const DUST_COLOUR = 0x8a7f72;
/** A crumble's bone dust (round 2, 2026-12-23). */
export const BONE_COLOUR = 0xe8e2cf;
/** A raise's smoke (2026-12-09): a pale ash grey, chunky pixels. */
export const SMOKE_COLOUR = 0x9a93a8;
const HIT_COLOUR = 0xffd27a;
const SHIELD_COLOUR = 0x8fd8ff;
const SHADOW_COLOUR = 0x9a7dff;
const GRAVITY = 70;

/**
 * Where the effects are: the actor's and the target's chest points in the world, the floor under each, the board's size
 * of a hex, the actor's colour; for an area, the floor at its center (`floorAt`) and the floors of the units it touched
 * (`targets`). arena3d.ts fills these from its layout.
 */
export interface EffectPlaces { from: P3; to: P3; floorTo: P3; floorFrom: P3; hex: number; colour: number; floorAt?: P3; targets?: P3[] }

/** The style an event is drawn with. */
export function styleOf(e: AnimEvent): LookStyle | "down" | "walk" | "swap" | "blink" | "stage" | "turn" {
  if (e.kind === "walk" || e.kind === "down" || e.kind === "swap" || e.kind === "blink" || e.kind === "stage" || e.kind === "turn") return e.kind;
  return e.look.style;
}

/** The voxels of an event's effect at `t` (0..1): layered bursts, fading trails, debris that arcs and settles. */
export function effectVoxels(e: AnimEvent, t: number, p: EffectPlaces): Voxel[] {
  const out: Voxel[] = [];
  const n = e.n;
  const add = (x: number, y: number, z: number, size: number, colour: number, glow = true) => {
    if (size > 0.05 && colour !== 0) out.push({ x, y, z, size, colour, ...(glow ? { glow: true } : {}) });
  };
  const lerp = (a: P3, b: P3, k: number): P3 => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k];
  /** A shell of glow voxels flung out from `at` and fading (k 0..1). */
  const shell = (at: P3, k: number, count: number, radius: number, colour: number, size: number, salt: number) => {
    if (k <= 0 || k >= 1) return;
    for (let i = 0; i < count; i++) {
      const th = rand01(n, i, salt) * Math.PI * 2;
      const ph = Math.acos(2 * rand01(n, i, salt + 1) - 1);
      const r = radius * easeOut(k) * (0.5 + 0.5 * rand01(n, i, salt + 2));
      const c = i % 4 === 0 ? 0xffffff : i % 4 === 1 ? lighten(colour, 0.45) : colour;
      add(at[0] + r * Math.sin(ph) * Math.cos(th), at[1] + r * Math.cos(ph) * 0.75, at[2] + r * Math.sin(ph) * Math.sin(th), size * (1 - 0.6 * k), dim(c, 1 - k * k));
    }
  };
  /** Solid debris thrown up and out from `at`, falling under gravity and settling on the floor at `floorY`, fading last. */
  const debris = (at: P3, floorY: number, k: number, count: number, speed: number, colour: number, size: number, salt: number, glow = false) => {
    if (k <= 0 || k >= 1) return;
    const time = k * 1.1;
    for (let i = 0; i < count; i++) {
      const th = rand01(n, i, salt) * Math.PI * 2;
      const up = 0.4 + 0.8 * rand01(n, i, salt + 1);
      const sp = speed * (0.5 + 0.5 * rand01(n, i, salt + 2));
      let y = at[1] + sp * up * time - (GRAVITY * time * time) / 2;
      const settled = y <= floorY + size / 2;
      if (settled) y = floorY + size / 2;
      const flat = settled ? Math.min(time, (sp * up + Math.sqrt((sp * up) ** 2 + 2 * GRAVITY * Math.max(0, at[1] - floorY))) / GRAVITY) : time;
      const x = at[0] + Math.cos(th) * sp * flat;
      const z = at[2] + Math.sin(th) * sp * flat;
      const fade = k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1;
      add(x, y, z, size * fade, glow ? dim(colour, fade) : colour, glow);
    }
  };
  /** A flat ring of glow on the floor round `at`, growing to `radius`. */
  const ring = (at: P3, k: number, count: number, radius: number, colour: number, size: number) => {
    if (k <= 0 || k >= 1) return;
    for (let i = 0; i < count; i++) {
      const a = (i / count) * Math.PI * 2;
      const r = radius * easeOut(k);
      add(at[0] + Math.cos(a) * r, at[1] + 0.6 + (i % 2) * 0.5, at[2] + Math.sin(a) * r, size * (1 - 0.4 * k), dim(i % 5 === 0 ? 0xffffff : colour, 1 - k * k * k));
    }
  };
  /** Motes rising round `at` (a heal's light), over `span` of the event from `t0`. */
  const motes = (at: P3, t0: number, span: number, count: number, radius: number, height: number, salt: number) => {
    for (let i = 0; i < count; i++) {
      const delay = rand01(n, i, salt) * 0.45;
      const k = (t - t0 - delay * span) / (span * 0.55);
      if (k <= 0 || k >= 1) continue;
      const a = rand01(n, i, salt + 1) * Math.PI * 2 + k * 1.5;
      const r = radius * (0.4 + 0.6 * rand01(n, i, salt + 2));
      add(at[0] + Math.cos(a) * r, at[1] + 1 + easeOut(k) * height, at[2] + Math.sin(a) * r, 0.9 * (1 - k) + 0.35, dim(HEAL_COLOURS[i % 3], 1 - k));
    }
  };
  /** A fading trail behind a head moving along `path(k)`. */
  const trail = (path: (k: number) => P3, k: number, count: number, step: number, colour: number, size: number, jitter: number, salt: number) => {
    for (let i = 0; i < count; i++) {
      const back = k - i * step;
      if (back < 0) break;
      const q = path(back);
      const j = (rand01(n, i, salt) - 0.5) * jitter * (i / count);
      const fade = 1 - i / count;
      add(q[0] + j, q[1] + j * 0.7, q[2] - j, size * (0.35 + 0.65 * fade), i === 0 ? 0xffffff : dim(i < 3 ? lighten(colour, 0.5) : colour, fade));
    }
  };
  const style = styleOf(e);
  /** A missile from `a` to `b` at `kk` (0..1) in the style of `s`: a bolt's glowing trail, a dart, a flask, a frost ray. */
  const missile = (s: string, a: P3, b: P3, kk: number, colour: number, salt: number) => {
    const h = s === "lob" ? 16 : s === "bolt" ? 5 : s === "frost" ? 1.5 : 2.5;
    const path = (x: number): P3 => { const q = lerp(a, b, x); return [q[0], q[1] + Math.sin(Math.PI * x) * h, q[2]]; };
    if (s === "bolt") {
      trail(path, kk, 34, 0.012, colour, 1.5, 2.4, salt);
      trail(path, kk, 10, 0.02, 0xffffff, 0.7, 4, salt + 1); // sparks shed off the trail
    } else if (s === "frost") {
      // A ray of ice: a straight, thin, bright line growing out to the target, frost crystals shed along it.
      trail(path, kk, 40, 0.012, colour, 0.8, 0.6, salt);
      trail(path, kk, 14, 0.03, 0xffffff, 0.5, 3, salt + 1);
    } else if (s === "dart" || s === "pin") trail(path, kk, 10, 0.02, 0xc9a77c, 0.7, 0, salt);
    else {
      const q = path(kk); // a flask (or a vial): a glass body, a stopper, and drips falling behind
      add(q[0], q[1], q[2], 1.6, s === "elixir" ? 0xf2c94c : 0x6fd3a0, false);
      add(q[0], q[1] + 1.2, q[2], 0.7, 0x8a6d55, false);
      trail(path, kk, 8, 0.03, colour, 0.6, 1, salt + 2);
    }
  };

  if (e.kind === "shot" || e.kind === "melee" || e.kind === "hit") {
    const I = e.kind === "hit" ? IMPACT.hit : style === "splash" ? 0.05 : IMPACT[e.kind];
    const outcome = e.kind === "hit" ? "hit" : e.outcome;
    const blocked = e.kind !== "hit" && e.blocked;
    const k = t >= I ? (t - I) / (1 - I) : 0;
    // Before the impact: the missile in flight.
    if (t < I && (style === "bolt" || style === "dart" || style === "lob" || style === "frost" || style === "pin")) missile(style, p.from, p.to, t / I, p.colour, 4);
    if (style === "lifetap" && e.kind === "hit") {
      // Life Tap put on an ally (2026-12-09): a thin green pulse ring tightening round its feet.
      ring(p.floorTo, 1 - Math.min(0.99, t), 22, p.hex * 0.5, p.colour, 0.7);
    } else if (style === "mark" && e.kind === "hit") {
      // Mark Target: a red reticle drops onto the monster and locks.
      const head: P3 = [p.to[0], p.to[1] + 12 - 8 * easeOut(Math.min(1, t * 1.6)), p.to[2]];
      const spin = t * 3;
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2 + spin;
        add(head[0] + Math.cos(a) * 3.2, head[1], head[2] + Math.sin(a) * 3.2, 0.55, dim(i % 4 === 0 ? 0xffffff : p.colour, 1 - Math.max(0, t - 0.7) / 0.3));
      }
      for (const d of [-1, 1]) for (let j = 1; j <= 3; j++) {
        add(head[0] + d * (3.2 + j * 0.7), head[1], head[2], 0.5, dim(p.colour, 1 - Math.max(0, t - 0.7) / 0.3));
        add(head[0], head[1], head[2] + d * (3.2 + j * 0.7), 0.5, dim(p.colour, 1 - Math.max(0, t - 0.7) / 0.3));
      }
    } else if (t >= I) {
      if (blocked) {
        // The shield wins: a fan of cold sparks off a plate of light between them.
        const at = lerp(p.from, p.to, 0.72);
        shell(at, k, 26, 8, SHIELD_COLOUR, 0.9, 10);
        if (k < 0.5) for (let i = 0; i < 9; i++) add(at[0] + ((i % 3) - 1) * 1.4, at[1] + (Math.floor(i / 3) - 1) * 1.4, at[2], 1.2, dim(SHIELD_COLOUR, 1 - 2 * k));
        debris(at, p.floorTo[1], k, 10, 26, 0xffffff, 0.45, 11, true);
      } else if (outcome === "miss") {
        const at: P3 = [p.to[0] + p.hex * 0.3, p.to[1] - 1, p.to[2]];
        for (let i = 0; i < 12; i++) { // a grey puff drifting up and thinning
          const a = rand01(n, i, 12) * Math.PI * 2;
          const r = 1 + 4 * easeOut(k) * rand01(n, i, 13);
          add(at[0] + Math.cos(a) * r, at[1] + k * 5 + rand01(n, i, 14) * 2, at[2] + Math.sin(a) * r, 1.1 * (1 - k) + 0.2, MISS_COLOUR, false);
        }
      } else {
        const big = outcome === "crit" ? 1.5 : 1;
        if (style === "bolt") {
          shell(p.to, Math.min(1, k * 3), 14, 6 * big, 0xffffff, 1.3, 20); // the core flash, fast
          shell(p.to, k, 46, 15 * big, p.colour, 1.1, 21); // the colour shell
          debris(p.to, p.floorTo[1], k, 22, 30 * big, lighten(p.colour, 0.2), 0.55, 22, true);
          ring(p.floorTo, k, 28, p.hex * 0.9 * big, lighten(p.colour, 0.3), 0.9);
        } else if (style === "frost") {
          // Frost Ray: the target iced (crystals bursting out) and a ring of frost spreading on the floor under it.
          shell(p.to, Math.min(1, k * 3), 12, 5, 0xffffff, 1.1, 23);
          shell(p.to, k, 30, 9, p.colour, 0.8, 24);
          ring(p.floorTo, k, 36, p.hex * 0.55, p.colour, 1.1);
          ring(p.floorTo, (k - 0.15) / 0.85, 24, p.hex * 0.35, 0xffffff, 0.8);
        } else if (style === "lob") {
          shell(p.to, k, 30, 9 * big, p.colour, 0.9, 30);
          debris(p.to, p.floorTo[1], k, 26, 22, 0x6fd3a0, 0.5, 31); // droplets that splash and settle
          ring(p.floorTo, k, 24, p.hex * 0.7, p.colour, 0.8);
        } else if (style === "backstab") {
          // From behind: a dark slash across the back, then a violet burst.
          const along = (x: number): P3 => [p.to[0] + (x - 0.5) * 9, p.to[1] + (0.5 - x) * 6, p.to[2] + (x - 0.5) * 2];
          if (k < 0.5) trail(along, Math.min(1, k * 3), 18, 0.05, SHADOW_COLOUR, 1, 0.6, 40);
          shell(p.to, k, 30, 9 * big, SHADOW_COLOUR, 0.9, 41);
          debris(p.to, p.floorTo[1], k, 14, 24, 0xe0d4ff, 0.45, 42, true);
        } else if (style === "pin") {
          // Pinning Shot: the arrow strikes and a stake of it stays in the floor at the target's feet.
          shell(p.to, k, 12, 4, HIT_COLOUR, 0.7, 50);
          for (let j = 0; j < 5; j++) add(p.floorTo[0] + 3, p.floorTo[1] + 0.5 + j * 0.8, p.floorTo[2] + 2, 0.7, j === 4 ? 0xe8e2cf : 0x8a6d55, false);
        } else if (style === "dart") {
          shell(p.to, k, 14, 5 * big, HIT_COLOUR, 0.8, 50);
          debris(p.to, p.floorTo[1], k, 10, 20, 0xc9a77c, 0.45, 51);
        } else if (style === "splash") {
          // One unit caught by an area: a quick flare of the area's colour on it.
          shell(p.to, k, 16, 6, p.colour, 0.8, 55);
          debris(p.to, p.floorTo[1], k, 6, 18, lighten(p.colour, 0.3), 0.45, 56, true);
        } else if (style === "neutral") {
          shell(p.to, k, 14, 5, NEUTRAL_COLOUR, 0.9, 60);
        } else {
          // A swing: a bright arc swept across the target, sparks thrown off it.
          const mid = lerp(p.from, p.to, 0.75);
          const sweep = (x: number): P3 => [mid[0] + Math.cos(x * Math.PI) * 5, mid[1] + 3 - x * 6, mid[2] + Math.sin(x * Math.PI) * 2];
          if (k < 0.45) trail(sweep, Math.min(1, k * 3), 16, 0.06, HIT_COLOUR, 0.9, 0.4, 70);
          shell(mid, k, 18 * big, 6 * big, HIT_COLOUR, 0.8, 71);
          debris(mid, p.floorTo[1], k, 12 * big, 24, 0xfff1c2, 0.4, 72, true);
        }
        if (outcome === "crit") ring(p.floorTo, k, 32, p.hex * 1.3, 0xffffff, 1);
      }
    }
  } else if (e.kind === "heal") {
    const look = e.look.style;
    if (look === "lifetap") {
      // Life Tap paying out on the ally's hit (2026-12-09, Scout): a tiny green pulse at its feet, a few motes.
      ring(p.floorTo, t / 0.5, 18, p.hex * 0.45, e.look.colour, 0.8);
      motes(p.floorTo, 0.1, 0.7, 8, 3, 10, 84);
    } else if (look === "beam") {
      // Healing Word: a thin beam from the healer to the healed, pulsing, then light rising off the healed.
      if (t < 0.6) {
        const k = t / 0.6;
        for (let i = 0; i < 40; i++) {
          const x = i / 39;
          if (x > Math.min(1, k * 2)) break;
          const q = lerp(p.from, p.to, x);
          const pulse = 0.5 + 0.5 * Math.sin((x * 12 - k * 20));
          add(q[0], q[1], q[2], 0.55 + 0.35 * pulse, dim(i % 6 === 0 ? 0xffffff : HEAL_COLOURS[0], (1 - Math.max(0, k - 0.6) / 0.4) * (0.6 + 0.4 * pulse)));
        }
      }
      motes(p.floorTo, 0.35, 0.65, 18, 4, 16, 80);
    } else if (look === "healring") {
      // One unit an area heal reached (the area entry drew the ring): a pillar of light and motes climbing out of it.
      const k = t;
      for (let j = 0; j < 20; j++) add(p.floorTo[0], p.floorTo[1] + j * 1.5, p.floorTo[2], 3 * (1 - j / 28), dim(j % 3 ? HEAL_COLOURS[0] : 0xffffff, Math.sin(Math.PI * k)));
      for (let j = 0; j < 14; j++) { const a = (j / 14) * Math.PI * 2 + k * 3; add(p.floorTo[0] + Math.cos(a) * 4.5, p.floorTo[1] + 1 + k * 16 + (j % 3) * 2, p.floorTo[2] + Math.sin(a) * 4.5, 1.3, dim(HEAL_COLOURS[j % 3], 1 - k)); }
      ring(p.floorTo, k, 20, p.hex * 0.5, HEAL_COLOURS[0], 1.2);
    } else if (look === "elixir") {
      // Elixir: a bottle thrown in an arc to the hero, then a golden glow round it (its +1 to hit).
      if (t < 0.45) missile("elixir", p.from, p.to, t / 0.45, e.look.colour, 85);
      else {
        const k = (t - 0.45) / 0.55;
        shell(p.to, Math.min(1, k * 2), 20, 6, e.look.colour, 0.9, 86);
        ring(p.floorTo, k, 26, p.hex * 0.5, e.look.colour, 1.1);
        motes(p.floorTo, 0.45, 0.55, 16, 4, 14, 87);
      }
    } else if (look === "quaff") {
      // Quaff: the potion drunk: green bubbles rising off the drinker, a little splash of light.
      for (let i = 0; i < 24; i++) {
        const delay = rand01(n, i, 90) * 0.6;
        const k = (t - delay) / 0.4;
        if (k <= 0 || k >= 1) continue;
        const a = rand01(n, i, 91) * Math.PI * 2;
        add(p.floorTo[0] + Math.cos(a) * 2.5, p.floorTo[1] + 8 + k * 14, p.floorTo[2] + Math.sin(a) * 2.5, 0.6 + 0.6 * Math.sin(Math.PI * k), dim(i % 3 ? e.look.colour : 0xffffff, 1 - k));
      }
      ring(p.floorTo, t / 0.6, 18, p.hex * 0.45, e.look.colour, 1);
    } else if (look === "secondwind") {
      // Second Wind: a warm surge up from the floor, the knight bracing.
      shell([p.floorTo[0], p.floorTo[1] + 4, p.floorTo[2]], t, 30, 9, e.look.colour, 1, 95);
      for (let i = 0; i < 18; i++) {
        const a = (i / 18) * Math.PI * 2;
        const k = Math.min(1, t * 1.5);
        add(p.floorTo[0] + Math.cos(a) * 6 * (1 - k * 0.6), p.floorTo[1] + 1 + k * 18, p.floorTo[2] + Math.sin(a) * 6 * (1 - k * 0.6), 1, dim(i % 3 ? e.look.colour : 0xffffff, 1 - t));
      }
    } else {
      // A close heal: a strong column of light on the healed, motes climbing out of it.
      if (t < 0.8) {
        const k = t / 0.8;
        const fade = k < 0.25 ? k / 0.25 : 1 - (k - 0.25) / 0.75;
        for (let i = 0; i < 26; i++) {
          const y = (i / 25) * 28;
          add(p.floorTo[0], p.floorTo[1] + y, p.floorTo[2], 2.4 * (1 - i / 40), dim(i % 3 === 0 ? 0xffffff : HEAL_COLOURS[0], fade));
        }
        for (let i = 0; i < 24; i++) {
          const a = (i / 24) * Math.PI * 2 + k * 4;
          add(p.floorTo[0] + Math.cos(a) * 3.5, p.floorTo[1] + ((i * 7) % 24) + k * 6, p.floorTo[2] + Math.sin(a) * 3.5, 0.7, dim(HEAL_COLOURS[i % 3], fade));
        }
      }
      motes(p.floorTo, 0, 1, 24, 5, 24, 82);
      ring(p.floorTo, t / 0.6, 20, p.hex * 0.55, HEAL_COLOURS[0], 0.9);
    }
  } else if (e.kind === "area") {
    const at = p.floorAt ?? p.floorFrom;
    const radius = e.radius * p.hex;
    if (e.look.style === "healring") {
      // Healing Circle: one ring of rising light to its radius, and a pillar of light over everyone inside it.
      ring(at, t / 0.75, 64, radius, HEAL_COLOURS[0], 1.5);
      ring(at, (t - 0.1) / 0.75, 40, radius * 0.55, HEAL_COLOURS[1], 1.1);
      for (const [i, f] of (p.targets ?? []).entries()) {
        const k = (t - 0.1 - 0.04 * i) / 0.75;
        if (k > 0 && k < 1) {
          const glow = Math.sin(Math.PI * k);
          // A pillar of light over the healed unit, tall and thick enough to read from the wide board at 1440: a bright
          // core inside a green sheath, and a halo where it meets the floor.
          for (let j = 0; j < 26; j++) {
            const y = f[1] + j * 1.6, w = 1 - j / 34;
            add(f[0], y, f[2], 4.6 * w, dim(HEAL_COLOURS[0], glow * 0.8));
            add(f[0], y, f[2], 2.2 * w, dim(0xffffff, glow));
          }
          for (let j = 0; j < 10; j++) { const a2 = (j / 10) * Math.PI * 2; add(f[0] + Math.cos(a2) * 3.4, f[1] + 0.8, f[2] + Math.sin(a2) * 3.4, 1.6, dim(0xffffff, glow)); }
          ring(f, k, 18, p.hex * 0.42, HEAL_COLOURS[0], 1.3);
          for (let j = 0; j < 14; j++) { const a = (j / 14) * Math.PI * 2 + k * 3; add(f[0] + Math.cos(a) * 4.5, f[1] + 1 + k * 16 + (j % 3) * 2, f[2] + Math.sin(a) * 4.5, 1.3, dim(HEAL_COLOURS[j % 3], 1 - k)); }
        }
        motes(f, 0.1 + 0.04 * i, 0.85, 22, 4.5, 22, 90 + i);
      }
    } else if (e.look.style === "neutral") {
      ring(at, t, 40, radius, NEUTRAL_COLOUR, 1);
    } else {
      // A blast: its missile to the center (a fire bolt, a thrown flask, a rain of arrows), then the core flash, a
      // colour shell to the radius, the shock ring, and the floor thrown up.
      const T0 = 0.3;
      const centre: P3 = [at[0], at[1] + 6, at[2]];
      if (t < T0) {
        const kk = t / T0;
        if (e.look.via === "rain") {
          for (let i = 0; i < 14; i++) {
            const a = rand01(n, i, 104) * Math.PI * 2, r = radius * Math.sqrt(rand01(n, i, 105));
            const x = at[0] + Math.cos(a) * r, z = at[2] + Math.sin(a) * r;
            const y = at[1] + 30 * (1 - kk) + rand01(n, i, 106) * 6;
            add(x, y, z, 0.6, 0xc9a77c, false);
            add(x, y + 1.2, z, 0.5, 0xe8e2cf, false);
          }
        } else missile(e.look.via === "lob" ? "lob" : "bolt", p.from, centre, kk, e.look.colour, 103);
      } else {
        const k = (t - T0) / (1 - T0);
        shell(centre, Math.min(1, k * 3), 20, 8, 0xffffff, 1.6, 100);
        shell(centre, k, 70, radius * 0.8, e.look.colour, 1.2, 101);
        ring(at, k / 0.6, 60, radius, lighten(e.look.colour, 0.3), 1.1);
        ring(at, (k - 0.12) / 0.6, 40, radius * 0.7, 0xffffff, 0.8);
        debris(centre, at[1], k, 34, 34, 0x8a7f72, 0.6, 102);
      }
    }
  } else if (e.kind === "status") {
    const s = e.look.style;
    if (s === "vanish") {
      // Vanish: the figure shimmers away, a swirl of dark motes rising off it.
      for (let i = 0; i < 40; i++) {
        const a = rand01(n, i, 120) * Math.PI * 2 + t * 6;
        const r = 3 + 3 * rand01(n, i, 121);
        add(p.floorFrom[0] + Math.cos(a) * r, p.floorFrom[1] + rand01(n, i, 122) * 18 + t * 8, p.floorFrom[2] + Math.sin(a) * r, 0.6 + 0.6 * (1 - t), dim(i % 3 ? SHADOW_COLOUR : 0xffffff, 1 - t));
      }
    } else if (s === "shield") {
      // Raise Shield: a hex of light rising round the knight, then a flash.
      for (let si = 0; si < 6; si++) {
        for (let j = 0; j < 6; j++) {
          const a0 = (si / 6) * Math.PI * 2, a1 = ((si + 1) / 6) * Math.PI * 2, x = j / 6;
          const px = Math.cos(a0) * (1 - x) + Math.cos(a1) * x, pz = Math.sin(a0) * (1 - x) + Math.sin(a1) * x;
          add(p.floorFrom[0] + px * 7, p.floorFrom[1] + 1 + easeOut(Math.min(1, t * 1.6)) * 12, p.floorFrom[2] + pz * 7, 0.9, dim(SHIELD_COLOUR, 1 - Math.max(0, t - 0.5) * 2));
        }
      }
      shell([p.floorFrom[0], p.floorFrom[1] + 9, p.floorFrom[2]], (t - 0.45) / 0.55, 20, 8, SHIELD_COLOUR, 0.9, 130);
    } else if (s === "dash") {
      // Dash: wind round the rogue, streaks pulled back as it sets off.
      for (let i = 0; i < 26; i++) {
        const a = rand01(n, i, 140) * Math.PI * 2;
        const r = 4 + 4 * rand01(n, i, 141) + t * 6;
        const y = p.floorFrom[1] + 2 + rand01(n, i, 142) * 12;
        for (let j = 0; j < 3; j++) add(p.floorFrom[0] + Math.cos(a) * (r + j), y, p.floorFrom[2] + Math.sin(a) * (r + j), 0.5, dim(e.look.colour, (1 - t) * (1 - j / 3)));
      }
    } else if (s === "blink") {
      // Blink (its ability entry): a pop of violet light where the wizard stands, as it goes.
      shell(p.from, Math.min(1, t * 1.4), 30, 7, e.look.colour, 0.8, 150);
      ring(p.floorFrom, t, 22, p.hex * 0.45, e.look.colour, 1);
    } else shell(p.from, t, 14, 5, NEUTRAL_COLOUR, 0.8, 131);
  } else if (e.kind === "blink") {
    // The blink's move: an implosion of light where it was, then a burst where it lands.
    if (t < 0.5) shell(p.from, 1 - t * 2, 24, 6, 0xb9a3ff, 0.8, 160);
    else { shell(p.to, (t - 0.5) * 2, 30, 7, 0xb9a3ff, 0.9, 161); ring(p.floorTo, (t - 0.5) * 2, 22, p.hex * 0.45, 0xb9a3ff, 1); }
  } else if (e.kind === "raise") {
    // A raise (2026-12-09, the owner's and Scout's): a red ring opens under the hex, chunky smoke pixels curl up, the
    // skeleton rises through them (arena3d.ts lifts the figure, riseOf), and the ring fades as soon as it is up.
    const ringK = t < 0.2 ? t / 0.2 : 1;
    const ringFade = t < 0.6 ? 1 : Math.max(0, 1 - (t - 0.6) / 0.2);
    if (ringFade > 0) {
      for (let i = 0; i < 26; i++) {
        const a = (i / 26) * Math.PI * 2;
        const r = p.hex * 0.42 * easeOut(ringK);
        // Solid (lit), never added on top of the glow, so it lands red and never the target ring's pink (Ren, 12/9); it
        // shrinks away as it fades.
        add(p.floorFrom[0] + Math.cos(a) * r, p.floorFrom[1] + 0.5, p.floorFrom[2] + Math.sin(a) * r, 1.1 * ringFade, e.look.colour, false);
      }
    }
    for (let i = 0; i < 12; i++) {
      // Chunky smoke: big solid pixels curling up and out, thinning away by the end.
      const delay = rand01(n, i, 190) * 0.25;
      const k = (t - 0.12 - delay) / 0.7;
      if (k <= 0 || k >= 1) continue;
      const a = rand01(n, i, 191) * Math.PI * 2 + k * 2.2;
      const r = 3 + 4 * rand01(n, i, 192) + k * 2;
      // A resurrection (2026-12-10): gold and cream motes instead of grave smoke.
      const mote = e.rise ? (i % 3 ? 0xf3e9d2 : RISE_COLOUR) : i % 3 ? SMOKE_COLOUR : 0x4a3d5e;
      add(p.floorFrom[0] + Math.cos(a) * r, p.floorFrom[1] + 1 + easeOut(k) * 14, p.floorFrom[2] + Math.sin(a) * r, (e.rise ? 1.2 : 2.2) * (1 - k) + 0.4, mote, false);
    }
  } else if (e.kind === "walk" && e.how === "dash") {
    // A dash's sprint: dust kicked up behind.
    debris(p.floorFrom, p.floorFrom[1], t, 10, 10, DUST_COLOUR, 0.5, 170);
  } else if (e.kind === "down" && e.crumble) {
    // Round 2: a crumble: pale bone dust puffing up and out as the bones sink, never the fall's dark dust.
    debris([p.floorTo[0], p.floorTo[1] + 6 * (1 - t), p.floorTo[2]], p.floorTo[1], t, 30, 14, BONE_COLOUR, 0.7, 141);
    shell([p.floorTo[0], p.floorTo[1] + 4, p.floorTo[2]], t, 18, 6, 0xd8d0c0, 0.7, 142);
  } else if (e.kind === "down") {
    if (t > 0.45) debris([p.floorTo[0], p.floorTo[1] + 1, p.floorTo[2]], p.floorTo[1], (t - 0.45) / 0.55, 18, 16, DUST_COLOUR, 0.6, 140);
  }
  return out;
}

/** An impact's light flash (a point light the board moves there), or none. */
export function effectLight(e: AnimEvent, t: number, p: EffectPlaces): EffectLight | undefined {
  const flash = (t0: number, len: number) => (t < t0 ? 0 : Math.max(0, 1 - (t - t0) / len));
  if (e.kind === "shot" || e.kind === "melee" || e.kind === "hit") {
    if (e.kind === "hit" && e.look.style === "mark") return undefined;
    const I = e.kind === "hit" ? IMPACT.hit : IMPACT[e.kind];
    if (e.kind !== "hit" && e.outcome === "miss" && !e.blocked) return undefined;
    const s = flash(I, 0.3) * (e.kind === "shot" ? 1 : 0.6);
    const colour = e.kind !== "hit" && e.blocked ? SHIELD_COLOUR : e.look.style === "swing" ? HIT_COLOUR : e.look.colour;
    return s > 0 ? { at: p.to, colour, strength: s } : undefined;
  }
  if (e.kind === "area") {
    const T0 = e.look.style === "blast" ? 0.3 : 0;
    const s = flash(T0, 0.5);
    const at = p.floorAt ?? p.floorFrom;
    return s > 0 ? { at: [at[0], at[1] + 8, at[2]], colour: e.look.style === "healring" ? HEAL_COLOURS[0] : e.look.colour, strength: s } : undefined;
  }
  if (e.kind === "heal") {
    const s = Math.sin(Math.PI * Math.min(1, t / 0.8)) * 0.7;
    return s > 0 ? { at: [p.floorTo[0], p.floorTo[1] + 10, p.floorTo[2]], colour: e.look.colour || HEAL_COLOURS[0], strength: s } : undefined;
  }
  if (e.kind === "status" && (e.look.style === "shield" || e.look.style === "blink")) {
    const s = flash(e.look.style === "shield" ? 0.45 : 0, 0.4) * 0.6;
    return s > 0 ? { at: [p.floorFrom[0], p.floorFrom[1] + 9, p.floorFrom[2]], colour: e.look.colour, strength: s } : undefined;
  }
  return undefined;
}

/**
 * A unit's standing looks from its effects (arena v2's `effects`, by `kind`: packages/shared ARENA_EFFECTS): vanished
 * (`hidden`: drawn dim and sparkling), shielded (`shield`: a ring of light), pinned (a stake at its feet), chilled (frost
 * round its base), marked (a red reticle over it), elixir (a golden glow at its base). Unknown kinds are none of these.
 */
export interface StandingLooks { vanished: boolean; shielded: boolean; pinned: boolean; chilled: boolean; marked: boolean; elixir: boolean; lifetap: boolean; bubble: boolean; guarded: boolean }
export function statusLooks(u: { effects?: readonly { kind: string }[] } | unknown): StandingLooks {
  const kinds = new Set(((u as { effects?: unknown }).effects as { kind?: unknown }[] | undefined ?? []).flatMap((x) => (x && typeof x.kind === "string" ? [x.kind] : [])));
  return {
    vanished: kinds.has("hidden"), shielded: kinds.has("shield"), pinned: kinds.has("pinned"),
    chilled: kinds.has("chilled"), marked: kinds.has("mark"), elixir: kinds.has("elixir"),
    lifetap: kinds.has("lifetap"), // 2026-12-09: Life Tap waiting on its hit: a thin green glow at its feet
    bubble: kinds.has("bubble"), guarded: kinds.has("guarded"), // 2026-12-10, the Warden's Bubble and Guard
  };
}

/**
 * A unit's facing (arena v2's backstab: `facing`, a HEX_DIRECTIONS index) as the direction it faces and the hex behind
 * it (shared backHex); undefined while it faces no way.
 */
export function facingOf(u: { q: number; r: number; facing?: number }): { dir: Hex; behind: Hex } | undefined {
  if (u.facing === undefined || !HEX_DIRECTIONS[u.facing]) return undefined;
  const behind = backHex(u);
  return behind ? { dir: HEX_DIRECTIONS[u.facing], behind } : undefined;
}

// ---------------------------------------------------------------- REDUCE MOTION (the board's own switch)

/** Where this device remembers the arena's REDUCE MOTION switch: "reduce" or "full"; unset, the browser's setting. */
export const ARENA_MOTION_KEY = "commons.arena.motion";
type MotionStore = Pick<Storage, "getItem" | "setItem">;
/** Reduced motion: the switch's word when set, else the browser's prefers-reduced-motion. */
export function readReducedMotion(store: MotionStore | undefined, prefersReduce: boolean): boolean {
  let saved: string | null = null;
  try { saved = store?.getItem(ARENA_MOTION_KEY) ?? null; } catch { /* storage blocked */ }
  return saved === "reduce" ? true : saved === "full" ? false : prefersReduce;
}
export function writeReducedMotion(store: MotionStore | undefined, reduce: boolean): void {
  try { store?.setItem(ARENA_MOTION_KEY, reduce ? "reduce" : "full"); } catch { /* storage blocked: this page only */ }
}

// ---------------------------------------------------------------- the fight camera

/** How much the camera leans in toward an exchange: eased in, held, eased out; nothing under reduced motion. */
export const CAMERA_EASE_MS = 260;
/** The camera holds on an exchange this long after it ends before easing back (a chain of blows keeps it there). */
export const CAMERA_HOLD_MS = 320;

/** The camera's lean toward its goal this frame: `w` moved toward `goal` with an ease of CAMERA_EASE_MS. */
export function cameraWeight(w: number, goal: number, dtMs: number): number {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / (CAMERA_EASE_MS / 3));
  const next = w + (goal - w) * k;
  return Math.abs(next - goal) < 0.002 ? goal : next;
}
