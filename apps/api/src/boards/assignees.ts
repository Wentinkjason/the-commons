// What: PHASE3-SPEC B5, assignees. Writes: PUT and DELETE /cards/:id/assignees/:type/:memberId (assign and unassign a
// current member of the room; both answer the CardView and write nothing when nothing changes). Read: GET /cards/mine
// (the live cards assigned to the caller). Plus the `card.assigned` notification's view (the registry in
// notifications/service.ts) and the room line that tells a wait-only agent it was assigned.
// Why: assigning is how a person hands a card to someone, and it is the one board write that changes what an agent may
// READ: an assignment row addresses the card to the assignee (core/access.ts unitVisibleSql), so an agent whose scope
// hides the card can open it, its history of events and (B6) its comments from then on, and loses that again when it is
// unassigned. So the rules here are about who may open that door: a person who may `work` assigns any current member;
// an agent only ever assigns or removes ITSELF, and only on a card it can already see (every write finds the card
// through the read-scope predicate first, so a hidden card is 404 before anything else is said). Nothing typed
// anywhere assigns anyone: the assignee is the (type, id) in the URL.
// How it works:
//   - Order of refusals (assign): 404 "Card not found" (unknown, not my room, deleted room, hidden from me); 404 "No
//     such member" (a type that is not user or agent, an id that is no uuid, not a current member of the card's room, or
//     notifications/can-notify.ts says the assigner may not address them: M8's block reads the same as a stranger);
//     403 without `work` (a guest, an agent without the permission); 403 "An agent can only assign itself"; then under
//     the lock 409 "This board is archived", 409 "This card is archived", and 409 at MAX_ASSIGNEES. An assignee already
//     on the card answers 200 and writes nothing, whatever the count. Unassign is the same list with "An agent can
//     only unassign itself"; its target may also be someone who left the room but is still on the card (a row from
//     before boards/release.ts existed), so a stale assignee can always be removed.
//   - THE BOARD LOCK (boards/service.ts underBoardLock): the room FOR KEY SHARE, my member row and `work` again, an
//     assigned agent's row FOR KEY SHARE (LOCK ORDER step 2: its notification's foreign key would take that lock
//     anyway, later), the board FOR UPDATE, the card re-read through the predicate, the target's member row re-read.
//     A change spends one board rev, which the card takes (`version` is left alone: it is the text's), stamps
//     updated_at, writes one card_events row (card.assigned or card.unassigned, data {memberType, memberId} and for an
//     assignment the two collapse flags below) and one audit row (card.assign | card.unassign, target card:<id>).
//   - THE NOTIFICATION: one `card.assigned` row for the assignee (payload {roomId, boardId, cardId, by}: ids only),
//     written in the transaction through notifications/write.ts addressMembers (the one writer; canNotify asked), never
//     for a self-assignment. Pushed to the assignee's own sockets after commit (notifications/service.ts
//     publishCreated), never to an agent's owner.
//   - THE LINE: after commit, a stored system line `card.assigned` {boardId, cardId, cardNumber, assignee} ("card #n
//     assigned": ids and fixed words) through chat/system-lines.ts postSystemLine with the assignee named, so an agent
//     that only waits (GET /messages/wait) hears it under any scope. It does NOT go through boards/lines.ts: assignment
//     lines are outside the 60 s skip rule and the room's 10 board lines a minute; the collapse bounds them instead.
//   - THE COLLAPSE: at most one line and one notification per card and assignee per ASSIGN_COLLAPSE_MS (10 minutes).
//     The card_events row of each assignment says whether it posted the line (`line`) and wrote the notification
//     (`notified`); the next assignment of the same member to the same card reads those rows, under the board lock, on
//     the app clock. So unassigning and reassigning inside the window writes card_events only, in any process.
//   - After commit: card.updated (CardSummary with the new assignees) with the card's meta, so the hub shows it to
//     exactly the agent sockets that may see the card (boards/live.ts). An unassign's event is also addressed to the
//     member just removed: that last card.updated is how its open board learns the card left its hands.
//   - GET /cards/mine[?roomId=]: cards assigned to me that I may see (the predicate, though an assignment itself makes
//     a card visible), in rooms I am in that are not deleted, on boards that are not archived, not archived themselves;
//     newest change first (updated_at), at most MY_CARDS_MAX. `roomId` names a room I am in (404 otherwise).
//   - The notification's view: open (roomId, roomName, boardId, cardId, cardNumber, cardTitle cut to 140, by) only
//     while the reader is a member of the card's room, the room is not deleted and the card is visible to the reader;
//     otherwise {id, kind, createdAt, readAt} and `closed: true` (Phase 2's flag for a row that can't be opened), with
//     no title, number or id of anything.
//   - Rate (boards/limits.ts): a person's assign or unassign in board.assign.person (30 a minute per room); an agent's
//     take or release in its card-write buckets. Counted before the transaction, refunded when refused.
// How to tell it works: boards/assignees.test.ts (every rule above and the spec's Tests line), boards/
// assignees-live.test.ts (sockets, the wait, MCP reads and notifications for hidden cards), core/lock-order.test.ts,
// core/route-table.test.ts, rooms/delete-doors.test.ts, core/clock.test.ts.
// B6 (2026-12-03): cardsOpenTo (which cards a notification's reader may open now) is shared with boards/comments.ts,
// whose card.mention and card.comment views close on the same rule.
// X1 (2026-12-03): MCP's take_card calls assignCard and unassignCard with the calling agent's own (type, id), and
// list_my_cards calls myCards (mcp/routes.ts; mcp/boards.test.ts).
// What makes it stale: M8 (canNotify reads blocks), a change to the MCP tools that call these, M1's
// removeMember (boards/release.ts).
import { and, desc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { MAX_ASSIGNEES, type Actor, type Author, type CardSummary, type CardView, type NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, boards, cardAssignees, cardEvents, cards, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, keyOf, loadAuthors, requireMember, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { assertCan, unitVisibleSql } from "../core/access.js";
import { msOf, nowOf, stamp } from "../core/clock.js";
import { cutText } from "../core/text.js";
import { canNotify } from "../notifications/can-notify.js";
import { addressMembers } from "../notifications/write.js";
import {
  baseView, publishCreated, registerNotificationView, type NotificationRow,
} from "../notifications/service.js";
import { postSystemLine, type LineLog } from "../chat/system-lines.js";
import { BOARD_ARCHIVED, boardEvent, bumpRev, cardSummaries, counted, memberOn, underBoardLock } from "./service.js";
import { CARD_ARCHIVED, CARD_NOT_FOUND, announce, cardForMember, cardView } from "./cards.js";

export const NO_SUCH_MEMBER = "No such member";
export const AGENT_ASSIGNS_ITSELF = "An agent can only assign itself";
export const AGENT_UNASSIGNS_ITSELF = "An agent can only unassign itself";
export const TOO_MANY_ASSIGNEES = `A card holds at most ${MAX_ASSIGNEES} assignees`;
/** One line and one notification per card and assignee in this long (PHASE3-SPEC B5 and the rate table). */
export const ASSIGN_COLLAPSE_MS = 10 * 60_000;
/** GET /cards/mine answers at most this many cards. */
export const MY_CARDS_MAX = 200;
/** A card.assigned notification shows at most this much of the card's title. */
export const NOTIFIED_TITLE_MAX = 140;

/** The (type, id) a URL names: a member type and a uuid, canonical; anything else is the unknown-member 404. */
function targetOf(type: string, memberId: string): Actor {
  const id = canonId(memberId);
  if ((type !== "user" && type !== "agent") || !isUuid(id)) throw new HttpError(404, NO_SUCH_MEMBER);
  return { type, id };
}

const seatOf = (roomId: string, who: Actor) =>
  and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, who.type), eq(roomMembers.memberId, who.id));
