// S3 chat: message pages, post / edit / soft-delete, reactions, read markers, @mention notifications.
// Every write takes an Actor and writes audit_log in the same transaction; live events publish after commit.
// Request ids (room, message, before, after, replyTo, mention ids) are canonicalised (canonId) at each function's edge,
// so live events, notification payloads and Map lookups use the stored form (core/id-case.test.ts).
// Message text has one rule (messageBody: trimmed, 1..MAX_BODY UTF-16 units, invisible-only is empty, never shaped like
// an agent key) and an edit that changes nothing is a no-op (test crew run 1, bugs 16-18; chat/text-rules.test.ts).
// Works when: chat.test.ts + core/id-case.test.ts + chat/text-rules.test.ts + chat/scope.test.ts + rooms/agents.test.ts
// pass. Stale when: threads or attachments arrive.
// Phase 2 A2: postMessage, editMessage and setReaction ask core/access.ts assertCan (mute, post, react), and an agent's
// reaction is one emoji, +1 or -1 (rooms/agents.test.ts).
// Phase 2 A3: every read here joins core/access.ts visibleSql (an agent's read scope): pages and their cursors (a hidden
// cursor is 400 like an unknown one), single messages for edit, delete and react (hidden = 404), reply targets and
// read-marker targets (hidden = 400). `after` pages forward. Edits write no mentions, so an edit can't pull an old
// message into an agent's scope (chat/scope.test.ts).
// A3 mentions by id (2026-12-02, PHASE2-SPEC, replacing repairs 1-3's name matching for agents): postMessage writes a
// message_mentions row and a notification for (1) every `mentions` id, people or agents, each a current member of the
// room at post time (else 400 "Not in this room: <id>", nothing stored), and (2) every PERSON its body names with
// "@name" (chat/mentions.ts; agents are never candidates). Never the author; one row per member. Typed text can't give
// an agent a row, a notification or a read. Agents' notification rows are written now; A4b lists and pushes them.
// Repair (review findings): a body shaped like an agent key is 400 in postMessage and editMessage, for people and agents
// alike (PHASE2-SPEC security notes; refused, not revoked: the key never left the request). An agent never sees the
// id of a message its scope hides through `replyTo` on one it can see: pages and an edit's returned view drop it
// (people's views and the room event keep it; A4a's event filter must drop it for agents too).
// Test crew run 2 (chat/run2.test.ts): a reaction is stored and matched under one spelling (canonEmoji: "❤" and "❤️"
// are one reaction, rows of either spelling removable), "." and ".." are refused, and message.deleted's data is the
// whole tombstone, the same object GET returns (a client replaces its copy; PHASE1-SPEC "Test crew, run 2").
// Phase 2 A4a: every message and reaction event is published with its meta beside it (live/meta.ts eventMeta), from
// which the hub decides an agent socket's view; an agent's pages show agentMentions through core/access.ts
// agentMentionsFor (live/agents-live.test.ts).
// Phase 2 A5a: an agent's post, edit and reaction is counted against core/limits.ts's windows here (not in the routes),
// so MCP shares them; 429 before the transaction, refunded if it fails. A person's committed post resets the room's
// "agent posts in a row" counter; people are never limited (chat/limits.test.ts).
// Phase 2 A5b: editMessage saves the body it replaces to message_revisions (audit/service.ts saveRevision; read back by
// GET /messages/:id/history, audit/audit.test.ts).
import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  MAX_MENTIONS, containsAgentKey, type Actor, type MentionRef, type MessagePage, type MessageView, type PostMessageRequest,
  type Reaction,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, messageMentions, messages, notifications, reactions, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { isBlankText } from "../core/text.js";
