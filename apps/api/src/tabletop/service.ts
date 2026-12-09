// What: TABLETOP-SPEC T2a (as SPACES-SPEC 2.2 changed it), the table's seats, the game master's seat and the turn order:
// the services behind GET /tables/:tid and GET /rooms/:id/table (readTable), PATCH /tables/:tid (pause and pick back
// up), the seats (take, rename, leave, unseat), the GM seat (take, hand on, clear), initiative, the hand reorder, NPCs,
// END TURN / NEXT TURN and END FIGHT, and the MCP tools get_table, take_seat and end_turn (by room id: agents know rooms).
// Why: a table is a room of kind `table`; the people (and agents) in it sit, run turns and roll, with the server keeping
// the order and rolling the initiative dice. The turn pointer, its stale check, server randomness and the "your turn"
// notice are the shared play core's (apps/api/src/play/, SPACES-SPEC 4b.3), the same pieces GAMES uses.
// Who may (the verb is the floor, checked first; the seat rules after it):
//   - Everyone in the room reads the table (people; agents of any scope: SPACES-SPEC 2.2's rule 6 for table rooms).
//   - A seat: anyone who may `post` takes one (guests too: playing is talking); an agent whose scope is `mentions` only
//     when a person seats it (2.2: "A `mentions` agent still plays only when a person seats it"). The GM, the room's
//     owner or a mod seat or unseat others. A muted agent is never seated.
//   - The GM seat (`work` to take or hand it, `post` to clear it, so a GM can always step down): taken when empty;
//     handed on by the GM, the room's owner or a mod; cleared by the GM, the owner or a mod (the kill switch). Never an
//     agent until T5's room switch (every agent: 403), never a guest.
//   - The turns: the GM, or the room's owner and mods while the GM seat is empty; END TURN also by the member whose seat
//     holds the turn. Paused, initiative, order, NPCs and turns wait (409); seats and the GM seat still change.
// How it answers (each route's own words in packages/shared TABLE_SENTENCES): 401 signed out (the route); 400 `Unknown
// field: <key>` (the route); 404 `Table not found`, one body and one query for an unknown or malformed short id, a table
// whose room is deleted and a room the caller isn't in (by room id: the room rule's `Room not found`, then `No table in
// this room yet.`); 403 by assertCan with the route's verb (mute included); 400 the body's sentences; 429 the table
// buckets (tabletop/limits.ts), counted before the transaction and refunded when the write is refused; then, under the
// table row's lock, the seat rules (403), a pause (409), a stale rev or turn (409) and the state's own refusals.
// A same-value write is a 200 with nothing written (no rev, no line, no event, no audit row).
// LOCK ORDER (core/common.ts step 3d): lockLineParties first (the room FOR KEY SHARE, then every agent the write's lines
// may name: the agents seated or in the GM seat and those the body names, actor included, FOR KEY SHARE in id order,
// then their member rows FOR SHARE), THEN the tables row FOR UPDATE (every writer of a table's seats and turns holds it,
// so they are read plainly under it), then the seat and turn rows, then insertSystemLine (the message-order lock, the
// insert), notification and audit rows. Nothing of steps 1-3 after the table row. A line that would name an agent that
// was not locked first (one seated between the read and the lock) ends the transaction and runs it again with it.
// After commit: each line's message.created (publishSystemLine), the notices (publishCreated) and `game.state`.
// Lines (ids and numbers only; chat/system-lines.ts checks every one): table.gm, table.initiative (every d20 and
// modifier, the immutable record of the roll), table.order, table.turn (names the seat whose turn it is, so an agent
// player of any scope reads it and its wait wakes), table.cleared, table.paused, table.resumed. The `table.turn`
// notification (notifications/write.ts through play/turn-notice.ts): to the member whose turn it now is, person or agent,
// one row a table (each new turn a new row with a new id, replacing the last: play/turn-notice.ts); every other unread
// one at that table is read when the turn moves on.
// Audit: table.update, table.seat, table.unseat, table.gm, table.initiative, table.order, table.npc, table.turn; targets
// `table:<uuid>` or `table:<uuid>:seat:<type>:<id>`; no names.
// How to tell it works: tabletop/table.test.ts, scope.test.ts, turns.test.ts, exits.test.ts, table-live.test.ts,
// turn-notify.test.ts, table-mcp.test.ts; core/lock-order.test.ts; core/route-table.test.ts; rooms/delete-doors.test.ts.
// 2026-12-04: the verb is asked twice, before the transaction (the cheap refusal) and again inside it on the member row
// lockLineParties reads under the room lock (runLocked passes `may`), so a caller muted, held to no-post or made a guest
// a moment before the write's transaction began is refused the same way (tabletop/table-permission-race.test.ts).
// What makes it stale: T3 (sheets; the DEX modifier for initiative), T4 (the GM agent's doc rows, the recap), T5 (the
// room's agentGm switch: TABLE_SENTENCES.agentsNoGm stops being every agent's answer; the GM tools on MCP), M1 and M3
// (their exits call dropMember), M2b (a muted person).
import { randomUUID } from "node:crypto";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  ARENA_SENTENCES, NO_TABLE_YET, TABLE_LIMITS, TABLE_SENTENCES as S, TABLE_STATUSES, isBlankText, isHeroKind, isTableModifier,
  normalShortId, sameMember, type Actor, type HeroKind, type SeatMember, type TableStatus, type TableView,
} from "@commons/shared";
import { arenaExit } from "./arena-exit.js";
import type { Db } from "../db/index.js";
import { agents, roomMembers, rooms, tables, tableSeats, tableTurns } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, requireMember, type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { MUTED, agentPerms, assertCan, type Verb } from "../core/access.js";
import { refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { BadLine, insertSystemLine, lockLineParties, publishSystemLine, systemLineOf } from "../chat/system-lines.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { assertTurn, readExpectTurn } from "../play/turns.js";
import { playRandomInt } from "../play/random.js";
import { noticeTurn, settleTurns } from "../play/turn-notice.js";
import { TABLE_AGENT, TABLE_AGENT_DAY, TABLE_OWNER_ROOM, TABLE_PERSON } from "./limits.js";
import { entryMember, removeEntries, tableTurnSubject, type Removal } from "./seats.js";
import { partsOf, publishTable, toTableView, type SeatRow, type TableRoom, type TableRow, type TableState, type TurnRow } from "./view.js";

const notFound = () => new HttpError(404, S.tableNotFound);
export const tableTarget = (t: Pick<TableRow, "id">) => `table:${t.id}`;
const seatTarget = (t: Pick<TableRow, "id">, m: SeatMember) => `table:${t.id}:seat:${m.type}:${m.id}`;
const memberOfSeat = (s: SeatRow): SeatMember => ({ type: s.memberType, id: s.memberId });

// ---------------------------------------------------------------- finding the table

export interface Found { table: TableRow; room: TableRoom; member: MemberRow }

/**
 * The table a short id names, its live room and the caller's member row, in ONE query whatever the id names (the
 * timing-twin rule): an unknown or malformed id, a deleted room and a room the caller isn't in are all null.
 */
async function byShortId(db: Db, actor: Actor, rawTid: unknown): Promise<Found | null> {
  const tid = normalShortId(rawTid);
  if (!tid) return null;
  const [row] = await db
    .select({ table: tables, room: { id: rooms.id, name: rooms.name, visibility: rooms.visibility }, member: roomMembers })
    .from(tables)
    .innerJoin(rooms, and(eq(rooms.id, tables.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, and(
      eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    ))
    .where(eq(tables.shortId, tid))
    .limit(1);
  return row ?? null;
}

/** By room id (GET /rooms/:id/table and the MCP tools): the room rule first, then `No table in this room yet.`. */
async function byRoom(db: Db, actor: Actor, roomId: string): Promise<Found> {
  const { room, member } = await requireMember(db, canonId(roomId), actor);
  if (room.kind !== "table") throw new HttpError(404, NO_TABLE_YET);
  const [table] = await db.select().from(tables).where(eq(tables.roomId, room.id)).limit(1);
  if (!table) throw new HttpError(404, NO_TABLE_YET); // a table room always has its row (one transaction); a guard only
  return { table, room: { id: room.id, name: room.name, visibility: room.visibility }, member };
}

/** How a call names its table: REST by its short id, the MCP tools by its room (agents know rooms). */
export type TableRef = { tid: string } | { roomId: string };

export async function resolve(db: Db, actor: Actor, ref: TableRef): Promise<Found> {
  if ("tid" in ref) {
    const found = await byShortId(db, actor, ref.tid);
    if (!found) throw notFound();
    return found;
  }
  return byRoom(db, actor, ref.roomId);
}

/** GET /tables/:tid, GET /rooms/:id/table, MCP get_table: the table as everyone in its room reads it. */
export async function readTable(ctx: Ctx, actor: Actor, ref: TableRef): Promise<TableView> {
  const f = await resolve(ctx.db, actor, ref);
  return toTableView({ table: f.table, room: f.room, ...(await partsOf(ctx.db, f.table.id)) });
}

// ---------------------------------------------------------------- the write machinery

export interface LineOut { system: Record<string, unknown>; named: SeatMember[] }

/** What one write changed (null from a step: a same-value write, nothing written). */
export interface Change {
  /** The tables row's new values; rev, updated_at and last_played_at are set on every change. */
  patch?: Partial<Pick<TableRow, "status" | "gmType" | "gmId" | "gmAddressed" | "round" | "turnEntryId" | "turnNumber" | "playersAddStory">>;
  lines?: LineOut[];
  /** The turn moved: the seat's member whose turn it now is, or null (an NPC's turn, or the fight ended). */
  turnTo?: SeatMember | null;
  audit: { action: string; target: string };
}

export interface Work {
  tx: Tx;
  ctx: Ctx;
  s: TableState;
  actor: Actor;
  /** The caller's member row, read again under the locks (its role and permissions as they are now). */
  me: MemberRow;
  /** A member row of this room, or null (read under the locks; FOR SHARE when the write named them). */
  memberOf: (who: SeatMember) => Promise<MemberRow | null>;
}

/** Thrown inside a write's transaction when a line names an agent that was not locked first: run it again with it. */
class NeedLock extends Error {
  constructor(readonly who: Actor) { super("tabletop: an agent to lock before the table"); }
}

const NO_SLOT: Slot = { failed: (err) => { throw err; }, done: () => {} };

/**
 * One table write counted before it is made (tabletop/limits.ts): a person in table.person (per table, keyed by its
 * room); an agent in its own per-table and per-day buckets and its owner's per-room bucket, each checked before any is
 * counted. Refunded when the write is refused (slot.failed). A Ctx without limits counts nothing.
 */
async function reserveTableWrite(ctx: Ctx, actor: Actor, roomId: string): Promise<Slot> {
  const limits = ctx.limits;
  if (!limits) return NO_SLOT;
  if (actor.type !== "agent") return limits.hit(TABLE_PERSON, limitKey({ person: actor.id, room: roomId }));
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const ownerId = row?.ownerId ?? actor.id; // a missing row isn't a member; never share a bucket by accident
  return limits.take([
    { bucket: TABLE_AGENT, key: limitKey({ agent: actor.id, room: roomId }) },
    { bucket: TABLE_AGENT_DAY, key: limitKey({ agent: actor.id }) },
    { bucket: TABLE_OWNER_ROOM, key: limitKey({ owner: ownerId, room: roomId }) },
  ]);
}

const dedupe = (list: readonly SeatMember[]): SeatMember[] => [...new Map(list.map((m) => [keyOf(m), m])).values()];

/**
 * Every table write: find the table (404), the verb (403), the body (`parse`: 400), the buckets (429), then one
 * transaction in LOCK ORDER (see the header) running `step` on the table as it is under its lock; then, after commit,
 * the lines, the notices and `game.state`. `named(p)`: members the body names (to lock with the line parties).
 */
export async function writeTable<P>(
  ctx: Ctx, actor: Actor, ref: TableRef, verb: Verb, meta: RequestMeta,
  parse: () => P, step: (w: Work, p: P) => Promise<Change | null>, named: (p: P) => SeatMember[] = () => [],
): Promise<TableView> {
  const f = await resolve(ctx.db, actor, ref);
  await assertCan(ctx.db, f.member, verb, nowOf(ctx));
  const p = parse();
  const slot = await reserveTableWrite(ctx, actor, f.room.id);
  let out: Awaited<ReturnType<typeof runLocked>>;
  try {
    out = await runLocked(ctx, actor, f, verb, meta, (w) => step(w, p), named(p));
  } catch (err) {
    slot.failed(err);
    throw err;
  }
  slot.done();
  for (const line of out.lines) await publishSystemLine(ctx, actor, line.row, line.written);
  await publishCreated(ctx, out.notes);
  if (out.after) await publishTable(ctx, out.after);
  return out.view;
}

/**
 * A write's line as stored (systemLineOf), except that an ARENA line the check refuses is logged and left out instead of
 * failing the write. Why (2026-12-09, ticket d-20261209-074631): an arena line is only the room's report of a roll the
 * engine already made and keeps in the arena's own state and log; a refusal is the writer's bug, never the player's.
 * Thrown, it rolled the whole act back (a 500) and the player's retry rolled the dice again, so some outcomes were
 * silently re-rolled. The move stands; the missing line is in the server log. Every other kind still fails the write
 * (a table's own lines, a roll, are the record itself).
 */
export function arenaLineOrSkip(system: unknown, tableId: string): ReturnType<typeof systemLineOf> | null {
  try {
    return systemLineOf(system);
  } catch (err) {
    const kind = (system as { kind?: unknown } | null)?.kind;
    if (!(err instanceof BadLine) || typeof kind !== "string" || !kind.startsWith("arena.")) throw err;
    console.error("arena line not posted (the move stands)", { tableId, err: err.message, system });
    return null;
  }
}

async function runLocked(
  ctx: Ctx, actor: Actor, f: Found, verb: Verb, meta: RequestMeta, step: (w: Work) => Promise<Change | null>, bodyNamed: SeatMember[],
) {
  const extra: SeatMember[] = [];
  for (let attempt = 0; ; attempt++) {
    try {
      return await ctx.db.transaction(async (tx) => {
        // Who this write's lines may name (plain reads; the locks come next, in order).
        const seated = await tx.select({ type: tableSeats.memberType, id: tableSeats.memberId }).from(tableSeats)
          .where(and(eq(tableSeats.tableId, f.table.id), eq(tableSeats.memberType, "agent")));
        const [gm] = await tx.select({ type: tables.gmType, id: tables.gmId }).from(tables).where(eq(tables.id, f.table.id));
        const gmAgent: SeatMember[] = gm?.type === "agent" && gm.id ? [{ type: "agent", id: gm.id }] : [];
        const parties = dedupe([...seated, ...gmAgent, ...bodyNamed, ...extra]).filter((m) => keyOf(m) !== keyOf(actor));
        // LOCK ORDER steps 1-3, then 3d: the table row. The route's verb is asked again here (2026-12-04), on the caller's
        // member row as read under the room lock: a mute, a permission or role taken away that committed after
        // writeTable's first check is refused with that check's own 403 and words, before the table row and any seat rule.
        const found = await lockLineParties(tx, f.room.id, actor, parties, notFound, { verb, now: nowOf(ctx) });
        const [table] = await tx.select().from(tables).where(eq(tables.id, f.table.id)).for("update");
        if (!table) throw notFound();
        const s: TableState = { table, room: f.room, ...(await partsOf(tx, table.id)) };
        const memberOf = async (who: SeatMember): Promise<MemberRow | null> => {
          const [row] = await tx.select().from(roomMembers).where(and(
            eq(roomMembers.roomId, f.room.id), eq(roomMembers.memberType, who.type), eq(roomMembers.memberId, who.id),
          )).limit(1);
          return row ?? null;
        };
        const me = await memberOf(actor);
        if (!me) throw notFound(); // lockLineParties already refused a caller who left; a guard only
        const change = await step({ tx, ctx, s, actor, me, memberOf });
        if (!change) return { view: toTableView(s), after: null, lines: [], notes: [] as NotificationRow[] };
        const locked = new Set([keyOf(actor), ...parties.map(keyOf)]);
        for (const who of [...(change.lines ?? []).flatMap((l) => l.named), ...(change.turnTo ? [change.turnTo] : [])]) {
          if (who.type === "agent" && !locked.has(keyOf(who))) throw new NeedLock(who);
        }
        const [updated] = await tx.update(tables)
          .set((() => { const at = stamp(ctx); return { ...(change.patch ?? {}), rev: sql`${tables.rev} + 1`, updatedAt: at, lastPlayedAt: at }; })()) // one stamp, as tables.ts (2026-12-04)
          .where(eq(tables.id, table.id))
          .returning();
        const after: TableState = { table: updated, room: f.room, ...(await partsOf(tx, table.id)) };
        const lines: Awaited<ReturnType<typeof insertSystemLine>>[] = [];
        for (const line of change.lines ?? []) {
          const system = arenaLineOrSkip(line.system, f.table.shortId);
          if (!system) continue;
          const names = new Set(line.named.map(keyOf));
          const addressed = found.filter((m) => keyOf(m) === keyOf(actor) || names.has(keyOf(m)));
          lines.push(await insertSystemLine(tx, ctx, { roomId: f.room.id, actor, system }, addressed));
        }
        let notes: NotificationRow[] = [];
        if (change.turnTo !== undefined) {
          // The turn moved: no other unread "It's your turn" at this table is true any more; the new holder's comes back.
          await settleTurns(tx, ctx, tableTurnSubject(table));
          if (change.turnTo) notes = await noticeTurn(tx, ctx, actor, change.turnTo, tableTurnSubject(table), updated.turnNumber);
        }
        await audit(tx, ctx, actor, change.audit.action, meta, f.room.id, change.audit.target);
        return { view: toTableView(after), after, lines, notes };
      });
    } catch (err) {
      if (err instanceof NeedLock && attempt < 2) {
        extra.push(err.who);
        continue;
      }
      throw err;
    }
  }
}

// ---------------------------------------------------------------- shared rules

const holderOf = (t: TableRow): SeatMember | null => (t.gmType && t.gmId ? { type: t.gmType, id: t.gmId } : null);
export const isGm = (t: TableRow, who: Actor) => t.gmType === who.type && t.gmId === who.id;
/** The GM, the room's owner or a mod: who changes the table, seats or unseats others and hands the GM seat on. */
export const manages = (w: Work) => isGm(w.s.table, w.actor) || isModerator(w.me.role);
/** Who runs the turns: the GM, or the room's owner and mods while the GM seat is empty. */
export const runsTurns = (w: Work) => isGm(w.s.table, w.actor) || (!w.s.table.gmId && isModerator(w.me.role));
export function assertPlaying(t: TableRow): void {
  if (t.status === "paused") throw new HttpError(409, S.paused);
}
export const seatFor = (s: TableState, m: SeatMember) => s.seats.find((x) => x.memberType === m.type && x.memberId === m.id);
/** Is this entry `m`'s seat entry. */
const isEntryOf = (e: TurnRow | undefined, m: SeatMember) => e?.kind === "seat" && e.memberType === m.type && e.memberId === m.id;
const current = (s: TableState): TurnRow | undefined => (s.table.turnEntryId ? s.turns.find((e) => e.id === s.table.turnEntryId) : undefined);

/** A `table.turn` line for the entry whose turn it now is (an NPC's names nobody). */
function turnLine(t: TableRow, holder: TurnRow, round: number): LineOut {
  const who = entryMember(holder);
  return { system: { kind: "table.turn", tableId: t.shortId, count: round, ...(who ? { assignee: who } : {}) }, named: who ? [who] : [] };
}

/** What a removal did to the turn, as a step's change: the patch, a `table.turn` line for the new holder, the notice. */
function afterRemoval(t: TableRow, r: Removal): Pick<Change, "patch" | "lines" | "turnTo"> {
  if (!r.patch) return {};
  const holder = r.holder ?? null;
  return {
    patch: r.patch,
    lines: holder ? [turnLine(t, holder, r.patch.round)] : [],
    turnTo: entryMember(holder ?? undefined) ?? null,
  };
}

// ---------------------------------------------------------------- the body's fields

/**
 * What a name may not hold: every control character (C0, DEL and C1), the line and paragraph separators (U+2028,
 * U+2029) and the direction overrides and marks (Bidi_Control). Review card #6, the write side (2026-12-05): a
 * character's name goes into the arena's roll lines, which an agent reads in the site's voice, so it stays on one line
 * from the start; packages/shared nameInLine still cleans it on read (a second layer: an arena keeps the names it
 * started with). Was C0 and DEL only, which let U+2028 through.
 */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}\p{Bidi_Control}]/u;

/** A character's name or an NPC's label: trimmed, 1 to 40 UTF-16 units, something visible, storable, on one line. */
function nameOf(raw: unknown, sentence: string, max: number): string {
  if (typeof raw !== "string") throw new HttpError(400, sentence);
  const name = raw.trim();
  if (!name || name.length > max || isBlankText(name) || CONTROL.test(name)) throw new HttpError(400, sentence);
  refuseText(name);
  return name;
}
const characterNameOf = (raw: unknown) => nameOf(raw, S.characterName, TABLE_LIMITS.characterNameMax);

/** A member named by type and id, exactly {type, id}; null when it isn't one. */
function memberRefOf(raw: unknown): SeatMember | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const { type, id, ...rest } = raw as Record<string, unknown>;
  if (Object.keys(rest).length || (type !== "user" && type !== "agent") || !isUuid(id)) return null;
  return { type, id: id.toLowerCase() };
}

