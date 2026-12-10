// What: PHASE3-SPEC B3a, cards. Reads: one card with its body (GET /cards/:id), a board's cards a page at a time
// (GET /boards/:id/cards, live or `archived=1`), a card's activity (GET /cards/:id/activity, its card_events rows) and,
// for the room owner and mods only, its history (GET /cards/:id/history: the texts edits replaced). Writes (people who
// may `work`, and agents with the `work` permission): create, edit (title and body, with the version the editor read),
// archive and restore.
// Why: cards are where agents start writing in Phase 3, so every read and every write joins the read-scope predicate
// (core/access.ts unitVisibleSql): a card an agent may not see is 404 on every route, a re-added agent starts clean
// (the predicate counts only what it made in this stay), and the hub shows an agent's socket a card event only when the
// twin (isUnitVisible, boards/live.ts) says so. Title and body are text: stored as typed (trimmed title), never parsed,
// never rendered here, never addressing or notifying anyone (explicit mentions are B6's, by id).
// How it works:
//   - THE BOARD LOCK (boards/service.ts underBoardLock, LOCK ORDER step 3b in core/common.ts): the room FOR KEY SHARE,
//     the caller's member row re-read and assertCan(work) on it, the board row FOR UPDATE; then the card re-read with
//     the predicate on the member row read under the lock (a scope narrowed meanwhile hides it: 404), and every rule
//     checked on what was read there (board archived, card archived, version, the caps). Only a write that changes
//     something spends a rev: `UPDATE boards SET rev = rev + 1 [, next_number = next_number + 1]`, and the card takes
//     that rev (cards.rev = the board rev of its last change). A create's number comes from the same UPDATE, so numbers
//     are per board, in commit order, and never reused.
//   - Every change writes one card_events row (ids and enum words only: card.created {columnId}, card.edited {title,
//     body} as booleans, card.archived, card.restored), one audit row (card.create|edit|archive|restore, target
//     card:<id>) after `.returning()` gave the row back, and for an edit one unit_revisions row per field it replaced
//     (cause 'edit'), so text an agent acted on can't be edited away. After commit: card.created or card.updated
//     (CardSummary, no body; an archive is `archived: true`) with meta {createdAt, creatorKey, addressed}, then the line
//     (card.created, card.archived; card.edited since beta card #8, 2026-12-10) through boards/lines.ts (the skip
//     rule and the room's window).
//   - `version` rises on a title or body change only; a PATCH naming an older version is 409 "This card changed, reload
//     it". A same-value edit, a repeat archive or a repeat restore writes nothing and answers the card as it is.
//   - Caps (PHASE3-SPEC "Rate limits and caps"): 500 live cards a board; cards made by agents may not pass 125 live on a
//     board (an agent's create, and a restore of an agent-made card, 409 "Agents have filled their share of this
//     board"). A restore counts as a create for both.
//   - Rate: boards/service.ts counted(): a person in board.write.person, an agent in board.write.agent, .owner and
//     .room (boards/limits.ts), counted before the transaction and refunded when refused.
//   - B4a (2026-12-03), the move: POST /cards/:id/move {columnId, before?, after?}. The client says where (a column,
//     and a card to land before or after); the server makes the key, under the same lock. It reads the target column's
//     LIVE cards without the mover, in (position, id) order; the place is before `before` if that card is there, else
//     after `after` if that one is, else the end. "There" means a live card of that column the mover may see: a hint
//     naming a card that left, was archived, or is hidden from an agent is not an error and tells it nothing (the same
//     place as an unknown id). A move that leaves the live order as it is writes nothing. Otherwise one row changes
//     (column_id, position, rev, updated_at; `version` is left alone), unless the place can't take a key (below).
//     card_events gets card.moved {fromColumnId, toColumnId} (the same id twice for a reorder), audit card.move; the
//     room's card.moved line is posted only when the column changed.
//   - THE KEY (review fix 2026-12-03): create, restore and move all get the card's position from one allocator,
//     boards/card-keys.ts placeCards, after the rev is spent. An archived card holds no place: the order is read from
//     live cards only, and a restored card goes to the end of its column's live cards whatever key it had. When the
//     place can't take a key (it would be longer than POSITION_KEY_MAX, or the neighbours' keys are equal, too long
//     or not ours), the column's live cards get fresh short keys and the board's new rev in the same transaction, and
//     after commit board.reset follows the card's own event (card.created or card.updated) so open boards read again.
//     Archived rows are never read for order and never rewritten, so a move's work is bounded by the live cards cap.
// How to tell it works: boards/cards.test.ts, boards/cards-live.test.ts (the hidden-card doors), boards/card-races.test.ts,
// boards/card-moves.test.ts (B4a), boards/card-keys.test.ts (the allocator: creates, restores, archived cards left
// alone), core/lock-order.test.ts, core/clock.test.ts, rooms/delete-doors.test.ts, core/route-table.test.ts.
// B5 (2026-12-03): the assign and unassign writes are in boards/assignees.ts and the board side of a member leaving
// in boards/release.ts; both use cardForMember, cardView and announce from here (announce takes `alsoTo`: the member
// an unassign just removed still hears that one card.updated).
// B6 (2026-12-03, boards/comments.ts): comments use cardForMember, announce and unitMeta from here (a comment's
// events carry the card's meta; a comment posted or removed sends card.updated with the new commentCount).
// X1 (2026-12-03): MCP's get_card, create_card, update_card, move_card and archive_card call these same functions
// (mcp/routes.ts; mcp/boards.test.ts).
// What makes it stale: a new card write or read, a change to the MCP tools that call these.
import { and, asc, count, desc, eq, isNotNull, isNull, lt, ne } from "drizzle-orm";
import {
  CARD_BODY_MAX, CARD_TITLE_MAX, MAX_AGENT_CARDS_PER_BOARD, MAX_CARDS_PER_BOARD, NAME_BAD_CHARS, NAME_BLANK_CHARS,
  nameCharsProblem,
  type Actor, type CardActivityPage, type CardEventKind, type CardEventView, type CardView, type CardsPage,
  type CreateCardRequest, type MoveCardRequest, type UnitHistory, type UpdateCardRequest,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { boards, cardAssignees, cardEvents, cards, roomMembers, rooms, unitMentions, unitRevisions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, publish, type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan, unitVisibleSql, type UnitVisibilityMeta } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { eventAt } from "../chat/service.js";
import type { LineLog } from "../chat/system-lines.js";
import {
  BOARD_ARCHIVED, BOARD_NOT_FOUND, boardEvent, boardForMember, bumpRev, cardSummaries, counted, memberOn, optionalId,
  underBoardLock, type BoardRow, type CardRow, type ColumnRow,
} from "./service.js";
import { postBoardLine } from "./lines.js";
import { liveCardsOf, placeCards } from "./card-keys.js";

export const CARD_NOT_FOUND = "Card not found";
export const CARD_CHANGED = "This card changed, reload it";
export const CARD_ARCHIVED = "This card is archived";
export const TOO_MANY_CARDS = `A board holds at most ${MAX_CARDS_PER_BOARD} live cards: archive some first`;
export const AGENTS_SHARE_FULL = "Agents have filled their share of this board. Archive one of the agents' cards first.";
export const CARD_TITLE_EMPTY = "Card title can't be empty";
export const CARD_TITLE_LONG = `Card titles max out at ${CARD_TITLE_MAX} characters`;
export const CARD_BODY_LONG = `Card text maxes out at ${CARD_BODY_MAX.toLocaleString("en-US")} characters`;
export const NOT_THIS_BOARD = "columnId must name a column on this board";
export const BAD_HINT = "before and after must be card ids";
export const NOTHING_TO_UPDATE = "Nothing to update (title, body)";
export const HISTORY_MODS_ONLY = "Only the room owner or a mod can read a card's history";
/** A page of cards or activity: 1..100, 50 by default (PHASE3-SPEC B3a). */
export const PAGE_DEFAULT = 50;
export const PAGE_MAX = 100;

// ---------------------------------------------------------------- finding a card for a member

/**
 * The card, its board and the caller's membership of its room, when the caller may see the card (unitVisibleSql on the
 * caller's member row), else 404 CARD_NOT_FOUND: an unknown id, a card of a room I'm not in or of a deleted room, and a
 * card my scope hides all answer the same, so an agent can't tell a hidden card exists. A card is reached by its own
 * id, so rooms.deleted_at is checked here (PHASE3-SPEC M2a "What is true now").
 */
export async function cardForMember(db: Db | Tx, actor: Actor, cardId: string): Promise<{ card: CardRow; board: BoardRow; member: MemberRow }> {
  const id = canonId(cardId);
  if (!isUuid(id)) throw new HttpError(404, CARD_NOT_FOUND);
  const [row] = await db
    .select({ card: cards, board: boards, member: roomMembers })
    .from(cards)
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(rooms, and(eq(rooms.id, cards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(cards.roomId, actor))
    .where(and(eq(cards.id, id), unitVisibleSql("card", "cards", "room_members")))
    .limit(1);
  if (!row) throw new HttpError(404, CARD_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- views and events

export async function cardView(db: Db | Tx, card: CardRow): Promise<CardView> {
  const [summary] = await cardSummaries(db, [card]);
  return { ...summary, body: card.body };
}

/**
 * What the hub needs to decide which agent sockets may hear of this card (core/access.ts isUnitVisible): when it was
 * made, by whom, and every member key it is addressed to (card_assignees, unit_mentions). Never sent to a client.
 */
export async function unitMeta(db: Db, card: CardRow): Promise<UnitVisibilityMeta> {
  const assigned = await db
    .select({ type: cardAssignees.memberType, id: cardAssignees.memberId })
    .from(cardAssignees)
    .where(eq(cardAssignees.cardId, card.id));
  const mentioned = await db
    .select({ type: unitMentions.memberType, id: unitMentions.memberId })
    .from(unitMentions)
    .where(and(eq(unitMentions.unitType, "card"), eq(unitMentions.unitId, card.id)));
  return {
    createdAt: card.createdAt,
    creatorKey: keyOf({ type: card.createdByType, id: card.createdById }),
    addressed: [...new Set([...assigned, ...mentioned].map(keyOf))],
  };
}

/**
 * card.created / card.updated (CardSummary, no body) with the card's meta, after commit, best-effort. B5: `alsoTo` are
 * member keys this one event is addressed to beyond the card's rows: the member an unassign just removed, who still
 * hears that last card.updated (PHASE3-SPEC B5) and so learns the card left its hands.
 */
export async function announce(
  ctx: Ctx, event: "card.created" | "card.updated", card: CardRow, alsoTo: readonly string[] = [],
): Promise<CardView> {
  const view = await cardView(ctx.db, card);
  const { body: _body, ...summary } = view;
  const meta = await unitMeta(ctx.db, card);
  await publish(
    ctx, { event, roomId: card.roomId, data: summary, at: eventAt(ctx) },
    alsoTo.length ? { ...meta, addressed: [...new Set([...meta.addressed, ...alsoTo])] } : meta,
  );
  return view;
}

/**
 * board.reset after a write whose placement rewrote its column's keys (boards/card-keys.ts): the other cards' keys
 * changed and no card event says so, so every open board reads the board again. After commit, after the card's own event.
 */
async function announceRewrite(ctx: Ctx, card: CardRow, rev: number): Promise<void> {
  await publish(ctx, { event: "board.reset", roomId: card.roomId, data: { boardId: card.boardId, rev }, at: eventAt(ctx) });
}

// ---------------------------------------------------------------- input rules

/** A title: trimmed, storable and not key-shaped (refuseText), visible, at most CARD_TITLE_MAX, one line of plain text. */
function cardTitle(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, CARD_TITLE_EMPTY);
  const title = raw.trim();
  refuseText(title);
  if (isBlankText(title)) throw new HttpError(400, CARD_TITLE_EMPTY);
  if (title.length > CARD_TITLE_MAX) throw new HttpError(400, CARD_TITLE_LONG);
  // As board and column names: no line breaks, control, direction or blank-looking characters (a title is one line on
  // the board, and a direction override could make it read as something else). "@" stays allowed: it addresses no one.
  const p = nameCharsProblem(title);
  if (p === NAME_BAD_CHARS || p === NAME_BLANK_CHARS) throw new HttpError(400, p.replace(/^Names/, "Card titles"));
  return title;
}

/** A body: stored as typed (Markdown source, a checklist is a task list in it), storable, at most CARD_BODY_MAX. */
function cardBody(raw: unknown): string {
  if (typeof raw !== "string") throw new HttpError(400, CARD_BODY_LONG);
  refuseText(raw);
  if (raw.length > CARD_BODY_MAX) throw new HttpError(400, CARD_BODY_LONG);
  return raw;
}

const pageLimit = (v: unknown) => (v === undefined ? PAGE_DEFAULT : Number(v));

// ---------------------------------------------------------------- the caps

/** 409 unless one more live card fits the board, and (when `byAgent`) one more agent-made one (PHASE3-SPEC B3a). */
async function roomForOneMore(tx: Tx, boardId: string, byAgent: boolean): Promise<void> {
  const live = and(eq(cards.boardId, boardId), isNull(cards.archivedAt));
  const [{ n }] = await tx.select({ n: count() }).from(cards).where(live);
  if (Number(n) >= MAX_CARDS_PER_BOARD) throw new HttpError(409, TOO_MANY_CARDS);
  if (!byAgent) return;
  const [{ agentMade }] = await tx.select({ agentMade: count() }).from(cards).where(and(live, eq(cards.createdByType, "agent")));
  if (Number(agentMade) >= MAX_AGENT_CARDS_PER_BOARD) throw new HttpError(409, AGENTS_SHARE_FULL);
}

// ---------------------------------------------------------------- reads

/** GET /cards/:id → CardView (404 unknown, not a member, outside scope). */
export async function getCard(ctx: Ctx, actor: Actor, cardId: string): Promise<CardView> {
  const { card } = await cardForMember(ctx.db, actor, cardId);
  return cardView(ctx.db, card);
}

/**
 * GET /boards/:id/cards?archived=1&before=&limit= → CardsPage: the board's live cards (or, with archived=1, its archived
 * ones) the caller may see, newest number first; `before` is a card number (cards numbered below it), `limit` 1..100.
 */
export async function listCards(
  ctx: Ctx, actor: Actor, boardId: string, opts: { archived?: boolean; before?: number; limit?: number } = {},
): Promise<CardsPage> {
  const { board } = await boardForMember(ctx.db, actor, boardId);
  const limit = pageLimit(opts.limit);
  const rows = await ctx.db
    .select({ card: cards })
    .from(cards)
    .innerJoin(roomMembers, memberOn(cards.roomId, actor))
    .where(and(
      eq(cards.boardId, board.id),
      opts.archived ? isNotNull(cards.archivedAt) : isNull(cards.archivedAt),
      opts.before === undefined ? undefined : lt(cards.number, opts.before),
      unitVisibleSql("card", "cards", "room_members"),
    ))
    .orderBy(desc(cards.number))
    .limit(limit + 1);
  const page = rows.slice(0, limit).map((r) => r.card);
  return { cards: await cardSummaries(ctx.db, page), hasMore: rows.length > limit };
}

/** GET /cards/:id/activity?before=&limit= → the card's card_events rows, newest first; `before` is an event id. */
export async function cardActivity(
  ctx: Ctx, actor: Actor, cardId: string, opts: { before?: number; limit?: number } = {},
): Promise<CardActivityPage> {
  const { card } = await cardForMember(ctx.db, actor, cardId);
  const limit = pageLimit(opts.limit);
  const rows = await ctx.db
    .select()
    .from(cardEvents)
    .where(and(eq(cardEvents.cardId, card.id), opts.before === undefined ? undefined : lt(cardEvents.id, opts.before)))
    .orderBy(desc(cardEvents.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const authors = await loadAuthors(ctx.db, page.map((e) => ({ type: e.actorType, id: e.actorId })));
  const events: CardEventView[] = page.map((e) => ({
    id: e.id,
    boardId: e.boardId,
    cardId: card.id,
    actor: authors.get(keyOf({ type: e.actorType, id: e.actorId }))!,
    kind: e.kind as CardEventKind,
    data: e.data as CardEventView["data"],
    at: e.at.toISOString(),
  }));
  return { events, hasMore: rows.length > limit };
}

/**
 * GET /cards/:id/history → UnitHistory: every title or body an edit replaced, oldest first, with who replaced it and
 * when. The room's owner and mods only (a member 403; agents never reach the route: people only, the auth hook's 403).
 */
export async function cardHistory(ctx: Ctx, actor: Actor, cardId: string): Promise<UnitHistory> {
  const { card, member } = await cardForMember(ctx.db, actor, cardId);
  if (actor.type !== "user" || !isModerator(member.role)) throw new HttpError(403, HISTORY_MODS_ONLY);
  const revs = await ctx.db
    .select()
    .from(unitRevisions)
    .where(and(eq(unitRevisions.targetType, "card"), eq(unitRevisions.targetId, card.id)))
    .orderBy(asc(unitRevisions.id));
  const authors = await loadAuthors(ctx.db, revs.map((r) => ({ type: r.byType, id: r.byId })));
  return {
    targetType: "card",
    targetId: card.id,
    revisions: revs.map((r) => ({
      id: r.id,
      field: r.field as "title" | "body",
      oldText: r.oldText,
      cause: r.cause as "edit" | "delete",
      by: authors.get(keyOf({ type: r.byType, id: r.byId }))!,
      at: r.at.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------- writes

/**
 * POST /boards/:id/cards {title, body?, columnId?} → 201 CardView at the end of the column (the first by default):
 * after its last live card. board.reset follows card.created when the placement rewrote the column's keys.
 */
export async function createCard(
  ctx: Ctx, actor: Actor, boardId: string, input: CreateCardRequest, meta: RequestMeta, log?: LineLog,
): Promise<CardView> {
  const { board, member } = await boardForMember(ctx.db, actor, boardId);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  const title = cardTitle(input.title);
  const body = input.body === undefined ? "" : cardBody(input.body);
  const columnId = optionalId(input.columnId);
  const { card, rewrote, rev } = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, BOARD_NOT_FOUND, {}, async ({ tx, board: b, columns }) => {
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    const column = columnId === undefined ? columns[0] : columns.find((c) => c.id === columnId);
    if (!column) throw new HttpError(400, NOT_THIS_BOARD);
    await roomForOneMore(tx, b.id, actor.type === "agent");
    const updated = await bumpRev(tx, b.id, {}, true);
    const placed = await placeCards(tx, { columnId: column.id, rev: updated.rev }); // the end of the column's live cards
    const [position] = placed.keys;
    const at = stamp(ctx);
    const [made] = await tx
      .insert(cards)
      .values({
        boardId: b.id, roomId: b.roomId, columnId: column.id, number: updated.nextNumber - 1, title, body, position,
        version: 1, rev: updated.rev, createdByType: actor.type, createdById: actor.id, createdAt: at, updatedAt: at,
      })
      .returning();
    if (!made) throw new HttpError(500, "Internal error");
    await boardEvent(ctx, tx, actor, b, "card.created", { columnId: column.id }, made.id);
    await audit(tx, ctx, actor, "card.create", meta, b.roomId, `card:${made.id}`);
    return { card: made, rewrote: placed.rewrote, rev: updated.rev };
  }));
  const view = await announce(ctx, "card.created", card);
  if (rewrote) await announceRewrite(ctx, card, rev);
  await postBoardLine(ctx, {
    roomId: card.roomId, actor, system: { kind: "card.created", boardId: card.boardId, cardId: card.id, cardNumber: card.number },
  }, log);
  return view;
}

/**
 * One card write under the board lock: the card re-read with the predicate on the member row read under the lock (404
 * when it is gone or now hidden), the board's archive checked first (409), then `fn` decides on the card as it is now.
 */
async function underCardLock<T>(
  ctx: Ctx, actor: Actor, cardId: string, fn: (l: { tx: Tx; board: BoardRow; card: CardRow; columns: ColumnRow[] }) => Promise<T>,
): Promise<{ card: CardRow; out: T }> {
  const { card, board, member } = await cardForMember(ctx.db, actor, cardId);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  return { card, out: await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, CARD_NOT_FOUND, {}, async ({ tx, board: b, columns }) => {
    const { card: now } = await cardForMember(tx, actor, card.id);
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    return fn({ tx, board: b, card: now, columns });
  })) };
}

/**
 * PATCH /cards/:id {version, title?, body?} → 200 CardView. 409 CARD_CHANGED when `version` isn't the card's; 409 when
 * the card is archived. The same values write nothing (no version, no rev, no rows, no event).
 */
export async function updateCard(
  ctx: Ctx, actor: Actor, cardId: string, input: UpdateCardRequest, meta: RequestMeta, log?: LineLog,
): Promise<CardView> {
  const title = input.title === undefined ? undefined : cardTitle(input.title);
  const body = input.body === undefined ? undefined : cardBody(input.body);
  if (title === undefined && body === undefined) {
    await cardForMember(ctx.db, actor, cardId); // a card I can't see is 404 before anything about the request
    throw new HttpError(400, NOTHING_TO_UPDATE);
  }
  const { out } = await underCardLock(ctx, actor, cardId, async ({ tx, board: b, card: c }) => {
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    if (input.version !== c.version) throw new HttpError(409, CARD_CHANGED);
    const retitled = title !== undefined && title !== c.title;
    const rewritten = body !== undefined && body !== c.body;
    if (!retitled && !rewritten) return { card: c, wrote: false };
    const updated = await bumpRev(tx, b.id);
    const at = stamp(ctx);
    const [edited] = await tx
      .update(cards)
      .set({ ...(retitled ? { title } : {}), ...(rewritten ? { body } : {}), version: c.version + 1, rev: updated.rev, updatedAt: at })
      .where(and(eq(cards.id, c.id), eq(cards.version, c.version)))
      .returning();
    if (!edited) throw new HttpError(409, CARD_CHANGED);
    const replaced = [...(retitled ? [["title", c.title]] : []), ...(rewritten ? [["body", c.body]] : [])] as ["title" | "body", string][];
    await tx.insert(unitRevisions).values(replaced.map(([field, oldText]) => ({
      targetType: "card", targetId: c.id, roomId: c.roomId, field, oldText, cause: "edit", byType: actor.type, byId: actor.id, at,
    })));
    await boardEvent(ctx, tx, actor, b, "card.edited", { title: retitled, body: rewritten }, c.id);
    await audit(tx, ctx, actor, "card.edit", meta, c.roomId, `card:${c.id}`);
    return { card: edited, wrote: true };
  });
  if (!out.wrote) return cardView(ctx.db, out.card); // the same values: no event, no line
  const view = await announce(ctx, "card.updated", out.card);
  // Beta card #8 (2026-12-10): one card.edited line (ids and the number; never the text), through the skip rule.
  await postBoardLine(ctx, {
    roomId: out.card.roomId, actor,
    system: { kind: "card.edited", boardId: out.card.boardId, cardId: out.card.id, cardNumber: out.card.number },
  }, log);
  return view;
}

/** POST /cards/:id/archive → 200 CardView; a repeat writes nothing. Off the board and out of every live count. */
export async function archiveCard(ctx: Ctx, actor: Actor, cardId: string, meta: RequestMeta, log?: LineLog): Promise<CardView> {
  const { out } = await underCardLock(ctx, actor, cardId, async ({ tx, board: b, card: c }) => {
    if (c.archivedAt) return { card: c, wrote: false };
    const updated = await bumpRev(tx, b.id);
    const at = stamp(ctx);
    const [archived] = await tx
      .update(cards)
      .set({ archivedAt: at, rev: updated.rev, updatedAt: at })
      .where(and(eq(cards.id, c.id), isNull(cards.archivedAt)))
      .returning();
    if (!archived) throw new HttpError(404, CARD_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "card.archived", {}, c.id);
    await audit(tx, ctx, actor, "card.archive", meta, c.roomId, `card:${c.id}`);
    return { card: archived, wrote: true };
  });
  if (!out.wrote) return cardView(ctx.db, out.card);
  const view = await announce(ctx, "card.updated", out.card);
  await postBoardLine(ctx, {
    roomId: out.card.roomId, actor,
    system: { kind: "card.archived", boardId: out.card.boardId, cardId: out.card.id, cardNumber: out.card.number },
  }, log);
  return view;
}

/**
 * POST /cards/:id/restore → 200 CardView at the end of its column's live cards (the key it had while archived means
 * nothing); a repeat writes nothing. It counts as a create for the caps (500 live; an agent-made card back past 125 is
 * 409, whoever restores it). No line (PHASE3-SPEC B1's kinds). board.reset follows card.updated when the placement
 * rewrote the column's keys.
 */
export async function restoreCard(ctx: Ctx, actor: Actor, cardId: string, meta: RequestMeta): Promise<CardView> {
  const { out } = await underCardLock(ctx, actor, cardId, async ({ tx, board: b, card: c }) => {
    if (!c.archivedAt) return { card: c, wrote: false as const };
    await roomForOneMore(tx, b.id, c.createdByType === "agent");
    const updated = await bumpRev(tx, b.id);
    const placed = await placeCards(tx, { columnId: c.columnId, cardId: c.id, rev: updated.rev }); // the end, among live cards
    const [position] = placed.keys;
    const [restored] = await tx
      .update(cards)
      .set({ archivedAt: null, position, rev: updated.rev, updatedAt: stamp(ctx) })
      .where(and(eq(cards.id, c.id), isNotNull(cards.archivedAt)))
      .returning();
    if (!restored) throw new HttpError(404, CARD_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "card.restored", {}, c.id);
    await audit(tx, ctx, actor, "card.restore", meta, c.roomId, `card:${c.id}`);
    return { card: restored, wrote: true as const, rewrote: placed.rewrote, rev: updated.rev };
  });
  if (!out.wrote) return cardView(ctx.db, out.card);
  const view = await announce(ctx, "card.updated", out.card);
  if (out.rewrote) await announceRewrite(ctx, out.card, out.rev);
  return view;
}

// ---------------------------------------------------------------- B4a: the move

/** An id a move names (columnId, before, after): a string that is a uuid, canonical; anything else is `refusal`. */
function namedId(raw: unknown, refusal: string): string {
  const id = typeof raw === "string" ? canonId(raw) : "";
  if (!isUuid(id)) throw new HttpError(400, refusal);
  return id;
}

/**
 * POST /cards/:id/move {columnId, before?, after?}: 200 CardView (see the header, B4a). 400 for a columnId that is no
 * column of this card's board, or a hint that is not an id; 404 for a card I can't see; 403 without `work`; 409 for an
 * archived board or card. A move that lands where the card is writes nothing and answers the card as it is.
 */
export async function moveCard(
  ctx: Ctx, actor: Actor, cardId: string, input: MoveCardRequest, meta: RequestMeta, log?: LineLog,
): Promise<CardView> {
  const columnId = namedId(input.columnId, NOT_THIS_BOARD);
  const before = input.before === undefined ? undefined : namedId(input.before, BAD_HINT);
  const after = input.after === undefined ? undefined : namedId(input.after, BAD_HINT);
  const { out } = await underCardLock(ctx, actor, cardId, async ({ tx, board: b, card: c, columns }) => {
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    if (!columns.some((col) => col.id === columnId)) throw new HttpError(400, NOT_THIS_BOARD);
    // The target column's live cards without the mover, in board order. Archived cards hold no place: they are not
    // read here, so the work of a move is bounded by the live cards cap however many archived cards the column has.
    const others = await liveCardsOf(tx, columnId, c.id);
    // A hint counts only when it names a live card of that column the mover may see (the predicate, on the member
    // row as it is under the lock). Anything else reads as a card that left: no error, and nothing learned.
    // The live cards of the target column the mover may SEE (for a person: all of them). Both the hints and the
    // "lands where it is" rule are judged on these alone (review 2026-12-03: judged on every live card, an agent's
    // reorder that changed nothing it could see still wrote when a hidden card sat in the gap, and the new rev told
    // it so).
    const seen = new Set((await tx
      .select({ id: cards.id })
      .from(cards)
      .innerJoin(roomMembers, memberOn(cards.roomId, actor))
      .where(and(
        eq(cards.columnId, columnId), ne(cards.id, c.id), isNull(cards.archivedAt),
        unitVisibleSql("card", "cards", "room_members"),
      ))).map((r) => r.id));
    const indexOf = (id: string | undefined) => (id !== undefined && id !== c.id && seen.has(id) ? others.findIndex((o) => o.id === id) : -1);
    const bi = indexOf(before);
    const ai = indexOf(after);
    const slot = bi >= 0 ? bi : ai >= 0 ? ai + 1 : others.length; // the mover goes in front of others[slot]
    // Where it lands among the cards the mover sees against where it is among them: the same place writes nothing.
    if (columnId === c.columnId) {
      const seenAhead = others.slice(0, slot).filter((o) => seen.has(o.id)).length;
      const seenAheadNow = others.filter((o) => seen.has(o.id) && (o.position < c.position || (o.position === c.position && o.id < c.id))).length;
      if (seenAhead === seenAheadNow) return { card: c, wrote: false as const };
    }
    const updated = await bumpRev(tx, b.id);
    // The key, from the one allocator: two equal keys, a key this code never made or one that would be too long make
    // it give the column's live cards fresh keys (it writes the others; the mover's own row is written just below).
    const placed = await placeCards(tx, { columnId, cardId: c.id, slot, others, rev: updated.rev });
    const [position] = placed.keys;
    const rebalanced = placed.rewrote;
    const [moved] = await tx
      .update(cards)
      .set({ columnId, position, rev: updated.rev, updatedAt: stamp(ctx) })
      .where(and(eq(cards.id, c.id), isNull(cards.archivedAt)))
      .returning();
    if (!moved) throw new HttpError(404, CARD_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "card.moved", { fromColumnId: c.columnId, toColumnId: columnId }, c.id);
    await audit(tx, ctx, actor, "card.move", meta, c.roomId, `card:${c.id}`);
    return { card: moved, wrote: true as const, from: c.columnId, rebalanced, rev: updated.rev };
  });
  if (!out.wrote) return cardView(ctx.db, out.card);
  const view = await announce(ctx, "card.updated", out.card);
  if (out.rebalanced) await announceRewrite(ctx, out.card, out.rev);
  if (out.from !== out.card.columnId) {
    await postBoardLine(ctx, {
      roomId: out.card.roomId, actor,
      system: {
        kind: "card.moved", boardId: out.card.boardId, cardId: out.card.id, cardNumber: out.card.number,
        fromColumnId: out.from, toColumnId: out.card.columnId,
      },
    }, log);
  }
  return view;
}