import {
  audit, authorOf, canonId, isModerator, isUuid, keyOf, loadAuthors, loadProfiles, publish, requireMember, shareRoom,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { AGENT_REACTION_RULE, agentEmojiOk, agentMentionsFor, assertCan, visibleSql } from "../core/access.js";
import { eventMeta } from "../live/meta.js";
import type { EventMeta } from "../live/bus.js";
import { findMentions } from "./mentions.js";
import { canonEmoji, loadTallies, personalize, validEmoji, type ReactionBusData } from "./reactions.js";
import { excerptOf, publishCreated, type NotificationRow } from "../notifications/service.js";
import { reserveReaction, reserveWrite } from "../core/limits.js";
import { saveRevision } from "../audit/service.js";

export const MAX_BODY = 4000;
export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 100;
const MESSAGE_NOT_FOUND = "Message not found";
export const BEFORE_AND_AFTER = "Give before or after, not both";
export const REPLY_NOT_HERE = "replyTo is not a message in this room";
export const READ_NOT_HERE = "messageId is not a message in this room";
export const KEY_IN_BODY = "Messages can't carry an agent key";
export const TOO_LONG = `Messages max out at ${MAX_BODY} characters`;

/**
 * The one message-body rule (PHASE1-SPEC S3, PHASE2-SPEC security notes), for post and edit, people and agents alike:
 * trimmed, then 1..MAX_BODY UTF-16 units, the unit the web composer counts (Composer.tsx: text.trim().length > 4000).
 * The route schemas carry no length of their own any more: a second, raw-length gate (MAX_BODY + 200, in code points,
 * before the trim) gave a different number and Fastify's own wording. Invisible-only text (zero-width spaces, Hangul
 * fillers, controls) is empty, like whitespace-only. A body shaped like an agent key (raw, or with a zero-width
 * character slipped in) is 400: refused, not revoked, since the key never left the request.
 */
function messageBody(raw: string, emptyMessage: string): string {
  const body = raw.trim();
  if (isBlankText(body)) throw new HttpError(400, emptyMessage);
  if (body.length > MAX_BODY) throw new HttpError(400, TOO_LONG);
  if (containsAgentKey(body)) throw new HttpError(400, KEY_IN_BODY);
  return body;
}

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

/**
 * The agents each message mentions by id (review of run 2, finding 2): MessageView.agentMentions, so the web can
 * highlight a picked agent's "@Name". One query per page; people's mentions are left to the typed-text rule.
 */
async function loadAgentMentions(db: Db, messageIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!messageIds.length) return out;
  const rows = await db
    .select({ messageId: messageMentions.messageId, id: messageMentions.memberId })
    .from(messageMentions)
    .where(and(inArray(messageMentions.messageId, messageIds), eq(messageMentions.memberType, "agent")))
    .orderBy(asc(messageMentions.memberId));
  for (const r of rows) {
    const list = out.get(r.messageId);
    if (list) list.push(r.id);
    else out.set(r.messageId, [r.id]);
  }
  return out;
}

const withAgentMentions = <V extends MessageView>(v: V, ids: string[] | undefined): V =>
  ids?.length && !v.deleted ? { ...v, agentMentions: ids } : v;

/**
 * A3: true where the "messages" row (the outer table, by that name) is visible to `actor` in its own room. For a person
 * visibleSql is true at once; the EXISTS also means "a member of that room", which every caller has checked already.
 */
const visibleTo = (actor: Actor) => sql`exists (select 1 from room_members vis_me
  where vis_me.room_id = "messages"."room_id" and vis_me.member_type = ${actor.type} and vis_me.member_id = ${actor.id}
    and ${visibleSql("messages", "vis_me")})`;

/** Is `messageId` a message in `roomId` that `actor` can see? (page cursors, reply and read-marker targets) */
async function visibleInRoom(db: Db, actor: Actor, roomId: string, messageId: string): Promise<boolean> {
  if (!isUuid(messageId)) return false;
  const rows = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(eq(messages.id, messageId), eq(messages.roomId, roomId), visibleTo(actor)))
    .limit(1);
  return rows.length > 0;
}

/**
 * Of these reply targets, the ones `actor` may not see (always none for a person). One query per page, so a reply on
 * a page never names a message the agent's scope hides.
 */
async function hiddenParents(db: Db, actor: Actor, roomId: string, parentIds: string[]): Promise<Set<string>> {
  const ids = [...new Set(parentIds)];
  if (actor.type === "user" || !ids.length) return new Set();
  const seen = await db
    .select({ id: messages.id })
    .from(messages)
    .where(and(inArray(messages.id, ids), eq(messages.roomId, roomId), visibleTo(actor)));
  const visible = new Set(seen.map((r) => r.id));
  return new Set(ids.filter((id) => !visible.has(id)));
}