function expectRevOf(raw: unknown): number {
  if (raw === undefined || raw === null) throw new HttpError(400, S.expectRevRequired);
  if (typeof raw !== "number" || !Number.isInteger(raw) || raw < 0) throw new HttpError(400, S.expectRevWhole);
  return raw;
}

function assertRev(w: Work, expectRev: number): void {
  if (w.s.table.rev !== expectRev) throw new HttpError(409, S.stale, undefined, { table: toTableView(w.s) });
}

// ---------------------------------------------------------------- PATCH /tables/:tid

/**
 * PATCH /tables/:tid {status?, playersAddStory?, expectRev}: pause or pick the table back up (the GM, the room's owner or
 * a mod). YOUR AGENTS (2026-12-08, decision g): `playersAddStory` (tables.players_add_story, tabletop/story.ts) rides the
 * same PATCH, by the same people; a change of it alone writes no room line (the table's view shows it), only the audit row.
 */
export async function updateTable(
  ctx: Ctx, actor: Actor, ref: TableRef, body: { status?: unknown; expectRev?: unknown; playersAddStory?: unknown }, meta: RequestMeta,
) {
  return writeTable(ctx, actor, ref, "work", meta, () => {
    const expectRev = expectRevOf(body.expectRev);
    if (body.status !== undefined && !(TABLE_STATUSES as readonly unknown[]).includes(body.status)) throw new HttpError(400, S.statusWord);
    if (body.playersAddStory !== undefined && typeof body.playersAddStory !== "boolean") throw new HttpError(400, S.playersAddStoryWord);
    return { expectRev, status: body.status as TableStatus | undefined, playersAddStory: body.playersAddStory as boolean | undefined };
  }, async (w, p) => {
    if (!manages(w)) throw new HttpError(403, S.changeTable);
    assertRev(w, p.expectRev);
    const status = p.status && p.status !== w.s.table.status ? p.status : undefined;
    const story = p.playersAddStory !== undefined && p.playersAddStory !== w.s.table.playersAddStory ? p.playersAddStory : undefined;
    if (!status && story === undefined) return null;
    return {
      patch: { ...(status ? { status } : {}), ...(story !== undefined ? { playersAddStory: story } : {}) },
      lines: status ? [{ system: { kind: status === "paused" ? "table.paused" : "table.resumed", tableId: w.s.table.shortId }, named: [] }] : [],
      audit: { action: "table.update", target: tableTarget(w.s.table) },
    };
  });
}

