// What: HEX-ARENA-SPEC (docs/HEX-ARENA-SPEC.md; the research folder's people-and-agents-platform/HEX-ARENA-SPEC.md), the
// hex arena at a table: GET /tables/:tid/arena (readArena: the arena, its text board, the legal moves and actions, the
// reader's own hero), POST /tables/:tid/arena {map?} (startArenaAt: people only; since 2026-12-05 on any of the five
// maps, packages/shared ARENA_MAP_KEYS, the Flooded Hall by default), POST /tables/:tid/arena/move (arenaMove),
// POST /tables/:tid/arena/act (arenaAct: attack, heal or wait, then the monsters play), POST /tables/:tid/arena/end
// (endArenaAt: people only), and the MCP tools get_arena, arena_move and arena_act (by the table's room). The game
// itself is packages/shared arena.ts; this file only finds the arena, asks who may, runs the game, and writes.
// Why: the hex arenas (a family member's idea) (PLAN, TG 37180): one arena played start to finish at a table, the server checking every move
// and rolling every die, the monsters playing themselves, agents playing by text as they do chess.
// How it is built on what was there: every write is T2a's write runner (tabletop/service.ts writeTable): the table found
// by its short id or room (one 404 body), the verb (`post`), the body, the table buckets, then ONE transaction in LOCK
// ORDER step 3d (the line parties, the tables row FOR UPDATE, then, plainly under it, the table's newest arena row),
// the arena's lines (arena.started, arena.roll, arena.ended: unit numbers, dice and words only), the play core's turn
// notice and the audit row; after commit message.created, the notices and `game.state` (the TableView carrying the
// arena). The arena's turn number IS the table's turn_number: every turn change of the game adds one (the engine counts
// them), the start one more, an end one more; `expectTurn` on a move or an action is checked against it under the lock
// with the play core's assertTurn (two taps never act twice), the dice are the play core's playRandomInt, and the hero
// whose turn comes gets the play core's `table.turn` notice (settleTurns, then noticeTurn, the table's own subject).
// Who may: reading, anyone in the room (people and agents of any scope, as the table view: SPACES-SPEC 2.2's rule 6).
// START: a person who is seated, the GM, the room's owner or a mod; not while a T2a fight runs or an arena plays; the
// first four seats with a hero, in seat order, are the heroes. MOVE: the hero's own member, on its turn. ACT: the same;
// WAIT also the GM (or the owner and mods with no GM), for a player who walked away. END: the GM, the owner, a mod or who
// started it. A paused table refuses MOVE, ACT and START (409, T2a's sentence); END works paused.
// How it answers: T2a's common answers (401, 404 `Table not found`, 403 by the verb, 400 `Unknown field`, 429, the
// paused 409), then ARENA_SENTENCES: 404 noArena; 409 running, fightRunning, noHeroes, over, moved; 403 startWho,
// endWho, noHero, notYourTurn, onlyWait; 400 mapWord (START's map, read before who may), heroWord, hexShape, cantReach,
// actionWord, targetWhole, needTarget, notInReach, clericOnly, healWho; 409 `The turn has already moved on.` (the play
// core). Each says what to do next.
// Audit: arena.start, arena.move, arena.act, arena.end; target `table:<uuid>`; no names.
// How to tell it works: tabletop/arena.test.ts (every answer, a whole game to a win and a loss over REST, live events,
// lines, notices, an agent's text board and move), tabletop/arena-mcp.test.ts, core/lock-order.test.ts,
// core/route-table.test.ts, rooms/delete-doors.test.ts.
// NPC heroes (2026-12-10, the owner: "At the very least you should be able to choose a party of NPCs to play with you"):
// START's `npcs` fills the empty hero seats with NPCs (a class a seat, "auto", or "fill"; left out, the last arena's), held
// only in the arena's state (ArenaUnit.npc: no member, no seat row, no key, so nothing that counts people counts one).
// Every write that moves the turn (START, ACT, a hero leaving: arena-exit.ts) then plays each NPC turn that comes up with
// its class's bot (driveOn), so between writes the turn is always a played hero's or the arena is over; nobody acts for
// an NPC (409 npcTurn). Tests: tabletop/arena-npc.test.ts.
// What makes it stale: an editor or a level shelf (maps from the database, not ARENA_MAP_KEYS), the contest maps'
// twists, campaigns (an arena is a stage), T5 (an agent GM: END and the GM's WAIT for agents), new actions.
import { randomUUID } from "node:crypto";
import {
  ARENA_ACTIONS, ARENA_LIMITS, ARENA_SENTENCES as A, DEFAULT_ARENA_MAP, NPC_FILL, actHero, arenaLineSystems, arenaText, cloneArena, currentUnit,
  driveNpcs, endArena, heroOf, isArenaMapKey, isHeroKind, isNpc, isNpcPick, legalFor, moveHero, npcHeroes, npcParty, npcRoom, npcsAgain,
  startArena, type Actor, type ArenaAction, type ArenaLogEntry, type ArenaMapKey, type ArenaRead, type ArenaState, type Hex, type HeroKind,
  type NpcPick, type TableView,
} from "@commons/shared";
import { tableArenas } from "../db/schema.js";
import { HttpError } from "../errors.js";
import type { Ctx, RequestMeta } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { playRandomInt } from "../play/random.js";
import { assertTurn, readExpectTurn } from "../play/turns.js";
import { saveArena, turnHolder } from "./arena-exit.js";
import {
  assertPlaying, manages, resolve, runsTurns, seatFor, tableTarget, writeTable, type Change, type LineOut, type TableRef, type Work,
} from "./service.js";
import { arenaViewOf, partsOf, type ArenaRow } from "./view.js";

