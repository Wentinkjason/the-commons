// What: NPC heroes (2026-12-10, the owner: "we need to make an option where you can play with NPCs. If you don't have a
// companion you don't have real people to play with. At the very least you should be able to choose a party of NPCs to
// play with you."). An NPC is a hero unit with `npc: true` and no member (state.ts), played by its class's own bot
// (engine-api.ts playBotTurn, the same bot the balance runs and the tests' whole games use). This file:
//   - npcParty: the NPC seats START fills, each a class or "auto" (FILL: every empty seat "auto"), auto picked for a
//     balanced party from the class list itself (npcRole reads each class's numbers, so a class added to
//     arena-classes.ts is picked with no change here);
//   - npcsAgain: the last arena's NPCs for the next one, each seated person or agent who wasn't a hero in it taking an
//     NPC's seat (the NPC of their class, else the last one);
//   - npcHeroes: the NPCs as startArena's inputs ("Knight", "Knight 2": the class's name, the site's words);
//   - driveNpcs: while it is an NPC's turn, play it with the bot (the monsters then play theirs, as after any hero's
//     action), and on, until a hero someone plays holds the turn or the arena ends; at most NPC_LIMITS.turnsPerWrite
//     NPC turns (then the arena ends: a guard, never reached by a real game: 20 rounds of 5 heroes is 100 turns).
// Why: the API (tabletop/arena.ts) and the web (its START seat picker) share these rules; the bot is the sims' bot, so an
// NPC party wins as often as the sims say (test/arena-npc.test.ts holds a driven party to the plain bot loop, game for game).
// How to tell it works: test/arena-npc.test.ts; apps/api tabletop/arena-npc.test.ts.
// What makes it stale: a class role the numbers can't tell (a support class with no heal and reach 1: it reads as a
// striker), a bot that can throw on a legal state (driveNpcs makes such a turn a WAIT).
import { ARENA_HEROES, HERO_CLASSES, type HeroKind } from "../arena-classes.js";
import type { SeatMember } from "../play.js";
import { ARENA_LIMITS, isHeroKind } from "./units.js";
import { currentUnit, isNpc, type ArenaHeroInput, type ArenaState, type ArenaUnit, type Draw } from "./state.js";
import type { ArenaLogEntry } from "./events.js";
import { finish } from "./turns.js";
import { actHero } from "./hero-turn.js";
import { playBotTurn } from "./engine-api.js";

export const NPC_LIMITS = Object.freeze({
  /** The most NPC turns one write plays (driveNpcs). A real game has at most roundLimit x heroesMax hero turns. */
  turnsPerWrite: 150,
});

/** START's `npcs` value that fills every empty hero seat with an auto pick. */
export const NPC_FILL = "fill";
/** One NPC seat as START takes it: a class, or "auto" (picked for a balanced party). */
export type NpcPick = HeroKind | "auto";
export const isNpcPick = (v: unknown): v is NpcPick => v === "auto" || isHeroKind(v);

/** A class's part in a party, read from its numbers: heals (healer), reach 1 and defence 14+ (tank), reach 2+ (ranged), else striker. */
export type NpcRole = "tank" | "healer" | "ranged" | "striker";
export function npcRole(k: HeroKind): NpcRole {
  const st = HERO_CLASSES[k].stats;
  if (st.heal) return "healer";
  if (st.reach > 1) return "ranged";
  return st.defense >= 14 ? "tank" : "striker";
}
/** The roles a balanced party fills first, in this order; then whichever it has fewest of. */
const ROLE_ORDER: readonly NpcRole[] = ["tank", "healer", "ranged", "striker"];

/**
 * The NPC seats' classes: each pick as given, each "auto" the class a balanced party needs most beside `seated` (the
 * seated heroes' classes) and the other picks: the first of tank, healer, ranged, striker the party lacks, else a role
 * with a class nobody has yet (the fewest of those, then that order); within the role a class nobody has yet if one is
 * left; ties by `draw`. Picks run in order.
 */