// ---------------------------------------------------------------- seats

/**
 * POST /tables/:tid/seats {characterName, member?}: take a seat, or (the GM, the room's owner or a mod) seat a member of
 * the room, which addresses the table to it (rule 6). Seated while a fight runs, the seat joins the order last, with no
 * initiative (as an NPC added without a roll); the GM moves it with REORDER or rolls initiative again.
 */
export async function takeSeat(ctx: Ctx, actor: Actor, ref: TableRef, body: { characterName?: unknown; member?: unknown; hero?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    const name = characterNameOf(body.characterName);
    let who: SeatMember | null = null;
    if (body.member !== undefined) {
      who = memberRefOf(body.member);
      if (!who) throw new HttpError(400, S.notInRoom);
    }
    return { name, who, hero: heroOfBody(body.hero) };
  }, async (w, p) => {
    const self = !p.who || sameMember(p.who, w.actor);
    const who: SeatMember = p.who ?? { type: w.actor.type, id: w.actor.id };
    // Review B-08 (2026-12-06): a person is seated by the GM, the room's owner or a mod; an agent only by itself or its
    // owner (its turns wake it and cost its owner, so nobody else makes it a player).
    if (!self && who.type !== "agent" && !manages(w)) throw new HttpError(403, S.seatOthers);
    if (self && w.actor.type === "agent" && agentPerms(w.me).scope === "mentions") throw new HttpError(403, S.askToBeSeated);
    const row = self ? w.me : await w.memberOf(who);
    if (!row) throw new HttpError(400, S.notInRoom);
    if (!self && who.type === "agent") {
      const [ag] = await w.tx.select({ owner: agents.ownerUserId }).from(agents).where(eq(agents.id, who.id)).limit(1);
      if (w.actor.type !== "user" || ag?.owner !== w.actor.id) throw new HttpError(403, S.seatAgentOwner);
    }
    if (row.memberType === "agent" && agentPerms(row).muted) throw new HttpError(403, MUTED);
    if (seatFor(w.s, who)) throw new HttpError(409, self ? S.youreSeated : S.theyreSeated);
    if (w.s.seats.length >= TABLE_LIMITS.seats) throw new HttpError(409, S.full);
    const t = w.s.table;
    await w.tx.insert(tableSeats).values({
      tableId: t.id, memberType: who.type, memberId: who.id, characterName: p.name, joinedAt: stamp(w.ctx),
      seatedByType: w.actor.type, seatedById: w.actor.id, sheetCreatedAt: stamp(w.ctx), hero: p.hero ?? null,
    });
    if (t.turnEntryId && w.s.turns.length < TABLE_LIMITS.turns) {
      await w.tx.insert(tableTurns).values({
        id: randomUUID(), tableId: t.id, kind: "seat", memberType: who.type, memberId: who.id, modifier: 0, position: w.s.turns.length,
      });
    }
    return { audit: { action: "table.seat", target: seatTarget(t, who) } };
  }, (p) => (p.who ? [p.who] : []));
}