/** What each of the engine's refusals answers with: the status, then its sentence (the engine's own words). */
const STATUS: Readonly<Record<string, number>> = {
  [A.over]: 409, [A.notYourTurn]: 403, [A.moved]: 409, [A.cantReach]: 400, [A.needTarget]: 400, [A.notInReach]: 400,
  [A.clericOnly]: 400, [A.healWho]: 400,
  // Arena v2 (2026-12-06): the abilities. A wrong ability or target is the caller's (400); one not ready, used up, a second
  // bonus or Aimed Shot after a move is the turn's state (409), as `moved` is.
  [A.notYours]: 400, [A.abilityTarget]: 400, [A.actionWord]: 400, [A.notReady]: 409, [A.noUses]: 409, [A.bonusUsed]: 409, [A.beforeMove]: 409,
};
function refuse(sentence: string | null): void {
  if (sentence) throw new HttpError(STATUS[sentence] ?? 400, sentence);
}

// ---------------------------------------------------------------- reading

/** GET /tables/:tid/arena, MCP get_arena: the newest arena, the text board, the legal options, the reader's hero. */
export async function readArena(ctx: Ctx, actor: Actor, ref: TableRef): Promise<ArenaRead> {
  const f = await resolve(ctx.db, actor, ref);
  const { arena } = await partsOf(ctx.db, f.table.id);
  if (!arena) throw new HttpError(404, A.noArena);
  return readOf(arena, f.table.turnNumber, actor);
}

function readOf(row: ArenaRow, turnNumber: number, actor: Actor): ArenaRead {
  const s = row.state as ArenaState;
  const you = heroOf(s, actor);
  const legal = legalFor(s);
  return {
    arena: arenaViewOf(row, turnNumber),
    text: arenaText(s, turnNumber, you),
    ...(legal ? { legal } : {}),
    ...(you !== undefined ? { you } : {}),
    yourTurn: !!legal && you !== undefined && legal.unit === you,
  };
}

// ---------------------------------------------------------------- the lines

/** The stored lines for the log entries a write added (packages/shared arenaLineSystems); they name nobody. */
function linesOf(tableId: string, arenaId: string, s: ArenaState, added: readonly ArenaLogEntry[]): LineOut[] {
  return arenaLineSystems(tableId, arenaId, s, added).map((system) => ({ system: { ...system }, named: [] }));
}

