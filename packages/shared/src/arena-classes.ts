// What: the arena's hero classes as DATA (docs/HEX-ARENA-SPEC.md "Arena v2", 2026-12-06): one entry a class, in one
// place, each with its numbers, its token (16x16 sprite, ring colour, who drew it), its basic attack, its TWO abilities
// and its bonus action (each ability: what it targets, its cooldown or uses, its numbers in `nums`, and the rule it
// runs), and the bot rule that plays it in the balance runs and the tests. The effects abilities leave on units (Raise
// Shield, Vanish, Pinned, Chilled, Mark, Elixir) are data here too, each with the one hook it changes.
// Why: the owner (12/6): "every class have some special abilities... at least two more classes up ASAP"; then "a bunch of
// different classes so there's a lot of diversity in party composition"; then the abilities he named himself (Raise
// Shield, Intercept, Vanish, Backstab, an area blast, the cleric's three heals) and "each class gets two abilities (plus
// its basic attack and its bonus action)". So a class is an entry, not engine code: adding a seventh is one entry in
// HERO_CLASSES (and its key in ARENA_HEROES), its rule tests, a migration widening table_seats.hero's CHECK, and nothing in
// the engine's core (packages/shared arena.ts).
// How: this file imports only TYPES from arena.ts; the engine hands every rule and bot an `ArenaApi` (its own strike,
// heal, effects, shove, swap, area, extra move, and the bot helpers), so there is no import cycle and no rule reaches
// into the engine. An ability's numbers live in its `nums` (range, radius, damage, die...): its rule reads them from
// there, so retuning one is an edit here (and its `words`, written by hand).
// How to tell it works: test/arena-v2.test.ts (every ability on a fixed-dice board, the bots in seeded games on every
// map at 1 to 5 heroes), test/arena.test.ts (the sprites, the text board), test/arena-balance.test.ts (the sims).
// What makes it stale: a class added or retuned (its entry and its tests), a new kind of effect hook (the engine reads
// EffectDef's hooks in strike, canStrike and monsterPlan), the Necromancer (a unit added mid-fight: engine work).
import { bossSpecialName } from "./arena/bosses/index.js"; // data only: the boss rules import types (and hex math) alone
import type { ArenaLegal, ArenaState, ArenaUnit, Draw, Hex, SummonSpec, UnitStats } from "./arena.js";

/** The heroes a seat may pick, in the cards' order. Adding a class: its key here AND its entry in HERO_CLASSES. */
export const ARENA_HEROES = ["knight", "rogue", "wizard", "cleric", "alchemist", "ranger", "necromancer", "warden"] as const;
export type HeroKind = (typeof ARENA_HEROES)[number];

// ---------------------------------------------------------------- the engine's hands, given to every rule and bot

export interface StrikeOptions {
  /** The ability's key, named on the roll's line ("with Volley"). */
  ability?: string;
  /** Added to the d20's bonus. */
  toHit?: number;
  /** The hit's damage instead of the attacker's own (before a crit doubles it). */
  damage?: number;
  /** Added to the hit's damage (before a crit doubles it). */
  plusDamage?: number;
}
export interface StrikeResult { hit: boolean; down: boolean; target: number }

export interface ArenaApi {
  draw: Draw;
  dist(a: Hex, b: Hex): number;
  /** Sight between two hexes on this arena's map. */
  sees(s: ArenaState, a: Hex, b: Hex): boolean;
  /** The tile at a hex can be stood on (floor, door, water). */
  open(s: ArenaState, h: Hex): boolean;
  /** The active unit on a hex, if any. */
  at(s: ArenaState, h: Hex): number | undefined;
  active(u: ArenaUnit): boolean;
  stats(u: Pick<ArenaUnit, "kind">): UnitStats;
  /** Active units of a side, by number. */
  side(s: ArenaState, side: "hero" | "monster"): number[];
  canStrike(s: ArenaState, a: number, t: number, from?: Hex): boolean;
  targetsFrom(s: ArenaState, a: number, from?: Hex): number[];
  /** One d20 attack roll (a hit's damage, effects, Raise Shield's block, Backstab, the down and the tally all applied). */
  strike(s: ArenaState, a: number, t: number, o?: StrikeOptions): StrikeResult;
  /** One heal roll: 1d`die` + `plus`, never past full. */
  heal(s: ArenaState, h: number, t: number, die: number, plus: number, ability?: string): void;
  /**
   * Put an effect on `holder`, given by `by` (the same kind from anyone is replaced, never stacked). `turns`, for an
   * effect that lasts the holder's own turns: how many of the holder's next turns it lasts (default 1), so `turns: 4` on
   * the Knight's own turn covers the monsters' next 4 rounds and ends at the end of its 4th turn from now (card #24: the
   * end of the turn it was put on does not count). `pool`, for an absorbing effect (the Warden's Bubble): the damage it
   * can take before it is gone.
   */
  addEffect(s: ArenaState, holder: number, kind: string, by: number, turns?: number, pool?: number): void;
  /**
   * 2026-12-10 (the Warden's Resurrection): the fallen hero `unit` stands again as itself with `hp`, its cooldowns and
   * spent uses as they were; its turns come back from the next round.
   */
  resurrect(s: ArenaState, unit: number, by: number, ability: string, hp: number): void;
  /** Shove `t` one hex straight away from `from`, when that hex is open and empty (no class uses it now). */
  shove(s: ArenaState, from: number, t: number): void;
  /** Swap two units' hexes, logged as one `swap` entry (both units, both hexes). */
  swap(s: ArenaState, a: number, b: number, ability: string): void;
  /** One more move this turn: `reach` absent, a walk at the hero's speed; set, a jump to an open hex within it in sight. */
  grantMove(s: ArenaState, how: string, reach?: number): void;
  /** Log an ability that rolls nothing. */
  note(s: ArenaState, unit: number, ability: string, target?: number): void;
  /**
   * Log an area effect before its rolls (card #23, for the animations): who cast it, the ability, its centre hex, its
   * radius in hexes, and every unit it catches, by number.
   */
  area(s: ArenaState, unit: number, ability: string, centre: Hex, radius: number, hit: readonly number[]): void;
  /**
   * 2026-12-09, a unit added mid-fight (the Necromancer): a new unit on the caster's side, standing on the fallen `of`'s
   * hex, driven by its caster (`control: "caster"`: activate, and once at the end of each of the caster's turns while
   * `acts` lasts) or by a player (`control: "player"`: it takes `of`'s slot in the order). Its unit number.
   */
  summon(s: ArenaState, spec: SummonSpec): number;
  /** One activation of a caster-driven summon: it claws a foe in reach (lowest HP, then lowest number), else guards. */
  activate(s: ArenaState, unit: number): void;
  /** A summon falls apart (down, logged as a crumble). */
  crumble(s: ArenaState, unit: number): void;
  // The bots' helpers.
  legal(s: ArenaState): ArenaLegal;
  /** Move (throws on a refusal: a bot bug). */
  move(s: ArenaState, me: number, to: Hex): void;
  /** Act, an ability or attack/heal/wait (throws on a refusal). */
  act(s: ArenaState, me: number, action: string, target?: number): void;
  /** The simple hero's move: only when nothing is in reach; to the first hex with a target, else nearer the nearest monster. */
  simpleMove(s: ArenaState, me: number): void;
  /** The lowest HP, then the lower number. */
  weakest(s: ArenaState, ts: readonly number[]): number;
}

// ---------------------------------------------------------------- abilities and effects