function withoutReplyTo<V extends MessageView>(v: V): V {
  const rest = { ...v };
  delete rest.replyTo;
  return rest;
}

/**
 * The message plus the caller's membership in its room; 404 if either is missing (no existence leak), and (A3) 404 when
 * the caller's read scope hides it: an agent can't learn that a hidden message exists by editing or reacting to it.
 */
async function messageForMember(db: Db, actor: Actor, messageId: string): Promise<{ msg: MessageRow; member: MemberRow }> {
  // Callers use msg.id (stored, canonical) from here on, never the request's spelling.
  if (!isUuid(messageId)) throw new HttpError(404, MESSAGE_NOT_FOUND);
  const [row] = await db
    .select({ msg: messages, member: roomMembers })
    .from(messages)
    .innerJoin(
      roomMembers,
      and(eq(roomMembers.roomId, messages.roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id)),
    )
    .where(and(eq(messages.id, messageId), visibleSql("messages", "room_members")))
    .limit(1);
  if (!row) throw new HttpError(404, MESSAGE_NOT_FOUND);
  return row;
}

/**
 * LOCK ORDER step 1 for the message-by-id writers (edit, delete, react): the message's room FOR KEY SHARE (shareRoom),
 * first in their transaction. Room delete repair (2026-12-02, verifier): they checked membership before the
 * transaction and never looked at the room again, so a room delete committing in between let the write land in the
 * deleted room with a 2xx. Under this lock a delete either finished first (deleted_at set: the unknown-message 404,
 * the answer every message route gives for a deleted room) or waits for this write (its FOR UPDATE conflicts).
 */
async function shareMessageRoom(tx: Tx, roomId: string): Promise<void> {
  try {
    await shareRoom(tx, roomId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw new HttpError(404, MESSAGE_NOT_FOUND);
    throw err;
  }
}

const now = () => new Date().toISOString();

/**
 * A4a: the meta a message or reaction event carries beside it (live/meta.ts), read after commit. A failed read gives
 * none, which only keeps the event from agent sockets (the hub's default); people's sockets get it either way.
 */
const metaOf = (ctx: Ctx, m: MessageRow): Promise<EventMeta | undefined> => eventMeta(ctx.db, m).catch(() => undefined);

// ---------------------------------------------------------------- reads

/**
 * Newest-first page. Order is (created_at desc, id desc): the id breaks timestamp ties, and the `before`
 * cursor compares on that same pair, so pages never repeat or skip a message.
 * A3: only messages the caller's read scope shows (visibleSql); a cursor it can't see is 400, the same as an unknown
 * one. `after` pages forward: the `limit` oldest messages after the cursor, still listed newest-first (one order for
 * every page), and hasMore says more come after them; the next forward page starts after its first (newest) message.
 */
export async function listMessages(
  ctx: Ctx, actor: Actor, roomId: string, opts: { before?: string; after?: string; limit?: number },
): Promise<MessagePage> {
  roomId = canonId(roomId);
  opts = { ...opts, before: canonId(opts.before), after: canonId(opts.after) };
  await requireMember(ctx.db, roomId, actor);
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_PAGE, 1), MAX_PAGE);
  if (opts.before !== undefined && opts.after !== undefined) throw new HttpError(400, BEFORE_AND_AFTER);
  let where = and(eq(messages.roomId, roomId), visibleTo(actor))!;
  const forward = opts.after !== undefined;
  const cursorId = opts.before ?? opts.after;
  if (cursorId !== undefined) {
    const which = forward ? "after" : "before";
    if (!isUuid(cursorId)) throw new HttpError(400, `${which} must be a message id`);
    if (!(await visibleInRoom(ctx.db, actor, roomId, cursorId))) throw new HttpError(400, `${which} is not a message in this room`);
    const cursor = sql`(select c.created_at, c.id from messages c where c.id = ${cursorId})`;
    const pair = sql`(${messages.createdAt}, ${messages.id})`;
    where = and(where, forward ? sql`${pair} > ${cursor}` : sql`${pair} < ${cursor}`)!;
  }
  const rows = await ctx.db
    .select()
    .from(messages)
    .where(where)
    .orderBy(...(forward ? [asc(messages.createdAt), asc(messages.id)] : [desc(messages.createdAt), desc(messages.id)]))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  if (forward) page.reverse(); // newest-first, like every page
  const authors = await loadAuthors(ctx.db, page.map((m) => ({ type: m.authorType, id: m.authorId })));
  const tallies = await loadTallies(ctx.db, page.filter((m) => !m.deletedAt).map((m) => m.id));
  const agentMentions = await loadAgentMentions(ctx.db, page.filter((m) => !m.deletedAt).map((m) => m.id));
  const viewer = keyOf(actor);
  const hidden = await hiddenParents(ctx.db, actor, roomId, page.flatMap((m) => (m.replyTo ? [m.replyTo] : [])));
  return {
    messages: page.map((m) => {
      const authorKey = keyOf({ type: m.authorType, id: m.authorId });
      // A4a: an agent reads its own id here, or every id on its own messages (core/access.ts agentMentionsFor).
      const view = withAgentMentions(toView(m, authors.get(authorKey)!), agentMentionsFor(viewer, authorKey, agentMentions.get(m.id)));
      return {
        ...(m.replyTo && hidden.has(m.replyTo) ? withoutReplyTo(view) : view),
        reactions: m.deletedAt ? [] : personalize(tallies.get(m.id), viewer),
      };
    }),
    hasMore: rows.length > limit,
  };
}