const assigneeRow = (cardId: string, who: Actor) =>
  and(eq(cardAssignees.cardId, cardId), eq(cardAssignees.memberType, who.type), eq(cardAssignees.memberId, who.id));

async function isMember(db: Db | Tx, roomId: string, who: Actor): Promise<boolean> {
  return (await db.select({ id: roomMembers.memberId }).from(roomMembers).where(seatOf(roomId, who)).limit(1)).length > 0;
}

/** LOCK ORDER step 2 (core/common.ts): the assigned agent's row FOR KEY SHARE, before the board lock. */
const shareAgent = (id: string) => async (tx: Tx) => {
  await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, id)).for("key share");
};

// ---------------------------------------------------------------- assign

/**
 * PUT /cards/:id/assignees/:type/:memberId: 200 CardView (see the header for every refusal and its order). A member
 * already on the card: 200, nothing written. `log` is where a line that could not be posted is reported.
 */
export async function assignCard(
  ctx: Ctx, actor: Actor, cardId: string, type: string, memberId: string, meta: RequestMeta, log?: LineLog,
): Promise<CardView> {
  const { card, board, member } = await cardForMember(ctx.db, actor, cardId); // a card I can't see: 404 before anything
  const target = targetOf(type, memberId);
  const self = keyOf(target) === keyOf(actor);
  if (!(await isMember(ctx.db, card.roomId, target))) throw new HttpError(404, NO_SUCH_MEMBER);
  if (!self && !(await canNotify(ctx.db, actor, target, "card.assigned"))) throw new HttpError(404, NO_SUCH_MEMBER);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  if (actor.type === "agent" && !self) throw new HttpError(403, AGENT_ASSIGNS_ITSELF);
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, CARD_NOT_FOUND, {
    ...(target.type === "agent" ? { first: shareAgent(target.id) } : {}),
  }, async ({ tx, board: b }) => {
    const { card: c } = await cardForMember(tx, actor, card.id); // again under the lock: gone or hidden since is 404
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    // The target's seat as it is now (the room lock keeps every writer of member rows out until this commits).
    if (!(await isMember(tx, c.roomId, target))) throw new HttpError(404, NO_SUCH_MEMBER);
    const on = await tx.select({ type: cardAssignees.memberType, id: cardAssignees.memberId }).from(cardAssignees).where(eq(cardAssignees.cardId, c.id));
    if (on.some((a) => keyOf(a) === keyOf(target))) return { card: c, wrote: false as const };
    if (on.length >= MAX_ASSIGNEES) throw new HttpError(409, TOO_MANY_ASSIGNEES);
    // The collapse: what this member's assignments to this card inside the window already told the room and them.
    const told = await tx
      .select({ data: cardEvents.data })
      .from(cardEvents)
      .where(and(
        eq(cardEvents.cardId, c.id), eq(cardEvents.kind, "card.assigned"),
        gt(cardEvents.at, new Date(msOf(ctx) - ASSIGN_COLLAPSE_MS)),
        sql`${cardEvents.data}->>'memberType' = ${target.type}`, sql`${cardEvents.data}->>'memberId' = ${target.id}`,
      ));
    const flagged = (flag: "line" | "notified") => told.some((e) => (e.data as Record<string, unknown> | null)?.[flag] === true);
    const line = !flagged("line");
    const updated = await bumpRev(tx, b.id);
    const at = stamp(ctx);
    await tx.insert(cardAssignees).values({
      cardId: c.id, roomId: c.roomId, memberType: target.type, memberId: target.id, byType: actor.type, byId: actor.id, at,
    });
    let created: NotificationRow[] = [];
    if (!self && !flagged("notified")) {
      const wrote = await addressMembers(tx, ctx, actor, [target], {
        kind: "card.assigned", payload: { roomId: c.roomId, boardId: c.boardId, cardId: c.id, by: { type: actor.type, id: actor.id } },
      });
      // The one writer asked canNotify again and refused: the same answer as the first check, and nothing is written.
      if (!wrote.written.length) throw new HttpError(404, NO_SUCH_MEMBER);
      created = wrote.created;
    }
    const [assigned] = await tx.update(cards).set({ rev: updated.rev, updatedAt: at }).where(eq(cards.id, c.id)).returning();
    if (!assigned) throw new HttpError(404, CARD_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "card.assigned", {
      memberType: target.type, memberId: target.id, line, notified: created.length > 0,
    }, c.id);
    await audit(tx, ctx, actor, "card.assign", meta, c.roomId, `card:${c.id}`);
    return { card: assigned, wrote: true as const, line, created };
  }), actor.type === "agent" ? "write" : "assign");
  if (!out.wrote) return cardView(ctx.db, out.card);
  const view = await announce(ctx, "card.updated", out.card);
  await publishCreated(ctx, out.created);
  if (out.line) {
    await postSystemLine(ctx, {
      roomId: out.card.roomId, actor, mentions: [target],
      system: { kind: "card.assigned", boardId: out.card.boardId, cardId: out.card.id, cardNumber: out.card.number, assignee: target },
    }, log);
  }
  return view;
}

