// What: the hex arena's game (docs/HEX-ARENA-SPEC.md, the research folder's people-and-agents-platform/HEX-ARENA-SPEC.md;
// PLAN "Added 2026-12-04 (Jason, TG 37180...)": the hex arenas (a family member's idea)). Pure functions, no I/O: the hex math (axial
// coordinates, distance, the line between two hexes, sight), the premade maps (The Flooded Hall, the default; since
// 2026-12-05 the arena contest's four: The Cairn Field, The Last Stop at Elsewhere, The Bellfounder's Floor, The Ashen
// Stacks, each with its author, its blurb and its own roster), the four heroes and the monsters by role (the contest
// added the Lost Walker, the Hookman and the Cinder), pathing (the cheapest path through water, round walls and pits,
// past your own side), the monster rule (nearest hero; move; attack if able), a turn (move up to your speed, then
// ATTACK, HEAL or WAIT), the rounds, win and lose, and the arena as plain text for an agent (as chess's board.text) with
// its legal moves.
// Why: the API (apps/api/src/tabletop/arena.ts) and the web's mock mode (apps/web/src/api/mock-arena.ts) run this same
// code, so a move the page lights is a move the server takes, and the rules are tested once, here (test/arena.test.ts).
// Chance comes in through `draw(n)` (a whole number from 0 to n - 1): the API passes the play core's playRandomInt
// (crypto, injectable in tests only), the mock crypto.getRandomValues, a test a fixed list.
// How state changes: the functions that play (startArena, moveHero, actHero, exitHeroes) change the state they are given
// and append to its log; a caller that must keep the old one passes a copy (cloneArena). Every refusal is a sentence from
// ARENA_SENTENCES, returned, never thrown, so the API answers it as a 4xx and the mock shows it the same way.
// How to tell it works: `npm test -w packages/shared` (test/arena.test.ts: the hex math, sight's symmetry, pathing and
// its costs, every monster role, the turn order, a whole game to a win and to a loss, the text board; every map's build
// rules and its seeded bot games; test/arena-golden.test.ts: seeded games' text, log, lines and dice order, byte for byte).
// What makes it stale: an editor or a level shelf (maps move to the database), the contest maps' twists (fallen cairns,
// the two bells, the humming bell, the fire and tomes: each needs engine work), campaigns (a stage carries its map and
// roster), new actions (spells, items), fog of war (the text and the view would need a reader).
//
// The 2026-12-07 split (a pure refactor, the owner's "Yes" for the weekly patch, before boss phases and campaigns are
// built on it): the one 1,700-line arena.ts became this folder, its code moved verbatim, one part a file:
//   hex.ts         hex math                         maps.ts      tiles, the five maps, tileAt, sight
//   units.ts       monster kinds, unit stats, limits sentences.ts the refusals and notices
//   state.ts       the state, a unit, its facing     events.ts    the log entries, the log, the stored lines
//   pathing.ts     occupancy, costs, reach, speed    combat.ts    strike, heal, walk, action ids
//   turns.ts       startArena, the turn, monsters    hero-turn.ts MOVE, ACT, the kit, a hero leaving, END
//   legal.ts       what the turn allows              engine-api.ts the classes' ArenaApi, one bot turn
//   view.ts        the view, the requests            words.ts     names, rolls, the tally, a log entry in words
//   text.ts        the text board for an agent
// This index is the public surface, the same names the single file exported (src/arena.ts re-exports it, so every
// importer is unchanged); a helper one part lends another (log, strike, walk, nextTurn...) is exported from its file
// but NOT from here (test/arena-golden.test.ts holds the export names to the single file's).
export { HEX_DIRECTIONS, hexDistance, hexKey, hexLine, neighbours, sameHex, type Hex } from "./hex.js";
export {
  ARENA_MAPS, ARENA_MAP_KEYS, ARENA_TILES, ASHEN_STACKS, BELLFOUNDERS_FLOOR, CAIRN_FIELD, DEFAULT_ARENA_MAP, FLOODED_HALL,
  LAST_STOP, TILE_CHAR, TILE_CHARS, TILE_COST, axialToOffset, blocksSight, isArenaMapKey, lineOfSight, mapHexes,
  offsetToAxial, tileAt, PARTY_SCALING, scaledMonsterHp, type ArenaMap, type ArenaMapKey, type ArenaTile, type PartySize,
} from "./maps.js";
export { ARENA_LIMITS, ARENA_MONSTERS, ARENA_SUMMONS, UNIT_STATS, isHeroKind, type ArenaUnitKind, type MonsterKind, type SummonKind, type UnitStats } from "./units.js";
export { ARENA_SENTENCES } from "./sentences.js";
export {
  ARENA_STATUSES, FACING_WORDS, backHex, cloneArena, currentUnit, isActive, isNpc, isSurvivor, mapOf, maxHpOf, npcLabel, statsOf, unitHex, type ArenaSummon,
  type ArenaEffect, type ArenaHeroInput, type ArenaReason, type ArenaSide, type ArenaState, type ArenaStatus,
  type ArenaUnit, type Draw,
} from "./state.js";
export { arenaLineSystems, type ArenaLogEntry } from "./events.js";
export { jumpable, pathCosts, reachable, speedOf, type PathNode } from "./pathing.js";
export { actionId, attackActionOf, canStrike, healTargets, targetsFrom } from "./combat.js";
export { monsterPlan, runMonsters, startArena, type SummonSpec } from "./turns.js";
export {
  ARENA_ACTIONS, ARENA_CORE_ACTIONS, actHero, endArena, exitHeroes, heroOf, moveHero, unitKit,
  type ArenaAbilityState, type ArenaAction,
} from "./hero-turn.js";
export { legalFor, type ArenaAbilityOption, type ArenaLegal, type ArenaMoveOption } from "./legal.js";
export { engineApi, playBotTurn } from "./engine-api.js";
// 2026-12-10: NPC heroes (the owner's "choose a party of NPCs to play with you"), played by the same bots.
export {
  NPC_FILL, NPC_LIMITS, driveNpcs, isNpcPick, npcHeroes, npcParty, npcRole, npcRoom, npcsAgain, type NpcDrive, type NpcPick, type NpcRole,
} from "./npc.js";
export {
  arenaView, stateOfView, type ArenaActRequest, type ArenaMoveRequest, type ArenaRead, type ArenaStartRequest,
  type ArenaView,
} from "./view.js";
export {
  ARENA_NAME_MAX, arenaAbilityWords, arenaRollWords, arenaTallyWords, logWords, nameInLine, rollActor, unitLetter,
  unitWords, type ArenaRollActor, type ArenaRollFacts, type ArenaTallyFacts, type ArenaUnitNaming,
} from "./words.js";
export { arenaText, nextActive } from "./text.js";