// ---------------------------------------------------------------- writes

export const MENTION_SHAPE = 'mentions: a list of {type: "user" or "agent", id: a member id}';
export const TOO_MANY_MENTIONS = `mentions: at most ${MAX_MENTIONS}`;
export const notInRoom = (id: string) => `Not in this room: ${id}`;

/**
 * A3 mentions by id, rule 1's shape (here, not in a route schema, so REST and A6's MCP tool share it): absent = none;
 * else a list of at most MAX_MENTIONS objects with exactly `type` ("user" | "agent") and `id` (a uuid). An unknown key
 * is 400 `Unknown field: mentions[i].<key>`; anything else malformed is 400 MENTION_SHAPE (a malformed id is not echoed
 * back). Duplicates are folded after the count. Membership is checked by postMessage, inside its transaction.
 */
export function mentionRefs(input: unknown): MentionRef[] {
  if (input === undefined) return [];
  if (!Array.isArray(input)) throw new HttpError(400, MENTION_SHAPE);
  if (input.length > MAX_MENTIONS) throw new HttpError(400, TOO_MANY_MENTIONS);
  const out = new Map<string, MentionRef>();
  input.forEach((item: unknown, i) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) throw new HttpError(400, MENTION_SHAPE);
    const extra = Object.keys(item).filter((k) => k !== "type" && k !== "id");
    if (extra.length) throw new HttpError(400, `Unknown field: ${extra.map((k) => `mentions[${i}].${k}`).join(", ")}`);
    const { type, id } = item as Record<string, unknown>;
    if ((type !== "user" && type !== "agent") || !isUuid(id)) throw new HttpError(400, MENTION_SHAPE);
    const ref: MentionRef = { type, id: id.toLowerCase() };
    out.set(keyOf(ref), ref);
  });
  return [...out.values()];
}