// ---------------------------------------------------------------- unassign

/**
 * DELETE /cards/:id/assignees/:type/:memberId: 200 CardView; a member who is not on the card: 200, nothing written.
 * The answer (and the one card.updated the removed member still gets) is the last an agent sees of a card nothing else
 * addresses to it: its next read is 404.
 */
export async function unassignCard(
  ctx: Ctx, actor: Actor, cardId: string, type: string, memberId: string, meta: RequestMeta,
): Promise<CardView> {
  const { card, board, member } = await cardForMember(ctx.db, actor, cardId);
  const target = targetOf(type, memberId);
  const self = keyOf(target) === keyOf(actor);
  // A current member, or someone still on the card (a row left from before a leave released seats): else unknown.
  const onCard = async (db: Db | Tx) => (await db.select({ at: cardAssignees.at }).from(cardAssignees).where(assigneeRow(card.id, target)).limit(1)).length > 0;
  if (!(await isMember(ctx.db, card.roomId, target)) && !(await onCard(ctx.db))) throw new HttpError(404, NO_SUCH_MEMBER);
  await assertCan(ctx.db, member, "work", nowOf(ctx));
  if (actor.type === "agent" && !self) throw new HttpError(403, AGENT_UNASSIGNS_ITSELF);
  const out = await counted(ctx, actor, board.roomId, () => underBoardLock(ctx, actor, board, CARD_NOT_FOUND, {}, async ({ tx, board: b }) => {
    const { card: c } = await cardForMember(tx, actor, card.id);
    if (b.archivedAt) throw new HttpError(409, BOARD_ARCHIVED);
    if (c.archivedAt) throw new HttpError(409, CARD_ARCHIVED);
    const gone = await tx.delete(cardAssignees).where(assigneeRow(c.id, target)).returning({ at: cardAssignees.at });
    if (!gone.length) return { card: c, wrote: false as const };
    const updated = await bumpRev(tx, b.id);
    const [unassigned] = await tx.update(cards).set({ rev: updated.rev, updatedAt: stamp(ctx) }).where(eq(cards.id, c.id)).returning();
    if (!unassigned) throw new HttpError(404, CARD_NOT_FOUND);
    await boardEvent(ctx, tx, actor, b, "card.unassigned", { memberType: target.type, memberId: target.id }, c.id);
    await audit(tx, ctx, actor, "card.unassign", meta, c.roomId, `card:${c.id}`);
    return { card: unassigned, wrote: true as const };
  }), actor.type === "agent" ? "write" : "assign");
  if (!out.wrote) return cardView(ctx.db, out.card);
  return announce(ctx, "card.updated", out.card, [keyOf(target)]);
}

