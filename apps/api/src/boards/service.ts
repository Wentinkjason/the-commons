// What: PHASE3-SPEC B2a, boards and columns. Reads: a room's boards (GET /rooms/:id/boards) and one board with its columns
// and the cards the caller may see (GET /boards/:id). Writes (people only): create a board (three default columns, Done
// last and `done`), rename, describe, archive and restore it; add, rename, mark done, move and delete a column.
// Why: the board is the room's shared list of work; every rule here is one the spec names (who may write, the caps, the
// archived board being read-only, the column that holds cards) and each is checked again under the board lock, so no
// interleaving writes past it.
// How it works:
//   - THE BOARD LOCK: every write runs, in one transaction, LOCK ORDER (core/common.ts) step 1 on the room (FOR KEY SHARE,
//     so a room delete or a role change, which lock it FOR UPDATE, can't commit under the write; creating or restoring a
//     board takes FOR NO KEY UPDATE instead, so two of them in one room queue and the 20-board cap holds), then re-reads
//     the caller's member row and asks assertCan(work) on it (H5's pattern: a member demoted or gone since the first
//     check is refused as that first check would refuse them), then `SELECT ... FROM boards WHERE id = $1 FOR UPDATE`,
//     re-reads the columns, decides, and only when something changes runs `UPDATE boards SET rev = rev + 1 ...
//     RETURNING rev`: the write's number. A same-value write (the same name, a column move that lands where it was)
//     spends no rev and writes no audit row, no card_events row and no event.
//   - Every change writes one card_events row (the board's history: ids and enum words only) and one audit row
//     (board.create|update|archive|restore, column.add|update|move|remove; target board:<id> or column:<id>), checked
//     against the rows `.returning()` gave back first; events go out only after commit: board.created or board.updated
//     {board, columns}, plus board.reset {boardId, rev} when a column's cards were moved into another column.
//   - A new board posts B1's `board.created` line (ids only) after commit.
//   - Agents: the two GETs only (routes.ts flags them); names under every scope, the description only under `full`
//     (seesDescription here, and boards/live.ts trims the events the same way).
//   - Rate: the person bucket board.write.person (boards/limits.ts), counted before the transaction and refunded when the
//     write is refused, so only writes that could happen are counted.
// How to tell it works: boards/boards.test.ts, boards/board-races.test.ts, boards/boards-live.test.ts,
// core/lock-order.test.ts, core/clock.test.ts (every timestamp from the app clock), rooms/delete-doors.test.ts.
// B3a (2026-12-03, boards/cards.ts): the board lock, the rev bump (now also taking a card number), the card_events
// writer, the read of cards as summaries and counted() (now with the agents' three buckets) are shared with the card
// writes from here; a new board's line goes through boards/lines.ts (the room's window of 10 board lines a minute).
// B4a (2026-12-03): card moves are in boards/cards.ts moveCard, under the same lock.
// Review fix (2026-12-03): the column delete that carries cards gets their keys from boards/card-keys.ts placeCards
// like every other writer of a card's position (it used to append with keysAfter and never checked the key length);
// archived cards change column and keep their key, since an archived card holds no place.
// B5 (2026-12-03, boards/assignees.ts): the assign and unassign writes take the same lock; underBoardLock gained
// `first` (a step 2 lock on an agent row, taken after the room and before the board), and counted() a second kind, a
// person's assignment, which counts in board.assign.person instead of board.write.person. boards/release.ts
// (releaseSeat) takes board rows FOR UPDATE on its own, inside the transaction of whoever removes a member.
// B6 (2026-12-03, boards/comments.ts): a comment's post, edit and delete take the same lock; underBoardLock gained
// `verb` (a comment asks `comment`, which a guest has and `work` they do not; a delete asks nothing beyond membership),
// and cardSummaries counts each card's comments that were not removed (CardSummary.commentCount).
// TEMPLATES-SPEC T1 (2026-12-03): the create takes an optional site template's key and lays its columns and starter
// cards in the same transaction (see createBoard); the default columns are the Blank template's (packages/shared
// templates.ts); a create that lays cards counts in board.template.person too (boards/templates.test.ts).
// AGENT-PERMISSIONS-SPEC P1 (2026-12-05, the trusted agent): a board's create, rename, archive and restore and a column's
// add, rename (and done flag) and move ask the verb `arrange` (core/access.ts), before the transaction and again on the
// member row read under the room lock, so a grant taken away (rooms/trusted.ts, which holds the room FOR UPDATE) counts
// from the next write. For people `arrange` is `work`: nothing changes for them. For an agent it is `work` plus the
// room's trust, and its routes are flagged for agents now (boards/routes.ts; MCP create_board, update_board, add_column,
// update_column, move_column). Review card #11: board rights stay a member's, so a trusted agent renames, archives and
// restores only the boards it made (canChangeBoard: the owner, a mod or the creator) and arranges columns on any board as
// a member can (rooms/trusted.test.ts pins the under-lock `arrange`, a race test, and a body naming a description refused
// whole). It never writes a description (403 TRUSTED_SENTENCES.noDescription: not one of the acts the grant opens), and the
// board it is answered with carries a description only under `full` scope (seesDescription), as every read it makes. A
// column's delete is not opened (not reversible; its route stays people only). Every act writes its audit row with the
// agent as actor, as for anyone, so AGENT ACTIVITY shows it (audit/service.ts takes every agent's row in the room).
// What makes it stale: a new board field; M1's removeMember (then releaseSeat is called from that one path).
import { and, asc, count, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import {
  BOARD_DESCRIPTION_MAX, BOARD_NAME_MAX, COLUMN_NAME_MAX, MAX_BOARDS_PER_ROOM, MAX_COLUMNS_PER_BOARD, NAME_BAD_CHARS,
  NAME_BLANK_CHARS, nameCharsProblem,
  type Actor, type Author, type BoardColumn, type BoardEvent, type BoardSummary, type BoardView, type CardEventKind,
  type CardSummary, type CreateBoardRequest, type CreateColumnRequest, type MoveColumnRequest, type UpdateBoardRequest,
  type UpdateColumnRequest, type BoardTemplate,
  BLANK_TEMPLATE, UNKNOWN_TEMPLATE, siteTemplate, TRUSTED_SENTENCES,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, boardColumns, boards, cardAssignees, cardComments, cardEvents, cards, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, publish, requireMember, ROOM_NOT_FOUND,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { agentPerms, assertCan, unitVisibleSql, type Verb } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { limitKey, type Slot } from "../core/limits.js";
import { nowOf, stamp } from "../core/clock.js";
import { keyBetween, keysAfter } from "../core/position.js";
import { isDm } from "../rooms/agents.js";
import { eventAt } from "../chat/service.js";
import type { LineLog } from "../chat/system-lines.js";
import {
  BOARD_ASSIGN_PERSON, BOARD_TEMPLATE_PERSON, BOARD_WRITE_AGENT, BOARD_WRITE_OWNER, BOARD_WRITE_PERSON, BOARD_WRITE_ROOM,
} from "./limits.js";
import { postBoardLine } from "./lines.js";
import { placeCards } from "./card-keys.js";
import { beforeJoinCardsLine } from "../rooms/about.js";

export const BOARD_NOT_FOUND = "Board not found";
export const COLUMN_NOT_FOUND = "Column not found";
export const DM_NO_BOARDS = "A direct message has no boards";
export const TOO_MANY_BOARDS = `A room holds at most ${MAX_BOARDS_PER_ROOM} live boards: archive one first`;
export const TOO_MANY_COLUMNS = `A board holds at most ${MAX_COLUMNS_PER_BOARD} columns. Delete one to add another.`;
export const BOARD_ARCHIVED = "This board is archived";
export const BOARD_RIGHTS = "Only the room owner, a mod or the board's creator can change this board";
export const BOARD_NAME_EMPTY = "Board name can't be empty";
export const BOARD_NAME_LONG = `Board names max out at ${BOARD_NAME_MAX} characters`;
export const BOARD_DESCRIPTION_LONG = `Board descriptions max out at ${BOARD_DESCRIPTION_MAX} characters`;
export const COLUMN_NAME_EMPTY = "Column name can't be empty";
export const COLUMN_NAME_LONG = `Column names max out at ${COLUMN_NAME_MAX} characters`;
export const NOT_A_NEIGHBOUR = "before and after must name other columns on this board, in order";
export const SAY_WHERE = "Say where the column goes: before or after another column";
export const COLUMN_HAS_CARDS = "This column holds cards: say where they go (moveTo)";
export const LAST_COLUMN = "A board keeps at least one column. Add another before deleting this one.";
export const BAD_MOVE_TO = "moveTo must name another column on this board";
/** P1 (2026-12-05): an update naming nothing to change (MCP's update_board and update_column; REST's schema says it first). */
export const BOARD_NOTHING = "Nothing to change (name, archived)";
export const COLUMN_NOTHING = "Nothing to change (name, done)";

/**
 * A new board's columns, in order; the last is the board's done column (PHASE3-SPEC B2a). TEMPLATES-SPEC T1: they are
 * the Blank site template's now (packages/shared templates.ts), so the words live in one place.
 */
const BLANK = siteTemplate(BLANK_TEMPLATE)!;

export type BoardRow = typeof boards.$inferSelect;
export type ColumnRow = typeof boardColumns.$inferSelect;
export type CardRow = typeof cards.$inferSelect;

// ---------------------------------------------------------------- views

/** People and `full`-scope agents read a board's description; names reach every scope (an agent moves cards by them). */
export const seesDescription = (m: Pick<MemberRow, "memberType" | "permissions">) =>
  m.memberType === "user" || agentPerms(m).scope === "full";

function toSummary(b: BoardRow, createdBy: Author, withDescription: boolean): BoardSummary {
  return {
    id: b.id,
    roomId: b.roomId,
    name: b.name,
    ...(withDescription && b.description ? { description: b.description } : {}),
    rev: b.rev,
    ...(b.archivedAt ? { archived: true as const } : {}),
    createdBy,
    createdAt: b.createdAt.toISOString(),
  };
}

const toColumn = (c: ColumnRow): BoardColumn => ({ id: c.id, boardId: c.boardId, name: c.name, position: c.position, done: c.done });

const creatorOf = (b: BoardRow): Actor => ({ type: b.createdByType, id: b.createdById });

async function summaryOf(db: Db | Tx, b: BoardRow, withDescription: boolean): Promise<BoardSummary> {
  const who = creatorOf(b);
  return toSummary(b, (await loadAuthors(db as Db, [who])).get(keyOf(who))!, withDescription);
}

/** Columns in board order: by position, then id (positions are unique per board; the id only makes the order total). */
const columnsOf = (db: Db | Tx, boardId: string) =>
  db.select().from(boardColumns).where(eq(boardColumns.boardId, boardId)).orderBy(asc(boardColumns.position), asc(boardColumns.id));

const memberWhere = (roomId: string, actor: Actor) =>
  and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id));
