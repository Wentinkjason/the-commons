// S3 chat: message pages, post / edit / soft-delete, reactions, read markers, @mention notifications.
// Every write takes an Actor and writes audit_log in the same transaction; live events publish after commit.
// Works when: chat.test.ts passes. Stale when: threads, attachments or agent read-scopes (Phase 2) arrive.
import { and, desc, eq, sql } from "drizzle-orm";
import type { Actor, MessagePage, MessageView, Reaction } from "@commons/shared";
import type { Db } from "../db/index.js";
import { messages, notifications, reactions, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import {
  audit, authorOf, isModerator, isUuid, keyOf, loadAuthors, loadProfiles, publish, requireMember,
  type Ctx, type MemberRow, type RequestMeta,
} from "../core/common.js";
import { findMentions } from "./mentions.js";
import { loadTallies, personalize, validEmoji, type ReactionBusData } from "./reactions.js";
import { excerptOf, publishCreated, type NotificationRow } from "../notifications/service.js";

export const MAX_BODY = 4000;
export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 100;
const MESSAGE_NOT_FOUND = "Message not found";

type MessageRow = typeof messages.$inferSelect;
type AuthorLike = MessageView["author"];

function toView(m: MessageRow, author: AuthorLike): MessageView {
  const deleted = m.deletedAt != null;
  return {
    id: m.id,
    roomId: m.roomId,
    author,
    body: deleted ? "" : m.body,
    ...(m.replyTo ? { replyTo: m.replyTo } : {}),
    ...(m.editedAt && !deleted ? { editedAt: m.editedAt.toISOString() } : {}),
    createdAt: m.createdAt.toISOString(),
    ...(deleted ? { deleted: true } : {}),
  };
}

/** The message plus the caller's membership in its room; 404 if either is missing (no existence leak). */
async function messageForMember(db: Db, actor: Actor, messageId: string): Promise<{ msg: MessageRow; member: MemberRow }> {
  if (!isUuid(messageId)) throw new HttpError(404, MESSAGE_NOT_FOUND);
  const [row] = await db
    .select({ msg: messages, member: roomMembers })
    .from(messages)
    .innerJoin(
      roomMembers,
      and(eq(roomMembers.roomId, messages.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)),
    )
    .where(eq(messages.id, messageId))
    .limit(1);
  if (!row) throw new HttpError(404, MESSAGE_NOT_FOUND);
  return row;
}

const now = () => new Date().toISOString();

// ---------------------------------------------------------------- reads

/**
 * Newest-first page. Order is (created_at desc, id desc): the id breaks timestamp ties, and the `before`
 * cursor compares on that same pair, so pages never repeat or skip a message.
 */
export async function listMessages(
  ctx: Ctx, actor: Actor, roomId: string, opts: { before?: string; limit?: number },
): Promise<MessagePage> {
  await requireMember(ctx.db, roomId, actor);
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  let where = eq(messages.roomId, roomId);
  if (opts.before !== undefined) {
    if (!isUuid(opts.before)) throw new HttpError(400, "before must be a message id");
    const [cursor] = await ctx.db
      .select({ id: messages.id })
      .from(messages)
      .where(and(eq(messages.id, opts.before), eq(messages.roomId, roomId)))
      .limit(1);
    if (!cursor) throw new HttpError(400, "before is not a message in this room");
    where = and(
      where,
      sql`(${messages.createdAt}, ${messages.id}) < (select c.created_at, c.id from messages c where c.id = ${opts.before})`,
    )!;
  }
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(where)
    .orderBy(desc(messages.createdAt), desc(messages.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const authors = await loadAuthors(ctx.db, page.map((m) => ({ type: m.authorType, id: m.authorId })));
  const tallies = await loadTallies(ctx.db, page.filter((m) => !m.deletedAt).map((m) => m.id));
  const viewer = keyOf(actor);
  return {
    messages: page.map((m) => ({
      ...toView(m, authors.get(keyOf({ type: m.authorType, id: m.authorId }))!),
      reactions: m.deletedAt ? [] : personalize(tallies.get(m.id), viewer),
    })),
    hasMore: rows.length > limit,
  };
}

// ---------------------------------------------------------------- writes

export async function postMessage(
  ctx: Ctx, actor: Actor, roomId: string, input: { body: string; replyTo?: string }, meta: RequestMeta,
): Promise<MessageView> {
  await requireMember(ctx.db, roomId, actor);
  const body = input.body.trim();
  if (!body) throw new HttpError(400, "Message is empty");
  if (body.length > MAX_BODY) throw new HttpError(400, `Messages max out at ${MAX_BODY} characters`);
  if (input.replyTo !== undefined) {
    const ok =
      isUuid(input.replyTo) &&
      (await ctx.db
        .select({ id: messages.id })
        .from(messages)
        .where(and(eq(messages.id, input.replyTo), eq(messages.roomId, roomId)))
        .limit(1)).length > 0;
    if (!ok) throw new HttpError(400, "replyTo is not a message in this room");
  }

  // Mentions: people in the room other than the author. Agents get no notification row (notifications.user_id
  // references users; agent read scope is an open Phase 2 question), but they are still matched so a name
  // shared with an agent can't shadow a person.
  const memberRows = await ctx.db
    .select({ type: roomMembers.memberType, id: roomMembers.memberId })
    .from(roomMembers)
    .where(eq(roomMembers.roomId, roomId));
  const profiles = await loadProfiles(ctx.db, [...memberRows, actor]);
  const author = profiles.get(keyOf(actor))!.author;
  const mentioned = findMentions(
    body,
    memberRows
      .filter((m) => keyOf(m) !== keyOf(actor))
      .map((m) => ({ type: m.type, id: m.id, name: profiles.get(keyOf(m))!.author.name })),
  ).filter((m) => m.type === "user");

  let created: NotificationRow[] = []; // S5: pushed live to each mentioned user after commit
  const msg = await ctx.db.transaction(async (tx) => {
    const [msg] = await tx
      .insert(messages)
      .values({ roomId, authorType: actor.type, authorId: actor.id, body, replyTo: input.replyTo ?? null })
      .returning();
    if (mentioned.length) {
      const excerpt = excerptOf(body);
      created = await tx.insert(notifications).values(
        mentioned.map((m) => ({ userId: m.id, kind: "mention", payload: { roomId, messageId: msg.id, by: author, excerpt } })),
      ).returning();
    }
    await audit(tx, actor, "message.post", meta, roomId, `message:${msg.id}`);
    return msg;
  });
  const view: MessageView = { ...toView(msg, author), reactions: [] };
  await publish(ctx, { event: "message.created", roomId, data: view, at: now() });
  await publishCreated(ctx, created);
  return view;
}

export async function editMessage(ctx: Ctx, actor: Actor, messageId: string, input: { body: string }, meta: RequestMeta): Promise<MessageView> {
  const { msg } = await messageForMember(ctx.db, actor, messageId);
  if (keyOf({ type: msg.authorType, id: msg.authorId }) !== keyOf(actor)) throw new HttpError(403, "You can only edit your own messages");
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  const body = input.body.trim();
  if (!body) throw new HttpError(400, "Message is empty (delete it instead)");
  if (body.length > MAX_BODY) throw new HttpError(400, `Messages max out at ${MAX_BODY} characters`);
  // Decision: edits don't send new @mention notifications (no re-pinging on typo fixes).
  const updated = await ctx.db.transaction(async (tx) => {
    const [u] = await tx.update(messages).set({ body, editedAt: new Date() }).where(eq(messages.id, msg.id)).returning();
    await audit(tx, actor, "message.edit", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  const author = await authorOf(ctx.db, actor);
  const view = toView(updated, author);
  // Event omits `reactions` so clients merging it keep their own (viewer-specific) reaction state.
  await publish(ctx, { event: "message.edited", roomId: msg.roomId, data: view, at: now() });
  const tallies = await loadTallies(ctx.db, [msg.id]);
  return { ...view, reactions: personalize(tallies.get(msg.id), keyOf(actor)) };
}

/** Soft delete by the author or an owner/mod. Idempotent: deleting a deleted message is 204 with no new event. */
export async function deleteMessage(ctx: Ctx, actor: Actor, messageId: string, meta: RequestMeta): Promise<void> {
  const { msg, member } = await messageForMember(ctx.db, actor, messageId);
  const mine = keyOf({ type: msg.authorType, id: msg.authorId }) === keyOf(actor);
  if (!mine && !isModerator(member.role)) throw new HttpError(403, "Only the author or a mod can delete this");
  if (msg.deletedAt) return;
  const updated = await ctx.db.transaction(async (tx) => {
    const [u] = await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, msg.id)).returning();
    await audit(tx, actor, "message.delete", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  const authors = await loadAuthors(ctx.db, [{ type: msg.authorType, id: msg.authorId }]);
  const view = { ...toView(updated, authors.get(keyOf({ type: msg.authorType, id: msg.authorId }))!), reactions: [] };
  await publish(ctx, { event: "message.deleted", roomId: msg.roomId, data: view, at: now() });
}

export async function setReaction(
  ctx: Ctx, actor: Actor, messageId: string, emoji: string, on: boolean, meta: RequestMeta,
): Promise<Reaction[]> {
  if (!validEmoji(emoji)) throw new HttpError(400, "Not a valid emoji");
  const { msg } = await messageForMember(ctx.db, actor, messageId);
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  const changed = await ctx.db.transaction(async (tx) => {
    const rows = on
      ? await tx
          .insert(reactions)
          .values({ messageId, memberType: actor.type, memberId: actor.id, emoji })
          .onConflictDoNothing()
          .returning({ emoji: reactions.emoji })
      : await tx
          .delete(reactions)
          .where(
            and(
              eq(reactions.messageId, messageId),
              eq(reactions.memberType, actor.type),
              eq(reactions.memberId, actor.id),
              eq(reactions.emoji, emoji),
            ),
          )
          .returning({ emoji: reactions.emoji });
    if (rows.length) await audit(tx, actor, on ? "reaction.add" : "reaction.remove", meta, msg.roomId, `message:${messageId}:${emoji}`);
    return rows.length > 0;
  });
  const tallies = (await loadTallies(ctx.db, [messageId])).get(messageId) ?? [];
  if (changed) {
    const data: ReactionBusData = { messageId, emoji, actor: await authorOf(ctx.db, actor), tallies };
    await publish(ctx, { event: on ? "reaction.added" : "reaction.removed", roomId: msg.roomId, data, at: now() });
  }
  return personalize(tallies, keyOf(actor));
}

/**
 * Read marker. Only moves forward: marking an older message (a stale tab) never resurrects unread counts.
 * Decision: no audit_log row -- it's the reader's own bookkeeping, written on every scroll, not a change to
 * anything another member sees.
 */
export async function markRead(ctx: Ctx, actor: Actor, roomId: string, messageId: string): Promise<void> {
  const { member } = await requireMember(ctx.db, roomId, actor);
  if (!isUuid(messageId)) throw new HttpError(400, "messageId is not a message in this room");
  const [target] = await ctx.db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.roomId, roomId)))
    .limit(1);
  if (!target) throw new HttpError(400, "messageId is not a message in this room");
  // Each subquery yields ONE row-valued column so the (created_at, id) pairs compare as rows; selecting two
  // plain columns here was a Postgres error ("subquery must return only one column") = 500 once a marker existed.
  const forward = member.lastReadMessageId
    ? sql`(select row(n.created_at, n.id) from messages n where n.id = ${messageId})
          > (select row(o.created_at, o.id) from messages o where o.id = "room_members"."last_read_message_id")`
    : sql`true`;
  await ctx.db
    .update(roomMembers)
    .set({ lastReadMessageId: messageId })
    .where(
      and(
        eq(roomMembers.roomId, roomId),
        eq(roomMembers.memberType, actor.type),
        eq(roomMembers.memberId, actor.id),
        sql`(${roomMembers.lastReadMessageId} is null or ${forward})`,
      ),
    );
}