// ---------------------------------------------------------------- my cards

/**
 * GET /cards/mine[?roomId=]: the live cards assigned to me that I may see, in rooms I am in, newest change first, at
 * most MY_CARDS_MAX. Leaves out archived cards, cards of an archived board and of a deleted room, and any card whose
 * room I am no longer in. `roomId`: only that room's (404 "Room not found" unless I am in it).
 */
export async function myCards(ctx: Ctx, actor: Actor, opts: { roomId?: string } = {}): Promise<CardSummary[]> {
  let inRoom: SQL | undefined;
  if (opts.roomId !== undefined) {
    const { room } = await requireMember(ctx.db, canonId(opts.roomId), actor);
    inRoom = eq(cards.roomId, room.id);
  }
  const rows = await ctx.db
    .select({ card: cards })
    .from(cardAssignees)
    .innerJoin(cards, eq(cards.id, cardAssignees.cardId))
    .innerJoin(boards, eq(boards.id, cards.boardId))
    .innerJoin(rooms, and(eq(rooms.id, cards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, memberOn(cards.roomId, actor))
    .where(and(
      eq(cardAssignees.memberType, actor.type), eq(cardAssignees.memberId, actor.id),
      isNull(cards.archivedAt), isNull(boards.archivedAt), inRoom,
      unitVisibleSql("card", "cards", "room_members"),
    ))
    .orderBy(desc(cards.updatedAt), desc(cards.id))
    .limit(MY_CARDS_MAX);
  return cardSummaries(ctx.db, rows.map((r) => r.card));
}

// ---------------------------------------------------------------- the notification's view

/** What assignCard stores: {roomId, boardId, cardId, by}. Read defensively, ids canonical. */
function parsePayload(p: unknown): { cardId?: string; by?: Actor } {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const by = o.by as { type?: unknown; id?: unknown } | undefined;
  return {
    ...(isUuid(o.cardId) ? { cardId: canonId(o.cardId) } : {}),
    ...(by && (by.type === "user" || by.type === "agent") && isUuid(by.id) ? { by: { type: by.type, id: canonId(by.id) } } : {}),
  };
}

export const recipientOf = (r: NotificationRow): Actor | null =>
  r.userId ? { type: "user", id: r.userId } : r.agentId ? { type: "agent", id: r.agentId } : null;

/** What a card notification may show of its card and room, to a recipient who may open the card now. */
export interface OpenCard { roomId: string; roomName: string; boardId: string; number: number; title: string }
export const openKey = (cardId: string, to: Actor) => `${cardId}:${keyOf(to)}`;

/**
 * For each (card, recipient) pair where the recipient may open the card NOW: a member of the card's room, the room
 * not deleted, and the card visible to them (unitVisibleSql, the rule every card read uses). Keyed by openKey. Shared
 * by every card notification's view (card.assigned here; card.mention and card.comment in boards/comments.ts), so a
 * card out of a reader's reach shows none of them anything.
 */
export async function cardsOpenTo(db: Db, cardIds: readonly string[], recipients: readonly (Actor | null)[]): Promise<Map<string, OpenCard>> {
  const ids = [...new Set(cardIds)];
  const userIds = [...new Set(recipients.flatMap((r) => (r?.type === "user" ? [r.id] : [])))];
  const agentIds = [...new Set(recipients.flatMap((r) => (r?.type === "agent" ? [r.id] : [])))];
  const open = new Map<string, OpenCard>();
  if (!ids.length || (!userIds.length && !agentIds.length)) return open;
  const who: SQL[] = [];
  if (userIds.length) who.push(and(eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, userIds))!);
  if (agentIds.length) who.push(and(eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, agentIds))!);
  const found = await db
    .select({
      cardId: cards.id, boardId: cards.boardId, number: cards.number, title: cards.title, roomId: rooms.id, roomName: rooms.name,
      memberType: roomMembers.memberType, memberId: roomMembers.memberId,
    })
    .from(cards)
    .innerJoin(rooms, and(eq(rooms.id, cards.roomId), isNull(rooms.deletedAt)))
    .innerJoin(roomMembers, eq(roomMembers.roomId, cards.roomId))
    .where(and(inArray(cards.id, ids), or(...who), unitVisibleSql("card", "cards", "room_members")));
  for (const f of found) {
    open.set(openKey(f.cardId, { type: f.memberType, id: f.memberId }), {
      roomId: f.roomId, roomName: f.roomName, boardId: f.boardId, number: f.number, title: f.title,
    });
  }
  return open;
}