/** The same, joined on a row's room column (a board or card reached by its own id). */
export const memberOn = (roomCol: AnyPgColumn, actor: Actor) =>
  and(eq(roomMembers.roomId, roomCol), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id));

// ---------------------------------------------------------------- finding a board or column for a member

/**
 * The board and the caller's membership of its room, or 404 BOARD_NOT_FOUND (an unknown id, a board of a room I'm not
 * in, or of a deleted room: the same answer, so a non-member can't tell a board exists). A board is reached by its own
 * id, not through room_members first, so rooms.deleted_at is checked here (PHASE3-SPEC M2a "What is true now").
 */
export async function boardForMember(db: Db, actor: Actor, boardId: string): Promise<{ board: BoardRow; member: MemberRow }> {
  const id = canonId(boardId);
  if (!isUuid(id)) throw new HttpError(404, BOARD_NOT_FOUND);
  const [row] = await db
    .select({ board: boards, member: roomMembers })
    .from(boards)
    .innerJoin(rooms, and(eq(rooms.id, boards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(boards.roomId, actor))
    .where(eq(boards.id, id))
    .limit(1);
  if (!row) throw new HttpError(404, BOARD_NOT_FOUND);
  return row;
}

/** The column, its board and the caller's membership, or 404 COLUMN_NOT_FOUND (as boardForMember). */
async function columnForMember(db: Db, actor: Actor, columnId: string): Promise<{ column: ColumnRow; board: BoardRow; member: MemberRow }> {
  const id = canonId(columnId);
  if (!isUuid(id)) throw new HttpError(404, COLUMN_NOT_FOUND);
  const [row] = await db
    .select({ column: boardColumns, board: boards, member: roomMembers })
    .from(boardColumns)
    .innerJoin(boards, eq(boards.id, boardColumns.boardId))
    .innerJoin(rooms, and(eq(rooms.id, boards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(boards.roomId, actor))
    .where(eq(boardColumns.id, id))
    .limit(1);
  if (!row) throw new HttpError(404, COLUMN_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- reads

/** GET /rooms/:id/boards: live boards oldest first; `archived` adds the archived ones (PHASE3-SPEC B2a). */
export async function listBoards(ctx: Ctx, actor: Actor, roomId: string, opts: { archived?: boolean } = {}): Promise<BoardSummary[]> {
  const id = canonId(roomId);
  const { member } = await requireMember(ctx.db, id, actor);
  const rows = await ctx.db
    .select()
    .from(boards)
    .where(and(eq(boards.roomId, id), opts.archived ? undefined : isNull(boards.archivedAt)))
    .orderBy(asc(boards.createdAt), asc(boards.id));
  const authors = await loadAuthors(ctx.db, rows.map(creatorOf));
  const desc = seesDescription(member);
  return rows.map((b) => toSummary(b, authors.get(keyOf(creatorOf(b)))!, desc));
}

/**
 * GET /boards/:id: the board, its columns in order, and the live cards the caller may see (no bodies): every card for a
 * person, the cards core/access.ts unitVisibleSql shows an agent's scope. Archived cards leave the board (B3a lists them).
 */
export async function getBoard(ctx: Ctx, actor: Actor, boardId: string): Promise<BoardView> {
  const { board, member } = await boardForMember(ctx.db, actor, boardId);
  const columns = await columnsOf(ctx.db, board.id);
  const rows = await ctx.db
    .select({ card: cards })
    .from(cards)
    .innerJoin(roomMembers, memberOn(cards.roomId, actor))
    .where(and(eq(cards.boardId, board.id), isNull(cards.archivedAt), unitVisibleSql("card", "cards", "room_members")))
    .orderBy(asc(cards.position), asc(cards.id));
  // Start here (2026-12-04, rooms/about.ts): an agent whose scope hides cards made before it joined is told how many, in
  // one line, so the gaps in the card numbers aren't a puzzle (Juno's card #9). People: never (they see every card).
  const beforeYouJoined = await beforeJoinCardsLine(ctx.db, member, board.id);
  return {
    board: await summaryOf(ctx.db, board, seesDescription(member)),
    columns: columns.map(toColumn),
    cards: await cardSummaries(ctx.db, rows.map((r) => r.card)),
    ...(beforeYouJoined ? { beforeYouJoined } : {}),
  };
}

/**
 * Cards as every read and event shows them (no body; B3a's GET /cards/:id adds it): assignees and the creator as
 * authors ("(gone)" when missing), `archived: true` on an archived one. Shared by the board read and B3a's card reads.
 */
export async function cardSummaries(db: Db | Tx, rows: CardRow[]): Promise<CardSummary[]> {
  const ids = rows.map((c) => c.id);
  const assigned = ids.length
    ? await db.select().from(cardAssignees).where(inArray(cardAssignees.cardId, ids)).orderBy(asc(cardAssignees.at))
    : [];
  const who: Actor[] = [
    ...rows.map((c) => ({ type: c.createdByType, id: c.createdById })),
    ...assigned.map((a) => ({ type: a.memberType, id: a.memberId })),
  ];
  const authors = await loadAuthors(db as Db, who);
  // B6: the comments of each card that were not removed. A card the caller may see is seen whole, so the number is the
  // same for every reader the card is shown to.
  const counts = new Map<string, number>();
  if (ids.length) {
    const counted = await db
      .select({ cardId: cardComments.cardId, n: count() })
      .from(cardComments)
      .where(and(inArray(cardComments.cardId, ids), isNull(cardComments.deletedAt)))
      .groupBy(cardComments.cardId);
    for (const r of counted) counts.set(r.cardId, Number(r.n));
  }
  return rows.map((c) => ({
    id: c.id,
    boardId: c.boardId,
    roomId: c.roomId,
    columnId: c.columnId,
    number: c.number,
    title: c.title,
    position: c.position,
    version: c.version,
    rev: c.rev,
    assignees: assigned.filter((a) => a.cardId === c.id).map((a) => authors.get(keyOf({ type: a.memberType, id: a.memberId }))!),
    createdBy: authors.get(keyOf({ type: c.createdByType, id: c.createdById }))!,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    ...(c.archivedAt ? { archived: true as const } : {}),
    ...(counts.get(c.id) ? { commentCount: counts.get(c.id)! } : {}),
  }));
}

// ---------------------------------------------------------------- input rules

/** A board or column name: trimmed, storable (refuseText), visible, within `max`, and a room name's character rule. */
function nameOf(raw: unknown, what: "Board" | "Column", empty: string, long: string, maxLen: number): string {
  if (typeof raw !== "string") throw new HttpError(400, empty);
  const name = raw.trim();
  refuseText(name);
  if (isBlankText(name)) throw new HttpError(400, empty);
  if (name.length > maxLen) throw new HttpError(400, long);
  const p = nameCharsProblem(name);
  // As rooms/service.ts roomNameProblem: no line breaks, control, direction or blank-looking characters; "@" and special
  // spaces stay allowed (a board name never addresses anyone: PHASE3-SPEC "The mention rule").
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) throw new HttpError(400, `${what} ${p[0].toLowerCase()}${p.slice(1)}`);
  return name;
}
const boardName = (raw: unknown) => nameOf(raw, "Board", BOARD_NAME_EMPTY, BOARD_NAME_LONG, BOARD_NAME_MAX);
const columnName = (raw: unknown) => nameOf(raw, "Column", COLUMN_NAME_EMPTY, COLUMN_NAME_LONG, COLUMN_NAME_MAX);

/** A description: trimmed; empty clears it (null); at most BOARD_DESCRIPTION_MAX; storable. */
function descriptionOf(raw: unknown): string | null {
  if (typeof raw !== "string") throw new HttpError(400, BOARD_DESCRIPTION_LONG);
  const d = raw.trim();
  refuseText(d);
  if (d.length > BOARD_DESCRIPTION_MAX) throw new HttpError(400, BOARD_DESCRIPTION_LONG);
  return isBlankText(d) ? null : d;
}

/** An id a request names (before, after, moveTo): canonical, or a sentinel that matches no column. */
export const optionalId = (v: unknown): string | undefined => (v === undefined ? undefined : typeof v === "string" ? canonId(v) : "");

// ---------------------------------------------------------------- the lock and the counting

/** LOCK ORDER step 1 for a board write: the room row, KEY SHARE or (create, restore) NO KEY UPDATE; 404 when gone. */
async function holdRoom(tx: Tx, roomId: string, mode: "key share" | "no key update", missing: string): Promise<void> {
  const [row] = await tx.select({ id: rooms.id, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, roomId)).for(mode);
  if (!row || row.deletedAt) throw new HttpError(404, missing);
}

/**
 * The caller's member row read again under the room lock, and assertCan on it (H5's pattern): `work` for every board
 * and card write; B6's comments ask `comment`, and a comment's delete asks nothing beyond the row being there (null).
 */
async function meNow(ctx: Ctx, tx: Tx, roomId: string, actor: Actor, missing: string, verb: Verb | null = "work"): Promise<MemberRow> {
  const [me] = await tx.select().from(roomMembers).where(memberWhere(roomId, actor)).limit(1);
  if (!me) throw new HttpError(404, missing);
  if (verb) await assertCan(tx, me, verb, nowOf(ctx));
  return me;
}

export interface Locked { tx: Tx; me: MemberRow; board: BoardRow; columns: ColumnRow[] }

/**
 * The board lock (see the header): room, my member row and the work verb again, the board row FOR UPDATE, its columns;
 * `may` re-checks a write's own rule on what was read under the lock. Then `fn` decides and writes.
 */
export async function underBoardLock<T>(
  ctx: Ctx, actor: Actor, board: BoardRow, missing: string,
  opts: {
    roomMode?: "key share" | "no key update";
    may?: (me: MemberRow, b: BoardRow) => void;
    /**
     * B5: LOCK ORDER step 2 for a write that will insert a row pointing at an agent (a notification for an assigned
     * agent): its agent row FOR KEY SHARE here, after the room and before the board, so the foreign key's own lock
     * never arrives after the board lock.
     */
    first?: (tx: Tx) => Promise<void>;
    /** B6: the verb asked again under the lock (default `work`); null asks for membership only (a comment's delete). */
    verb?: Verb | null;
  },
  fn: (l: Locked) => Promise<T>,
): Promise<T> {
  return ctx.db.transaction(async (tx) => {
    await holdRoom(tx, board.roomId, opts.roomMode ?? "key share", missing);
    const me = await meNow(ctx, tx, board.roomId, actor, missing, opts.verb === undefined ? "work" : opts.verb);
    await opts.first?.(tx);
    const [locked] = await tx.select().from(boards).where(eq(boards.id, board.id)).for("update");
    if (!locked) throw new HttpError(404, missing);
    opts.may?.(me, locked);
    return fn({ tx, me, board: locked, columns: await columnsOf(tx, locked.id) });
  });
}

/**
 * The board's next rev (and any field changes), from the row the UPDATE returned. 404 if the row was gone. B3a:
 * `takeNumber` also takes the board's next card number in the same UPDATE (the number is the returned next_number - 1),
 * so a number is spent exactly when a rev is, under the board lock, and never reused.
 */
export async function bumpRev(
  tx: Tx, boardId: string, set: { name?: string; description?: string | null; archivedAt?: SQL | null } = {}, takeNumber = false,
): Promise<BoardRow> {
  const [row] = await tx
    .update(boards)
    .set({ ...set, rev: sql`${boards.rev} + 1`, ...(takeNumber ? { nextNumber: sql`${boards.nextNumber} + 1` } : {}) })
    .where(eq(boards.id, boardId))
    .returning();
  if (!row) throw new HttpError(404, BOARD_NOT_FOUND);
  return row;
}

export async function boardEvent(
  ctx: Ctx, tx: Tx, actor: Actor, board: BoardRow, kind: CardEventKind, data: Record<string, string | boolean>, cardId?: string,
): Promise<void> {
  await tx.insert(cardEvents).values({
    roomId: board.roomId, boardId: board.id, ...(cardId ? { cardId } : {}), actorType: actor.type, actorId: actor.id, kind, data, at: stamp(ctx),
  });
}

/**
 * One board write, counted before it runs and refunded if it is refused, so a refused write costs nothing. A person in
 * board.write.person; an agent (B3a: card writes) in board.write.agent, board.write.owner and board.write.room together
 * (every bucket checked before any is counted, Phase 2 A5a's shape). A Ctx built by hand without limits counts nothing
 * (core/clock.ts C0a decision 2). B5: `kind: "assign"` is a person's assign or unassign, counted in board.assign.person
 * instead (the spec's "Assignments" row); an agent's take or release of a card counts as any card write of its own.
 */
export async function counted<T>(
  ctx: Ctx, actor: Actor, roomId: string, fn: () => Promise<T>, kind: "write" | "assign" | "template" = "write",
): Promise<T> {
  const slot = await reserveBoardWrite(ctx, actor, roomId, kind);
  try {
    return await fn();
  } catch (err) {
    if (slot) slot.failed(err);
    throw err;
  }
}

async function reserveBoardWrite(ctx: Ctx, actor: Actor, roomId: string, kind: "write" | "assign" | "template"): Promise<Slot | undefined> {
  if (!ctx.limits) return undefined;
  if (actor.type !== "agent" && kind === "template") {
    // TEMPLATES-SPEC T1: a board create that lays starter cards is one board write AND one templated create, taken
    // together in one take(), so a refusal in either counts nothing in both.
    const key = limitKey({ person: actor.id, room: roomId });
    return ctx.limits.take([{ bucket: BOARD_WRITE_PERSON, key }, { bucket: BOARD_TEMPLATE_PERSON, key }]);
  }
  if (actor.type !== "agent") {
    return ctx.limits.hit(kind === "assign" ? BOARD_ASSIGN_PERSON : BOARD_WRITE_PERSON, limitKey({ person: actor.id, room: roomId }));
  }
  const [row] = await ctx.db.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  const ownerId = row?.ownerId ?? actor.id; // a missing row can't write (membership), but never share a bucket by accident
  return ctx.limits.take([
    { bucket: BOARD_WRITE_AGENT, key: limitKey({ agent: actor.id, room: roomId }) },
    { bucket: BOARD_WRITE_OWNER, key: limitKey({ owner: ownerId, room: roomId }) },
    { bucket: BOARD_WRITE_ROOM, key: limitKey({ room: roomId }) },
  ]);
}

/** board.created / board.updated {board, columns}, after commit, best-effort (boards/live.ts trims it for agents). */
async function announce(ctx: Ctx, event: "board.created" | "board.updated", data: BoardEvent): Promise<void> {
  await publish(ctx, { event, roomId: data.board.roomId, data, at: eventAt(ctx) });
}

/**
 * The owner, a mod or the board's creator. AGENT-PERMISSIONS-SPEC P1 review card #11 (2026-12-05): board rights stay a
 * member's, so a trusted agent (which has passed `arrange`) renames and archives only the boards it made.
 */
const canChangeBoard = (actor: Actor, me: MemberRow, b: BoardRow) =>
  isModerator(me.role) || keyOf(creatorOf(b)) === keyOf(actor);

/** AGENT-PERMISSIONS-SPEC P1: an agent's board write naming a description (create or PATCH) is 403; people as before. */
export const AGENT_NO_DESCRIPTION = TRUSTED_SENTENCES.noDescription;
const refuseAgentDescription = (actor: Actor, description: unknown) => {
  if (actor.type === "agent" && description !== undefined) throw new HttpError(403, AGENT_NO_DESCRIPTION);
};

// ---------------------------------------------------------------- board writes

/** POST /rooms/:id/boards â†’ 201 BoardView (see the header). */
// TEMPLATES-SPEC T1 (2026-12-03): `template` names a site template (absent or "blank": today's create, byte for byte).
// One that lays cards does it in this one transaction: the board insert takes next_number = cards + 1 at rev 1, then
// the columns, then cards #1..#n at rev 1, version 1, made by the caller; one card_events row and one audit row each
// (board.created's row says the template's key). After commit: board.created as always, then board.reset {boardId,
// rev: 1} (board.created carries no cards); no card.created event and no card line per starter card. An unknown key is
// 400 UNKNOWN_TEMPLATE, checked after the name and before the transaction and the rate buckets; a create that lays
// cards also takes board.template.person.
export async function createBoard(
  ctx: Ctx, actor: Actor, roomId: string, input: CreateBoardRequest, meta: RequestMeta, log?: LineLog,
): Promise<BoardView> {
  const id = canonId(roomId);
  const { room, member } = await requireMember(ctx.db, id, actor);
  if (isDm(room)) throw new HttpError(403, DM_NO_BOARDS);
  await assertCan(ctx.db, member, "arrange", nowOf(ctx)); // P1: work for people; work and the room's trust for an agent
  refuseAgentDescription(actor, input.description);
  const name = boardName(input.name);
  const description = input.description === undefined ? null : descriptionOf(input.description);
  const template: BoardTemplate | undefined = input.template === undefined ? BLANK : siteTemplate(input.template);
  if (!template) throw new HttpError(400, UNKNOWN_TEMPLATE);
  const laysCards = template.cards.length > 0;
  const made = await counted(ctx, actor, id, () => ctx.db.transaction(async (tx) => {
    // NO KEY UPDATE: two creates in one room queue here, so the count below is the count the insert lands on.
    await holdRoom(tx, id, "no key update", ROOM_NOT_FOUND);
    await meNow(ctx, tx, id, actor, ROOM_NOT_FOUND, "arrange");
    const [{ live }] = await tx.select({ live: count() }).from(boards).where(and(eq(boards.roomId, id), isNull(boards.archivedAt)));
    if (Number(live) >= MAX_BOARDS_PER_ROOM) throw new HttpError(409, TOO_MANY_BOARDS);
    // The board is new and nobody else can lock it: its card numbers are taken in this insert, and it stays at rev 1.
    const [board] = await tx
      .insert(boards)
      .values({
        roomId: id, name, description, createdByType: actor.type, createdById: actor.id, rev: 1, createdAt: stamp(ctx),
        ...(laysCards ? { nextNumber: template.cards.length + 1 } : {}),
      })
      .returning();
    const keys = keysAfter(null, template.columns.length);
    const columns = await tx
      .insert(boardColumns)
      .values(template.columns.map((c, i) => ({ boardId: board.id, name: c.name, done: c.done === true, position: keys[i], createdAt: stamp(ctx) })))
      .returning();
    if (columns.length !== template.columns.length) throw new HttpError(500, "Internal error");
    const inOrder = columns.sort((a, b) => (a.position < b.position ? -1 : 1));
    await boardEvent(ctx, tx, actor, board, "board.created", laysCards ? { template: template.key } : {});
    await audit(tx, ctx, actor, "board.create", meta, id, `board:${board.id}`);
    if (!laysCards) return { board: await summaryOf(tx, board, true), columns: inOrder.map(toColumn), cards: [] as CardSummary[] };
    // Each column's cards get keysAfter(null, k): every column is new and empty, so no key collides and none is long.
    const positions = template.cards.map(() => "");
    template.columns.forEach((_, i) => {
      const mine = template.cards.flatMap((k, at) => (k.column === i ? [at] : []));
      keysAfter(null, mine.length).forEach((key, j) => { positions[mine[j]] = key; });
    });
    const at = stamp(ctx);
    const laid = await tx
      .insert(cards)
      .values(template.cards.map((k, i) => ({
        boardId: board.id, roomId: id, columnId: inOrder[k.column].id, number: i + 1, title: k.title, body: k.body ?? "",
        position: positions[i], version: 1, rev: 1, createdByType: actor.type, createdById: actor.id, createdAt: at, updatedAt: at,
      })))
      .returning();
    if (laid.length !== template.cards.length) throw new HttpError(500, "Internal error");
    laid.sort((a, b) => a.number - b.number);
    for (const c of laid) {
      await boardEvent(ctx, tx, actor, board, "card.created", { columnId: c.columnId }, c.id);
      await audit(tx, ctx, actor, "card.create", meta, id, `card:${c.id}`);
    }
    // The answer's cards in getBoard's order: by position, then id.
    const shown = [...laid].sort((a, b) => (a.position < b.position ? -1 : a.position > b.position ? 1 : a.id < b.id ? -1 : 1));
    return { board: await summaryOf(tx, board, true), columns: inOrder.map(toColumn), cards: await cardSummaries(tx, shown) };
  }), laysCards ? "template" : "write");
  await announce(ctx, "board.created", { board: made.board, columns: made.columns });
  if (laysCards) {
    await publish(ctx, { event: "board.reset", roomId: id, data: { boardId: made.board.id, rev: made.board.rev }, at: eventAt(ctx) });
  }
  await postBoardLine(ctx, { roomId: id, actor, system: { kind: "board.created", boardId: made.board.id } }, log);
  return made;
}

/**
 * PATCH /boards/:id {name?, description?, archived?} â†’ 200 BoardSummary. The room owner, a mod or the board's creator
 * (who may still work in the room). An archived board takes only `archived: false` (with other fields in the same call).
 */
export async function updateBoard(
  ctx: Ctx, actor: Actor, boardId: string, input: UpdateBoardRequest, meta: RequestMeta,
): Promise<BoardSummary> {
  const { board, member } = await boardForMember(ctx.db, actor, boardId);
  await assertCan(ctx.db, member, "arrange", nowOf(ctx)); // P1: work for people; work and the room's trust for an agent
  if (!canChangeBoard(actor, member, board)) throw new HttpError(403, BOARD_RIGHTS);
  refuseAgentDescription(actor, input.description);
  // P1: MCP's update_board with no field (REST's schema answers an empty body 400 before here).
  if (input.name === undefined && input.description === undefined && input.archived === undefined) throw new HttpError(400, BOARD_NOTHING);
  const name = input.name === undefined ? undefined : boardName(input.name);
  const description = input.description === undefined ? undefined : descriptionOf(input.description);
  const archive = input.archived;
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, BOARD_NOT_FOUND, {
    // A restore counts live boards: it queues with creates on the room row as a create does.
    roomMode: archive === false ? "no key update" : "key share",
    may: (me, b) => { if (!canChangeBoard(actor, me, b)) throw new HttpError(403, BOARD_RIGHTS); },
    verb: "arrange",
  }, async ({ tx, board: b, columns }) => {
    if (b.archivedAt && archive !== false) throw new HttpError(409, BOARD_ARCHIVED);
    const renamed = name !== undefined && name !== b.name;
    const described = description !== undefined && description !== b.description;
    const archiving = archive === true && !b.archivedAt;
    const restoring = archive === false && !!b.archivedAt;
    if (!renamed && !described && !archiving && !restoring) return { board: b, columns, wrote: false };
    if (restoring) {
      const [{ live }] = await tx.select({ live: count() }).from(boards).where(and(eq(boards.roomId, b.roomId), isNull(boards.archivedAt)));
      if (Number(live) >= MAX_BOARDS_PER_ROOM) throw new HttpError(409, TOO_MANY_BOARDS);
    }
    const updated = await bumpRev(tx, b.id, {
      ...(renamed ? { name } : {}),
      ...(described ? { description } : {}),
      ...(archiving ? { archivedAt: stamp(ctx) } : restoring ? { archivedAt: null } : {}),
    });
    if (archiving) {
      await boardEvent(ctx, tx, actor, b, "board.archived", {});
      await audit(tx, ctx, actor, "board.archive", meta, b.roomId, `board:${b.id}`);
    }
    if (restoring) {
      await boardEvent(ctx, tx, actor, b, "board.restored", {});
      await audit(tx, ctx, actor, "board.restore", meta, b.roomId, `board:${b.id}`);
    }
    if (renamed || described) {
      await boardEvent(ctx, tx, actor, b, "board.renamed", { name: renamed, description: described });
      await audit(tx, ctx, actor, "board.update", meta, b.roomId, `board:${b.id}`);
    }
    return { board: updated, columns, wrote: true };
  }));
  const summary = await summaryOf(ctx.db, out.board, true);
  if (out.wrote) await announce(ctx, "board.updated", { board: summary, columns: out.columns.map(toColumn) });
  // P1: the caller's own answer carries the description only when its reads do (a trusted agent under since_join or
  // mentions renames a board a person described: the event is trimmed for its sockets by boards/live.ts, this answer here).
  if (seesDescription(member)) return summary;
  const { description: _hidden, ...seen } = summary;
  return seen;
}

// ---------------------------------------------------------------- column writes

/**
 * Where a column goes among `others` (the board's columns in order, the moving one left out): before `before`, after
 * `after`, both (then after must come first), or at the end. The two columns either side of the slot, or a 400.
 */
function slotAmong(others: ColumnRow[], before: string | undefined, after: string | undefined): { lo: ColumnRow | null; hi: ColumnRow | null } {
  const at = (id: string) => {
    const i = others.findIndex((c) => c.id === id);
    if (i < 0) throw new HttpError(400, NOT_A_NEIGHBOUR);
    return i;
  };
  if (before === undefined && after === undefined) return { lo: others[others.length - 1] ?? null, hi: null };
  if (before !== undefined && after !== undefined) {
    const a = at(after);
    const b = at(before);
    if (a >= b) throw new HttpError(400, NOT_A_NEIGHBOUR);
    return { lo: others[a], hi: others[a + 1] }; // right after `after`: still before `before`
  }
  if (before !== undefined) {
    const b = at(before);
    return { lo: others[b - 1] ?? null, hi: others[b] };
  }
  const a = at(after!);
  return { lo: others[a], hi: others[a + 1] ?? null };
}

const keyFor = (slot: { lo: ColumnRow | null; hi: ColumnRow | null }) => keyBetween(slot.lo?.position ?? null, slot.hi?.position ?? null);

/** POST /boards/:id/columns {name, done?, before?, after?} â†’ 201 BoardColumn. */
export async function createColumn(
  ctx: Ctx, actor: Actor, boardId: string, input: CreateColumnRequest, meta: RequestMeta,
): Promise<BoardColumn> {
  const { board, member } = await boardForMember(ctx.db, actor, boardId);
  await assertCan(ctx.db, member, "arrange", nowOf(ctx)); // P1
  const name = columnName(input.name);
  const before = optionalId(input.before);
  const after = optionalId(input.after);
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, BOARD_NOT_FOUND, { verb: "arrange" }, async ({ tx, board: b, columns }) => {
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (columns.length >= MAX_COLUMNS_PER_BOARD) throw new HttpError(409, TOO_MANY_COLUMNS);
    const position = keyFor(slotAmong(columns, before, after));
    const [column] = await tx
      .insert(boardColumns)
      .values({ boardId: b.id, name, done: input.done === true, position, createdAt: stamp(ctx) })
      .returning();
    const updated = await bumpRev(tx, b.id);
    await boardEvent(ctx, tx, actor, b, "column.added", { columnId: column.id });
    await audit(tx, ctx, actor, "column.add", meta, b.roomId, `column:${column.id}`);
    return { board: updated, column, columns: await columnsOf(tx, b.id) };
  }));
  await announce(ctx, "board.updated", { board: await summaryOf(ctx.db, out.board, true), columns: out.columns.map(toColumn) });
  return toColumn(out.column);
}

/** PATCH /columns/:id {name?, done?} â†’ 200 BoardColumn. */
export async function updateColumn(
  ctx: Ctx, actor: Actor, columnId: string, input: UpdateColumnRequest, meta: RequestMeta,
): Promise<BoardColumn> {
  const { column, board, member } = await columnForMember(ctx.db, actor, columnId);
  await assertCan(ctx.db, member, "arrange", nowOf(ctx)); // P1
  // P1: MCP's update_column with no field (REST's schema answers an empty body 400 before here).
  if (input.name === undefined && input.done === undefined) throw new HttpError(400, COLUMN_NOTHING);
  const name = input.name === undefined ? undefined : columnName(input.name);
  const done = input.done;
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, COLUMN_NOT_FOUND, { verb: "arrange" }, async ({ tx, board: b, columns }) => {
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    const col = columns.find((c) => c.id === column.id);
    if (!col) throw new HttpError(404, COLUMN_NOT_FOUND); // deleted since the first read
    const renamed = name !== undefined && name !== col.name;
    const flipped = done !== undefined && done !== col.done;
    if (!renamed && !flipped) return { column: col, wrote: false as const };
    const [updated] = await tx
      .update(boardColumns)
      .set({ ...(renamed ? { name } : {}), ...(flipped ? { done } : {}) })
      .where(eq(boardColumns.id, col.id))
      .returning();
    if (!updated) throw new HttpError(404, COLUMN_NOT_FOUND);
    const after = await bumpRev(tx, b.id);
    await boardEvent(ctx, tx, actor, b, "column.renamed", { columnId: col.id, name: renamed, done: flipped });
    await audit(tx, ctx, actor, "column.update", meta, b.roomId, `column:${col.id}`);
    return { column: updated, wrote: true as const, board: after, columns: await columnsOf(tx, b.id) };
  }));
  if (out.wrote) {
    await announce(ctx, "board.updated", { board: await summaryOf(ctx.db, out.board, true), columns: out.columns.map(toColumn) });
  }
  return toColumn(out.column);
}

