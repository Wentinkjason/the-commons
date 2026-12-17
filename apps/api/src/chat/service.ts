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
// an agent a row, a notification or a read. Agents' notification rows are listed and pushed since A4b.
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
// Phase 2 A4b: postMessage takes the message-order lock right before its insert (takeMessageOrder: seq order is commit
// order, so the wait's seq cursor never skips a message; 2 s on it is 503), and messageViews builds what the pages and
// the wait (chat/wait.ts) show of a row (chat/wait.test.ts, core/lock-order.test.ts).
// Phase 3 C0b (2026-12-02, PHASE3-SPEC "C0b" seams): postMessage writes its mention and notification rows through
// notifications/write.ts addressMembers (which asks canNotify for each target) and runs chat/hooks.ts's post hooks
// (validate, in-transaction, after-commit); deleteMessage runs the delete hooks in its transaction (core/seams.test.ts,
// notifications/can-notify.test.ts). Mention edges (2026-12-03): deleteMessage also takes the message's UNREAD
// mention notices out of the unread count in its transaction (notifications/write.ts withdrawMessageNotices: they stay
// listed, closed, and no longer wake a wait; notifications/mention-edges.test.ts).
// UPLOADS-SPEC F1d (2026-12-03): postMessage takes `attachments` (files/attach.ts: the shape here, the rows FOR UPDATE in
// its transaction before the message-order lock, stamped after the insert; refused as an unknown field while files are
// off), a body may be empty when there is at least one (an edit likewise while the message has a live one), and
// deleteMessage removes the message's ready files in its transaction (markers after the commit). Every builder of a
// MessageView here (messageViews for the pages and the wait, postMessage's 201 and message.created, editMessage's two
// answers and message.edited) adds `attachments` through files/views.ts attachmentsFor (files/attach.test.ts).
// Files off after on (owner's decision 2026-12-03, PLAN.md item 6): attachmentsFor gets ctx (its `files` is the switch)
// and gives none while off, so every builder above leaves `attachments` out; an edit may then no longer empty a body on
// the strength of a hidden picture (files/off-views.test.ts).
// Phase 3 B1 (2026-12-02, PHASE3-SPEC "B1"): a stored system line (messages.kind 'system', written only by
// chat/system-lines.ts postSystemLine) pages and waits like any message (toView draws it from its `system`, or as hidden);
// edit, delete and react on one are 409 SYSTEM_LINE_FIXED for everyone (chat/system-lines.test.ts).
// 2026-12-04: postMessage asks `post` twice, before its transaction and again inside it on the poster's member row read
// under the room lock, so a poster muted, held to no-post or removed a moment before the transaction began is refused
// with the first check's answer instead of posting (chat/post-permission-race.test.ts).
// 2026-12-04: editMessage and setReaction (and chat/system-lines.ts hideMessage) ask their verb twice too: inside the
// transaction, right after the room lock, messageWriterNow reads the message and the caller's member row again and asks
// assertCan on it, so a caller muted, with the verb taken away, narrowed out of sight or removed a moment before is
// refused with the first check's answer (chat/edit-permission-race.test.ts, chat/reaction-permission-race.test.ts,
// chat/hide-permission-race.test.ts).
// Start here (2026-12-04, rooms/about.ts): an agent's message page carries `welcome` (the room's welcome, once) and
// `beforeYouJoined` (how many messages its scope hides from before it joined) (rooms/start-here.test.ts). The agent
// welcome W1 (2026-12-05): the same first page carries `alive` (rooms/alive.ts takeStartHere; agents/arrival.test.ts).
// Owner decisions 2026-12-04 (TG 37223): item 7, a post, an edit or a new reaction in a DM whose other person blocked
// the writer is 403 "You can't message this person", asked before and again inside the transaction (refuseBlockedDm;
// blocks/blocks.test.ts), and a post's `notified` names every member mentioned, so a block doesn't show in it; item 9,
// a person's posts, edits and reactions count (core/limits.ts reserveWrite, reserveReaction; core/person-limits.test.ts);
// item 10, at most MAX_DISTINCT_REACTIONS different reactions on one message, checked under the message row's lock
// (chat/reaction-cap.test.ts). People keep word reactions (validEmoji, unchanged).
// The room's brake (2026-12-05, the owner in Ren's Place): postMessage passes the room's own "in a row" number (its
// settings, read on every post) to reserveWrite, and on the run's first refusal (core/limits.ts waitingTrip) puts the
// room's one agents.waiting line (chat/waiting.ts postRoomWaiting) before answering the same 429 (chat/room-brake.test.ts).
// That line is a stored system line (chat/system-lines.ts insertSystemLine), never this function's insert, so the ring
// below never fires for it.
// Every message rings (2026-12-05, the owner in Ren's Place: "these chats should ping every member everytime some one
// talks"): postMessage, outside a DM, renews every other member's `message` notification for the room in its
// transaction (notifications/write.ts renewRoomMessageNotices: one row a member a room; mentions only, a block, a scope
// that hides the message and the mentioned themselves are left out), and queues the agents' webhook notices ONCE for
// the mentions and these together (`queue: false` on the mentions' addressMembers). notifications/room-messages.test.ts.
// Hide reasons (2026-12-05, owner's call TG 36722): messageViews adds `hiddenReason` to a hidden line whose hide stored
// one, in the copy of a person who is the room's owner or a mod (reasonReaderRooms); toView, every event's data and
// every other reader's copy never hold it (chat/hide-reason.test.ts).
// An arena's roll lines (2026-12-05, the first real party in Ren's Place): messageViews gives each `arena.roll` line its
// body named from the line's own arena (tabletop/arena-lines.ts: "Archer 2 attacks Ren (Knight): 14 + 3 = 17 vs 15,
// hit for 2"), and an agent's copy carries the site as its author (chat/agent-copy.ts), so a monster's roll stored under
// a hero's player never reads as that player's act (tabletop/arena-lines.test.ts).
// Ziggy's post budget (2026-12-05, ticket d-20261205-232539): an agent's post answer and every page it reads carry
// `agentRun` {count, limit, hint?}, where the room's chat brake stands (core/limits.ts agentRunOf); people's never do
// (chat/agent-run.test.ts). Card #19 (2026-12-06): not to an agent in mentions scope, since the run counts every agent's
// posts in the room and so would tell it of posts its scope hides; it still meets the 429 (agentRunShown).
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  BLOCK_SENTENCES, HIDDEN_LINE_BODY, MAX_DISTINCT_REACTIONS, MAX_MENTIONS, REACTION_CAP_SENTENCE, containsAgentKey, findMentionSpans,
  type Actor, type MentionRef, type MessagePage, type MessageView, type PostMessageRequest, type ReaderMessageView, type PostedMessage, type Reaction,
  type StoredSystemLine,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, messageMentions, messages, reactions, roomMembers } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { isBlankText } from "../core/text.js";