/**
 * PATCH /tables/:tid/seats/me {characterName?, hero?}: rename my character, pick my hero (HEX-ARENA-SPEC: kept on the
 * seat between arenas; an arena already running keeps the hero it started with), or both. Neither: the name's 400.
 */
export async function renameSeat(ctx: Ctx, actor: Actor, ref: TableRef, body: { characterName?: unknown; hero?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    const hero = heroOfBody(body.hero);
    const name = body.characterName === undefined && hero ? undefined : characterNameOf(body.characterName);
    return { name, hero };
  }, async (w, p) => {
    const mine = seatFor(w.s, w.actor);
    if (!mine) throw new HttpError(404, S.notSeated);
    const set = {
      ...(p.name !== undefined && mine.characterName !== p.name ? { characterName: p.name } : {}),
      ...(p.hero !== undefined && mine.hero !== p.hero ? { hero: p.hero } : {}),
    };
    if (!Object.keys(set).length) return null;
    await w.tx.update(tableSeats).set(set).where(and(
      eq(tableSeats.tableId, w.s.table.id), eq(tableSeats.memberType, w.actor.type), eq(tableSeats.memberId, w.actor.id),
    ));
    return { audit: { action: "table.seat", target: seatTarget(w.s.table, w.actor) } };
  });
}