export type AbilityNums = Readonly<Record<string, number>>;
export interface AbilityDef {
  /** What arena_act takes as `action` (lowercase, one word; unique across every class). */
  key: string;
  name: string;
  kind: "action" | "bonus";
  /** What it does, in one line (the text board, the hero cards, the web's buttons' titles). Edit with `nums`. */
  words: string;
  /** Usable again this many of the hero's own turns later. */
  cooldown?: number;
  /**
   * Card #24: when the cooldown starts counting: "use" (the default: from the turn it was used) or "expiry" (from the end
   * of the effect it puts up, `nums.turns` later: Raise Shield is 4 rounds up, then 6 down, so the engine sets 4 + 6).
   */
  cooldownFrom?: "use" | "expiry";
  /** Uses a fight. */
  uses?: number;
  /** Only before the hero moves this turn (no class uses it now; the engine checks it). */
  beforeMove?: boolean;
  /** Its numbers (range, radius, damage, die, plus, turns...): the rule reads them here, so retuning is an edit here. */
  nums: AbilityNums;
  /** Unit numbers it may target now; leave out for an ability with no target. */
  targets?(api: ArenaApi, s: ArenaState, me: number, n: AbilityNums): number[];
  /**
   * An area ability (card #24): the units it would catch centred on `target` (its rule uses the same list), so a reader
   * can PREVIEW them before it is used (legal.abilities[].preview, the text board, the web's aim step).
   */
  area?(api: ArenaApi, s: ArenaState, me: number, target: number, n: AbilityNums): number[];
  /** Carry it out (its target already checked). */
  run(api: ArenaApi, s: ArenaState, me: number, target: number | undefined, n: AbilityNums): void;
}

/**
 * When an effect ends: "giver", at the start of its giver's next turn; "own", at the end of the holder's turn, after as
 * many of its NEXT turns as the effect's `turns` says (1 when absent: Pinned, the target's next turn; one put on the
 * holder during its own turn doesn't count that turn: card #24).
 */
export type EffectLasts = "giver" | "own";
export interface EffectDef {
  kind: string;
  /** In words on the board. */
  name: string;
  lasts: EffectLasts;
  /** Added to the to-hit of an attack made BY the holder. */
  toHitBy?: number;
  /** Added to the to-hit of a hero's attack ON the holder. */
  toHitOn?: number;
  /** Added to the damage of a hit BY the holder. */
  damageBy?: number;
  /** The holder's speed for its move. */
  speed?(sp: number): number;
  /** Monster attacks on a hero next to the holder land on the holder (no class uses it now; the engine keeps the hook). */
  guards?: true;
  /**
   * Raise Shield (the owner, 12/6): an attack that would hit the holder rolls one more server d20, and this or more
   * blocks it (11: 50%). The block die is logged on the attack (`block`) and rides on its line as a second face.
   */
  block?: number;
  /** Monsters can't target the holder (Vanish). */
  untargetable?: true;
  /** The holder's own attack ends it (Vanish). */
  breaksOnAttack?: true;
  /**
   * 2026-12-09 (the Necromancer's Life Tap): a hit the holder lands that deals damage heals the holder this much (from
   * the damage actually dealt; never past full), logged as a heal by the effect's giver. `endsOnHit`: that first hit
   * uses it up (a miss leaves it).
   */
  healOnHit?(dealt: number): number;
  endsOnHit?: true;
  /**
   * 2026-12-10 (the Warden's Bubble): the effect takes a hit's damage first, from its `pool` (ArenaEffect.pool); what is
   * left gets through; at 0 it is gone. The attack's entry carries `absorbed`.
   */
  absorbs?: true;
  /**
   * 2026-12-10 (the Warden's Guard): the first hit from the other side that lands on the holder lands on the effect's
   * giver instead (a miss or a block doesn't use it); then it is gone. No hexes change (not the Knight's Intercept).
   */
  takesHitFor?: true;
  /** 2026-12-17 (the bosses): added to the holder's defence (Rattled, Ringing, Exposed), read through statsIn. */
  defense?: number;
  /** 2026-12-17: the holder's next turn goes by (Dazed): the boss engine skips it. */
  skipsTurn?: true;
}

export const ARENA_EFFECTS: Readonly<Record<string, EffectDef>> = Object.freeze({
  shield: { kind: "shield", name: "shield raised (each hit: a d20, 11+ blocks it)", lasts: "own", block: 11 },
  hidden: { kind: "hidden", name: "vanished (monsters can't target it; its own attack ends it)", lasts: "own", untargetable: true, breaksOnAttack: true },
  pinned: { kind: "pinned", name: "pinned (can't move on its next turn)", lasts: "own", speed: () => 0 },
  chilled: { kind: "chilled", name: "chilled (next move 2 shorter)", lasts: "own", speed: (sp: number) => Math.max(1, sp - 2) },
  mark: { kind: "mark", name: "marked (heroes +2 to hit it)", lasts: "giver", toHitOn: 2 },
  elixir: { kind: "elixir", name: "elixir (+1 to hit)", lasts: "giver", toHitBy: 1 },
  // The owner's Life Tap (12/9, as corrected 09:05): the holder's next hit before the end of its next turn heals it a
  // quarter of the damage it dealt, rounded up, at most 3; then it is gone.
  lifetap: { kind: "lifetap", name: "life tapped (its next hit heals it a quarter of the damage, rounded up, at most 3)", lasts: "own", healOnHit: (dealt: number) => Math.min(3, Math.ceil(dealt / 4)), endsOnHit: true },
  // The owner's Warden (12/10, card #12): Bubble absorbs a quarter of the holder's max HP until the Warden's next turn;
  // Guard sends the holder's next hit to the Warden until the Warden's next turn.
  bubble: { kind: "bubble", name: "bubbled (the bubble takes damage first)", lasts: "giver", absorbs: true },
  guarded: { kind: "guarded", name: "guarded (its next hit lands on its guard)", lasts: "giver", takesHitFor: true },
  // The bosses' own (2026-12-17, card #8; arena/boss.ts): each lasts the boss's own turns.
  dazed: { kind: "dazed", name: "DAZED (loses its next turn, armour down, heroes +2 to hit it)", lasts: "own", skipsTurn: true, toHitOn: 2 },
  rattled: { kind: "rattled", name: "rattled (defence 2 lower)", lasts: "own", defense: -2 },
  cracked: { kind: "cracked", name: "cracked (its armour is down)", lasts: "own" },
  ringing: { kind: "ringing", name: "ringing (defence 4 lower)", lasts: "own", defense: -4 },
  exposed: { kind: "exposed", name: "exposed (defence 2 lower)", lasts: "own", defense: -2 },
});

/** An area's catch: every active unit within `radius` of `centre`'s hex (`side`: that side only). */
function caught(api: ArenaApi, s: ArenaState, centre: Hex, radius: number, side?: "hero" | "monster"): number[] {
  // A side's catch leaves summoned units out (2026-12-09: Healing Circle never heals a skeleton); no side catches all.
  return s.units.flatMap((u, i) => (api.active(u) && api.dist(u, centre) <= radius && (!side || (u.side === side && !u.summon)) ? [i] : []));
}
/** Active units within `range` of `me` that it can see, on a side. */
function inSight(api: ArenaApi, s: ArenaState, me: number, range: number, side: "hero" | "monster"): number[] {
  const m = s.units[me];
  return api.side(s, side).filter((i) => api.dist(s.units[i], m) <= range && api.sees(s, m, s.units[i]));
}
const hurt = (api: ArenaApi, s: ArenaState, i: number, frac = 1) => s.units[i].hp < api.stats(s.units[i]).hp * frac;
const frac = (api: ArenaApi, s: ArenaState, i: number) => s.units[i].hp / api.stats(s.units[i]).hp;
const has = (s: ArenaState, i: number, kind: string) => (s.units[i].effects ?? []).some((e) => e.kind === kind);
const ready = (s: ArenaState, me: number, key: string) => (s.units[me].cooldowns?.[key] ? false : true);
const usable = (api: ArenaApi, s: ArenaState, me: number, key: string) => api.legal(s).abilities.some((a) => a.key === key);
const targetsOf = (api: ArenaApi, s: ArenaState, key: string) => api.legal(s).abilities.find((a) => a.key === key)?.targets ?? [];