/**
 * `card.assigned` rows as views (the registry in notifications/service.ts). A row is open only while its recipient is
 * a member of the card's room, the room is not deleted and the card is visible to the recipient (unitVisibleSql: the
 * rule every card read uses, so an agent that was unassigned from a card its scope hides reads nothing of it here).
 * Everything shown comes from the card and the room as they are now, never from the stored payload.
 */
async function cardAssignedViews(db: Db, rows: NotificationRow[]): Promise<NotificationView[]> {
  const parsed = rows.map((r) => parsePayload(r.payload));
  const recipients = rows.map(recipientOf);
  // The card and its room, for each recipient who may open that card now.
  const open = await cardsOpenTo(db, parsed.flatMap((p) => (p.cardId ? [p.cardId] : [])), recipients);
  const hit = (i: number) => {
    const to = recipients[i];
    const cardId = parsed[i].cardId;
    return to && cardId ? open.get(openKey(cardId, to)) : undefined;
  };
  const authors = await loadAuthors(db, parsed.flatMap((p, i) => (hit(i) && p.by ? [p.by] : [])));
  return rows.map((r, i) => {
    const card = hit(i);
    if (!card) return { ...baseView(r), closed: true as const };
    const by: Author | undefined = parsed[i].by ? authors.get(keyOf(parsed[i].by!)) : undefined;
    return {
      ...baseView(r),
      roomId: card.roomId,
      roomName: card.roomName,
      boardId: card.boardId,
      cardId: parsed[i].cardId,
      cardNumber: card.number,
      cardTitle: cutText(card.title, NOTIFIED_TITLE_MAX),
      ...(by ? { by } : {}),
    };
  });
}

registerNotificationView("card.assigned", cardAssignedViews);