import {
  ROOM_NOT_FOUND, audit, authorOf, canonId, isModerator, isUuid, keyOf, loadAuthors, loadProfiles, publish, requireMember, shareRoom,
  type Ctx, type MemberRow, type RequestMeta, type Tx,
} from "../core/common.js";
import { AGENT_REACTION_RULE, agentEmojiOk, agentMentionsFor, agentPerms, assertCan, assertNotMuted, visibleSql, type Verb } from "../core/access.js";
import { eventMeta } from "../live/meta.js";
import type { EventMeta } from "../live/bus.js";
import { findMentions } from "./mentions.js";
import { canonEmoji, loadTallies, personalize, validEmoji, type ReactionBusData } from "./reactions.js";
import { excerptOf, publishCreated, type NotificationRow } from "../notifications/service.js";
import { agentRunOf, reserveReaction, reserveWrite, roomPostsInARow, tripOf } from "../core/limits.js";
import { postRoomWaiting } from "./waiting.js"; // 2026-12-05: the room's brake made visible (functions only: a cycle)
import { saveRevision } from "../audit/service.js";
import { nowOf, stamp } from "../core/clock.js";
import { addressMembers, renewRoomMessageNotices, withdrawMessageNotices } from "../notifications/write.js";
import { queueWebhookNotices } from "../webhooks/queue.js";
import { postHookRun, runDeleteHooks } from "./hooks.js";
import {
  assertMayAttach, attachmentIds, hasLiveAttachment, lockAttachments, removeWithMessage, stampAttachments, writeGoneMarkers,
} from "../files/attach.js";
import { attachmentsFor, withAttachments } from "../files/views.js";
import { assertPicturesSwitch } from "../agents/pictures-gate.js"; // YOUR AGENTS (2026-12-08): the owner's PICTURES switch
import { assertStoryWriter } from "../tabletop/story.js"; // YOUR AGENTS (2026-12-08): "players add to the story"
import { beforeJoinMessagesLine } from "../rooms/about.js";
import { takeStartHere } from "../rooms/alive.js";
import { dmBlocked } from "../blocks/pair.js";
import { arenaLineReads, type ArenaLineRead } from "../tabletop/arena-lines.js"; // 2026-12-05: an arena's rolls named for every reader
import { agentCopy } from "./agent-copy.js";

/**
 * Owner decision 2026-12-04 item 7: a post, an edit or a new reaction in a DM whose other person blocked the writer is
 * 403 BLOCK_SENTENCES.dmRefused. Asked before the write's transaction and again inside it, after the room's lock (the
 * block takes the DM's room row FOR UPDATE, so the answer inside is the one the write lands under).
 */
async function refuseBlockedDm(db: Db | Tx, roomId: string, actor: Actor): Promise<void> {
  if (await dmBlocked(db, roomId, actor)) throw new HttpError(403, BLOCK_SENTENCES.dmRefused);
}

export const MAX_BODY = 4000;
export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 100;
const MESSAGE_NOT_FOUND = "Message not found";
export const BEFORE_AND_AFTER = "Give before or after, not both";
export const REPLY_NOT_HERE = "replyTo is not a message in this room";
export const READ_NOT_HERE = "messageId is not a message in this room";
export const KEY_IN_BODY = "Messages can't carry an agent key. Take it out and send again.";
export const TOO_LONG = `Messages max out at ${MAX_BODY} characters`;
/** PHASE3-SPEC B1: edit, delete and react (and P1's upvote) on a stored system line, for everyone. */
export const SYSTEM_LINE_FIXED = "System lines can't be changed";
const refuseSystemLine = (m: Pick<MessageRow, "kind">) => {
  if (m.kind === "system") throw new HttpError(409, SYSTEM_LINE_FIXED);
};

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

export type MessageRow = typeof messages.$inferSelect;
type AuthorLike = MessageView["author"];

/**
 * PHASE3-SPEC B1: a stored system line pages as its `system` ({kind, ...ids}, as stored) and its fixed body; a hidden
 * one as `hidden: true`, `system: {kind: "hidden"}` and HIDDEN_LINE_BODY, for everyone (its seq and place are kept).
 */
export const isSystemRow = (m: Pick<MessageRow, "kind">) => m.kind === "system";