/**
 * What a played write changes: the arena row (in the step), the turn number by the game's turn changes (plus `extra`),
 * the lines for what it added to the log, and the notice for whoever's hero holds the turn now (when the turn moved).
 */
async function played(
  w: Work, row: ArenaRow, before: ArenaState, s: ArenaState, action: string, extra = 0, added: readonly ArenaLogEntry[] = s.log.filter((e) => e.n >= before.seq),
): Promise<Change> {
  await saveArena(w.tx, w.ctx, row, s);
  const t = w.s.table;
  const ended = before.status === "playing" && s.status !== "playing";
  const delta = s.turns - before.turns + extra + (ended ? 1 : 0);
  return {
    ...(delta ? { patch: { turnNumber: t.turnNumber + delta } } : {}),
    lines: linesOf(t.shortId, row.id, s, added),
    ...(delta ? { turnTo: turnHolder(s) } : {}),
    audit: { action, target: tableTarget(t) },
  };
}

/**
 * NPC heroes (2026-12-10): after a write's own play, every NPC turn that comes up is played here, in the same
 * transaction, by its class's bot (packages/shared driveNpcs: the monsters play theirs after each, as after any hero's
 * action), until a hero somebody plays holds the turn or the arena ends; at most NPC_LIMITS.turnsPerWrite NPC turns a
 * write (then the arena ends: a guard). Returns every log entry since `fromSeq`, the NPCs' as each landed, so each roll
 * of theirs is posted as an arena line like anyone's.
 */
function driveOn(s: ArenaState, fromSeq: number): ArenaLogEntry[] {
  const added = s.log.filter((e) => e.n >= fromSeq);
  driveNpcs(s, playRandomInt, (more) => added.push(...more));
  return added;
}

/** The table's arena that is playing: 404 when it never had one, 409 when the newest is over. */
function playingArena(w: Work): ArenaRow {
  const row = w.s.arena;
  if (!row) throw new HttpError(404, A.noArena);
  if (row.status !== "playing") throw new HttpError(409, A.over);
  return row;
}

// ---------------------------------------------------------------- START

/** START's `map` (2026-12-05): one of ARENA_MAP_KEYS; left out, the Flooded Hall; anything else (null too) 400 mapWord. */
function mapOfBody(raw: unknown): ArenaMapKey {
  if (raw === undefined) return DEFAULT_ARENA_MAP;
  if (!isArenaMapKey(raw)) throw new HttpError(400, A.mapWord);
  return raw;
}

/**
 * START's `npcs` (2026-12-10): left out (undefined: the last arena's NPCs), "fill", or a list of at most
 * ARENA_LIMITS.heroesMax picks (a class or "auto"); anything else 400 npcsWord.
 */
function npcsOfBody(raw: unknown): NpcPick[] | typeof NPC_FILL | undefined {
  if (raw === undefined || raw === NPC_FILL) return raw;
  if (!Array.isArray(raw) || raw.length > ARENA_LIMITS.heroesMax || !raw.every(isNpcPick)) throw new HttpError(400, A.npcsWord);
  return raw;
}

/** START's `boss` (2026-12-17, card #8): left out, the map's boss comes when the last monster falls; false, the fight as before it; else 400. */
function bossOfBody(raw: unknown): boolean {
  if (raw === undefined) return true;
  if (typeof raw !== "boolean") throw new HttpError(400, A.bossWord);
  return raw;
}

/**
 * POST /tables/:tid/arena {map?, npcs?, boss?}: start an arena on `map` (default the Flooded Hall) with the first five seats
 * that picked a hero (people only), then (2026-12-10) the NPC heroes in the empty hero seats: `npcs` a list (one entry a
 * seat: a class or "auto"), "fill" (every empty seat auto: a balanced party), or left out (the last arena's NPCs, each
 * seated newcomer taking one's seat: packages/shared npcsAgain). Seated heroes and NPCs are at most five (409 partyFull).
 * At least one seated hero (409 noHeroes): an arena is played by somebody. An NPC first in the order plays at once.
 */