export function npcParty(seated: readonly HeroKind[], picks: readonly NpcPick[], draw: Draw): HeroKind[] {
  const out: HeroKind[] = [];
  for (const [i, p] of picks.entries()) {
    if (p !== "auto") { out.push(p); continue; }
    // The party as it will stand: the seats, the NPCs picked so far, and the classes still to come by name.
    const party = [...seated, ...out, ...picks.slice(i + 1).filter((x): x is HeroKind => x !== "auto")];
    const count = (r: NpcRole) => party.filter((k) => npcRole(k) === r).length;
    const roles = ROLE_ORDER.filter((r) => ARENA_HEROES.some((k) => npcRole(k) === r));
    const lacking = roles.find((r) => count(r) === 0);
    // Every role there: a role with a class nobody has yet first (a second Knight is a waste while a Ranger sits out),
    // then the fewest, then the order.
    const unused = (r: NpcRole) => (ARENA_HEROES.some((k) => npcRole(k) === r && !party.includes(k)) ? 0 : 1);
    const role = lacking ?? roles.slice().sort((a, b) => unused(a) - unused(b) || count(a) - count(b) || ROLE_ORDER.indexOf(a) - ROLE_ORDER.indexOf(b))[0];
    const ofRole = ARENA_HEROES.filter((k) => npcRole(k) === role);
    const fresh = ofRole.filter((k) => !party.includes(k));
    const from = fresh.length ? fresh : ofRole;
    out.push(from[draw(from.length)]);
  }
  return out;
}

/** How many NPC seats are open beside `seated` heroes: the party is at most ARENA_LIMITS.heroesMax. */
export const npcRoom = (seated: number): number => Math.max(0, ARENA_LIMITS.heroesMax - seated);

/**
 * The last arena's NPCs for the next one (START with `npcs` left out; the web's picker starts from it): its NPC heroes'
 * classes in unit order, less one for each hero now seated whose member wasn't a hero in it (they took an NPC's seat: the
 * NPC of their class if there is one, else the last), cut to the room beside the seated heroes.
 */
export function npcsAgain(last: readonly Pick<ArenaUnit, "side" | "kind" | "npc" | "summon" | "member">[] | undefined, seated: readonly { kind: HeroKind; member: SeatMember }[]): HeroKind[] {
  if (!last) return [];
  const npcs = last.filter((u) => isNpc(u) && !u.summon && isHeroKind(u.kind)).map((u) => u.kind as HeroKind);
  const before = last.filter((u) => u.side === "hero" && !u.summon && u.member);
  const newcomers = seated.filter((h) => !before.some((u) => u.member!.type === h.member.type && u.member!.id === h.member.id));
  for (const h of newcomers) {
    if (!npcs.length) break;
    const i = npcs.lastIndexOf(h.kind);
    npcs.splice(i >= 0 ? i : npcs.length - 1, 1);
  }
  return npcs.slice(0, npcRoom(seated.length));
}

/** The NPCs as startArena's heroes: each named by its class ("Knight"; a second of a class "Knight 2"), no member. */
export function npcHeroes(kinds: readonly HeroKind[]): ArenaHeroInput[] {
  return kinds.map((k, i) => {
    const n = kinds.slice(0, i + 1).filter((x) => x === k).length;
    const name = HERO_CLASSES[k].stats.name;
    return { kind: k, name: n > 1 ? `${name} ${n}` : name, npc: true };
  });
}

/** What driveNpcs did: the NPC turns it played, and whether it hit the cap (the arena then ended). */
export interface NpcDrive { turns: number; capped: boolean }

/**
 * While it is an NPC's turn, play it: its class's bot (playBotTurn: move, bonus, action; the action ends the turn and the
 * monsters play theirs), then the next, until a hero somebody plays holds the turn or the arena is over. A bot turn that
 * throws or doesn't end its turn is finished with a WAIT. `sink` gets every log entry each NPC turn added, as it lands
 * (the log keeps only the last ARENA_LIMITS.logMax), so the caller can post them all. Past NPC_LIMITS.turnsPerWrite NPC
 * turns the arena ends ("ended"): a loop guard, never a game's way to end.
 */
export function driveNpcs(s: ArenaState, draw: Draw, sink?: (added: ArenaLogEntry[]) => void, cap: number = NPC_LIMITS.turnsPerWrite): NpcDrive {
  let turns = 0;
  for (;;) {
    const u = currentUnit(s);
    if (u === undefined || !isNpc(s.units[u])) return { turns, capped: false };
    const seq = s.seq;
    if (turns >= cap) {
      finish(s, "ended", "ended");
      sink?.(s.log.filter((e) => e.n >= seq));
      return { turns, capped: true };
    }
    const passed = s.turns;
    try {
      playBotTurn(s, draw);
    } catch {
      // A bot step the engine refused (it throws before changing anything): the NPC waits instead, below.
    }
    if (s.status === "playing" && currentUnit(s) === u && s.turns === passed) actHero(s, u, "wait", undefined, draw);
    turns++;
    sink?.(s.log.filter((e) => e.n >= seq));
  }
}