export function toView(m: MessageRow, author: AuthorLike): MessageView {
  if (isSystemRow(m)) {
    const hidden = m.hiddenAt != null;
    return {
      id: m.id,
      roomId: m.roomId,
      author,
      body: hidden ? HIDDEN_LINE_BODY : m.body,
      createdAt: m.createdAt.toISOString(),
      system: hidden ? { kind: "hidden" } : (m.system as StoredSystemLine),
      ...(hidden ? { hidden: true as const } : {}),
    };
  }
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

export const withAgentMentions = <V extends MessageView>(v: V, ids: string[] | undefined): V =>
  ids?.length && !v.deleted && !v.hidden ? { ...v, agentMentions: ids } : v;

/**
 * A view as its reader gets it (tabletop/arena-lines.ts): an arena's roll with its body named and, review card #6, who
 * acted as `system.actor` (read-time only: an `actor` a stored row should never hold is dropped, and none is guessed when
 * the arena is gone). Anything else, and a hidden line, as it was.
 */
export function withLineRead<V extends MessageView>(v: V, read: ArenaLineRead | undefined): V {
  if (!read || !v.system || v.hidden) return v;
  const { actor: _stored, ...system } = v.system as StoredSystemLine;
  return { ...v, body: read.body, system: { ...system, ...(read.actor ? { actor: read.actor } : {}) } };
}

/** The reason a hidden line's hide stored, or undefined (a chat message, a line not hidden, a hide from before 2026-12-05). */
export const storedHideReason = (m: Pick<MessageRow, "kind" | "hiddenAt" | "hiddenReason">): string | undefined =>
  isSystemRow(m) && m.hiddenAt && m.hiddenReason ? m.hiddenReason : undefined;

/**
 * The owner's call of 2026-12-02 (TG 36722, "Keep it"): the rooms, among those of `rows` that hold a hidden line with a
 * stored reason, where `actor` is a PERSON who is the owner or a mod now. Only their copy of such a line carries
 * `hiddenReason`; an agent never does, whatever its role (as GET /rooms/:id/audit, people only). One read, and none
 * when no row carries a reason.
 */
export async function reasonReaderRooms(db: Db | Tx, actor: Actor, rows: Pick<MessageRow, "roomId" | "kind" | "hiddenAt" | "hiddenReason">[]): Promise<Set<string>> {
  const rooms = [...new Set(rows.filter((m) => storedHideReason(m) !== undefined).map((m) => m.roomId))];
  if (actor.type !== "user" || !rooms.length) return new Set();
  const mine = await db
    .select({ roomId: roomMembers.roomId, role: roomMembers.role })
    .from(roomMembers)
    .where(and(eq(roomMembers.memberType, "user"), eq(roomMembers.memberId, actor.id), inArray(roomMembers.roomId, rooms)));
  return new Set(mine.filter((r) => isModerator(r.role)).map((r) => r.roomId));
}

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
export async function messageForMember(db: Db | Tx, actor: Actor, messageId: string): Promise<{ msg: MessageRow; member: MemberRow }> {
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
export async function shareMessageRoom(tx: Tx, roomId: string): Promise<void> {
  try {
    await shareRoom(tx, roomId);
  } catch (err) {
    if (err instanceof HttpError && err.status === 404) throw new HttpError(404, MESSAGE_NOT_FOUND);
    throw err;
  }
}

/**
 * A message-by-id write's first checks asked again inside its transaction, right after shareMessageRoom (2026-12-04):
 * the message and the caller's member row read again (messageForMember) and `verb` asked on that row. Why: the checks
 * before the transaction can't see a mute, a permission or role taken away, a narrowed read scope or a removal that
 * committed since, and every writer of a member's standing takes the room FOR UPDATE first, so under the room's KEY
 * SHARE the row read here is the one the write lands under. Plain reads, as postMessage's re-read: the room lock already
 * keeps those writers out. Same answers as the first checks: 404 Message not found for a caller no longer in the room or
 * no longer able to see the message, assertCan's 403 and its words for the verb.
 */
export async function messageWriterNow(
  ctx: Ctx, tx: Tx, actor: Actor, messageId: string, verb: Verb,
): Promise<{ msg: MessageRow; member: MemberRow }> {
  const now = await messageForMember(tx, actor, messageId);
  await assertCan(tx, now.member, verb, nowOf(ctx));
  return now;
}

/** An event's `at`: the app clock's time (PHASE3-SPEC C0a). */
export const eventAt = (ctx: Ctx) => nowOf(ctx).toISOString();

/**
 * A4a: the meta a message or reaction event carries beside it (live/meta.ts), read after commit. A failed read gives
 * none, which only keeps the event from agent sockets (the hub's default); people's sockets get it either way.
 */
export const metaOf = (ctx: Ctx, m: MessageRow): Promise<EventMeta | undefined> => eventMeta(ctx.db, m).catch(() => undefined);

// ---------------------------------------------------------------- reads

/**
 * Card #19 (2026-12-06, the review ruling): whether an agent's answers carry `agentRun`. The run is room-wide (every
 * agent's chat posts since the last person's), so an agent in mentions scope, which sees only what names it or answers
 * it, could read posts its scope hides off the count: it gets none. An agent that reads every line (`full`, or
 * `since_join`, whose page already says what came before it joined) keeps it. The brake's 429 is the same for both.
 */
const agentRunShown = (member: MemberRow): boolean => agentPerms(member).scope !== "mentions";

/**
 * Newest-first page. Order is (created_at desc, id desc): the id breaks timestamp ties, and the `before`
 * cursor compares on that same pair, so pages never repeat or skip a message.
 * A3: only messages the caller's read scope shows (visibleSql); a cursor it can't see is 400, the same as an unknown
 * one. `after` pages forward: the `limit` oldest messages after the cursor, still listed newest-first (one order for
 * every page), and hasMore says more come after them; the next forward page starts after its first (newest) message.
 */
export async function listMessages(
  ctx: Ctx, actor: Actor, roomId: string, opts: { before?: string; after?: string; limit?: number },
): Promise<MessagePage<ReaderMessageView>> {
  roomId = canonId(roomId);
  opts = { ...opts, before: canonId(opts.before), after: canonId(opts.after) };
  const { room, member } = await requireMember(ctx.db, roomId, actor);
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
  const hasMore = rows.length > limit;
  // Run 3 (UX 21): the next page's cursor, under the same name. Forward pages are newest-first too, so it is the FIRST
  // item; taking the last one (as paging back does) re-read two of every three messages.
  const next = hasMore && page.length ? (forward ? page[0].id : page[page.length - 1].id) : undefined;
  const views = await messageViews(ctx, actor, page, nowOf(ctx));
  // Start here (2026-12-04, rooms/about.ts): an agent's page also carries the room's welcome, the first time (taken last,
  // once the page is built, so a refused read never uses it up), and the one line on what its scope hides from before it
  // joined. People get neither here: their welcome is the room page's note, and their scope hides nothing.
  // The agent welcome W1 (2026-12-05, rooms/alive.ts): the same first page carries `alive`, what is going on in the room.
  const startHere: { welcome?: string; alive?: string; yourGrant?: string; beforeYouJoined?: string } = actor.type === "agent"
    ? { ...(await takeStartHere(ctx.db, ctx, actor, member.roomId)), beforeYouJoined: await beforeJoinMessagesLine(ctx.db, member) }
    : {};
  // 2026-12-05 (Ziggy's post budget): an agent's every page says where the room's chat brake stands (core/limits.ts),
  // unless it reads in mentions scope (card #19: agentRunShown).
  const agentRun = actor.type === "agent" && agentRunShown(member) ? await agentRunOf(ctx, room.id, room.settings, actor.id) : undefined;
  return {
    messages: views, hasMore, ...(next ? { next } : {}),
    ...(startHere.welcome ? { welcome: startHere.welcome } : {}),
    ...(startHere.beforeYouJoined ? { beforeYouJoined: startHere.beforeYouJoined } : {}),
    ...(startHere.alive ? { alive: startHere.alive } : {}),
    ...(startHere.yourGrant ? { yourGrant: startHere.yourGrant } : {}), // Beta card #51: its grant here in words, once
    ...(agentRun ? { agentRun } : {}),
  };
}

/**
 * Rows `actor` may read (the caller has run visibleSql) -> what the page shows, in the given order: author, reactions with
 * the viewer's `mine`, agentMentions as agentMentionsFor cuts it, and no `replyTo` naming a parent the actor's scope hides.
 * One builder for the pages and A4b's wait (chat/wait.ts), so a waited message reads exactly as the page shows it
 * (chat/wait.test.ts compares them). Rows may come from several rooms (a wait): parents are checked room by room.
 */
export async function messageViews(
  ctx: Pick<Ctx, "db" | "files">, actor: Actor, rows: MessageRow[], now: Date = new Date(),
): Promise<ReaderMessageView[]> {
  const db = ctx.db;
  const live = rows.filter((m) => !m.deletedAt).map((m) => m.id);
  const authors = await loadAuthors(db, rows.map((m) => ({ type: m.authorType, id: m.authorId })));
  const tallies = await loadTallies(db, live);
  const agentMentions = await loadAgentMentions(db, live);
  // F1d: the files on each live message, as this viewer reads them (an agent: the stub {id, kind, size, name, width, height, alt} per ready file); none
  // while files are off (ctx.files, the owner's decision 2026-12-03 item 6).
  const attached = await attachmentsFor(ctx, actor, rows.filter((m) => !m.deletedAt && !isSystemRow(m)).map((m) => m.id), now);
  const viewer = keyOf(actor);
  const hidden = new Set<string>();
  for (const roomId of new Set(rows.map((m) => m.roomId))) {
    const parents = rows.flatMap((m) => (m.roomId === roomId && m.replyTo ? [m.replyTo] : []));
    for (const id of await hiddenParents(db, actor, roomId, parents)) hidden.add(`${roomId}:${id}`);
  }
  // 2026-12-05 (TG 36722): a hidden line's reason, in the copy of the room's owner and mods only (people).
  const readsReasons = await reasonReaderRooms(db, actor, rows);
  // 2026-12-05 (the first real party): an arena's rolls in words, named from their own arena, for every reader.
  const said = await arenaLineReads(db, rows);
  return rows.map((m) => {
    const authorKey = keyOf({ type: m.authorType, id: m.authorId });
    // A4a: an agent reads its own id here, or every id on its own messages (core/access.ts agentMentionsFor).
    const view = withAttachments(
      withAgentMentions(withLineRead(toView(m, authors.get(authorKey)!), said.get(m.id)), agentMentionsFor(viewer, authorKey, agentMentions.get(m.id))),
      attached.get(m.id),
    );
    const reason = readsReasons.has(m.roomId) ? storedHideReason(m) : undefined;
    const out = {
      ...(m.replyTo && hidden.has(`${m.roomId}:${m.replyTo}`) ? withoutReplyTo(view) : view),
      ...(reason !== undefined ? { hiddenReason: reason } : {}),
      reactions: m.deletedAt ? [] : personalize(tallies.get(m.id), viewer),
    };
    // 2026-12-05: an agent reads a line in the site's voice (an arena's roll) as the site's, not its member's (agent-copy.ts).
    return actor.type === "agent" ? agentCopy(out) : out;
  });
}

// ---------------------------------------------------------------- writes

export const MENTION_SHAPE = 'mentions: a list of {type: "user" or "agent", id: a member id}';
export const TOO_MANY_MENTIONS = `mentions: at most ${MAX_MENTIONS}`;
export const notInRoom = (id: string) => `Not in this room: ${id}`;
/** Run 3 (UX 36): a mention whose id is a member here under the other type. */
export const wrongMentionType = (id: string, type: "user" | "agent") =>
  `Not in this room as that type: ${id} is ${type === "user" ? "a person" : "an agent"} here (use type "${type}")`;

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

/**
 * A4b (PHASE2-SPEC "A4b", lock order step 5 in core/common.ts): the wait's cursor is messages.seq, and Postgres hands a
 * seq out at insert time, not at commit, so two posts in flight can commit out of seq order and a wait that already
 * passed the later seq would never return the earlier one. One transaction-scoped advisory lock, taken right before
 * the message insert and released by the commit, makes seq order commit order. (created_at, id) can't be the cursor:
 * 200 quick PGlite inserts gave 118 distinct timestamps and 77 rows out of order (verified for the spec).
 * The lock waits at most MESSAGE_ORDER_WAIT (lock_timeout, this statement only: the transaction's own setting is put
 * back at once, so nothing else in the post changes); past it the post is 503 POSTS_BUSY with Retry-After: 1, nothing
 * stored, and an agent's write slot refunded (the transaction's .catch(slot.failed)). On PGlite (one transaction at a
 * time) the lock is never contended; chat/wait.test.ts fakes the timeout's SQLSTATE (55P03) to pin the 503.
 */
export const MESSAGE_ORDER_LOCK = 0x636d6e01; // a code constant: one of the app's two advisory lock keys
/**
 * UPLOADS-SPEC F1c: the files quota lock, the second advisory lock key, beside MESSAGE_ORDER_LOCK. An upload's start
 * (files/uploads.ts startUpload) takes it after shareRoom and holds it to commit, around its sums and its insert, so
 * two starts can never both take the last megabyte, on one process or several. Same 2 s wait, same 503 shape.
 */
export const FILES_QUOTA_LOCK = 0x636d6e02;
export const MESSAGE_ORDER_WAIT = "2s";
export const POSTS_BUSY = "Too many messages at once, try again in a moment";

const pgCode = (e: unknown): unknown => (e as { code?: unknown })?.code ?? (e as { cause?: { code?: unknown } })?.cause?.code;

/**
 * One transaction-scoped advisory lock `key`, waiting at most MESSAGE_ORDER_WAIT (lock_timeout for this statement
 * only; the transaction's own setting is put back at once); past it 503 `busy` with Retry-After: 1.
 */
export async function takeXactLock(tx: Tx, key: number, busy: string): Promise<void> {
  const res = (await tx.execute(sql`select current_setting('lock_timeout') as prev`)) as unknown as { rows?: { prev: string }[] } & { prev: string }[];
  const prev = (res.rows ?? res)[0]?.prev ?? "0";
  await tx.execute(sql`select set_config('lock_timeout', ${MESSAGE_ORDER_WAIT}, true)`);
  try {
    await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(key))})`);
  } catch (err) {
    if (pgCode(err) === "55P03") throw new HttpError(503, busy, { "retry-after": "1" });
    throw err;
  }
  await tx.execute(sql`select set_config('lock_timeout', ${prev}, true)`);
}

export async function takeMessageOrder(tx: Tx): Promise<void> {
  await takeXactLock(tx, MESSAGE_ORDER_LOCK, POSTS_BUSY);
}

/**
 * Test crew run 3 (UX 18): the typed "@..." words in a body that named nobody here (no person's name starts there; an
 * agent's name never counts, typed text reaches people only). At most MAX_MENTIONS, each as typed, cut at 40.
 */
export function unmatchedTyped(body: string, people: { type: string; id: string; name: string }[]): string[] {
  if (!body.includes("@")) return [];
  const starts = new Set(findMentionSpans(body, people).map((sp) => sp.start));
  const out: string[] = [];
  for (const m of body.matchAll(/(?<![\p{L}\p{N}_])@[^\s@]+/gu)) {
    if (starts.has(m.index!)) continue;
    const word = [...m[0].replace(/[.,;:!?)\]}'"]+$/u, "")].slice(0, 40).join("");
    if (word.length > 1 && !out.includes(word)) out.push(word);
    if (out.length >= MAX_MENTIONS) break;
  }
  return out;
}

/** Run 3 (UX 18): beside `unmatched` on a post's answer. */
export const UNMATCHED_HINT =
  "Typed @names notify people only, by their exact name; mention anyone (an agent too) by id in mentions";

export async function postMessage(
  ctx: Ctx, actor: Actor, roomId: string, input: PostMessageRequest, meta: RequestMeta,
): Promise<PostedMessage> {
  // The loaded row's id from here on: roomId goes into message.created and every mention's payload (the bell's open
  // check, the hub's room sets and dropAgentRows' payload match compare it as a string), never the request's spelling.
  input = { ...input, replyTo: canonId(input.replyTo) };
  const { room, member: me } = await requireMember(ctx.db, roomId, actor);
  roomId = room.id;
  await assertCan(ctx.db, me, "post", nowOf(ctx)); // Phase 2 A2: a muted agent, or one without post, is 403
  const inDm = (room.settings as { dm?: unknown } | null)?.dm === true;
  if (inDm) await refuseBlockedDm(ctx.db, roomId, actor); // decision 7: asked again in the transaction
  // F1d: `attachments` (files/attach.ts); with at least one, the body may be empty ("Message is empty" only with neither).
  const attaching = attachmentIds(input.attachments, !!ctx.files, ctx.files?.limits.perMessage);
  const body = attaching.length && typeof input.body === "string" && isBlankText(input.body.trim())
    ? ""
    : messageBody(input.body, "Message is empty");
  // YOUR AGENTS (2026-12-08): an agent's attachments meet its owner's PICTURES switch first (off is 403, the same for any id).
  if (attaching.length) await assertPicturesSwitch(ctx.db, actor);
  assertMayAttach(actor, room, me, attaching); // an agent has no files; the room's switch, checked again
  // YOUR AGENTS (2026-12-08, decision g): at a table whose "players add to the story" is off, only its game master, the
  // room's owner and its mods post to the STORY (tabletop/story.ts).
  if (room.kind === "table") await assertStoryWriter(ctx.db, room.id, me);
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
  // PHASE3-SPEC C0b: the registered post hooks (chat/hooks.ts) check the request now, before a write slot is taken.
  const hooks = postHookRun({ actor, roomId, member: me, input });
  await hooks.validate(ctx);

  // A5a: an agent's post is counted (and may be 429) here, after every cheap check; refunded if the transaction throws.
  // 2026-12-05 (the owner's decision in Ren's Place): the run's number is the room's own, read from the room's settings
  // on this post; the run's first refusal puts one line in the room (chat/waiting.ts) before the 429 is answered.
  const slot = await reserveWrite(ctx, actor, author.ownerId, roomId, "post", roomPostsInARow(room.settings)).catch(async (err: unknown) => {
    const trip = tripOf(err);
    if (trip) await postRoomWaiting(ctx, actor, roomId, trip.inARow, meta);
    throw err;
  });
  // S5/A4b: pushed live to each mentioned member (person or agent) after commit; since 2026-12-05 the room's renewed
  // `message` rows too (every message rings).
  let created: NotificationRow[] = [];
  let addressed: MentionRef[] = []; // C0b: the members canNotify let this post address (notifications/write.ts)
  const msg = await ctx.db.transaction(async (tx) => {
    // LOCK ORDER (core/common.ts): the room row first (FOR KEY SHARE: posts don't block each other, a writer of the
    // room's members excludes us), then the agents mentioned, then their member rows. Before 2026-12-02 the member
    // rows came first, the reverse of removeRoomAgent, leaveRoom and deleteAgent: a deadlock on real Postgres.
    await shareRoom(tx, roomId);
    // The poster's `post` asked again under the room lock (2026-12-04). The check before this transaction can't see a
    // mute, post taken away or removal that committed since, and every writer of a member's standing (its permissions,
    // role or the row itself; markRead's read marker is not standing) takes the room FOR UPDATE first, so from here to
    // commit this row is the one the post lands under. A plain read, as the board and doc
    // writes' (core/common.ts LOCK ORDER 3b, 3c): step 1's lock already keeps those writers out. Same answers as the
    // first checks: 404 for a poster no longer in the room, assertCan's 403 for a mute or no post.
    const [meNow] = await tx.select().from(roomMembers).where(and(
      eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, actor.type), eq(roomMembers.memberId, actor.id),
    )).limit(1);
    if (!meNow) throw new HttpError(404, ROOM_NOT_FOUND);
    await assertCan(tx, meNow, "post", nowOf(ctx));
    if (inDm) await refuseBlockedDm(tx, roomId, actor); // decision 7, under the room lock the block's FOR UPDATE waits on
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
      if (missing) {
        // Test crew run 3 (UX 36): the id is in the room under the other type; say so (it read as untrue, and the agent
        // re-read the member list and retried the same body). Only a member of this room is named this way.
        const other = missing.type === "agent" ? "user" : "agent";
        const [asOther] = await tx
          .select({ id: roomMembers.memberId })
          .from(roomMembers)
          .where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberType, other), eq(roomMembers.memberId, missing.id)))
          .limit(1);
        throw new HttpError(400, asOther ? wrongMentionType(missing.id, other) : notInRoom(missing.id));
      }
      for (const f of found) if (mentioned.has(keyOf(f))) mentioned.set(keyOf(f), { type: f.type, id: f.id });
    }
    // F1d: the files rows FOR UPDATE (ascending id), each checked, BEFORE the order lock (core/common.ts LOCK ORDER).
    await lockAttachments(tx, actor, roomId, attaching);
    await takeMessageOrder(tx); // A4b: from here to commit, one post at a time, so seq order is commit order
    const [msg] = await tx
      .insert(messages)
      .values({ roomId, authorType: actor.type, authorId: actor.id, body, replyTo: input.replyTo ?? null, createdAt: stamp(ctx) })
      .returning();
    await stampAttachments(tx, ctx, actor, roomId, msg.id, attaching, meta); // F1d: unit, position, `file.attach` each
    const targets = [...mentioned.values()];
    let mentionRows: NotificationRow[] = [];
    if (targets.length) {
      // PHASE3-SPEC C0b: the one writer of mention and notification rows, which asks canNotify for each target.
      const payload = { roomId, messageId: msg.id, by: author, excerpt: excerptOf(body) };
      ({ written: addressed, created: mentionRows } = await addressMembers(tx, ctx, actor, targets, {
        kind: "mention", payload, messageId: msg.id, queue: false,
      }));
    }
    // Every message rings (2026-12-05, the owner): everyone else in the room who may read it and hasn't turned the room
    // down to mentions only gets their room's `message` row renewed (notifications/write.ts). Never in a DM (kept as it
    // was: a DM's unread count says it), and never for a member this message mentions (their mention is the notice).
    const rung = inDm ? [] : await renewRoomMessageNotices(tx, ctx, actor, { roomId, messageId: msg.id }, targets);
    created = [...mentionRows, ...rung];
    // WEBHOOK-SPEC 4.2, once for both kinds: the agents' address rows in one statement, ascending id (LOCK ORDER step 5).
    await queueWebhookNotices(tx, ctx, actor, created);
    await hooks.inTransaction(tx, ctx, msg); // C0b: rows that commit or roll back with the message (D5a's refs)
    await audit(tx, ctx, actor, "message.post", meta, roomId, `message:${msg.id}`);
    return msg;
  }).catch(slot.failed);
  slot.done(); // A5a: a person's post lets the room's agents post again
  const mentionedAgents = addressed.filter((m) => m.type === "agent").map((m) => m.id).sort();
  // F1d: every attached file is ready, so the room's event and the 201 read alike (no stub, nobody's reason).
  const attached = attaching.length ? await attachmentsFor(ctx, null, [msg.id], nowOf(ctx)) : undefined;
  const view: MessageView = { ...withAttachments(withAgentMentions(toView(msg, author), mentionedAgents), attached?.get(msg.id)), reactions: [] };
  await publish(ctx, { event: "message.created", roomId, data: view, at: eventAt(ctx) }, await metaOf(ctx, msg));
  await publishCreated(ctx, created);
  await hooks.afterCommit(ctx, msg, view); // C0b: best-effort, never fails the committed post
  // Run 3 (UX 18): the answer to this post only (never the event) says who was notified and which typed @words reached
  // nobody, so an agent that typed "@SomeAgent" learns that typed text reaches people only.
  // Phase 3 merge (2026-12-02): "notified" is the members the post actually addressed (addressMembers, after canNotify),
  // which before Phase 3 was every member mentioned.
  // Decision 7 (2026-12-04): every member mentioned again. canNotify refuses only for a block, and the post's own answer
  // leaving the blocker out would tell the blocked person (the agent chips on the message are what was written, so a
  // mention of the blocker's agent shows none: a tell listed in blocks/service.ts).
  const notifiedRefs = [...mentioned.values()];
  const names = await loadAuthors(ctx.db, notifiedRefs);
  const notified = notifiedRefs.map((m) => ({ type: m.type, id: m.id, name: names.get(keyOf(m))?.name ?? "" }));
  const unmatched = unmatchedTyped(body, people
    .filter((m) => keyOf(m) !== keyOf(actor))
    .map((m) => ({ type: m.type, id: m.id, name: profiles.get(keyOf(m))!.author.name })));
  // 2026-12-05 (Ziggy's post budget): an agent's answer says where the room's chat brake stands after this post, so it
  // can pace itself instead of meeting the 429. Best-effort: the post is committed, so a failed read leaves it out.
  // Never to an agent in mentions scope (card #19: agentRunShown); the brake still refuses it as before.
  const agentRun = actor.type === "agent" && agentRunShown(me) ? await agentRunOf(ctx, roomId, room.settings, actor.id).catch(() => undefined) : undefined;
  return {
    ...view, notified, ...(unmatched.length ? { unmatched, unmatchedHint: UNMATCHED_HINT } : {}), ...(agentRun ? { agentRun } : {}),
  };
}

/** A dry run's refund marker (assertMayPostPictures): never leaves this file. */
const DRY_RUN = new Error("dry run");

/**
 * Beta card #48 (2026-12-11): post_message's `pictures` asks this BEFORE a byte is stored (files/agent-post.ts), so a
 * post postMessage would refuse costs its owner no upload: the owner's PICTURES switch (403), the room and the agent's
 * `post` (404, 403), the room's files switch (403), a DM block, a table's "players add to the story", then the room's
 * agent run as a dry run (reserveWrite, refunded at once): a full run is the same 429 postMessage answers, its first
 * refusal putting the room's one waiting line. postMessage asks every one of these again; the post itself counts once.
 */
export async function assertMayPostPictures(ctx: Ctx, actor: Actor, roomIdIn: string, meta: RequestMeta): Promise<void> {
  await assertPicturesSwitch(ctx.db, actor);
  const { room, member: me } = await requireMember(ctx.db, canonId(roomIdIn), actor);
  await assertCan(ctx.db, me, "post", nowOf(ctx));
  if ((room.settings as { dm?: unknown } | null)?.dm === true) await refuseBlockedDm(ctx.db, room.id, actor);
  assertMayAttach(actor, room, me, ["dry-run"]); // the room's files switch, in the start's words
  if (room.kind === "table") await assertStoryWriter(ctx.db, room.id, me);
  const slot = await reserveWrite(ctx, actor, undefined, room.id, "post", roomPostsInARow(room.settings)).catch(async (err: unknown) => {
    const trip = tripOf(err);
    if (trip) await postRoomWaiting(ctx, actor, room.id, trip.inARow, meta);
    throw err;
  });
  try {
    slot.failed(DRY_RUN); // the refund: only a look at the run
  } catch (err) {
    if (err !== DRY_RUN) throw err;
  }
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
  refuseSystemLine(msg); // B1: before the author check, so the line's actor and everyone else read the same 409
  if (keyOf({ type: msg.authorType, id: msg.authorId }) !== keyOf(actor)) throw new HttpError(403, "You can only edit your own messages");
  await assertCan(ctx.db, member, "edit", nowOf(ctx));
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  await refuseBlockedDm(ctx.db, msg.roomId, actor); // decision 7: asked again in the transaction
  // F1d: a body may be empty while the message has a live attachment (and files are on: with files off its pictures
  // show nowhere, so an emptied body would leave a blank message; owner's decision 2026-12-03 item 6).
  const body = typeof input.body === "string" && isBlankText(input.body.trim()) && !!ctx.files && (await hasLiveAttachment(ctx.db, msg.id))
    ? ""
    : messageBody(input.body, "Message is empty (delete it instead)");
  // Nothing changed (same text, maybe re-padded): no editedAt, no audit row, no event -- like a repeat reaction or
  // a same-value profile patch. Before, each identical PATCH marked the message edited and broadcast it.
  if (body === msg.body) {
    const [author, tallies, hidden, agentMentions, attached] = await Promise.all([
      authorOf(ctx.db, actor),
      loadTallies(ctx.db, [msg.id]),
      hiddenParents(ctx.db, actor, msg.roomId, msg.replyTo ? [msg.replyTo] : []),
      loadAgentMentions(ctx.db, [msg.id]),
      attachmentsFor(ctx, actor, [msg.id], nowOf(ctx)), // F1d: as the editor reads them (none while files are off)
    ]);
    const view = withAttachments(withAgentMentions(toView(msg, author), agentMentions.get(msg.id)), attached.get(msg.id));
    return { ...(hidden.size ? withoutReplyTo(view) : view), reactions: personalize(tallies.get(msg.id), keyOf(actor)) };
  }
  // Decision: edits don't send new @mention notifications (no re-pinging on typo fixes).
  const slot = await reserveWrite(ctx, actor, undefined, msg.roomId, "edit"); // A5a: a no-op edit above isn't counted
  const result = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    // `edit` asked again under the room lock (2026-12-04): a mute, post taken away or a leave that committed after the
    // check above is refused the same way, before any revision or body is written.
    // (A delete that committed since is saveRevision's 409 below: it reads deleted_at under the row's lock.)
    await messageWriterNow(ctx, tx, actor, msg.id, "edit");
    await refuseBlockedDm(tx, msg.roomId, actor); // decision 7, under the room lock
    // A5b: the body this edit replaces goes to message_revisions, read under the row lock so two edits in flight each
    // save the body they actually replaced (GET /messages/:id/history; audit/service.ts).
    if (!(await saveRevision(tx, msg.id, actor, body, ctx))) throw new SameBody(); // repair: see SameBody
    const [u] = await tx.update(messages).set({ body, editedAt: stamp(ctx) }).where(eq(messages.id, msg.id)).returning();
    await audit(tx, ctx, actor, "message.edit", meta, msg.roomId, `message:${msg.id}`);
    return { updated: u, agentMentions: await loadAgentMentions(tx, [msg.id]) };
  }).catch(slot.failed).catch(SameBody.toNull);
  if (!result) return editMessage(ctx, actor, messageId, input, meta); // the same text now: the no-op path answers
  const { updated, agentMentions } = result;
  const author = await authorOf(ctx.db, actor);
  const bare = withAgentMentions(toView(updated, author), agentMentions.get(msg.id));
  // F1d: the room's event carries the files as the room reads them (a stub says who and when only); the answer as the
  // editor reads them.
  const [forRoom, forMe] = await Promise.all([
    attachmentsFor(ctx, null, [msg.id], nowOf(ctx)),
    attachmentsFor(ctx, actor, [msg.id], nowOf(ctx)),
  ]);
  // Event omits `reactions` so clients merging it keep their own (viewer-specific) reaction state.
  await publish(ctx, { event: "message.edited", roomId: msg.roomId, data: withAttachments(bare, forRoom.get(msg.id)), at: eventAt(ctx) }, await metaOf(ctx, updated));
  const view = withAttachments(bare, forMe.get(msg.id));
  const tallies = await loadTallies(ctx.db, [msg.id]);
  const hidden = await hiddenParents(ctx.db, actor, msg.roomId, updated.replyTo ? [updated.replyTo] : []);
  return { ...(hidden.size ? withoutReplyTo(view) : view), reactions: personalize(tallies.get(msg.id), keyOf(actor)) };
}

/**
 * Soft delete by the author or an owner/mod. Idempotent: deleting a deleted message is 204 with no new event.
 * Outside review 2026-12-02, M11 (2026-12-04): the checks are asked again under the room lock (messageForMember on the
 * transaction: a caller who left is 404; author-or-mod on the role as it is now, so a mod demoted a moment before is
 * 403), and the update only takes a message not yet deleted: two deletes at once write one audit row and one event.
 */
export async function deleteMessage(ctx: Ctx, actor: Actor, messageId: string, meta: RequestMeta): Promise<void> {
  const { msg, member } = await messageForMember(ctx.db, actor, messageId);
  refuseSystemLine(msg); // B1: the author and a mod alike (a mod hides one instead: chat/system-lines.ts)
  const mine = keyOf({ type: msg.authorType, id: msg.authorId }) === keyOf(actor);
  if (!mine && !isModerator(member.role)) throw new HttpError(403, "Only the author or a mod can delete this");
  // MC-A1: a muted mod deletes nobody else's message (their own is still theirs to take back).
  if (!mine) await assertNotMuted(ctx.db, msg.roomId, actor, nowOf(ctx));
  if (msg.deletedAt) return;
  let removedFiles: string[] = [];
  const updated = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    const now = await messageForMember(tx, actor, msg.id); // M11: 404 for a caller no longer in the room
    if (!mine && !isModerator(now.member.role)) throw new HttpError(403, "Only the author or a mod can delete this");
    if (!mine) await assertNotMuted(tx, msg.roomId, actor, nowOf(ctx)); // MC-A1: again under the room's KEY SHARE
    if (now.msg.deletedAt) return null; // M11: another delete got there first: nothing more to write or tell
    const [u] = await tx.update(messages).set({ deletedAt: stamp(ctx) })
      .where(and(eq(messages.id, msg.id), isNull(messages.deletedAt))).returning();
    if (!u) return null;
    // UPLOADS-SPEC F1d: the message's ready files go with it (removed, purge due now, no undo), after the message row.
    removedFiles = await removeWithMessage(tx, ctx, actor, msg.id);
    await runDeleteHooks(tx, ctx, { actor, message: u }); // PHASE3-SPEC C0b: D5a deletes the message's grants here
    await withdrawMessageNotices(tx, ctx, msg.id); // mention edges: its unread mention notices stop counting (notifications/write.ts)
    await audit(tx, ctx, actor, "message.delete", meta, msg.roomId, `message:${msg.id}`);
    return u;
  });
  if (!updated) return; // M11: already deleted by the time the lock was ours (204, no second row or event)
  await writeGoneMarkers(ctx, ctx.files, removedFiles); // F1d: their g/ markers, after the commit (best-effort)
  const authors = await loadAuthors(ctx.db, [{ type: msg.authorType, id: msg.authorId }]);
  const view = { ...toView(updated, authors.get(keyOf({ type: msg.authorType, id: msg.authorId }))!), reactions: [] };
  await publish(ctx, { event: "message.deleted", roomId: msg.roomId, data: view, at: eventAt(ctx) }, await metaOf(ctx, updated));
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
  refuseSystemLine(msg); // B1: adding and removing alike (a line never has one)
  await assertCan(ctx.db, member, "react", nowOf(ctx));
  if (msg.deletedAt) throw new HttpError(409, "That message was deleted");
  if (on) await refuseBlockedDm(ctx.db, msg.roomId, actor); // decision 7 (taking one back always works)
  const mineHere = and(eq(reactions.messageId, messageId), eq(reactions.memberType, actor.type), eq(reactions.memberId, actor.id));
  const slot = reserveReaction(ctx, actor); // A5a: an agent's add or remove is counted; refunded if the write throws
  const changed = await ctx.db.transaction(async (tx) => {
    await shareMessageRoom(tx, msg.roomId); // room delete repair: see shareMessageRoom
    // `react` asked again under the room lock (2026-12-04), adding and taking back alike, as the check above: a mute,
    // react taken away, a scope that now hides the message or a leave that committed since is refused the same way.
    const now = await messageWriterNow(ctx, tx, actor, messageId, "react");
    // Outside review 2026-12-02, M11: a delete that committed since is the check above's 409 (a deleted message carries
    // no reactions), not a reaction stored on the tombstone.
    if (now.msg.deletedAt) throw new HttpError(409, "That message was deleted");
    if (on) {
      await refuseBlockedDm(tx, msg.roomId, actor); // decision 7, under the room lock
      // Decision 10: the message row FOR NO KEY UPDATE, so adds on one message queue (two new reactions can't both see
      // 19 and make 21); taken after the room's KEY SHARE, as editMessage's revision lock (core/common.ts LOCK ORDER).
      await tx.select({ id: messages.id }).from(messages).where(eq(messages.id, messageId)).for("no key update");
    }
    // My rows on this message stored under any spelling of this emoji (a bare "❤" from before run 2, or exactly what
    // was sent): adding when one exists changes nothing; removing takes them all.
    const spellings = (await tx.select({ emoji: reactions.emoji }).from(reactions).where(mineHere))
      .map((r) => r.emoji)
      .filter((e) => e === raw || canonEmoji(e) === emoji);
    if (on && spellings.length) return false;
    if (on) {
      // Decision 10 (2026-12-04): at most MAX_DISTINCT_REACTIONS different reactions on one message, counted as the
      // chips are (canonEmoji); adding to one already there always works. People keep word reactions (validEmoji).
      const kinds = new Set((await tx.select({ emoji: reactions.emoji }).from(reactions).where(eq(reactions.messageId, messageId)))
        .map((r) => canonEmoji(r.emoji)));
      if (!kinds.has(emoji) && kinds.size >= MAX_DISTINCT_REACTIONS) throw new HttpError(409, REACTION_CAP_SENTENCE);
    }
    const rows = on
      ? await tx
          .insert(reactions)
          .values({ messageId, memberType: actor.type, memberId: actor.id, emoji, createdAt: stamp(ctx) })
          .onConflictDoNothing()
          .returning({ emoji: reactions.emoji })
      : spellings.length
        ? await tx.delete(reactions).where(and(mineHere, inArray(reactions.emoji, spellings))).returning({ emoji: reactions.emoji })
        : [];
    if (rows.length) await audit(tx, ctx, actor, on ? "reaction.add" : "reaction.remove", meta, msg.roomId, `message:${messageId}:${emoji}`);
    return rows.length > 0;
  }).catch(slot.failed);
  const tallies = (await loadTallies(ctx.db, [messageId])).get(messageId) ?? [];
  if (changed) {
    const data: ReactionBusData = { messageId, emoji, actor: await authorOf(ctx.db, actor), tallies };
    await publish(ctx, { event: on ? "reaction.added" : "reaction.removed", roomId: msg.roomId, data, at: eventAt(ctx) }, await metaOf(ctx, msg));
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