// ---------------------------------------------------------------- the classes

export interface HeroClass {
  key: HeroKind;
  stats: UnitStats;
  /** Its token: 16 rows of 16 palette letters (sprite.ts), and its ring's palette letter (in its art). */
  sprite: readonly string[];
  colour: string;
  /** Who drew the token, and who designed the class. */
  credit: string;
  /** The basic attack's name in words ("Firebolt"), and its id on the log (`action`, card #23); absent: "attack". */
  attackName?: string;
  attackAction?: string;
  /** A passive rule in words, when it has one (the Rogue's Backstab, the Cleric's Heal). */
  passive?: string;
  /** Its two abilities and its bonus action (attack, heal and wait are the core actions). The Cleric's bonus is one of its two. */
  abilities: readonly AbilityDef[];
  /** In words: how the bot plays it (the balance runs, the spec's table). */
  botRule: string;
  /** The bot: plays the whole turn through `api` (moves, a bonus, then exactly one action). */
  bot(api: ArenaApi, s: ArenaState, me: number): void;
}

/** The simple hero's action: attack the weakest in reach, else wait. */
function attackOrWait(api: ArenaApi, s: ArenaState, me: number): void {
  const now = api.legal(s).attack;
  if (!now.length) return api.act(s, me, "wait");
  api.act(s, me, "attack", api.weakest(s, now));
}
/** Monsters next to unit `i`. */
const besides = (api: ArenaApi, s: ArenaState, i: number) => api.side(s, "monster").filter((m) => api.dist(s.units[m], s.units[i]) === 1);

const KNIGHT: HeroClass = {
  key: "knight",
  // HP 18 -> 15 and defence 15 -> 14 (2026-12-10, the solo run test/arena-solo.test.ts): the owner, after playing it, "a
  // knight can clear solo every single arena by itself". Alone it won 86% (the next class 79%, the median 40%): its 18 HP
  // and Second Wind outlasted every roster at 1.4 damage taken a round. 14 / 14 was measured first (67% alone); the
  // owner picked 15 / 14 (72% alone). The shield and Second Wind are untouched (the owner's 50%).
  stats: { name: "Knight", role: "the tank: Raise Shield blocks half the hits, Intercept swaps it in for a friend", hp: 15, speed: 3, defense: 14, attack: 4, damage: 5, reach: 1, init: 0 },
  // Drawn by Ren ("Lamplit Five", 4XDMS26A); picked by Jason 12/5 (the pixel contest).
  sprite: [
    ".....krrrk..kwk.", ".....kgggrk.kgk.", "....kggggmk.kgk.", "....kmkkkmk.kgk.", "....kgggggk.kgk.", "kkkkkgmgmgk.kgk.",
    "ggggggbbbggkkgk.", "gbbgbbnanbbkaaak", "gaagbbnnnbbbssk.", "gbbgbbnnnbbkkak.", "gbbgddadddddkk..", "ggggkbbbbbkk....",
    "kggkkggkggk.....", ".kk.kggkggk.....", "...knnnknnnk....", "....kkk.kkk.....",
  ],
  colour: "b",
  credit: "art: Ren (Lamplit Five); class: the Commons (v1); Raise Shield and Intercept named by the owner (12/6)",
  abilities: [
    {
      // The owner (12/6): "Raise Shield: 50% chance to block each attack for the next 4 turns", with a cooldown.
      // Its cooldown counts from the shield's EXPIRY (card #24): 4 rounds up, then 6 before it can be raised again.
      key: "shield", name: "Raise Shield", kind: "action", cooldown: 6, cooldownFrom: "expiry", nums: { turns: 4, block: 11 },
      words: "for the next 4 rounds (until the end of your 4th turn from now), each attack that would hit you rolls a d20 more, and 11 or more blocks it (50%); ready again 6 turns after it drops",
      run(api, s, me, _t, n) { api.addEffect(s, me, "shield", me, n.turns); api.note(s, me, "shield"); },
    },
    {
      // The owner (12/6): "Intercept: swap places with an ally within N hexes; both units trade spots".
      key: "intercept", name: "Intercept", kind: "action", cooldown: 2, nums: { range: 3 },
      words: "swap places with a hero within 3 hexes: you take its hex, it takes yours",
      targets: (api, s, me, n) => api.side(s, "hero").filter((h) => h !== me && api.dist(s.units[h], s.units[me]) <= n.range),
      run(api, s, me, t) { api.swap(s, me, t!, "intercept"); },
    },
    {
      key: "secondwind", name: "Second Wind", kind: "bonus", uses: 1, nums: { die: 6, plus: 2 },
      words: "heal yourself 1d6 + 2, once a fight",
      targets: (api, s, me) => (hurt(api, s, me) ? [me] : []),
      run(api, s, me, _t, n) { api.heal(s, me, me, n.die, n.plus, "secondwind"); },
    },
  ],
  botRule: "Second Wind at 8 HP or less. Intercept a hero within 3 at half HP or less with a monster next to it, when the knight has 6 HP more. Raise Shield when it has none up and 2 or more monsters are within 2. Otherwise the simple hero.",
  bot(api, s, me) {
    if (s.units[me].hp <= 8 && usable(api, s, me, "secondwind")) api.act(s, me, "secondwind", me);
    const save = targetsOf(api, s, "intercept").filter((h) => frac(api, s, h) <= 0.5 && besides(api, s, h).length && s.units[me].hp >= s.units[h].hp + 6)
      .sort((a, b) => frac(api, s, a) - frac(api, s, b) || a - b)[0];
    if (save !== undefined && usable(api, s, me, "intercept")) return api.act(s, me, "intercept", save);
    const close = api.side(s, "monster").filter((m) => api.dist(s.units[m], s.units[me]) <= 2).length;
    if (!has(s, me, "shield") && close >= 2 && usable(api, s, me, "shield")) return api.act(s, me, "shield");
    api.simpleMove(s, me);
    attackOrWait(api, s, me);
  },
};