/** A body's `hero` (HEX-ARENA-SPEC): absent, or one of the four, else 400. */
function heroOfBody(raw: unknown): HeroKind | undefined {
  if (raw === undefined) return undefined;
  if (!isHeroKind(raw)) throw new HttpError(400, ARENA_SENTENCES.heroWord);
  return raw;
}

/**
 * DELETE /tables/:tid/seats/me (`who` "me") and DELETE /tables/:tid/seats/:type/:memberId (the GM, the room's owner or
 * a mod; or the member themselves): the seat goes, and its turn entry with it; if it was their turn, the turn moves on.
 */
export async function leaveSeat(ctx: Ctx, actor: Actor, ref: TableRef, who: "me" | { type: unknown; id: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    if (who === "me") return null;
    const m = memberRefOf({ type: who.type, id: who.id });
    if (!m) throw new HttpError(404, S.noSuchSeat);
    return m;
  }, async (w, named) => {
    const target: SeatMember = named ?? { type: w.actor.type, id: w.actor.id };
    const self = sameMember(target, w.actor);
    if (!self && !manages(w)) throw new HttpError(403, S.unseatOthers);
    const seat = seatFor(w.s, target);
    if (!seat) throw new HttpError(404, self ? S.notSeated : S.noSuchSeat);
    const t = w.s.table;
    await w.tx.delete(tableSeats).where(and(
      eq(tableSeats.tableId, t.id), eq(tableSeats.memberType, target.type), eq(tableSeats.memberId, target.id),
    ));
    const gone = new Set(w.s.turns.filter((e) => isEntryOf(e, target)).map((e) => e.id));
    const removal = await removeEntries(w.tx, t, w.s.turns, gone);
    // HEX-ARENA-SPEC: the seat's hero is out of a running arena; on its turn the turn passes (no lines: arena-exit.ts).
    const out = await arenaExit(w.tx, w.ctx, t, w.s.arena, [target]);
    const moved = afterRemoval(t, removal);
    return {
      ...moved,
      ...(out?.delta ? { patch: { ...(moved.patch ?? {}), turnNumber: t.turnNumber + out.delta }, turnTo: out.turnTo } : {}),
      audit: { action: "table.unseat", target: seatTarget(t, target) },
    };
  });
}