/** POST /columns/:id/move {before?, after?} â†’ 200 the board's columns in their new order. */
export async function moveColumn(
  ctx: Ctx, actor: Actor, columnId: string, input: MoveColumnRequest, meta: RequestMeta,
): Promise<BoardColumn[]> {
  const { column, board, member } = await columnForMember(ctx.db, actor, columnId);
  await assertCan(ctx.db, member, "arrange", nowOf(ctx)); // P1
  const before = optionalId(input.before);
  const after = optionalId(input.after);
  if (before === undefined && after === undefined) throw new HttpError(400, SAY_WHERE);
  if (before === column.id || after === column.id) throw new HttpError(400, NOT_A_NEIGHBOUR);
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, COLUMN_NOT_FOUND, { verb: "arrange" }, async ({ tx, board: b, columns }) => {
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    const i = columns.findIndex((c) => c.id === column.id);
    if (i < 0) throw new HttpError(404, COLUMN_NOT_FOUND);
    const others = columns.filter((c) => c.id !== column.id);
    const slot = slotAmong(others, before, after);
    // Where it is now, among the others: the same two neighbours means the move lands where it was (no rev).
    if ((slot.lo?.id ?? null) === (columns[i - 1]?.id ?? null) && (slot.hi?.id ?? null) === (columns[i + 1]?.id ?? null)) {
      return { columns, wrote: false as const };
    }
    const [moved] = await tx.update(boardColumns).set({ position: keyFor(slot) }).where(eq(boardColumns.id, column.id)).returning();
    if (!moved) throw new HttpError(404, COLUMN_NOT_FOUND);
    const updated = await bumpRev(tx, b.id);
    await boardEvent(ctx, tx, actor, b, "column.moved", { columnId: column.id });
    await audit(tx, ctx, actor, "column.move", meta, b.roomId, `column:${column.id}`);
    return { columns: await columnsOf(tx, b.id), wrote: true as const, board: updated };
  }));
  if (out.wrote) {
    await announce(ctx, "board.updated", { board: await summaryOf(ctx.db, out.board, true), columns: out.columns.map(toColumn) });
  }
  return out.columns.map(toColumn);
}