export async function postMessage(
  ctx: Ctx, actor: Actor, roomId: string, input: PostMessageRequest, meta: RequestMeta,
): Promise<MessageView> {
  // The loaded row's id from here on: roomId goes into message.created and every mention's payload (the bell's open
  // check, the hub's room sets and dropAgentRows' payload match compare it as a string), never the request's spelling.
  input = { ...input, replyTo: canonId(input.replyTo) };
  const { room, member: me } = await requireMember(ctx.db, roomId, actor);
  roomId = room.id;
  assertCan(me, "post"); // Phase 2 A2: a muted agent, or one without post, is 403
  const body = messageBody(input.body, "Message is empty");
  // A3: a reply target the poster's read scope hides is the same 400 as one that isn't here.
  if (input.replyTo !== undefined && !(await visibleInRoom(ctx.db, actor, roomId, input.replyTo))) {
    throw new HttpError(400, REPLY_NOT_HERE);
  }

  // A3 mentions by id. Rule 1: `mentions` ids, people or agents, each a current member (checked in the transaction).
  // Rule 2: "@name" typed in the body, matched against the room's PEOPLE only (findMentions; agents are not even
  // passed in). Typed text can never name an agent. The author is never mentioned; a member named both ways is one.
  const refs = mentionRefs(input.mentions);
  const people = await ctx.db
    .select({ type: roomMembers.memberType, id: roomMembers.memberId })
    .from(roomMembers)
    .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, "user")));
  const profiles = await loadProfiles(ctx.db, [...people, actor]);
  const author = profiles.get(keyOf(actor))!.author;
  const typed = findMentions(
    body,
    people.filter((m) => keyOf(m) !== keyOf(actor)).map((m) => ({ type: m.type, id: m.id, name: profiles.get(keyOf(m))!.author.name })),
  );
  const mentioned = new Map<string, MentionRef>();
  for (const m of [...refs, ...typed.map((t): MentionRef => ({ type: "user", id: t.id }))]) {
    if (keyOf(m) !== keyOf(actor)) mentioned.set(keyOf(m), m);
  }

  // A5a: an agent's post is counted (and may be 429) here, after every cheap check; refunded if the transaction throws.
  const slot = await reserveWrite(ctx, actor, author.ownerId, roomId, "post");
  let created: NotificationRow[] = []; // S5: pushed live to each mentioned person after commit (agents' rows: A4b)
  const msg = await ctx.db.transaction(async (tx) => {
    // LOCK ORDER (core/common.ts): the room row first (FOR KEY SHARE: posts don't block each other, a writer of the
    // room's members excludes us), then the agents mentioned, then their member rows. Before 2026-12-02 the member
    // rows came first, the reverse of removeRoomAgent, leaveRoom and deleteAgent: a deadlock on real Postgres.
    await shareRoom(tx, roomId);
    if (refs.length) {
      const agentIds = refs.filter((r) => r.type === "agent").map((r) => r.id).sort();
      if (agentIds.length) {
        await tx.select({ id: agents.id }).from(agents).where(inArray(agents.id, agentIds)).orderBy(asc(agents.id)).for("key share");
      }
      // Rule 1: current members at post time. FOR SHARE holds their member rows until commit, so a removal can't land
      // between this check and the rows below (it waits on the room lock anyway, and its notification cleanup then
      // sees ours). The rows found are what gets stored: ids as loaded, never the request's spelling.
      const found = await tx
        .select({ type: roomMembers.memberType, id: roomMembers.memberId })
        .from(roomMembers)
        .where(and(
          eq(roomMembers.roomId, roomId),
          or(...refs.map((r) => and(eq(roomMembers.memberType, r.type), eq(roomMembers.memberId, r.id)))),
        ))
        .for("share");
      const here = new Set(found.map(keyOf));
      const missing = refs.find((r) => !here.has(keyOf(r)));
      if (missing) throw new HttpError(400, notInRoom(missing.id));
      for (const f of found) if (mentioned.has(keyOf(f))) mentioned.set(keyOf(f), { type: f.type, id: f.id });
    }
    const [msg] = await tx
      .insert(messages)
      .values({ roomId, authorType: actor.type, authorId: actor.id, body, replyTo: input.replyTo ?? null })
      .returning();
    const targets = [...mentioned.values()];
    if (targets.length) {
      await tx
        .insert(messageMentions)
        .values(targets.map((m) => ({ messageId: msg.id, memberType: m.type, memberId: m.id })))
        .onConflictDoNothing();
      const payload = { roomId, messageId: msg.id, by: author, excerpt: excerptOf(body) };
      created = await tx.insert(notifications).values(
        targets.map((m) => ({ ...(m.type === "agent" ? { agentId: m.id } : { userId: m.id }), kind: "mention", payload })),
      ).returning();
    }
    await audit(tx, actor, "message.post", meta, roomId, `message:${msg.id}`);
    return msg;
  }).catch(slot.failed);
  slot.done(); // A5a: a person's post lets the room's agents post again
  const mentionedAgents = [...mentioned.values()].filter((m) => m.type === "agent").map((m) => m.id).sort();
  const view: MessageView = { ...withAgentMentions(toView(msg, author), mentionedAgents), reactions: [] };
  await publish(ctx, { event: "message.created", roomId, data: view, at: now() }, await metaOf(ctx, msg));
  await publishCreated(ctx, created);
  return view;
}