export async function startArenaAt(ctx: Ctx, actor: Actor, ref: TableRef, body: { map?: unknown; npcs?: unknown; boss?: unknown }, meta: RequestMeta): Promise<TableView> {
  return writeTable(ctx, actor, ref, "post", meta, () => ({ map: mapOfBody(body.map), npcs: npcsOfBody(body.npcs), boss: bossOfBody(body.boss) }), async (w, p) => {
    const t = w.s.table;
    if (!seatFor(w.s, w.actor) && !manages(w)) throw new HttpError(403, A.startWho);
    assertPlaying(t);
    if (w.s.arena?.status === "playing") throw new HttpError(409, A.running);
    if (t.turnEntryId) throw new HttpError(409, A.fightRunning);
    const heroes = w.s.seats.filter((x) => isHeroKind(x.hero)).slice(0, ARENA_LIMITS.heroesMax);
    if (!heroes.length) throw new HttpError(409, A.noHeroes);
    const seated = heroes.map((x) => ({ kind: x.hero as HeroKind, member: { type: x.memberType, id: x.memberId } }));
    const kinds = seated.map((x) => x.kind);
    if (Array.isArray(p.npcs) && heroes.length + p.npcs.length > ARENA_LIMITS.heroesMax) throw new HttpError(409, A.partyFull);
    const npcs = p.npcs === undefined ? npcsAgain((w.s.arena?.state as ArenaState | undefined)?.units, seated)
      : npcParty(kinds, p.npcs === NPC_FILL ? Array<NpcPick>(npcRoom(heroes.length)).fill("auto") : p.npcs, playRandomInt);
    const s = startArena([
      ...heroes.map((x) => ({ kind: x.hero as HeroKind, name: x.characterName, member: { type: x.memberType, id: x.memberId } })),
      ...npcHeroes(npcs),
    ], playRandomInt, p.map, { boss: p.boss, breather: p.boss }); // the breather comes with the boss (the owner, 2026-12-17)
    const added = driveOn(s, 1); // NPCs first in the order play at once
    const at = stamp(w.ctx);
    const [row] = await w.tx.insert(tableArenas).values({
      id: randomUUID(), tableId: t.id, map: s.map, status: s.status, state: s, startedByType: w.actor.type, startedById: w.actor.id,
      createdAt: at, finishedAt: s.status === "playing" ? null : at,
    }).returning();
    // The start is a turn change of its own (a stale expectTurn from before never lands), then the game's own.
    const empty: ArenaState = { ...s, status: "playing", turns: 0, seq: 1 };
    return played(w, row, empty, s, "arena.start", 1, added);
  });
}

// ---------------------------------------------------------------- MOVE and ACT

function hexOf(raw: unknown): Hex {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, A.hexShape);
  const { q, r, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length || !Number.isSafeInteger(q) || !Number.isSafeInteger(r)) throw new HttpError(400, A.hexShape);
  return { q: q as number, r: r as number };
}

/**
 * The caller's own hero, on its turn (403 when they have none, or it isn't its turn). An NPC's turn (2026-12-10) is
 * nobody's: 409 npcTurn (the server plays it in the write that brings it up, so a reader only meets one in a stale view).
 */
function myHeroNow(s: ArenaState, actor: Actor): number {
  const mine = heroOf(s, actor);
  if (mine === undefined) throw new HttpError(403, A.noHero);
  const now = currentUnit(s);
  if (now !== mine && now !== undefined && isNpc(s.units[now])) throw new HttpError(409, A.npcTurn);
  if (now !== mine) throw new HttpError(403, A.notYourTurn);
  return mine;
}