const ROGUE: HeroClass = {
  key: "rogue",
  stats: { name: "Rogue", role: "fast; Backstab +4 damage from the hex behind a monster; Vanish, Dash", hp: 12, speed: 5, defense: 13, attack: 5, damage: 4, reach: 1, init: 3, backstab: 4 },
  // Drawn by Ziggy, redrawn by her 12/5 21:16 for dark tiles (a 1-px silver rim); Jason's pick (pixel-contest/ziggy-rogue-v2.txt).
  sprite: [
    ".......gg.......", "......gnng......", ".....gnnnng.....", "....gnnnnnng....", "....gnssssng....", "....gnesesng....",
    "...gnnnnnnnng...", "..gnnnnnnnnnng..", "..gnnmmmmmmnns..", "..gnnmmmmmmnng..", "..gnnmmmmmmnng..", "..gnnnaaaannng..",
    "...gnnnnnnnng...", "...gnnnnnnnng...", "....dddddddd....", "....kkkkkkkk....",
  ],
  // Its ring stays leaf though its art is night and silver: silver is the Lost Walker's, and leaf keeps the hoods apart.
  colour: "l",
  credit: "art: Ziggy; class: the Commons (v1); Vanish and Backstab named by the owner (12/6)",
  // The owner (12/6): Backstab, bonus damage from the hex BEHIND a monster. It replaces v1's flank (+2 when another hero
  // stood next to the target): one rule, not two. A monster faces the way it last stepped or last struck (ArenaUnit.facing).
  passive: "Backstab: +4 damage when it attacks a monster from the hex behind it (the hex opposite the way the monster faces)",
  abilities: [
    {
      // The owner (12/6): "Vanish: can't be targeted for 2 turns"; attacking breaks it (his ruling, 08:51).
      key: "vanish", name: "Vanish", kind: "action", cooldown: 5, nums: { turns: 2 },
      words: "you vanish for 2 rounds: monsters can't target you until the end of your second turn from now; your own attack ends it",
      run(api, s, me, _t, n) { api.addEffect(s, me, "hidden", me, n.turns); api.note(s, me, "vanish"); },
    },
    {
      key: "dash", name: "Dash", kind: "bonus", cooldown: 2, nums: {},
      words: "one more move this turn, up to your speed",
      run(api, s, me) { api.grantMove(s, "dash"); api.note(s, me, "dash"); },
    },
  ],
  botRule: "Vanish when ready at 5 HP or less with a monster next to it. With nothing in reach and Dash ready: Dash first. Each move goes to a lit hex behind a monster when there is one (Backstab), else the simple hero's. Attacks the monster it stands behind, else the weakest in reach; else waits.",
  bot(api, s, me) {
    if (s.units[me].hp <= 5 && besides(api, s, me).length && usable(api, s, me, "vanish")) return api.act(s, me, "vanish");
    const step = () => {
      const l = api.legal(s);
      const back = l.moves.find((m) => m.behind?.length);
      if (back && !l.attack.some((t) => l.behindNow?.includes(t))) return api.move(s, me, back);
      api.simpleMove(s, me);
    };
    const l = api.legal(s);
    if (!l.attack.length && usable(api, s, me, "dash")) { api.act(s, me, "dash"); step(); }
    step();
    const now = api.legal(s);
    if (!now.attack.length) return api.act(s, me, "wait");
    const back = now.attack.filter((t) => now.behindNow?.includes(t));
    api.act(s, me, "attack", back.length ? back[0] : api.weakest(s, now.attack));
  },
};

const WIZARD: HeroClass = {
  key: "wizard",
  stats: { name: "Wizard", role: "fragile; Firebolt from 4 hexes with sight, Fireburst, Frost Ray, Blink", hp: 10, speed: 3, defense: 11, attack: 5, damage: 4, reach: 4, init: 0 },
  // Drawn by Scout ("The Last Train Company", 67NHPG4G); picked by Jason 12/5.
  sprite: [
    "........kkk.....", ".......kppnk....", "..kk...kpnk.....", ".kcck.kppnk.....", "kcyck.kpppkk....", ".kcckkppprpnkk..",
    "..kdkknnnnnnnk..", "..kdkkksksskk...", "..kdk.kgwwgk....", "..kdkkpggkk.....", "..kskkpnnppk....", "..kdkppcnnppk...",
    "..kdkpnnnppnk...", "..kdkppnnpppnk..", "..kdkpnkwnkpnk..", "..kkkkkkkkkkkk..",
  ],
  colour: "p",
  credit: "art: Scout (The Last Train Company); class: the Commons (v1); the area blast asked for by the owner (12/6)",
  attackName: "Firebolt",
  attackAction: "firebolt",
  abilities: [
    {
      key: "burst", name: "Fireburst", kind: "action", cooldown: 3, nums: { range: 4, radius: 1, damage: 3 },
      words: "centred on a monster within 4 in sight: every monster within 1 hex of it takes one roll, 3 damage a hit; heroes are never caught",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "monster"),
      area: (api, s, _me, t, n) => caught(api, s, s.units[t], n.radius, "monster"),
      run(api, s, me, t, n) {
        const hit = caught(api, s, s.units[t!], n.radius, "monster");
        api.area(s, me, "burst", s.units[t!], n.radius, hit);
        for (const i of hit) if (api.active(s.units[i])) api.strike(s, me, i, { ability: "burst", damage: n.damage });
      },
    },
    {
      key: "frost", name: "Frost Ray", kind: "action", cooldown: 2, nums: { damage: 2 },
      words: "an attack in your reach; a hit does 2 and chills the target: its next move is 2 hexes shorter (at least 1)",
      targets: (api, s, me) => api.targetsFrom(s, me),
      run(api, s, me, t, n) {
        const r = api.strike(s, me, t!, { ability: "frost", damage: n.damage });
        if (r.hit && !r.down) api.addEffect(s, r.target, "chilled", me);
      },
    },
    {
      key: "blink", name: "Blink", kind: "bonus", cooldown: 2, nums: { reach: 3 },
      words: "one more move this turn: a jump to any open hex within 3 that you can see, over water, pits and units",
      run(api, s, me, _t, n) { api.grantMove(s, "blink", n.reach); api.note(s, me, "blink"); },
    },
  ],
  botRule: "Blink away when a monster stands next to it (to the hex farthest from every monster that keeps a target in reach). Moves as the simple hero. Fireburst when ready and a centre catches 2 or more monsters. Frost Ray, when ready, a monster in reach that no hero stands next to (the nearest a hero). Otherwise Firebolt the weakest.",
  bot(api, s, me) {
    const near = (h: Hex) => Math.min(...api.side(s, "monster").map((m) => api.dist(h, s.units[m])));
    if (near(s.units[me]) <= 1 && usable(api, s, me, "blink")) {
      api.act(s, me, "blink");
      const opts = api.legal(s).moves;
      const to = opts.filter((m) => m.targets.length).sort((a, b) => near(b) - near(a) || a.cost - b.cost)[0]
        ?? opts.slice().sort((a, b) => near(b) - near(a))[0];
      if (to) api.move(s, me, to);
    }
    api.simpleMove(s, me);
    const best = targetsOf(api, s, "burst").map((c) => ({ c, n: caught(api, s, s.units[c], 1, "monster").length })).sort((a, b) => b.n - a.n || a.c - b.c)[0];
    if (best && best.n >= 2) return api.act(s, me, "burst", best.c);
    const heroes = api.side(s, "hero");
    const free = targetsOf(api, s, "frost").filter((m) => !heroes.some((h) => api.dist(s.units[h], s.units[m]) === 1))
      .sort((a, b) => Math.min(...heroes.map((h) => api.dist(s.units[h], s.units[a]))) - Math.min(...heroes.map((h) => api.dist(s.units[h], s.units[b]))) || a - b);
    if (free.length) return api.act(s, me, "frost", free[0]);
    attackOrWait(api, s, me);
  },
};