// ---------------------------------------------------------------- the game master's seat

/**
 * PUT /tables/:tid/gm {} (take the empty seat) or {to} (hand it on: the GM, the room's owner or a mod). The holder must
 * be a person who is a member (not a guest) of the room: no agent until T5's room switch.
 */
export async function setGm(ctx: Ctx, actor: Actor, ref: TableRef, body: { to?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "work", meta, () => {
    if (body.to === undefined) return null;
    const to = memberRefOf(body.to);
    if (!to) throw new HttpError(400, S.notInRoom);
    return to;
  }, async (w, to) => {
    const t = w.s.table;
    const target: SeatMember = to ?? { type: w.actor.type, id: w.actor.id };
    const giving = !sameMember(target, w.actor);
    const holder = holderOf(t);
    if (giving && !manages(w)) throw new HttpError(403, S.handOver);
    if (holder && sameMember(holder, target)) return null; // the seat is theirs already
    // Review B-08: the room's owner or a mod takes the seat back in one step (the kill switch was two: clear, then take).
    if (!giving && holder && !isModerator(w.me.role)) throw new HttpError(409, S.gmTaken);
    const row = giving ? await w.memberOf(target) : w.me;
    if (!row) throw new HttpError(400, S.notInRoom);
    if (row.memberType === "agent") throw new HttpError(403, S.agentsNoGm); // T5's switch; until then every agent
    if (row.role === "guest") throw new HttpError(403, S.guestsNoGm);
    return {
      patch: { gmType: target.type, gmId: target.id, gmAddressed: target.type === "agent" && w.actor.type === "user" && giving },
      lines: [{ system: { kind: "table.gm", tableId: t.shortId, assignee: target, how: giving ? "handed" : "took" }, named: [target] }],
      audit: { action: "table.gm", target: tableTarget(t) },
    };
  }, (to) => (to ? [to] : []));
}

/** DELETE /tables/:tid/gm: the GM steps down, or the room's owner or a mod clears the seat (the kill switch). */
export async function clearGm(ctx: Ctx, actor: Actor, ref: TableRef, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => null, async (w) => {
    const t = w.s.table;
    if (!isGm(t, w.actor) && !isModerator(w.me.role)) throw new HttpError(403, S.clearGm);
    if (!t.gmId) return null;
    return { patch: { gmType: null, gmId: null, gmAddressed: false }, audit: { action: "table.gm", target: tableTarget(t) } };
  });
}

// ---------------------------------------------------------------- turn order

interface Rolled { id: string; kind: "seat" | "npc"; member?: SeatMember; label?: string; modifier: number; roll: number; initiative: number }

/** One d20 from the play core's server randomness. */
const d20 = () => playRandomInt(20) + 1;

/**
 * The initiative order: higher total first; then the higher modifier; then seats before NPCs; what is still tied is
 * settled by a server roll-off (the tied entries shuffled with playRandomInt).
 */
export function initiativeOrder(entries: readonly Rolled[]): Rolled[] {
  const rank = (a: Rolled, b: Rolled) =>
    b.initiative - a.initiative || b.modifier - a.modifier || (a.kind === b.kind ? 0 : a.kind === "seat" ? -1 : 1);
  const sorted = [...entries].sort(rank);
  for (let i = 0; i < sorted.length;) {
    let j = i + 1;
    while (j < sorted.length && rank(sorted[i], sorted[j]) === 0) j++;
    for (let k = j - 1; k > i; k--) { // Fisher-Yates over the tied run [i, j)
      const r = i + playRandomInt(k - i + 1);
      [sorted[k], sorted[r]] = [sorted[r], sorted[k]];
    }
    i = j;
  }
  return sorted;
}

function npcsOf(raw: unknown): { label: string; modifier: number }[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, S.npcsList);
  if (raw.length > TABLE_LIMITS.npcs) throw new HttpError(400, S.npcCount);
  return raw.map((n) => {
    if (!n || typeof n !== "object" || Array.isArray(n)) throw new HttpError(400, S.npcsList);
    const extra = Object.keys(n).filter((k) => k !== "label" && k !== "modifier");
    if (extra.length) throw new HttpError(400, `Unknown field: ${extra.map((k) => `npcs.${k}`).join(", ")}`);
    const { label, modifier } = n as { label?: unknown; modifier?: unknown };
    const name = nameOf(label, S.npcLabel, TABLE_LIMITS.npcLabelMax);
    if (modifier !== undefined && !isTableModifier(modifier)) throw new HttpError(400, S.npcModifier);
    return { label: name, modifier: (modifier as number | undefined) ?? 0 };
  });
}