/**
 * DELETE /columns/:id[?moveTo=] â†’ 204. 409 for the board's last column, and for one holding any card (archived ones
 * too) unless `moveTo` names another column of the board (400 otherwise); then its live cards go to the end of that
 * column's live cards in their order and its archived cards change column only (they hold no place), one card_events
 * row each, the board's new rev on each, and board.reset after board.updated.
 */
export async function deleteColumn(
  ctx: Ctx, actor: Actor, columnId: string, input: { moveTo?: string }, meta: RequestMeta,
): Promise<void> {
  const { column, board, member } = await columnForMember(ctx.db, actor, columnId);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  const moveTo = optionalId(input.moveTo);
  if (moveTo !== undefined && (!isUuid(moveTo) || moveTo === column.id)) throw new HttpError(400, BAD_MOVE_TO);
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, COLUMN_NOT_FOUND, {}, async ({ tx, board: b, columns }) => {
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (!columns.some((c) => c.id === column.id)) throw new HttpError(404, COLUMN_NOT_FOUND);
    if (moveTo !== undefined && !columns.some((c) => c.id === moveTo)) throw new HttpError(400, BAD_MOVE_TO);
    if (columns.length === 1) throw new HttpError(409, LAST_COLUMN);
    // Every card in the column, archived ones too (column_id is RESTRICT): read under the board lock, which every card
    // write takes (B3a), so none lands here after this read.
    const held = await tx.select().from(cards).where(eq(cards.columnId, column.id)).orderBy(asc(cards.position), asc(cards.id));
    if (held.length && moveTo === undefined) throw new HttpError(409, COLUMN_HAS_CARDS);
    const updated = await bumpRev(tx, b.id);
    if (held.length) {
      // The live ones go to the end of the target's live cards, in their order, with keys from the one allocator
      // (boards/card-keys.ts: it rewrites the target's live keys when they would grow too long; board.reset below
      // covers that too). An archived card holds no place: it changes column and keeps the key it had.
      const live = held.filter((c) => !c.archivedAt);
      const keys = live.length ? (await placeCards(tx, { columnId: moveTo!, count: live.length, rev: updated.rev })).keys : [];
      for (const c of held) {
        const at = live.indexOf(c);
        const [m] = await tx
          .update(cards)
          .set({ columnId: moveTo!, ...(at >= 0 ? { position: keys[at] } : {}), rev: updated.rev, updatedAt: stamp(ctx) })
          .where(eq(cards.id, c.id))
          .returning({ id: cards.id });
        if (!m) throw new HttpError(409, COLUMN_HAS_CARDS);
        await boardEvent(ctx, tx, actor, b, "card.moved", { fromColumnId: column.id, toColumnId: moveTo! }, c.id);
      }
    }
    const gone = await tx.delete(boardColumns).where(eq(boardColumns.id, column.id)).returning({ id: boardColumns.id });
    if (!gone.length) throw new HttpError(404, COLUMN_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "column.removed", { columnId: column.id, ...(held.length ? { moveTo: moveTo! } : {}) });
    await audit(tx, ctx, actor, "column.remove", meta, b.roomId, `column:${column.id}`);
    return { board: updated, columns: await columnsOf(tx, b.id), moved: held.length };
  }));
  await announce(ctx, "board.updated", { board: await summaryOf(ctx.db, out.board, true), columns: out.columns.map(toColumn) });
  if (out.moved) {
    await publish(ctx, { event: "board.reset", roomId: out.board.roomId, data: { boardId: out.board.id, rev: out.board.rev }, at: eventAt(ctx) });
  }
}