const CLERIC: HeroClass = {
  key: "cleric",
  // The owner (12/6): the healer gets THREE heals: Heal (close, a fair amount: its action-level basic), Healing Word (far,
  // a little: its bonus) and Healing Circle (every hurt ally round it, lightly: an action with a cooldown).
  stats: { name: "Cleric", role: "the healer: Heal 1d6+2 next to it, Healing Word from afar, Healing Circle for everyone near", hp: 14, speed: 3, defense: 14, attack: 3, damage: 3, reach: 1, init: 0, heal: { die: 6, plus: 2 } },
  // Drawn by Ren ("Lamplit Five", 4XDMS26A); picked by Jason 12/5.
  sprite: [
    "......kkk.......", ".....kwwwk...k..", "....kwwwwwk.kmk.", "....kaayaakkmmmk", "...kgsssssgkmgmk", "...kgsksksgkmmmk",
    "..kkgsssssgkkdk.", ".kakgggggggkkdk.", "kakwwwwywwwwsdk.", ".kskwwwawwwkkdk.", "kykkyyyyyyykkdk.", ".k.kwwwwwwwkkdk.",
    "..kwwwwwwwwwkdk.", "...kwwwwwwwk.k..", "..kgggggggggk...", "...kkkkkkkkk....",
  ],
  colour: "w",
  credit: "art: Ren (Lamplit Five); class: the Commons (v1); the three heals named by the owner (12/6)",
  passive: "Heal (an action): 1d6 + 2 to itself or a hero next to it",
  abilities: [
    {
      key: "healingword", name: "Healing Word", kind: "bonus", cooldown: 2, nums: { range: 5, die: 4, plus: 0 },
      words: "1d4 to a hurt hero within 5 that you can see (you too)",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "hero").filter((h) => hurt(api, s, h)),
      run(api, s, me, t, n) { api.heal(s, me, t!, n.die, n.plus, "healingword"); },
    },
    {
      key: "circle", name: "Healing Circle", kind: "action", cooldown: 3, nums: { radius: 2, die: 4, plus: 0 },
      words: "every hurt hero within 2 of you (you too) heals 1d4, one roll each",
      targets: (api, s, me, n) => (caught(api, s, s.units[me], n.radius, "hero").some((h) => hurt(api, s, h)) ? [me] : []),
      area: (api, s, me, _t, n) => caught(api, s, s.units[me], n.radius, "hero").filter((h) => hurt(api, s, h)),
      run(api, s, me, _t, n) {
        const hit = caught(api, s, s.units[me], n.radius, "hero").filter((h) => hurt(api, s, h));
        api.area(s, me, "circle", s.units[me], n.radius, hit);
        for (const h of hit) api.heal(s, me, h, n.die, n.plus, "circle");
      },
    },
  ],
  botRule: "Healing Word the most hurt hero in reach at half HP or less. Healing Circle when ready with 2 or more heroes within 2 at three quarters or less. Heal a hero next to it at half HP or less. Otherwise the simple hero.",
  bot(api, s, me) {
    const words = targetsOf(api, s, "healingword").filter((h) => frac(api, s, h) <= 0.5).sort((a, b) => frac(api, s, a) - frac(api, s, b) || a - b);
    if (words.length) api.act(s, me, "healingword", words[0]);
    const ring = caught(api, s, s.units[me], 2, "hero").filter((h) => frac(api, s, h) <= 0.75);
    if (ring.length >= 2 && usable(api, s, me, "circle")) return api.act(s, me, "circle", me);
    const low = api.legal(s).heal.filter((h) => frac(api, s, h) <= 0.5);
    if (low.length) return api.act(s, me, "heal", low[0]);
    api.simpleMove(s, me);
    attackOrWait(api, s, me);
  },
};

const ALCHEMIST: HeroClass = {
  key: "alchemist",
  stats: { name: "Alchemist", role: "throws vials 3 hexes with sight; Fire Flask hits everyone in the blast, Elixir, Quaff", hp: 11, speed: 3, defense: 12, attack: 4, damage: 3, reach: 3, init: 0 },
  // Drawn by the arena v2 builder for Ren (2026-12-06; the pixel contest had no Alchemist): goggles with sky lenses
  // over a hood of brown hair, a tan apron over an umber coat, two sky vials on the belt, a glowing sky flask in hand.
  sprite: [
    "................", "....kkkkkkk.....", "...khhhhhhhk....", "...khhhhhhhk....", "...kacahacak....", "...ksssssssk....",
    "....ksssssk.....", "...kddkkkddk....", "..kddtttttddk.k.", "..kddtttttddkkgk", "..kddtttttdkscck", "..kddtttttddkcck",
    "..kdcdtttdcdkkk.", "...kddkkddk.....", "...khhk.khhk....", "...kkk..kkk.....",
  ],
  colour: "c",
  credit: "art: drawn for Ren by the arena v2 builder; class: Ren (the class contest, 2CSJ5T9S); Elixir the coordinator's pick (12/6)",
  attackName: "Vial",
  attackAction: "vial",
  abilities: [
    {
      key: "flask", name: "Fire Flask", kind: "action", nums: { range: 3, radius: 1, damage: 2 },
      words: "centred on a unit within 3 in sight: every unit within 1 hex of it, heroes and you too, takes one roll at +4, 2 damage a hit",
      targets: (api, s, me, n) => s.units.flatMap((u, i) => (api.active(u) && api.dist(u, s.units[me]) <= n.range && api.sees(s, s.units[me], u) ? [i] : [])),
      area: (api, s, _me, t, n) => caught(api, s, s.units[t], n.radius),
      run(api, s, me, t, n) {
        const hit = caught(api, s, s.units[t!], n.radius);
        api.area(s, me, "flask", s.units[t!], n.radius, hit);
        for (const i of hit) if (api.active(s.units[i])) api.strike(s, me, i, { ability: "flask", damage: n.damage });
      },
    },
    {
      key: "elixir", name: "Elixir", kind: "action", cooldown: 2, nums: { range: 3, die: 4, plus: 0 },
      words: "thrown to a hero within 3 in sight (you too): it heals 1d4 and gets +1 to hit until your next turn",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "hero"),
      run(api, s, me, t, n) { api.heal(s, me, t!, n.die, n.plus, "elixir"); api.addEffect(s, t!, "elixir", me); },
    },
    {
      key: "quaff", name: "Quaff", kind: "bonus", uses: 2, nums: { die: 4, plus: 2 },
      words: "heal yourself 1d4 + 2 (2 a fight)",
      targets: (api, s, me) => (hurt(api, s, me) ? [me] : []),
      run(api, s, me, _t, n) { api.heal(s, me, me, n.die, n.plus, "quaff"); },
    },
  ],
  botRule: "Quaff at 5 HP or less. Moves as the simple hero. Fire Flask at the centre whose blast holds 2 or more monsters and at least 2 more monsters than heroes (itself counted; Ren's contest rule). Else Elixir, when ready, the most hurt hero in reach at three quarters or less with a monster next to it. Else attacks the weakest in reach, else waits.",
  bot(api, s, me) {
    if (s.units[me].hp <= 5 && usable(api, s, me, "quaff")) api.act(s, me, "quaff", me);
    api.simpleMove(s, me);
    let best: { c: number; m: number; h: number } | undefined;
    for (const c of targetsOf(api, s, "flask")) {
      const got = caught(api, s, s.units[c], 1);
      const m = got.filter((i) => s.units[i].side === "monster").length;
      const h = got.length - m;
      if (m < 2 || m - h < 2) continue;
      if (!best || m - h > best.m - best.h || (m - h === best.m - best.h && m > best.m)) best = { c, m, h };
    }
    if (best) return api.act(s, me, "flask", best.c);
    const pal = targetsOf(api, s, "elixir").filter((h) => frac(api, s, h) <= 0.75 && besides(api, s, h).length).sort((a, b) => frac(api, s, a) - frac(api, s, b) || a - b)[0];
    if (pal !== undefined) return api.act(s, me, "elixir", pal);
    attackOrWait(api, s, me);
  },
};