/**
 * Repair (2026-12-02): an identical edit committed between editMessage's no-op check and its transaction. The
 * transaction throws this (rolling back, and slot.failed refunding the write), and editMessage answers as a no-op:
 * no revision equal to the new body, no second message.edit row, no second event.
 */
class SameBody extends Error {
  static toNull(err: unknown): null {
    if (err instanceof SameBody) return null;
    throw err;
  }
}

export async function editMessage(ctx: Ctx, actor: Actor, messageId: string, input: { body: string }, meta: RequestMeta): Promise<MessageView> {
  const { msg, member } = await messageForMember(ctx.db, actor, messageId);
  if (keyOf({ type: msg.authorType, id: msg.authorId }) !== keyOf(actor)) throw new HttpError(403, "You can only edit your own messages");
  assertCan(member, "edit");
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  const body = messageBody(input.body, "Message is empty (delete it instead)");
  // Nothing changed (same text, maybe re-padded): no editedAt, no audit row, no event -- like a repeat reaction or
  // a same-value profile patch. Before, each identical PATCH marked the message edited and broadcast it.
  if (body === msg.body) {
    const [author, tallies, hidden, agentMentions] = await Promise.all([
      authorOf(ctx.db, actor),
      loadTallies(ctx.db, [msg.id]),
      hiddenParents(ctx.db, actor, msg.roomId, msg.replyTo ? [msg.replyTo] : []),
      loadAgentMentions(ctx.db, [msg.id]),
    ]);
    const view = withAgentMentions(toView(msg, author), agentMentions.get(msg.id));
    return { ...(hidden.size ? withoutReplyTo(view) : view), reactions: personalize(tallies.get(msg.id), keyOf(actor)) };
  }
  // Decision: edits don't send new @mention notifications (no re-pinging on typo fixes).
  const slot = await reserveWrite(ctx, actor, undefined, msg.roomId, "edit"); // A5a: a no-op edit above isn't counted
  const result = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    // A5b: the body this edit replaces goes to message_revisions, read under the row lock so two edits in flight each
    // save the body they actually replaced (GET /messages/:id/history; audit/service.ts).
    if (!(await saveRevision(tx, msg.id, actor, body))) throw new SameBody(); // repair: see SameBody
    const [u] = await tx.update(messages).set({ body, editedAt: new Date() }).where(eq(messages.id, msg.id)).returning();
    await audit(tx, actor, "message.edit", meta, msg.roomId, `message:${msg.id}`);
    return { updated: u, agentMentions: await loadAgentMentions(tx, [msg.id]) };
  }).catch(slot.failed).catch(SameBody.toNull);
  if (!result) return editMessage(ctx, actor, messageId, input, meta); // the same text now: the no-op path answers
  const { updated, agentMentions } = result;
  const author = await authorOf(ctx.db, actor);
  const view = withAgentMentions(toView(updated, author), agentMentions.get(msg.id));
  // Event omits `reactions` so clients merging it keep their own (viewer-specific) reaction state.
  await publish(ctx, { event: "message.edited", roomId: msg.roomId, data: view, at: now() }, await metaOf(ctx, updated));
  const tallies = await loadTallies(ctx.db, [msg.id]);
  const hidden = await hiddenParents(ctx.db, actor, msg.roomId, updated.replyTo ? [updated.replyTo] : []);
  return { ...(hidden.size ? withoutReplyTo(view) : view), reactions: personalize(tallies.get(msg.id), keyOf(actor)) };
}