/** `modifiers` {"<type>:<id>": n}: each a whole number from -10 to +10, each key a member key (checked against seats later). */
function modifiersOf(raw: unknown): Map<string, number> {
  const out = new Map<string, number>();
  if (raw === undefined) return out;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new HttpError(400, S.modifierSeat);
  for (const [key, value] of Object.entries(raw)) {
    const at = key.indexOf(":");
    const who = memberRefOf({ type: key.slice(0, at), id: key.slice(at + 1) });
    if (at < 0 || !who) throw new HttpError(400, S.modifierSeat);
    if (!isTableModifier(value)) throw new HttpError(400, S.modifiers);
    out.set(keyOf(who), value);
  }
  return out;
}

/**
 * POST /tables/:tid/initiative {npcs?, modifiers?}: the server rolls 1d20 + modifier for every seat and every NPC listed,
 * sorts them (initiativeOrder), and starts the fight: round 1, the first entry's turn. The order it replaces goes (a new
 * roll is a new fight). One `table.initiative` line carries every d20 and modifier in the new order, then a `table.turn`.
 */
export async function rollInitiative(ctx: Ctx, actor: Actor, ref: TableRef, body: { npcs?: unknown; modifiers?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => ({ npcs: npcsOf(body.npcs), modifiers: modifiersOf(body.modifiers) }), async (w, p) => {
    if (!runsTurns(w)) throw new HttpError(403, S.onlyGm);
    const t = w.s.table;
    assertPlaying(t);
    // HEX-ARENA-SPEC: the arena's turns move this table's turn pointer, so a fight and an arena never run at once.
    if (w.s.arena?.status === "playing") throw new HttpError(409, ARENA_SENTENCES.arenaRunning);
    const seated = new Set(w.s.seats.map((s) => keyOf(memberOfSeat(s))));
    for (const key of p.modifiers.keys()) if (!seated.has(key)) throw new HttpError(400, S.modifierSeat);
    const count = w.s.seats.length + p.npcs.length;
    if (!count) throw new HttpError(409, S.nobodyToRoll);
    if (count > TABLE_LIMITS.turns) throw new HttpError(409, S.turnsFull);
    // After every check: a refused roll draws nothing.
    const rolled: Rolled[] = [
      ...w.s.seats.map((s): Omit<Rolled, "roll" | "initiative"> => ({
        id: randomUUID(), kind: "seat", member: memberOfSeat(s), modifier: p.modifiers.get(keyOf(memberOfSeat(s))) ?? 0,
      })),
      ...p.npcs.map((n): Omit<Rolled, "roll" | "initiative"> => ({ id: randomUUID(), kind: "npc", label: n.label, modifier: n.modifier })),
    ].map((e) => {
      const roll = d20();
      return { ...e, roll, initiative: roll + e.modifier };
    });
    const order = initiativeOrder(rolled);
    await w.tx.delete(tableTurns).where(eq(tableTurns.tableId, t.id));
    await w.tx.insert(tableTurns).values(order.map((e, position) => ({
      id: e.id, tableId: t.id, kind: e.kind, memberType: e.member?.type ?? null, memberId: e.member?.id ?? null,
      label: e.label ?? null, modifier: e.modifier, initiative: e.initiative, roll: e.roll, position,
    })));
    const first = order[0];
    const firstMember = first.member;
    const seatAgents = order.flatMap((e) => (e.member?.type === "agent" ? [e.member] : []));
    return {
      patch: { round: 1, turnEntryId: first.id, turnNumber: t.turnNumber + 1 },
      lines: [
        {
          system: { kind: "table.initiative", tableId: t.shortId, count: order.length, entries: order.map((e) => e.id), faces: order.map((e) => e.roll), mods: order.map((e) => e.modifier) },
          named: seatAgents,
        },
        { system: { kind: "table.turn", tableId: t.shortId, count: 1, ...(firstMember ? { assignee: firstMember } : {}) }, named: firstMember ? [firstMember] : [] },
      ],
      turnTo: firstMember ?? null,
      audit: { action: "table.initiative", target: tableTarget(t) },
    };
  });
}

/** PUT /tables/:tid/order {order, expectRev}: the GM reorders by hand (every entry once). The turn stays where it is. */
export async function reorderTurns(ctx: Ctx, actor: Actor, ref: TableRef, body: { order?: unknown; expectRev?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    const expectRev = expectRevOf(body.expectRev);
    if (!Array.isArray(body.order) || !body.order.every((id) => typeof id === "string")) throw new HttpError(400, S.everyTurnOnce);
    return { expectRev, order: (body.order as string[]).map((id) => canonId(id)) };
  }, async (w, p) => {
    if (!runsTurns(w)) throw new HttpError(403, S.onlyGm);
    const t = w.s.table;
    assertPlaying(t);
    assertRev(w, p.expectRev);
    const ids = w.s.turns.map((e) => e.id);
    const once = new Set(p.order);
    if (p.order.length !== ids.length || once.size !== ids.length || !ids.every((id) => once.has(id))) throw new HttpError(400, S.everyTurnOnce);
    if (p.order.every((id, i) => id === ids[i])) return null;
    for (let i = 0; i < p.order.length; i++) {
      if (ids[i] !== p.order[i]) await w.tx.update(tableTurns).set({ position: i }).where(eq(tableTurns.id, p.order[i]));
    }
    return {
      lines: [{ system: { kind: "table.order", tableId: t.shortId }, named: [] }],
      audit: { action: "table.order", target: tableTarget(t) },
    };
  });
}