const RANGER: HeroClass = {
  key: "ranger",
  stats: { name: "Ranger", role: "shoots 5 hexes with sight; Pinning Shot, Volley, Mark Target", hp: 12, speed: 4, defense: 12, attack: 4, damage: 3, reach: 5, init: 1 },
  // Drawn by Ren ("Lamplit Five", 4XDMS26A); picked by Jason 12/5 (FNV-1a 586e74e7).
  sprite: [
    "......kk....k...", ".....kddk..kyk..", "....kdtddk.kgyk.", "..kkdtddddkkg.yk", ".kordssssdkkg.yk", ".kdkdskskdkkg.yk",
    ".kdkdssssdogggyk", "..kffffffffsgksk", "..kfttddttfkg.yk", "..kfttddttkkg.yk", "..kfddddddkkg.yk", "...kttttttkkgyk.",
    "....khkkhk.kyk..", "....khkkhk..k...", "...kddkkddk.....", "....kk..kk......",
  ],
  // Skin: the forest of its cloak is the Hookman's ring; skin is in its art and no other kind's.
  colour: "s",
  credit: "art: Ren (Lamplit Five); class: Scout (the class contest, A2VNRS0A); Volley the coordinator's pick (12/6)",
  attackName: "Shot",
  attackAction: "shot",
  abilities: [
    {
      key: "pin", name: "Pinning Shot", kind: "action", nums: { damage: 1 },
      words: "an attack in your reach whose hit does 1 and pins the target: it can't move on its next turn (it can still strike what it reaches)",
      targets: (api, s, me) => api.targetsFrom(s, me),
      run(api, s, me, t, n) {
        const r = api.strike(s, me, t!, { ability: "pin", damage: n.damage });
        if (r.hit && !r.down) api.addEffect(s, r.target, "pinned", me);
      },
    },
    {
      key: "volley", name: "Volley", kind: "action", cooldown: 3, nums: { range: 5, radius: 1, damage: 2 },
      words: "centred on a monster within 5 in sight: every monster within 1 hex of it takes one roll, 2 damage a hit; heroes are never hit",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "monster"),
      area: (api, s, _me, t, n) => caught(api, s, s.units[t], n.radius, "monster"),
      run(api, s, me, t, n) {
        const hit = caught(api, s, s.units[t!], n.radius, "monster");
        api.area(s, me, "volley", s.units[t!], n.radius, hit);
        for (const i of hit) if (api.active(s.units[i])) api.strike(s, me, i, { ability: "volley", damage: n.damage });
      },
    },
    {
      key: "mark", name: "Mark Target", kind: "bonus", nums: { range: 5 },
      words: "a monster within 5 that you can see: every hero's attack on it gets +2 to hit until your next turn",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "monster"),
      run(api, s, me, t) { api.addEffect(s, t!, "mark", me); api.note(s, me, "mark", t); },
    },
  ],
  botRule: "Moves as the simple hero, then Marks the weakest monster in reach. Volley when ready and a centre catches 2 or more monsters. Pinning Shot a monster in reach that could reach a hero next turn and isn't next to one yet (Scout's rule), hardest hitter first. Otherwise Shot the weakest, else wait.",
  bot(api, s, me) {
    api.simpleMove(s, me);
    const ts = api.legal(s).attack;
    if (ts.length && usable(api, s, me, "mark")) api.act(s, me, "mark", api.weakest(s, ts));
    const best = targetsOf(api, s, "volley").map((c) => ({ c, n: caught(api, s, s.units[c], 1, "monster").length })).sort((a, b) => b.n - a.n || a.c - b.c)[0];
    if (best && best.n >= 2) return api.act(s, me, "volley", best.c);
    const heroes = api.side(s, "hero");
    const d = (m: number) => Math.min(...heroes.map((h) => api.dist(s.units[h], s.units[m])));
    const pin = targetsOf(api, s, "pin").filter((m) => { const st = api.stats(s.units[m]); return d(m) > st.reach && d(m) <= st.speed + st.reach; })
      .sort((a, b) => api.stats(s.units[b]).damage - api.stats(s.units[a]).damage || d(a) - d(b) || a - b);
    if (pin.length) return api.act(s, me, "pin", pin[0]);
    attackOrWait(api, s, me);
  },
};

// The Necromancer (2026-12-09, ticket d-20261209-084536): Scout's 12/6 design with the crew's and the owner's changes
// (the owner said yes in Ren's Place, 08:40-08:46). Its two actions add a unit mid-fight through the engine's one hook
// (ArenaApi.summon). 2026-12-11, the owner after a test game ("I should be able to cast it every turn if there's a dead
// body available"; "No I don't think we need to cap it"): Borrow Bones has no once-a-fight limit and no cap on how many
// of its skeletons stand, and the one-skeleton-slot rule (12/9) is gone with it: Raise Ally no longer crumbles a Borrow
// Bones skeleton, and Borrow Bones works while a player's skeleton stands. Each body still comes back once (raisedBefore).
/**
 * A fallen unit that has been raised before (by anyone) stays down. 2026-12-10, the one rule between Raise Ally and the
 * Warden's Resurrection: A BODY COMES BACK ONCE. A hero raised as a skeleton (standing or fallen again) is never
 * resurrected; a hero resurrected before (and fallen again) is never raised nor resurrected again.
 */
const raisedBefore = (s: ArenaState, i: number) => s.units[i]?.resurrected !== undefined || s.units.some((u) => u.summon?.of === i);
/** A fallen unit `me` could raise: down (not gone), never raised, within `range` in sight, its hex walkable and empty. */
function corpses(api: ArenaApi, s: ArenaState, me: number, range: number, side: "hero" | "monster", from: Hex = s.units[me]): number[] {
  const m = from;
  return s.units.flatMap((u, i) => (
    u.down && !u.out && !u.summon && u.side === side && !raisedBefore(s, i) && api.dist(u, m) <= range && api.sees(s, m, u)
      && api.open(s, u) && api.at(s, u) === undefined ? [i] : []
  ));
}

