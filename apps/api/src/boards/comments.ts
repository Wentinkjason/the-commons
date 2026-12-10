// What: PHASE3-SPEC B6, card comments and explicit mentions. Reads: a card's comments a page at a time, newest first
// (GET /cards/:id/comments), and for the room's owner and mods the texts edits and deletes replaced
// (GET /card-comments/:id/history). Writes: post (POST /cards/:id/comments {body, mentions?}), edit your own
// (PATCH /card-comments/:id {body}), remove (DELETE /card-comments/:id: the author, the owner or a mod). Plus the
// `card.mention` and `card.comment` notifications and their view (the registry in notifications/service.ts).
// Why: comments are where people and agents talk about a card, and a comment's `mentions` is the ONLY way a comment
// addresses an agent: a mention by id from a person who is not a guest writes a unit_mentions row, and that row is
// what lets an agent whose scope hides the card read it (core/access.ts unitVisibleSql). So the rules here are about who
// may open that door. A guest or an agent can never open it: their mention only notifies, and only a member who can
// already see the card. Nothing typed opens it either: a typed "@name" reaches people only, as in chat. And the door
// closes again when the comment is removed.
// How it works:
//   - THE HIDDEN-CARD RULE: every route finds the card (or the comment's card) through the read-scope predicate on the
//     caller's member row first, so a comment on a card the caller may not see is the same 404 as an unknown id, and
//     again under the lock. A card that is visible is visible whole: all of its comments.
//   - Order of refusals (post): 404 "Card not found"; 403 without `comment` (people: every role, guests too; agents:
//     `work` and `post`, not muted, not a guest); 400 for the body (empty, over COMMENT_BODY_MAX, text that can't be
//     stored or is shaped like an agent key) and for `mentions` (its shape, more than 20, the author's own id); 429 for
//     the windows; then under the lock 409 "This board is archived" or "This card is archived"; 400 for a mention that
//     is not a current member; for a guest, 400 GUESTS_MENTION unless every mention is an assignee or the creator; for a
//     guest or an agent, 400 CANT_SEE_CARD unless every mention can already see the card; then the loop guard's 429.
//   - THE BOARD LOCK (boards/service.ts underBoardLock, asking `comment` instead of `work`): the room FOR KEY SHARE,
//     my member row and the verb again, the agents the write may notify FOR KEY SHARE (LOCK ORDER step 2: the mentioned
//     agents and the card's agent followers, below), the board FOR UPDATE, the card re-read through the predicate. Comments
//     of one board are written one at a time, so on one card seq order is commit order, the loop guard counts true
//     rows, and "one open notification per target and card" can't be raced past.
//   - MENTIONS: `mentions` ids (members of the room, never the author) and people the body names with "@name" (Phase
//     2's function, chat/mentions.ts, people only; a guest's typed names count only for the assignees and the creator).
//     From a person who is not a guest each id becomes a unit_mentions row (via 'comment', source = the comment) through
//     notifications/write.ts addressMembers, the one writer; from a guest or an agent nothing is stored. Everyone so
//     named is owed `card.mention`; every FOLLOWER other than the author and not named is owed `card.comment`. Someone
//     who already has an unread card.mention or card.comment for this card gets no second row: an unread card.comment's
//     view points at the newest comment since instead, and when someone holding either kind is named, that row is
//     moved to the new mention (its payload rewritten, and a card.comment becomes a card.mention), so its view names
//     who mentioned them last and a mention is never hidden behind a card.comment. An edit adds no mention of either
//     kind.
//   - FOLLOWERS (PHASE3-SPEC B6, changed 2026-12-03 with the owner's approval: before, only assignees were told): the
//     card's assignees, the member who made the card, and every member with a comment on it that is not removed. Each
//     is told only if, at the moment of the comment, it is still a member of the room AND the read-scope predicate shows
//     it the card (seeingCard, the same check a guest's or an agent's mention goes through). A muted member is still
//     told (reading is allowed). So commenting on a card means hearing of later comments on it, and a removed comment
//     stops making its author a follower unless they made the card or are assigned to it.
//   - A post and a delete spend one board rev, which the card takes (the comment count on the board is part of the
//     CardSummary, and "the higher rev wins" is how an open board takes it); an edit spends none. The card's `version`
//     and `updated_at` are left alone. Each write: one audit row (comment.create | edit | delete, target comment:<id>).
//     An edit and a delete save the body they replace to unit_revisions (cause 'edit' | 'delete'); a delete also blanks
//     the row's body, deletes its unit_mentions rows (it stops addressing) and so takes its text out of every
//     notification (their views read the comment as it is now); since 2026-12-03 (mention edges) it also takes the
//     UNREAD notices left pointing at nothing out of the unread count (notifications/write.ts withdrawCommentNotices),
//     so none keeps a bell lit or wakes a wait; they stay listed as before.
//   - LOOP GUARD: an agent's comment is refused 429 "Waiting for a person" when the card's newest LOOP_GUARD comments
//     (removed ones count: they were posted) are all agents'. A person's comment between lifts it. Since 2026-12-04
//     the 429 also carries `lifts` and `hint` (core/limits.ts waitingForAPerson("card")): retrying won't lift it.
//     Since 2026-12-05 (the owner in Ren's Place: "the room owner be able to set the limits"): the number is the room's
//     own (settings.agents.cardCommentsInARow, 1-50, default LOOP_GUARD = 4), read under the lock on every agent comment,
//     and the run's first refusal puts one card.waiting line in the room and an audit row (chat/waiting.ts
//     postCardWaiting); the card's newest comments page carries the line in the card's words while it stands
//     (`waiting`). Tests: boards/card-brake.test.ts.
//   - Rate: a person's post or edit in board.comment.person (boards/limits.ts); an agent's in Phase 2's six post
//     windows (core/limits.ts reserveWrite). Counted before the transaction, refunded when the write is refused. The
//     room's chat counter (the room's agent posts in a row) is not touched: the card's own guard is the comment rule.
//   - After commit: comment.created | edited | deleted (CommentView) with the card's meta beside it, so the hub shows
//     it to exactly the agent sockets that may see the card (boards/live.ts commentVisibility, which also cuts
//     `mentions` to the agent's own id); a delete's event is also addressed to the members it just stopped addressing
//     (a tombstone with no text: how an agent holding that comment learns it is gone). Then card.updated for a post or
//     a delete, then notification.created to each notified member's own sockets: the new rows, and a card.comment
//     moved to a card.mention again under its own id (since 2026-12-04), so an open bell replaces it and an agent's
//     wait wakes. Then (beta card #8, 2026-12-10; before, no room line) one card.commented line through
//     boards/lines.ts: the card's ids and number, never the comment's text.
//   - The notification's view: open (room, board, card number, title cut to 140, the comment it points at with `by`
//     and an excerpt of its current text; see commentNoticeViews for which comment and whose name) only while the
//     reader is a member, the room is not deleted and the card is visible to the reader; otherwise {id, kind,
//     createdAt, readAt} and `closed: true`.
// How to tell it works: boards/comments.test.ts (every rule above and the spec's Tests line; "B6 followers" for who is
// told), boards/comments-live.test.ts (sockets, the wait waking on a notification, an agent follower whose view of the
// card closed hearing nothing), core/lock-order.test.ts,
// core/route-table.test.ts, rooms/delete-doors.test.ts, core/clock.test.ts.
// X1 (2026-12-03): MCP's list_card_comments and comment_on_card call listComments and createComment (mcp/routes.ts).
// What makes it stale: a change to the MCP tools that call these, M8 (canNotify reads blocks),
// M2b (a muted person's `comment` is refused in assertCan), D5a (message and share rows in unit_mentions).
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import {
  COMMENT_BODY_MAX, ROOM_RUNS,
  type Actor, type Author, type CommentView, type CommentsPage, type CreateCommentRequest, type MentionRef,
  type NotificationView, type UnitHistory,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, boards, cardAssignees, cardComments, cards, notifications, roomMembers, rooms, unitMentions, unitRevisions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, canonId, isModerator, isUuid, keyOf, loadAuthors, loadProfiles, publish, type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { assertCan, unitVisibleSql } from "../core/access.js";
import { cutText, isBlankText, refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { limitKey, reserveWrite, roomRunNumber, tripOf, waitingForAPerson, waitingTrip, type Slot } from "../core/limits.js";
import { cardLineStands, cardWaiting, postCardWaiting } from "../chat/waiting.js"; // 2026-12-05: the card's brake, visible
import { findMentions } from "../chat/mentions.js";
import { eventAt, mentionRefs, notInRoom, wrongMentionType } from "../chat/service.js";
import { addressMembers, withdrawCommentNotices } from "../notifications/write.js";
import { baseView, publishCreated, registerNotificationView, type NotificationRow } from "../notifications/service.js";
import { BOARD_ARCHIVED, bumpRev, memberOn, underBoardLock, type BoardRow, type CardRow } from "./service.js";
import { CARD_ARCHIVED, CARD_NOT_FOUND, PAGE_DEFAULT, announce, cardForMember, unitMeta } from "./cards.js";
import { NOTIFIED_TITLE_MAX, cardsOpenTo, openKey, recipientOf } from "./assignees.js";
import { BOARD_COMMENT_PERSON } from "./limits.js";
import { postBoardLine } from "./lines.js";
import type { LineLog } from "../chat/system-lines.js";

export const COMMENT_NOT_FOUND = "Comment not found";
export const COMMENT_EMPTY = "Comment is empty";
export const COMMENT_EMPTY_EDIT = "Comment is empty (delete it instead)";
export const COMMENT_LONG = `Comments max out at ${COMMENT_BODY_MAX} characters`;
export const CANT_MENTION_SELF = "You can't mention yourself";
export const CANT_SEE_CARD = "That member can't see this card";
export const GUESTS_MENTION = "Guests can mention only this card's assignees and creator";
export const ONLY_YOUR_COMMENTS = "You can only edit your own comments";
export const COMMENT_DELETED = "That comment was deleted";
export const DELETE_RIGHTS = "Only the author, the room owner or a mod can delete this";
export const COMMENT_HISTORY_MODS_ONLY = "Only the room owner or a mod can read a comment's history";
/**
 * This many agent comments in a row on one card, with no person's between: the next agent comment is 429. The DEFAULT
 * since 2026-12-05: the room's owner sets the room's own (settings.agents.cardCommentsInARow, 1-50, ROOM_RUNS).
 */
export const LOOP_GUARD = ROOM_RUNS.cardCommentsInARow.default;
/** A card.mention or card.comment notification shows at most this much of the comment it points at. */
export const COMMENT_EXCERPT_MAX = 140;

export type CommentRow = typeof cardComments.$inferSelect;
const authorOfRow = (c: Pick<CommentRow, "authorType" | "authorId">): Actor => ({ type: c.authorType, id: c.authorId });

// ---------------------------------------------------------------- input rules

/**
 * A comment's text: the message rule (chat/service.ts messageBody) in a comment's words. Trimmed; invisible-only is
 * empty; at most COMMENT_BODY_MAX UTF-16 units; storable and not shaped like an agent key (core/text.ts refuseText).
 */
function commentBody(raw: unknown, empty: string): string {
  if (typeof raw !== "string") throw new HttpError(400, empty);
  const body = raw.trim();
  if (isBlankText(body)) throw new HttpError(400, empty);
  if (body.length > COMMENT_BODY_MAX) throw new HttpError(400, COMMENT_LONG);
  refuseText(body);
  return body;
}

// ---------------------------------------------------------------- finding a comment for a member

/**
 * The comment, its card and board and the caller's membership, when the caller may see the CARD (unitVisibleSql on the
 * caller's member row), else 404 COMMENT_NOT_FOUND: an unknown id, a comment in a room I'm not in or a deleted room,
 * and a comment on a card my scope hides all answer the same.
 */
export async function commentForMember(
  db: Db | Tx, actor: Actor, commentId: string,
): Promise<{ comment: CommentRow; card: CardRow; board: BoardRow; member: MemberRow }> {
  const id = canonId(commentId);
  if (!isUuid(id)) throw new HttpError(404, COMMENT_NOT_FOUND);
  const [row] = await db
    .select({ comment: cardComments, card: cards, board: boards, member: roomMembers })
    .from(cardComments)
    .innerJoin(cards, eq(cards.id, cardComments.cardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(rooms, and(eq(rooms.id, cards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(cards.roomId, actor))
    .where(and(eq(cardComments.id, id), unitVisibleSql("card", "cards", "room_members")))
    .limit(1);
  if (!row) throw new HttpError(404, COMMENT_NOT_FOUND);
  return row;
}

// ---------------------------------------------------------------- views and events

/**
 * What a reader sees of a comment's `mentions`: a person every id; an agent every id on its own comment (it chose
 * them), else only its own id when it is among them (which OTHER members a comment addresses is not an agent's to
 * read: chat's rule, core/access.ts agentMentionsFor). Undefined for "no field".
 */
export function mentionsFor(viewerKey: string, authorKey: string, refs: readonly MentionRef[] | undefined): MentionRef[] | undefined {
  if (!refs?.length) return undefined;
  if (!viewerKey.startsWith("agent:") || viewerKey === authorKey) return [...refs];
  const own = refs.filter((r) => keyOf(r) === viewerKey);
  return own.length ? own : undefined;
}

/**
 * Rows the reader may see (the caller found their card through the predicate) as CommentViews, in the given order. A
 * removed comment keeps its place as a tombstone: who wrote it and when, `deleted: true`, no text, no mentions.
 * `mentions` are the stored ones (unit_mentions rows of this comment): a guest's or an agent's mentions only notify
 * and are not kept, so no read shows them. `viewer` null builds the event's view, which boards/live.ts cuts per agent.
 */
export async function commentViews(db: Db | Tx, viewer: Actor | null, rows: CommentRow[]): Promise<CommentView[]> {
  if (!rows.length) return [];
  const authors = await loadAuthors(db as Db, rows.map(authorOfRow));
  const live = rows.filter((c) => !c.deletedAt).map((c) => c.id);
  const stored = live.length
    ? await db
        .select({ sourceId: unitMentions.sourceId, type: unitMentions.memberType, id: unitMentions.memberId })
        .from(unitMentions)
        .where(and(eq(unitMentions.unitType, "card"), eq(unitMentions.via, "comment"), inArray(unitMentions.sourceId, live)))
        .orderBy(asc(unitMentions.id))
    : [];
  return rows.map((c) => {
    const author = authors.get(keyOf(authorOfRow(c)))!;
    const base = { id: c.id, cardId: c.cardId, roomId: c.roomId, seq: c.seq, author };
    if (c.deletedAt) return { ...base, body: "", createdAt: c.createdAt.toISOString(), deleted: true as const };
    const all = stored.filter((m) => m.sourceId === c.id).map((m): MentionRef => ({ type: m.type, id: m.id }));
    const mentions = viewer ? mentionsFor(keyOf(viewer), keyOf(authorOfRow(c)), all) : all.length ? all : undefined;
    return {
      ...base,
      body: c.body,
      ...(mentions ? { mentions } : {}),
      createdAt: c.createdAt.toISOString(),
      ...(c.editedAt ? { editedAt: c.editedAt.toISOString() } : {}),
    };
  });
}

/**
 * comment.created | edited | deleted after commit, best-effort, with the CARD's meta beside it (when the card was
 * made, by whom, who it is addressed to now): the hub shows it to an agent socket only when that agent may see the
 * card. `alsoTo`: member keys this one event is addressed to as well (a delete's: those it just stopped addressing).
 */
async function announceComment(
  ctx: Ctx, event: "comment.created" | "comment.edited" | "comment.deleted", comment: CommentRow, card: CardRow,
  alsoTo: readonly string[] = [],
): Promise<void> {
  try {
    const [view] = await commentViews(ctx.db, null, [comment]);
    const meta = await unitMeta(ctx.db, card);
    await publish(
      ctx, { event, roomId: card.roomId, data: view, at: eventAt(ctx) },
      alsoTo.length ? { ...meta, addressed: [...new Set([...meta.addressed, ...alsoTo])] } : meta,
    );
  } catch {
    /* live delivery is best-effort: an open card reads its comments again on reconnect */
  }
}

// ---------------------------------------------------------------- reads

/**
 * GET /cards/:id/comments?before=&limit= → {comments, hasMore}: newest first on `seq` (the order comments committed
 * in; `before` is a seq, the page holds comments below it), `limit` 1..100, 50 by default. Removed comments are listed
 * as tombstones. 404 for a card the caller may not see.
 */
export async function listComments(
  ctx: Ctx, actor: Actor, cardId: string, opts: { before?: number; limit?: number } = {},
): Promise<CommentsPage> {
  const { card } = await cardForMember(ctx.db, actor, cardId);
  const limit = opts.limit === undefined ? PAGE_DEFAULT : Number(opts.limit);
  const rows = await ctx.db
    .select()
    .from(cardComments)
    .where(and(eq(cardComments.cardId, card.id), opts.before === undefined ? undefined : lt(cardComments.seq, opts.before)))
    .orderBy(desc(cardComments.seq))
    .limit(limit + 1);
  // 2026-12-05: the newest page says, in the card's words, when agents are waiting for a person here (the run tripped
  // and no comment has landed since): what an agent reading the card meets, and what the card dialog shows on open.
  const waiting = opts.before === undefined ? await cardWaiting(ctx.db, card.roomId, card.id) : undefined;
  return { comments: await commentViews(ctx.db, actor, rows.slice(0, limit)), hasMore: rows.length > limit, ...(waiting ? { waiting } : {}) };
}

/**
 * GET /card-comments/:id/history → UnitHistory: every body an edit or a delete replaced, oldest first, with who
 * replaced it and when. The room's owner and mods only (a member 403; agents never reach the route: people only).
 */
export async function commentHistory(ctx: Ctx, actor: Actor, commentId: string): Promise<UnitHistory> {
  const { comment, member } = await commentForMember(ctx.db, actor, commentId);
  if (actor.type !== "user" || !isModerator(member.role)) throw new HttpError(403, COMMENT_HISTORY_MODS_ONLY);
  const revs = await ctx.db
    .select()
    .from(unitRevisions)
    .where(and(eq(unitRevisions.targetType, "comment"), eq(unitRevisions.targetId, comment.id)))
    .orderBy(asc(unitRevisions.id));
  const authors = await loadAuthors(ctx.db, revs.map((r) => ({ type: r.byType, id: r.byId })));
  return {
    targetType: "comment",
    targetId: comment.id,
    revisions: revs.map((r) => ({
      id: r.id,
      field: "body" as const,
      oldText: r.oldText,
      cause: r.cause as "edit" | "delete",
      by: authors.get(keyOf({ type: r.byType, id: r.byId }))!,
      at: r.at.toISOString(),
    })),
  };
}

// ---------------------------------------------------------------- the counting

/**
 * One comment write, counted before its transaction; `failed` refunds it when the write is refused. A person in
 * board.comment.person; an agent in Phase 2's six post windows (reserveWrite's "edit" shape: the windows without the
 * room's chat counter, which only chat posts move). A Ctx built by hand without limits counts nothing.
 */
async function reserveComment(ctx: Ctx, actor: Actor, roomId: string): Promise<Slot> {
  if (actor.type === "agent") return reserveWrite(ctx, actor, undefined, roomId, "edit");
  if (!ctx.limits) return { failed: (err) => { throw err; }, done: () => {} };
  return ctx.limits.hit(BOARD_COMMENT_PERSON, limitKey({ person: actor.id, room: roomId }));
}

/** LOCK ORDER step 2 (core/common.ts): these agents' rows FOR KEY SHARE, in id order, before the board lock. */
async function shareAgents(tx: Tx, ids: readonly string[]): Promise<void> {
  const sorted = [...new Set(ids)].sort();
  if (!sorted.length) return;
  await tx.select({ id: agents.id }).from(agents).where(inArray(agents.id, sorted)).orderBy(asc(agents.id)).for("key share");
}

const sameMember = (who: readonly { type: string; id: string }[]) =>
  or(...who.map((w) => and(eq(roomMembers.memberType, w.type as Actor["type"]), eq(roomMembers.memberId, w.id))));

/**
 * Of `who`, the member keys that are members of the card's room right now AND may see the card by the read-scope
 * predicate (core/access.ts unitVisibleSql on their own member row). The one place this file asks "can that member see
 * this card": a guest's or an agent's mentions and the card's followers both go through it.
 */
async function seeingCard(tx: Tx, cardId: string, who: readonly Actor[]): Promise<Set<string>> {
  if (!who.length) return new Set();
  const rows = await tx
    .select({ type: roomMembers.memberType, id: roomMembers.memberId })
    .from(cards)
    .innerJoin(roomMembers, eq(roomMembers.roomId, cards.roomId))
    .where(and(eq(cards.id, cardId), sameMember(who), unitVisibleSql("card", "cards", "room_members")));
  return new Set(rows.map(keyOf));
}

/** Each member once, in the order first met. */
const uniqueMembers = (list: readonly Actor[]): Actor[] => [...new Map(list.map((m) => [keyOf(m), m])).values()];

/**
 * Of `targets`, the member keys that already hold an unread card.mention or card.comment for this card, each with that
 * row's id and kind (there is at most one per target and card).
 * The rows are read FOR UPDATE (repair 2026-12-04), so each one found unread stays unread until this comment commits:
 * a mark-read takes no board lock, and one committing between this read and the commit left a moved mention written
 * into a row already read (it never showed unread) or a follower with no unread row for the new comment. Under the
 * lock a mark-read in flight is waited for, and READ COMMITTED reads its row again: read, it is left out here and the
 * member gets a fresh row. LOCK ORDER (core/common.ts): after the board lock; step 4's rows, taken in id order.
 */
async function alreadyTold(tx: Tx, cardId: string, targets: readonly Actor[]): Promise<Map<string, { id: string; kind: string }>> {
  const userIds = targets.filter((t) => t.type === "user").map((t) => t.id);
  const agentIds = targets.filter((t) => t.type === "agent").map((t) => t.id);
  if (!userIds.length && !agentIds.length) return new Map();
  const rows = await tx
    .select({ id: notifications.id, kind: notifications.kind, userId: notifications.userId, agentId: notifications.agentId })
    .from(notifications)
    .where(and(
      isNull(notifications.readAt), inArray(notifications.kind, ["card.mention", "card.comment"]),
      sql`${notifications.payload}->>'cardId' = ${cardId}`,
      or(
        ...(userIds.length ? [inArray(notifications.userId, userIds)] : []),
        ...(agentIds.length ? [inArray(notifications.agentId, agentIds)] : []),
      ),
    ))
    .orderBy(asc(notifications.id))
    .for("update");
  return new Map(rows.flatMap((r) => {
    const key = r.userId ? `user:${r.userId}` : r.agentId ? `agent:${r.agentId}` : undefined;
    return key ? [[key, { id: r.id, kind: r.kind }] as const] : [];
  }));
}

// ---------------------------------------------------------------- post

/** POST /cards/:id/comments {body, mentions?} → 201 CommentView (see the header for every refusal and its order). */
export async function createComment(
  ctx: Ctx, actor: Actor, cardId: string, input: CreateCommentRequest, meta: RequestMeta, log?: LineLog,
): Promise<CommentView> {
  const { card, board, member } = await cardForMember(ctx.db, actor, cardId); // a card I can't see: 404 before anything
  await assertCan(ctx.db, member, "comment", nowOf(ctx));
  const body = commentBody(input.body, COMMENT_EMPTY);
  const refs = mentionRefs(input.mentions);
  if (refs.some((r) => keyOf(r) === keyOf(actor))) throw new HttpError(400, CANT_MENTION_SELF);
  // Typed "@name": Phase 2's function over the room's PEOPLE only (agents are not even passed in), never the author.
  const people = body.includes("@")
    ? await ctx.db
        .select({ type: roomMembers.memberType, id: roomMembers.memberId })
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, card.roomId), eq(roomMembers.memberType, "user")))
    : [];
  const names = await loadProfiles(ctx.db, people);
  const typed = findMentions(
    body,
    people.filter((m) => keyOf(m) !== keyOf(actor)).map((m) => ({ type: m.type, id: m.id, name: names.get(keyOf(m))!.author.name })),
  ).map((m): MentionRef => ({ type: "user", id: m.id }));

  const slot = await reserveComment(ctx, actor, card.roomId);
  const out = await underBoardLock(ctx, actor, board, CARD_NOT_FOUND, {
    verb: "comment",
    // Step 2: every agent this write may insert a notification for: the mentioned ones and the card's agent followers
    // (its agent assignees, its maker when an agent, the agents with a comment on it that is not removed).
    first: async (tx) => {
      const assigned = await tx
        .select({ id: cardAssignees.memberId })
        .from(cardAssignees)
        .where(and(eq(cardAssignees.cardId, card.id), eq(cardAssignees.memberType, "agent")));
      const commented = await tx
        .selectDistinct({ id: cardComments.authorId })
        .from(cardComments)
        .where(and(eq(cardComments.cardId, card.id), eq(cardComments.authorType, "agent"), isNull(cardComments.deletedAt)));
      const maker = card.createdByType === "agent" ? [card.createdById] : [];
      await shareAgents(tx, [
        ...refs.filter((r) => r.type === "agent").map((r) => r.id), ...assigned.map((a) => a.id),
        ...maker, ...commented.map((a) => a.id),
      ]);
    },
  }, async ({ tx, me, board: b }) => {
    const { card: c } = await cardForMember(tx, actor, card.id); // again under the lock: gone or hidden since is 404
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    const guest = me.role === "guest";
    const limited = actor.type === "agent" || guest; // their mentions only notify, and never open a card to anyone
    // The card's assignees who are still members of the room (the room lock keeps writers of member rows out).
    const assignees: Actor[] = await tx
      .select({ type: cardAssignees.memberType, id: cardAssignees.memberId })
      .from(cardAssignees)
      .innerJoin(roomMembers, and(
        eq(roomMembers.roomId, cardAssignees.roomId), eq(roomMembers.memberType, cardAssignees.memberType),
        eq(roomMembers.memberId, cardAssignees.memberId),
      ))
      .where(eq(cardAssignees.cardId, c.id));
    const guestMay = new Set([...assignees.map(keyOf), keyOf({ type: c.createdByType, id: c.createdById })]);
    if (refs.length) {
      const here = new Set((await tx
        .select({ type: roomMembers.memberType, id: roomMembers.memberId })
        .from(roomMembers)
        .where(and(eq(roomMembers.roomId, c.roomId), sameMember(refs)))).map(keyOf));
      const missing = refs.find((r) => !here.has(keyOf(r)));
      if (missing) {
        const other = missing.type === "agent" ? "user" : "agent";
        const [asOther] = await tx
          .select({ id: roomMembers.memberId })
          .from(roomMembers)
          .where(and(eq(roomMembers.roomId, c.roomId), eq(roomMembers.memberType, other), eq(roomMembers.memberId, missing.id)))
          .limit(1);
        throw new HttpError(400, asOther ? wrongMentionType(missing.id, other) : notInRoom(missing.id));
      }
      if (guest && refs.some((r) => !guestMay.has(keyOf(r)))) throw new HttpError(400, GUESTS_MENTION);
      if (limited) {
        // Only a member who can ALREADY see the card: a guest's or an agent's mention never widens anyone's reach.
        const sees = await seeingCard(tx, c.id, refs);
        if (refs.some((r) => !sees.has(keyOf(r)))) throw new HttpError(400, CANT_SEE_CARD);
      }
    }
    // Typed names: people who are members now; a guest's reach only the people it may mention by id.
    const typedHere = typed.length
      ? (await tx
          .select({ type: roomMembers.memberType, id: roomMembers.memberId })
          .from(roomMembers)
          .where(and(eq(roomMembers.roomId, c.roomId), sameMember(typed)))).filter((m) => !guest || guestMay.has(keyOf(m)))
      : [];
    if (actor.type === "agent") {
      // 2026-12-05 (the owner's decision in Ren's Place): the room's own number, read on every agent comment (the room
      // row is held FOR KEY SHARE by the board lock's first step; a plain read of its settings).
      const [room] = await tx.select({ settings: rooms.settings }).from(rooms).where(eq(rooms.id, c.roomId)).limit(1);
      const cap = roomRunNumber(room?.settings, "cardCommentsInARow") ?? LOOP_GUARD;
      // Review card #3 (Juno): read the run as it stands (up to the most a room may allow), so a number lowered under
      // it is answered with the run's own length, not the new number.
      const newest = await tx
        .select({ type: cardComments.authorType })
        .from(cardComments)
        .where(eq(cardComments.cardId, c.id))
        .orderBy(desc(cardComments.seq))
        .limit(ROOM_RUNS.cardCommentsInARow.max);
      const standing = newest.findIndex((n) => n.type !== "agent");
      const inARow = standing < 0 ? newest.length : standing;
      if (inARow >= cap) {
        // 2026-12-04: the 429 says what lifts it and that retrying won't. 2026-12-05: the run's first refusal (no
        // card.waiting line stands for it yet) is the trip: createComment then puts the one line (chat/waiting.ts).
        if (await cardLineStands(tx, c.roomId, c.id)) throw waitingForAPerson("card", inARow, cap);
        throw waitingTrip("card", inARow, cap);
      }
    }
    const updated = await bumpRev(tx, b.id);
    const [made] = await tx
      .insert(cardComments)
      .values({ cardId: c.id, roomId: c.roomId, authorType: actor.type, authorId: actor.id, body, createdAt: stamp(ctx) })
      .returning();
    if (!made) throw new HttpError(500, "Internal error");
    const payload = { roomId: c.roomId, boardId: c.boardId, cardId: c.id, commentId: made.id, by: { type: actor.type, id: actor.id } };
    // A person who is not a guest: each id becomes a unit_mentions row, the row that opens the card to an agent.
    let named: Actor[] = refs;
    if (refs.length && !limited) {
      ({ written: named } = await addressMembers(tx, ctx, actor, refs, {
        kind: "card.mention", payload, notify: false,
        unit: { unitType: "card", unitId: c.id, roomId: c.roomId, via: "comment", sourceId: made.id },
      }));
    }
    // Who is owed a notification: everyone named (by id or typed) card.mention, every other follower card.comment;
    // never the author, and nobody who still holds an unread one for this card.
    const mentioned = new Map<string, Actor>();
    for (const m of [...named, ...typedHere]) if (keyOf(m) !== keyOf(actor)) mentioned.set(keyOf(m), m);
    // THE FOLLOWERS (B6 as changed 2026-12-03): the card's assignees, the member who made it, and every member with a
    // comment on it that is not removed (read before this comment was inserted, so it is the earlier ones). Each is
    // told only while it is a member of the room AND the read-scope predicate shows it the card, at this moment:
    // seeingCard. So someone who left is not told, and an agent whose view of the card has closed since (a mention
    // removed, a narrower scope, an assignment taken off) learns nothing, not even that a comment was made.
    const earlier: Actor[] = await tx
      .selectDistinct({ type: cardComments.authorType, id: cardComments.authorId })
      .from(cardComments)
      .where(and(eq(cardComments.cardId, c.id), isNull(cardComments.deletedAt), lt(cardComments.seq, made.seq)));
    const candidates = uniqueMembers([...assignees, { type: c.createdByType, id: c.createdById }, ...earlier])
      .filter((f) => keyOf(f) !== keyOf(actor) && !mentioned.has(keyOf(f)));
    const following = await seeingCard(tx, c.id, candidates);
    const watching = candidates.filter((f) => following.has(keyOf(f)));
    const told = await alreadyTold(tx, c.id, [...mentioned.values(), ...watching]);
    const fresh = (list: readonly Actor[]) => list.filter((m) => !told.has(keyOf(m)));
    // Someone named while an unread card.mention or card.comment for this card stands: that one row now stands for THIS
    // mention, as a card.mention (its view shows the comment a row's payload names and who wrote it, so it names the
    // newest comment that mentioned them, never a later one that did not). Still one unread row per person and card,
    // but a mention is never hidden behind a card.comment: an agent told to answer only a card.mention, and a person
    // reading "commented on", would otherwise miss that they were asked (review 2026-12-03, B6 decision 3).
    const moved = [...mentioned.keys()].flatMap((k) => {
      const row = told.get(k);
      return row ? [row] : [];
    });
    // Only a row still unread is moved (alreadyTold's lock keeps them so; this keeps a read row from ever being
    // rewritten), and a member whose row was not moved gets a fresh one below.
    const movedRows: NotificationRow[] = moved.length
      // Outside review 33 (2026-12-08, NT01): rewritten in place is a new generation, so an acknowledgment of the row
      // as it was (notifications/service.ts `seen`) leaves this mention unread.
      ? await tx.update(notifications).set({ kind: "card.mention", payload, generation: sql`${notifications.generation} + 1` })
          .where(and(inArray(notifications.id, moved.map((r) => r.id)), isNull(notifications.readAt))).returning()
      : [];
    const stillUnread = new Set(movedRows.map((r) => r.id));
    for (const [k, row] of told) if (!stillUnread.has(row.id) && moved.includes(row)) told.delete(k);
    // A card.comment that became a card.mention is news: the member was told someone commented, never that they were
    // asked. It goes out after commit like a created row, the same id again, so an open bell replaces it and an agent's
    // wait wakes (repair 2026-12-04: nothing was published for it, so the mention reached no socket and no wait). A
    // card.mention moved to a newer mention is not: they were told they were mentioned here and haven't read it (B6's
    // "only a new notification wakes a wait", chat/wait-notifications.test.ts; WEBHOOK-SPEC's table says the same).
    const wasComment = new Set(moved.filter((r) => r.kind === "card.comment").map((r) => r.id));
    const nowMentions = movedRows.filter((r) => wasComment.has(r.id));
    const created: NotificationRow[] = [];
    if (fresh([...mentioned.values()]).length) {
      created.push(...(await addressMembers(tx, ctx, actor, fresh([...mentioned.values()]), { kind: "card.mention", payload })).created);
    }
    if (fresh(watching).length) {
      created.push(...(await addressMembers(tx, ctx, actor, fresh(watching), { kind: "card.comment", payload })).created);
    }
    const [bumped] = await tx.update(cards).set({ rev: updated.rev }).where(eq(cards.id, c.id)).returning();
    if (!bumped) throw new HttpError(404, CARD_NOT_FOUND);
    await audit(tx, ctx, actor, "comment.create", meta, c.roomId, `comment:${made.id}`);
    return { comment: made, card: bumped, created, moved: nowMentions };
  }).catch(slot.failed).catch(async (err: unknown) => {
    // 2026-12-05: the card run's first refusal puts its one line in the room (the refused transaction rolled back, so
    // in a transaction of its own) and its audit row, then the agent gets the same 429.
    const trip = tripOf(err);
    if (trip) await postCardWaiting(ctx, actor, { id: card.id, roomId: card.roomId, boardId: card.boardId, number: card.number }, trip.inARow, meta);
    throw err;
  });
  await announceComment(ctx, "comment.created", out.comment, out.card);
  await announce(ctx, "card.updated", out.card).catch(() => undefined);
  await publishCreated(ctx, [...out.moved, ...out.created]);
  // Beta card #8 (2026-12-10): one card.commented line naming the card (never the comment), through the skip rule (a
  // run of comments by one member on one card within 60 s is one line) and the room's window.
  await postBoardLine(ctx, {
    roomId: out.card.roomId, actor,
    system: { kind: "card.commented", boardId: out.card.boardId, cardId: out.card.id, cardNumber: out.card.number },
  }, log);
  return (await commentViews(ctx.db, actor, [out.comment]))[0];
}

// ---------------------------------------------------------------- edit

/**
 * PATCH /card-comments/:id {body} → 200 CommentView. The author only (403); 409 for a removed comment and for an
 * archived card or board; the same text writes nothing. The replaced body goes to unit_revisions. No mention is added
 * by an edit, typed or by id, so an edit can neither notify nor open the card to anyone.
 */
export async function editComment(
  ctx: Ctx, actor: Actor, commentId: string, input: { body: string }, meta: RequestMeta,
): Promise<CommentView> {
  const { comment, board, member } = await commentForMember(ctx.db, actor, commentId);
  if (keyOf(authorOfRow(comment)) !== keyOf(actor)) throw new HttpError(403, ONLY_YOUR_COMMENTS);
  await assertCan(ctx.db, member, "comment", nowOf(ctx));
  if (comment.deletedAt) throw new HttpError(409, COMMENT_DELETED);
  const body = commentBody(input.body, COMMENT_EMPTY_EDIT);
  if (body === comment.body) return (await commentViews(ctx.db, actor, [comment]))[0];
  const slot = await reserveComment(ctx, actor, comment.roomId);
  const out = await underBoardLock(ctx, actor, board, COMMENT_NOT_FOUND, { verb: "comment" }, async ({ tx, board: b }) => {
    const { comment: now, card: c } = await commentForMember(tx, actor, comment.id); // gone or hidden since: 404
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    if (now.deletedAt) throw new HttpError(409, COMMENT_DELETED);
    if (now.body === body) return { comment: now, card: c, wrote: false as const };
    const at = stamp(ctx);
    await tx.insert(unitRevisions).values({
      targetType: "comment", targetId: now.id, roomId: now.roomId, field: "body", oldText: now.body, cause: "edit",
      byType: actor.type, byId: actor.id, at,
    });
    const [edited] = await tx.update(cardComments).set({ body, editedAt: at }).where(eq(cardComments.id, now.id)).returning();
    if (!edited) throw new HttpError(404, COMMENT_NOT_FOUND);
    await audit(tx, ctx, actor, "comment.edit", meta, now.roomId, `comment:${now.id}`);
    return { comment: edited, card: c, wrote: true as const };
  }).catch(slot.failed);
  if (out.wrote) await announceComment(ctx, "comment.edited", out.comment, out.card);
  return (await commentViews(ctx.db, actor, [out.comment]))[0];
}

// ---------------------------------------------------------------- delete

/**
 * DELETE /card-comments/:id → 204. The author, the room's owner or a mod (403 otherwise); a repeat writes nothing.
 * Soft: the row keeps its place as a tombstone, its body goes to unit_revisions (cause 'delete') and is blanked in
 * the row, and its unit_mentions rows are deleted, so a card it alone addressed to an agent is hidden from that agent
 * again. Allowed on an archived card or board: removing text must always be possible.
 */
export async function deleteComment(ctx: Ctx, actor: Actor, commentId: string, meta: RequestMeta): Promise<void> {
  const { comment, board, member } = await commentForMember(ctx.db, actor, commentId);
  const mine = keyOf(authorOfRow(comment)) === keyOf(actor);
  if (!mine && !isModerator(member.role)) throw new HttpError(403, DELETE_RIGHTS);
  if (comment.deletedAt) return;
  const out = await underBoardLock(ctx, actor, board, COMMENT_NOT_FOUND, {
    verb: null, // membership only, as deleting a message: a muted agent may still take its own words back
    may: (me) => { if (!mine && !isModerator(me.role)) throw new HttpError(403, DELETE_RIGHTS); },
  }, async ({ tx, board: b }) => {
    const { comment: now, card: c } = await commentForMember(tx, actor, comment.id);
    if (now.deletedAt) return { wrote: false as const };
    const at = stamp(ctx);
    await tx.insert(unitRevisions).values({
      targetType: "comment", targetId: now.id, roomId: now.roomId, field: "body", oldText: now.body, cause: "delete",
      byType: actor.type, byId: actor.id, at,
    });
    const [removed] = await tx.update(cardComments).set({ body: "", deletedAt: at }).where(eq(cardComments.id, now.id)).returning();
    if (!removed) throw new HttpError(404, COMMENT_NOT_FOUND);
    // It stops addressing: the rows that opened the card to the members it named go with it.
    const lost = await tx
      .delete(unitMentions)
      .where(and(eq(unitMentions.unitType, "card"), eq(unitMentions.via, "comment"), eq(unitMentions.sourceId, now.id)))
      .returning({ type: unitMentions.memberType, id: unitMentions.memberId });
    await withdrawCommentNotices(tx, ctx, c.id, now.id); // mention edges: unread notices left pointing at nothing stop counting
    const updated = await bumpRev(tx, b.id);
    const [bumped] = await tx.update(cards).set({ rev: updated.rev }).where(eq(cards.id, c.id)).returning();
    if (!bumped) throw new HttpError(404, COMMENT_NOT_FOUND);
    await audit(tx, ctx, actor, "comment.delete", meta, now.roomId, `comment:${now.id}`);
    return { wrote: true as const, comment: removed, card: bumped, lost: lost.map(keyOf) };
  });
  if (!out.wrote) return;
  await announceComment(ctx, "comment.deleted", out.comment, out.card, out.lost);
  await announce(ctx, "card.updated", out.card).catch(() => undefined);
}

// ---------------------------------------------------------------- the notifications' view

/** What createComment stores: {roomId, boardId, cardId, commentId, by}: ids only. Read defensively, ids canonical. */
function parsePayload(p: unknown): { cardId?: string; commentId?: string; by?: Actor } {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const by = o.by as { type?: unknown; id?: unknown } | undefined;
  return {
    ...(isUuid(o.cardId) ? { cardId: canonId(o.cardId) } : {}),
    ...(isUuid(o.commentId) ? { commentId: canonId(o.commentId) } : {}),
    ...(by && (by.type === "user" || by.type === "agent") && isUuid(by.id) ? { by: { type: by.type, id: canonId(by.id) } } : {}),
  };
}

/**
 * `card.mention` and `card.comment` rows as views (the registry in notifications/service.ts). Open only while the
 * recipient may open the card now (cardsOpenTo: a member, the room not deleted, the card visible to them); otherwise
 * closed, with no title, number, text or id of anything. An open row shows the card as it is now and the comment it
 * points at. A card.mention points at the comment that mentioned the reader (the newest one: a later mention moves the
 * unread row's payload, createComment) and its `by` is always the member who mentioned, so no other comment's author
 * is ever named as having mentioned you (review 2026-12-03). An unread card.comment points at the card's newest comment
 * since the one it was written for (that seq or later, never an older one) that was not removed and is not the
 * reader's own (one unread row stands for everything said since), and `by` is that comment's author; once read it
 * points at the comment it was written for. The excerpt is cut from the pointed comment's current text, so an edit
 * replaces it, and when there is no such comment (removed) the row shows no text and no commentId, with `by` from the
 * payload. A reader who may see the card may read every comment on it, so nothing here shows more than
 * GET /cards/:id/comments would.
 */
async function commentNoticeViews(db: Db, rows: NotificationRow[]): Promise<NotificationView[]> {
  const parsed = rows.map((r) => parsePayload(r.payload));
  const recipients = rows.map(recipientOf);
  const open = await cardsOpenTo(db, parsed.flatMap((p) => (p.cardId ? [p.cardId] : [])), recipients);
  const hit = (i: number) => {
    const to = recipients[i];
    const cardId = parsed[i].cardId;
    return to && cardId ? open.get(openKey(cardId, to)) : undefined;
  };
  // The comment each row was written for (removed ones too: their seq is the floor an unread card.comment looks above).
  const storedIds = [...new Set(rows.flatMap((_, i) => (hit(i) && parsed[i].commentId ? [parsed[i].commentId!] : [])))];
  const storedRows = storedIds.length ? await db.select().from(cardComments).where(inArray(cardComments.id, storedIds)) : [];
  // The comment each open row points at.
  const pointed = new Map<number, CommentRow>();
  for (let i = 0; i < rows.length; i++) {
    if (!hit(i)) continue;
    const to = recipients[i]!;
    const cardId = parsed[i].cardId!;
    const own = storedRows.find((s) => s.id === parsed[i].commentId && s.cardId === cardId);
    if (!own) continue;
    if (rows[i].readAt || rows[i].kind === "card.mention") {
      if (!own.deletedAt) pointed.set(i, own);
      continue;
    }
    // An unread card.comment: the newest comment since the one it was written for, never an older one.
    const [newest] = await db
      .select()
      .from(cardComments)
      .where(and(
        eq(cardComments.cardId, cardId), isNull(cardComments.deletedAt), gte(cardComments.seq, own.seq),
        sql`not (${cardComments.authorType} = ${to.type} and ${cardComments.authorId} = ${to.id})`,
      ))
      .orderBy(desc(cardComments.seq))
      .limit(1);
    if (newest) pointed.set(i, newest);
  }
  // Who the line names: for card.mention always the member who mentioned (the payload's `by`); for card.comment the
  // author of the comment it points at, else the payload's `by`.
  const whoOf = (i: number): Actor | undefined => {
    const c = pointed.get(i);
    if (rows[i].kind === "card.mention") return parsed[i].by ?? (c ? authorOfRow(c) : undefined);
    return c ? authorOfRow(c) : parsed[i].by;
  };
  const authors = await loadAuthors(db, rows.flatMap((_, i) => {
    const who = hit(i) ? whoOf(i) : undefined;
    return who ? [who] : [];
  }));
  return rows.map((r, i) => {
    const card = hit(i);
    if (!card) return { ...baseView(r), closed: true as const };
    const c = pointed.get(i);
    const who = whoOf(i);
    const by: Author | undefined = who ? authors.get(keyOf(who)) : undefined;
    return {
      ...baseView(r),
      roomId: card.roomId,
      roomName: card.roomName,
      boardId: card.boardId,
      cardId: parsed[i].cardId,
      cardNumber: card.number,
      cardTitle: cutText(card.title, NOTIFIED_TITLE_MAX),
      ...(c ? { commentId: c.id, excerpt: cutText(c.body, COMMENT_EXCERPT_MAX) } : {}),
      ...(by ? { by } : {}),
    };
  });
}

registerNotificationView("card.mention", commentNoticeViews);
registerNotificationView("card.comment", commentNoticeViews);