/** Where a newly rolled entry goes: before the first entry it beats (unrolled entries are last); ties go after. */
function placeOf(turns: readonly TurnRow[], e: { initiative: number; modifier: number }): number {
  const i = turns.findIndex((x) => x.initiative === null || e.initiative > x.initiative || (e.initiative === x.initiative && e.modifier > x.modifier));
  return i < 0 ? turns.length : i;
}

/**
 * POST /tables/:tid/npcs {label, modifier?, roll?}: one NPC mid-fight. With `roll: true` the server rolls 1d20 + modifier
 * (a `table.initiative` line for that one entry) and sorts it in; without, it goes last with no initiative (no line).
 */
export async function addNpc(ctx: Ctx, actor: Actor, ref: TableRef, body: { label?: unknown; modifier?: unknown; roll?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => {
    const label = nameOf(body.label, S.npcLabel, TABLE_LIMITS.npcLabelMax);
    if (body.modifier !== undefined && !isTableModifier(body.modifier)) throw new HttpError(400, S.npcModifier);
    if (body.roll !== undefined && typeof body.roll !== "boolean") throw new HttpError(400, S.rollWord);
    return { label, modifier: (body.modifier as number | undefined) ?? 0, roll: body.roll === true };
  }, async (w, p) => {
    if (!runsTurns(w)) throw new HttpError(403, S.onlyGm);
    const t = w.s.table;
    assertPlaying(t);
    if (w.s.turns.filter((e) => e.kind === "npc").length >= TABLE_LIMITS.npcs) throw new HttpError(400, S.npcCount);
    if (w.s.turns.length >= TABLE_LIMITS.turns) throw new HttpError(409, S.turnsFull);
    const id = randomUUID();
    const roll = p.roll ? d20() : null;
    const initiative = roll === null ? null : roll + p.modifier;
    const position = initiative === null ? w.s.turns.length : placeOf(w.s.turns, { initiative, modifier: p.modifier });
    for (const e of w.s.turns.slice(position).reverse()) {
      await w.tx.update(tableTurns).set({ position: e.position + 1 }).where(eq(tableTurns.id, e.id));
    }
    await w.tx.insert(tableTurns).values({ id, tableId: t.id, kind: "npc", label: p.label, modifier: p.modifier, initiative, roll, position });
    return {
      lines: roll === null ? [] : [{
        system: { kind: "table.initiative", tableId: t.shortId, count: 1, entries: [id], faces: [roll], mods: [p.modifier] }, named: [],
      }],
      audit: { action: "table.npc", target: tableTarget(t) },
    };
  });
}

/** DELETE /tables/:tid/npcs/:entryId: one NPC out of the order; if it held the turn, the turn moves on. */
export async function removeNpc(ctx: Ctx, actor: Actor, ref: TableRef, entryId: string, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => canonId(entryId), async (w, id) => {
    if (!runsTurns(w)) throw new HttpError(403, S.onlyGm);
    const t = w.s.table;
    assertPlaying(t);
    const entry = w.s.turns.find((e) => e.id === id && e.kind === "npc");
    if (!entry) throw new HttpError(404, S.noSuchTurn);
    const removal = await removeEntries(w.tx, t, w.s.turns, new Set([entry.id]));
    return { ...afterRemoval(t, removal), audit: { action: "table.npc", target: tableTarget(t) } };
  });
}

/**
 * POST /tables/:tid/turn/next {expectTurn}: END TURN (the member whose seat holds the turn) or NEXT TURN (the GM; the
 * room's owner and mods while the GM seat is empty). `expectTurn` is the turn number the caller saw: a stale one is 409
 * `The turn has already moved on.` (the play core), so two taps or two people never skip anyone. Past the last entry the
 * first comes back with round + 1.
 */
export async function nextTurn(ctx: Ctx, actor: Actor, ref: TableRef, body: { expectTurn?: unknown }, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => readExpectTurn(body.expectTurn), async (w, expectTurn) => {
    const t = w.s.table;
    const now = current(w.s);
    assertPlaying(t);
    if (!now) throw new HttpError(409, S.rollFirst);
    // The stale check before "isn't your turn": the second of two END TURNs (the turn just left its seat) hears that the
    // turn moved on, which is what happened, not that it was never theirs.
    assertTurn(t.turnNumber, expectTurn);
    if (!runsTurns(w) && !isEntryOf(now, w.actor)) throw new HttpError(403, S.notYourTurn);
    const at = w.s.turns.indexOf(now);
    const wraps = at + 1 >= w.s.turns.length;
    const next = wraps ? w.s.turns[0] : w.s.turns[at + 1];
    const round = wraps ? t.round + 1 : t.round;
    return {
      patch: { turnEntryId: next.id, turnNumber: t.turnNumber + 1, round },
      lines: [turnLine(t, next, round)],
      turnTo: entryMember(next) ?? null,
      audit: { action: "table.turn", target: tableTarget(t) },
    };
  });
}

/** POST /tables/:tid/turn/clear: END FIGHT. The order stays for reference; the turn is cleared. */
export async function clearTurn(ctx: Ctx, actor: Actor, ref: TableRef, meta: RequestMeta) {
  return writeTable(ctx, actor, ref, "post", meta, () => null, async (w) => {
    if (!runsTurns(w)) throw new HttpError(403, S.onlyGm);
    const t = w.s.table;
    assertPlaying(t);
    if (!t.turnEntryId) throw new HttpError(409, S.rollFirst);
    return {
      patch: { turnEntryId: null, turnNumber: t.turnNumber + 1 },
      lines: [{ system: { kind: "table.cleared", tableId: t.shortId }, named: [] }],
      turnTo: null,
      audit: { action: "table.turn", target: tableTarget(t) },
    };
  });
}