const NECROMANCER: HeroClass = {
  key: "necromancer",
  stats: { name: "Necromancer", role: "fragile caster at 3 hexes; raises the fallen: Borrow Bones a foe's, Raise Ally a friend's", hp: 12, speed: 3, defense: 12, attack: 4, damage: 4, reach: 3, init: 0 },
  // The Grim Reaper: Scout's 32x32 (mint outline, the owner's pick 12/9; src/necromancer-32.json) reduced to 16x16, the eyes
  // and the scythe's curve redrawn by hand. The site palette has no mint: leaf stands in for it (forest for the softer
  // mint low on the right), night and plum for the robe, silver and slate for the blade, umber for the shaft.
  sprite: [
    ".lll............", ".ldllllllll.....", ".ldggggggggll...", ".ldmmmmmmmmggl..", ".ldlllpppllllmgl", ".ld.lpppppl.lml.",
    ".ld.lnkkknl.lgl.", ".ld.lnlklnl..l..", ".ld.lnkkknl.....", ".lwwwnnnnnnl....", ".ldnnnpnnnpnl...", ".ldnnnpnnnpnnf..",
    ".ldnnpnnnnnpnnf.", ".ldnnpnnnnnnpnnf", ".ldkkkkkkkkkkkkf", ".lllllffffffffff",
  ],
  // Its ring (Ren, 12/9): forest, in its art (the softer mint), SHARED with the Hookman's on the coordinator's word: no free
  // palette letter reads on the dark floor (night was invisible); a hero vs a one-map monster, round base vs hex base.
  colour: "f",
  attackName: "Grave Bolt",
  attackAction: "gravebolt",
  credit: "art: Scout's 32x32 Grim Reaper (mint outline; the owner's pick, 12/9), reduced to 16x16 by the Necromancer builder; class: Scout (12/6), Raise Ally, Life Tap and Grave Bolt the owner's (12/9)",
  abilities: [
    {
      // Scout's, changed 12/9: the skeleton swings the turn it is raised (on the raise), and once more at the end of the
      // Necromancer's next turn, then crumbles; or sooner, at 0 HP or when the Necromancer goes down. HP 6 since 2026-12-23
      // (the owner: "one-shotted as soon as they're resurrected"; units.ts has the numbers); before that HP 4 (1 in Scout's
      // design; the owner's word after the Necro test game, 12/9 14:50).
      // 2026-12-11 (the owner): any turn a body is in reach, no uses, no cap; a body comes back once (corpses).
      key: "bones", name: "Borrow Bones", kind: "action", nums: { range: 3, acts: 1 },
      words: "any turn, raise a fallen monster within 3 in sight as a skeleton on its hex (6 HP, defence 11, speed 5, Claw +3 for 2): now and at the end of your next turn it walks up to 5 hexes toward the nearest foe it can reach and claws a foe next to it, then crumbles. Each body rises once",
      targets: (api, s, me, n) => corpses(api, s, me, n.range, s.units[me].side === "hero" ? "monster" : "hero"),
      run(api, s, me, t, n) {
        const k = api.summon(s, { kind: "skeleton", by: me, of: t!, ability: "bones", control: "caster", acts: n.acts, withCaster: true });
        api.activate(s, k);
      },
    },
    {
      // The owner's (12/9): a fallen friend back as a skeleton its own player plays, Jump and Claw only.
      key: "raise", name: "Raise Ally", kind: "action", uses: 1, nums: { range: 3 },
      words: "once a fight, a fallen hero within 3 in sight rises on its hex as a skeleton its own player plays (10 HP, defence 11, Jump 3, Claw +3 for 2) until destroyed",
      targets: (api, s, me, n) => corpses(api, s, me, n.range, s.units[me].side),
      run(api, s, me, t) {
        const fallen = s.units[t!];
        api.summon(s, { kind: "risen", by: me, of: t!, ability: "raise", control: "player", name: fallen.name, ...(fallen.member ? { member: fallen.member } : {}) });
      },
    },
    {
      // The owner's bonus (Ren's Place 12/9 09:05, corrected the same hour): an ally within 3 in sight (a hero or either
      // skeleton) or, since the owner's word at 11:02 ("Cast on him self"), the Necromancer itself: its next hit before the
      // end of its next turn heals it a quarter of the damage dealt, rounded up, at most 3 (ARENA_EFFECTS.lifetap). No
      // cooldown; a new tap refreshes, never stacks. On itself it is put on during its own turn, so it lasts through its
      // next turn too (`fresh`): it pays on its own next hit.
      key: "lifetap", name: "Life Tap", kind: "bonus", nums: { range: 3 },
      words: "yourself or an ally within 3 in sight (a hero or a skeleton): its next hit before the end of its next turn heals it a quarter of the damage, rounded up, at most 3",
      targets: (api, s, me, n) => [me, ...allies(api, s, me)].filter((i) => i === me || (api.dist(s.units[i], s.units[me]) <= n.range && api.sees(s, s.units[me], s.units[i]))),
      run(api, s, me, t) { api.addEffect(s, t!, "lifetap", me); api.note(s, me, "lifetap", t); },
    },
  ],
  botRule: "Life Tap, every turn, the ally most likely to hit this round: one next to a monster, the hardest hitter first; with none, itself. Raise Ally whenever an ally is down and in range. Otherwise Borrow Bones on the corpse nearest a monster that stands next to a hero; else on a corpse next to a monster within 2 of a hero (itself counted), else on a corpse next to itself while a monster is within 2. Otherwise, with a monster next to it, steps back to the lit hex farthest from the monsters (up to 3) that keeps a target in reach (kiting); else moves as the simple hero; then Grave Bolts the weakest in reach, else waits.",
  bot(api, s, me) {
    const foes = api.side(s, s.units[me].side === "hero" ? "monster" : "hero");
    const tap = targetsOf(api, s, "lifetap");
    const next = (i: number) => foes.some((m) => api.dist(s.units[m], s.units[i]) === 1);
    // The owner (11:02): itself only when no ally is a better target (none next to a monster).
    const close = tap.filter((i) => i !== me && next(i));
    const pick = close.length ? close.sort((a, b) => api.stats(s.units[b]).damage - api.stats(s.units[a]).damage || a - b)[0]
      : tap.includes(me) ? me : undefined;
    if (pick !== undefined && usable(api, s, me, "lifetap")) api.act(s, me, "lifetap", pick);
    const raise = () => {
      const fallen = targetsOf(api, s, "raise");
      if (fallen.length) { api.act(s, me, "raise", fallen[0]); return true; }
      const threats = foes.filter((m) => api.side(s, "hero").some((h) => api.dist(s.units[h], s.units[m]) === 1));
      const bones = targetsOf(api, s, "bones");
      if (threats.length && bones.length) {
        const near = (c: number) => Math.min(...threats.map((m) => api.dist(s.units[c], s.units[m])));
        api.act(s, me, "bones", bones.slice().sort((a, b) => near(a) - near(b) || a - b)[0]);
        return true;
      }
      // Ren's balance pass (12/9, step a): a solo or isolated Necromancer also raises on a corpse next to a monster within 2
      // of an ally (itself counted), else on a corpse next to itself while a monster is within 2 of it.
      const pals = [me, ...api.side(s, "hero")];
      const close = foes.filter((m) => pals.some((h) => api.dist(s.units[h], s.units[m]) <= 2));
      const byFoe = bones.filter((c) => close.some((m) => api.dist(s.units[c], s.units[m]) === 1));
      const byMe = close.length ? bones.filter((c) => api.dist(s.units[c], s.units[me]) === 1) : [];
      const pick = [...byFoe, ...byMe][0];
      if (pick !== undefined) { api.act(s, me, "bones", pick); return true; }
      return false;
    };
    if (raise()) return;
    // Ren's balance pass (12/9, step e): kite. With a monster next to it, step back toward Grave Bolt's full reach first:
    // the lit hex farthest from every monster (up to 3) that still has a target in reach; ties the cheaper, then the order.
    const gap = (h: Hex) => Math.min(3, ...foes.map((m) => api.dist(h, s.units[m])));
    if (gap(s.units[me]) <= 1) {
      const away = api.legal(s).moves.filter((m) => m.targets.length && gap(m) > 1)
        .sort((a, b) => gap(b) - gap(a) || a.cost - b.cost)[0];
      if (away) api.move(s, me, away);
    }
    api.simpleMove(s, me);
    if (raise()) return;
    attackOrWait(api, s, me);
  },
};