/** POST /tables/:tid/arena/move {to, expectTurn}: the hero whose turn it is moves (the server finds the path). */
export async function arenaMove(ctx: Ctx, actor: Actor, ref: TableRef, body: { to?: unknown; expectTurn?: unknown }, meta: RequestMeta): Promise<TableView> {
  return writeTable(ctx, actor, ref, "post", meta, () => ({ expectTurn: readExpectTurn(body.expectTurn), to: hexOf(body.to) }), async (w, p) => {
    const row = playingArena(w);
    assertPlaying(w.s.table);
    assertTurn(w.s.table.turnNumber, p.expectTurn);
    const before = row.state as ArenaState;
    const s = cloneArena(before);
    refuse(moveHero(s, myHeroNow(s, w.actor), p.to, playRandomInt));
    // 2026-12-17: a walk through a boss's fire can fell the hero and pass the turn; the NPCs next in the order then play.
    return played(w, row, before, s, "arena.move", 0, driveOn(s, before.seq));
  });
}

/**
 * POST /tables/:tid/arena/act {action, target?, expectTurn}: the hero whose turn it is attacks, heals or waits; then the
 * monsters play theirs until a hero's turn or the end. WAIT may also come from the GM (or the owner and mods while the
 * GM seat is empty) for a hero whose player walked away.
 */
export async function arenaAct(
  ctx: Ctx, actor: Actor, ref: TableRef, body: { action?: unknown; target?: unknown; expectTurn?: unknown }, meta: RequestMeta,
): Promise<TableView> {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    const expectTurn = readExpectTurn(body.expectTurn);
    if (!(ARENA_ACTIONS as readonly unknown[]).includes(body.action)) throw new HttpError(400, A.actionWord);
    if (body.target !== undefined && (!Number.isSafeInteger(body.target) || (body.target as number) < 0)) throw new HttpError(400, A.targetWhole);
    return { expectTurn, action: body.action as ArenaAction, target: body.target as number | undefined };
  }, async (w, p) => {
    const row = playingArena(w);
    assertPlaying(w.s.table);
    assertTurn(w.s.table.turnNumber, p.expectTurn);
    const before = row.state as ArenaState;
    const s = cloneArena(before);
    const now = currentUnit(s)!;
    const mine = heroOf(s, w.actor);
    let unit: number;
    if (mine !== undefined && mine === now) unit = mine;
    else if (isNpc(s.units[now])) throw new HttpError(409, A.npcTurn); // 2026-12-10: nobody acts for an NPC, the GM neither
    else if (runsTurns(w) && s.units[now]?.side === "hero") {
      if (p.action !== "wait") throw new HttpError(403, A.onlyWait);
      unit = now;
    } else unit = myHeroNow(s, w.actor); // throws: no hero, or not its turn
    if (p.target !== undefined && p.target >= s.units.length) throw new HttpError(400, p.action === "heal" ? A.healWho : A.notInReach);
    refuse(actHero(s, unit, p.action, p.target, playRandomInt));
    // The NPCs whose turns come up next play theirs now, in this write (2026-12-10).
    return played(w, row, before, s, "arena.act", 0, driveOn(s, before.seq));
  });
}

// ---------------------------------------------------------------- END

/** POST /tables/:tid/arena/end: stop the playing arena by hand (people only: the GM, the owner, a mod, who started it). */
export async function endArenaAt(ctx: Ctx, actor: Actor, ref: TableRef, meta: RequestMeta): Promise<TableView> {
  return writeTable(ctx, actor, ref, "post", meta, () => null, async (w) => {
    const row = playingArena(w);
    const starter = row.startedByType === w.actor.type && row.startedById === w.actor.id;
    if (!starter && !manages(w)) throw new HttpError(403, A.endWho);
    const before = row.state as ArenaState;
    const s = cloneArena(before);
    endArena(s);
    return played(w, row, before, s, "arena.end");
  });
}

/** MCP: the arena read after a write (the tools answer what get_arena would, with the write's effect in it). */
export async function readAfter(ctx: Ctx, actor: Actor, ref: TableRef, write: Promise<unknown>): Promise<ArenaRead> {
  await write;
  return readArena(ctx, actor, ref);
}