/** Soft delete by the author or an owner/mod. Idempotent: deleting a deleted message is 204 with no new event. */
export async function deleteMessage(ctx: Ctx, actor: Actor, messageId: string, meta: RequestMeta): Promise<void> {
  const { msg, member } = await messageForMember(ctx.db, actor, messageId);
  const mine = keyOf({ type: msg.authorType, id: msg.authorId }) === keyOf(actor);
  if (!mine && !isModerator(member.role)) throw new HttpError(403, "Only the author or a mod can delete this");
  if (msg.deletedAt) return;
  const updated = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    const [u] = await tx.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, msg.id)).returning();
    await audit(tx, actor, "message.delete", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  const authors = await loadAuthors(ctx.db, [{ type: msg.authorType, id: msg.authorId }]);
  const view = { ...toView(updated, authors.get(keyOf({ type: msg.authorType, id: msg.authorId }))!), reactions: [] };
  await publish(ctx, { event: "message.deleted", roomId: msg.roomId, data: view, at: now() }, await metaOf(ctx, updated));
}

export async function setReaction(
  ctx: Ctx, actor: Actor, messageId: string, emoji: string, on: boolean, meta: RequestMeta,
): Promise<Reaction[]> {
  // Only adding is checked. A remove matches whatever is stored, so a chip an older, looser rule let in (U+200B,
  // U+0001, a stray ZWJ) can still be taken back by its owner (review of run 1, chat/reaction-review.test.ts).
  // The edge already refuses text Postgres can't hold in the path.
  // Test crew run 2, bug 13: one spelling per emoji ("❤" and "❤️" are one reaction), on add and remove alike.
  const raw = emoji;
  emoji = canonEmoji(emoji);
  if (on && !validEmoji(emoji)) throw new HttpError(400, "Not a valid emoji");
  // Phase 2 A2: an agent reacts with one emoji, +1 or -1, so a reaction can't carry text (checked on add, like the above).
  if (on && actor.type === "agent" && !agentEmojiOk(emoji)) throw new HttpError(400, AGENT_REACTION_RULE);
  const { msg, member } = await messageForMember(ctx.db, actor, messageId);
  messageId = msg.id; // the stored id: tallies are keyed by it, and the event's messageId is matched by clients
  assertCan(member, "react");
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  const mineHere = and(eq(reactions.messageId, messageId), eq(reactions.memberType, actor.type), eq(reactions.memberId, actor.id));
  const slot = reserveReaction(ctx, actor); // A5a: an agent's add or remove is counted; refunded if the write throws
  const changed = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    // My rows on this message stored under any spelling of this emoji (a bare "❤" from before run 2, or exactly what
    // was sent): adding when one exists changes nothing; removing takes them all.
    const spellings = (await tx.select({ emoji: reactions.emoji }).from(reactions).where(mineHere))
      .map((r) => r.emoji)
      .filter((e) => e === raw || canonEmoji(e) === emoji);
    if (on && spellings.length) return false;
    const rows = on
      ? await tx
          .insert(reactions)
          .values({ messageId, memberType: actor.type, memberId: actor.id, emoji })
          .onConflictDoNothing()
          .returning({ emoji: reactions.emoji })
      : spellings.length
        ? await tx.delete(reactions).where(and(mineHere, inArray(reactions.emoji, spellings))).returning({ emoji: reactions.emoji })
        : [];
    if (rows.length) await audit(tx, actor, on ? "reaction.add" : "reaction.remove", meta, msg.roomId, `message:${messageId}:${emoji}`);
    return rows.length > 0;
  }).catch(slot.failed);
  const tallies = (await loadTallies(ctx.db, [messageId])).get(messageId) ?? [];
  if (changed) {
    const data: ReactionBusData = { messageId, emoji, actor: await authorOf(ctx.db, actor), tallies };
    await publish(ctx, { event: on ? "reaction.added" : "reaction.removed", roomId: msg.roomId, data, at: now() }, await metaOf(ctx, msg));
  }
  return personalize(tallies, keyOf(actor));
}

/**
 * Read marker. Only moves forward: marking an older message (a stale tab) never resurrects unread counts.
 * Decision: no audit_log row -- it's the reader's own bookkeeping, written on every scroll, not a change to
 * anything another member sees.
 */
export async function markRead(ctx: Ctx, actor: Actor, roomId: string, messageId: string): Promise<void> {
  roomId = canonId(roomId);
  messageId = canonId(messageId);
  const { member } = await requireMember(ctx.db, roomId, actor);
  // A3: a target the reader's scope hides is the same 400 as one that isn't here.
  if (!(await visibleInRoom(ctx.db, actor, roomId, messageId))) throw new HttpError(400, READ_NOT_HERE);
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