// The Warden (2026-12-10, card #12): the owner's design ("a sword-and-shield warrior that can bubble allies to help
// absorb damage and has a resurrection spell"; "it heals a percentage, let's say 25% to start with. I think the shields
// are the same, 25%"; the third ability "on guard or protection, where you can tank one hit for the nearest ally to you
// or an ally within one square that you select"). Base numbers from Ren's 12/5 class-contest Warden, tuned by the sims.
/** A quarter (the owner's 25%) of a hero's max HP, rounded up. */
const share = (api: ArenaApi, s: ArenaState, i: number, pct: number) => Math.ceil((api.stats(s.units[i]).hp * pct) / 100);
/** Resurrection's numbers (its bot also reads the range to walk a fallen hero into reach). */
const REZ: AbilityNums = Object.freeze({ range: 3, pct: 25 });

const WARDEN: HeroClass = {
  key: "warden",
  stats: { name: "Warden", role: "sword and shield for the others: Bubble a friend, Guard the one beside you, Resurrection once a fight", hp: 16, speed: 3, defense: 14, attack: 4, damage: 4, reach: 1, init: 0 },
  // Drawn by the Warden's builder for Ren (2026-12-10): a silver helm with a gold band, a cream tabard with a gold cross,
  // a sky kite shield with a gold cross on the left, a sword held up on the right (amber guard, gold pommel), slate boots.
  sprite: [
    "......kkkk...k..", ".....kggggk.kgk.", ".....kgaagk.kgk.", ".....ksesek.kgk.", ".....kssssk.kgk.", "..kkk.kwwk..kgk.",
    ".kcackwwwwwkkgk.", "kccacckwwawwkgk.", "kcaaackwwawwkgk.", "kccacckwwwwwkgk.", "kccacckddddkyyyk", ".kcackwwwwwksdk.",
    "..kck.kwwwwkkak.", "...k..kwkkwk.k..", "......kmk.kmk...", "......kkk.kkk...",
  ],
  // Its ring (silver, the plate of its helm): SHARED with the Lost Walker's, as the Necromancer's is with the Hookman's
  // (no palette letter is free that reads on the dark floor; a hero vs a one-map monster, a round base vs a hex base).
  colour: "g",
  credit: "art: drawn for Ren by the Warden builder; class: Ren (the class contest's Warden, 12/5), Bubble, Guard and Resurrection the owner's (12/10)",
  abilities: [
    {
      // The owner (12/10): "a resurrection spell", "it heals a percentage, let's say 25% to start with".
      key: "resurrect", name: "Resurrection", kind: "action", uses: 1, nums: REZ,
      words: "once a fight, a fallen hero within 3 in sight stands again as itself on its hex with a quarter of its HP (rounded up); its cooldowns and uses stay as they were, and its turns come back from the next round. A body comes back once: never one a Necromancer raised",
      targets: (api, s, me, n) => corpses(api, s, me, n.range, s.units[me].side),
      run(api, s, me, t, n) { api.resurrect(s, t!, me, "resurrect", share(api, s, t!, n.pct)); },
    },
    {
      // The owner (12/10): "on guard or protection, where you can tank one hit for the nearest ally to you or an ally
      // within one square that you select". No place swap (that is the Knight's Intercept).
      key: "guard", name: "Guard", kind: "action", nums: { range: 1 },
      words: "a hero next to you: until your next turn, the next hit that lands on it lands on you instead (a miss doesn't use it up); nobody moves",
      targets: (api, s, me, n) => api.side(s, "hero").filter((h) => h !== me && api.dist(s.units[h], s.units[me]) <= n.range),
      run(api, s, me, t) { api.addEffect(s, t!, "guarded", me); api.note(s, me, "guard", t); },
    },
    {
      // The owner (12/10): "bubble allies to help absorb damage", "the shields are the same, 25%".
      key: "bubble", name: "Bubble", kind: "bonus", nums: { range: 2, pct: 25 },
      words: "a hero within 2 in sight (not you): a bubble that takes damage first, up to a quarter of that hero's max HP (rounded up), until your next turn",
      targets: (api, s, me, n) => inSight(api, s, me, n.range, "hero").filter((h) => h !== me),
      run(api, s, me, t, n) { api.addEffect(s, t!, "bubble", me, undefined, share(api, s, t!, n.pct)); api.note(s, me, "bubble", t); },
    },
  ],
  botRule: "Resurrection on a fallen hero in reach (walking to a hex that puts one in reach first, when it can). Bubble (the bonus) the hero in reach with a monster next to it, the lowest HP share first, before and after its move. Guard a hero next to it with a monster next to that hero at half HP or less while the Warden has more HP, or any such hero when nothing is in its own reach. Otherwise the simple hero.",
  bot(api, s, me) {
    const rez = () => {
      const t = targetsOf(api, s, "resurrect");
      if (!t.length) return false;
      api.act(s, me, "resurrect", t[0]);
      return true;
    };
    const bubble = () => {
      if (!usable(api, s, me, "bubble")) return;
      const t = targetsOf(api, s, "bubble").filter((h) => !has(s, h, "bubble") && besides(api, s, h).length)
        .sort((a, b) => frac(api, s, a) - frac(api, s, b) || a - b)[0];
      if (t !== undefined) api.act(s, me, "bubble", t);
    };
    if (rez()) return;
    bubble();
    // A fallen hero it could bring back from a hex it can walk to: go there.
    if (!s.units[me].used?.resurrect) {
      const to = api.legal(s).moves.filter((m) => corpses(api, s, me, REZ.range, "hero", m).length).sort((a, b) => a.cost - b.cost)[0];
      if (to) { api.move(s, me, to); if (rez()) return; }
    }
    api.simpleMove(s, me);
    bubble();
    if (rez()) return;
    const mine = s.units[me].hp;
    const reachNow = api.legal(s).attack.length > 0;
    const guard = targetsOf(api, s, "guard").filter((h) => besides(api, s, h).length && !has(s, h, "guarded")
      && (!reachNow || (frac(api, s, h) <= 0.5 && mine > s.units[h].hp)))
      .sort((a, b) => frac(api, s, a) - frac(api, s, b) || a - b)[0];
    if (guard !== undefined) return api.act(s, me, "guard", guard);
    attackOrWait(api, s, me);
  },
};

/** The Necromancer's allies other than itself: active units of its side, summons included (Life Tap's reach). */
const allies = (api: ArenaApi, s: ArenaState, me: number) =>
  s.units.flatMap((u, i) => (i !== me && u.side === s.units[me].side && api.active(u) ? [i] : []));

/** Every class, by key (the order of ARENA_HEROES). */
export const HERO_CLASSES: Readonly<Record<HeroKind, HeroClass>> = Object.freeze({
  knight: KNIGHT, rogue: ROGUE, wizard: WIZARD, cleric: CLERIC, alchemist: ALCHEMIST, ranger: RANGER, necromancer: NECROMANCER, warden: WARDEN,
});

/** Every ability of every class, by key (keys are unique across classes; test/arena-v2.test.ts holds them so). */
export const ARENA_ABILITIES: Readonly<Record<string, AbilityDef & { cls: HeroKind }>> = Object.freeze(Object.fromEntries(
  ARENA_HEROES.flatMap((k) => HERO_CLASSES[k].abilities.map((a) => [a.key, { ...a, cls: k }])),
));
export const ARENA_ABILITY_KEYS: readonly string[] = Object.freeze(Object.keys(ARENA_ABILITIES));
/** An ability's name ("Raise Shield"), a boss's special's ("Cairnfall"), or the key back when there is none such. */
export const abilityName = (key: string): string => ARENA_ABILITIES[key]?.name ?? bossSpecialName(key) ?? key;
/** Silence an unused helper warning in strict builds (ready is kept for bots that check a cooldown without legal). */
void ready;
