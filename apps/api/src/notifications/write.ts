// What: addressMembers, the one function that writes notification rows and message_mentions rows (PHASE3-SPEC C0b), in
// the caller's transaction. It asks canNotify(from, to) for each target first and writes nothing for a refused one: no
// mention row, no notification. Returns who was written and the notification rows (the caller publishes them after
// commit with publishCreated).
// Why: M8's block must cover every notification and mention kind, present and future, so there is exactly one place
// that writes them. Phase 2's postMessage writes through it; Phase 3's kinds (card.assigned, card.mention, card.comment,
// moderation) do or will too (card.assigned since B5, card.mention and card.comment since B6).
// How to tell it works: notifications/can-notify.test.ts (a refused target gets neither row), chat.test.ts and
// chat/scope.test.ts (mentions as before).
// B1 (2026-12-02): `notify: false` writes the mention rows only (postSystemLine, chat/system-lines.ts).
// B6 (2026-12-03): `unit` writes one unit_mentions row per target (a card comment's explicit mentions from a person
// who is not a guest: boards/comments.ts), the rows core/access.ts unitVisibleSql reads. D5a's message and share
// grants write theirs through the same option.
// Mention edges (2026-12-03, outside review: "a wait-until-you-are-mentioned hook rots the first time a mention is ...
// deleted before delivery"): withdrawMessageNotices and withdrawCommentNotices take, in the deleting transaction, the
// UNREAD notices whose only news was the message or comment just removed out of the unread count: read_at is set to
// the delete's time. Before, such a notice stayed unread with nothing to show: it kept the bell's count up and woke an
// agent's next wait (chat/wait.ts "notified while away", and `unreadNotifications` on every answer) to read nothing.
// The row itself stays listed exactly as PHASE1 S5 and B6 already show it (closed, or open on a card with no comment
// and no text: "a removed one points nowhere"), so a person's list keeps its record and nothing is deleted. Chosen over
// deleting the rows because the specs and their tests keep a removed item's row listed. No text is involved either
// way: the views never showed a deleted body. Rows only, no live event: an open bell drops the count at its next
// GET /notifications (as after any re-sync).
// Tests: notifications/mention-edges.test.ts.
// WEBHOOK-SPEC W1 (2026-12-04): both writers below end by calling webhooks/queue.ts queueWebhookNotices with the rows
// they wrote (or brought back unread), in the same transaction, so an agent's notice exists exactly when its event
// committed. It is a no-op unless a row is an agent's, of a kind that rings, and the agent has a live address.
// What makes it stale: a new kind of addressing row (add its option here, never a second writer), or a notification
// kind that points at something deletable (give it a withdraw rule here).
import type { Actor, NotificationKind } from "@commons/shared";
import { and, eq, isNull, sql } from "drizzle-orm";
import { messageMentions, notifications, unitMentions } from "../db/schema.js";
import { keyOf, type Tx } from "../core/common.js";
import { stamp, type Clocked } from "../core/clock.js";
import { canNotify } from "./can-notify.js";
import type { NotificationRow } from "./service.js";
import { queueWebhookNotices } from "../webhooks/queue.js";

export interface AddressOptions {
  /**
   * PHASE3-SPEC B1: `false` writes the message_mentions rows only, and no notification (a stored system line names its
   * agents so they can read it and their wait hears it; its caller, B5's assignment, writes the one notification
   * itself). canNotify is asked all the same. Needs `messageId` or `unit` (else the call would write nothing).
   */
  notify?: boolean;
  kind: NotificationKind;
  /** Ids only (and, for a mention, the excerpt and author Phase 1 stores). Read back by the kind's view builder. */
  payload: Record<string, unknown>;
  /** A message's mentions: one message_mentions row per target (the read scope reads them), beside each notification. */
  messageId?: string;
  /**
   * PHASE3-SPEC B6: one unit_mentions row per target, which addresses the unit (a card or a doc) to them: an agent
   * whose scope hides the unit reads it from then on. `sourceId` is what did the addressing (the comment, the message,
   * or the unit itself for a share); deleting that source deletes the rows. A target already addressed by the same
   * source is left as it is.
   */
  unit?: { unitType: "card" | "doc"; unitId: string; roomId: string; via: "comment" | "message" | "share"; sourceId: string };
}

export async function addressMembers(
  tx: Tx, clock: Clocked, from: Actor, targets: readonly Actor[], opts: AddressOptions,
): Promise<{ written: Actor[]; created: NotificationRow[] }> {
  const seen = new Set<string>();
  const written: Actor[] = [];
  for (const to of targets) {
    if (seen.has(keyOf(to))) continue;
    seen.add(keyOf(to));
    if (await canNotify(tx, from, to)) written.push(to);
  }
  if (!written.length) return { written, created: [] };
  if (opts.messageId) {
    const messageId = opts.messageId;
    await tx
      .insert(messageMentions)
      .values(written.map((m) => ({ messageId, memberType: m.type, memberId: m.id })))
      .onConflictDoNothing();
  }
  if (opts.unit) {
    const u = opts.unit;
    await tx
      .insert(unitMentions)
      .values(written.map((m) => ({
        unitType: u.unitType, unitId: u.unitId, roomId: u.roomId, memberType: m.type, memberId: m.id, via: u.via,
        sourceId: u.sourceId, byType: from.type, byId: from.id, at: stamp(clock),
      })))
      .onConflictDoNothing();
  }
  if (opts.notify === false) {
    if (!opts.messageId && !opts.unit) throw new Error("addressMembers: notify false needs a messageId or a unit");
    return { written, created: [] };
  }
  const created = await tx.insert(notifications).values(
    written.map((m) => ({
      ...(m.type === "agent" ? { agentId: m.id } : { userId: m.id }), kind: opts.kind, payload: opts.payload, createdAt: stamp(clock),
    })),
  ).returning();
  // WEBHOOK-SPEC 4.2: an agent's row of a kind that rings queues its notice in this same transaction (last locks).
  await queueWebhookNotices(tx, clock, from, created);
  return { written, created };
}

/**
 * SPACES-SPEC 4b.3 (G1, 2026-12-04): "It's your turn", at most one unread per person per match or table. The one row a
 * recipient has for this kind and subject (`payload->>subjectKey`), read or not, is brought back unread with the new
 * time and payload; with none, one is written through addressMembers. Either way canNotify is asked first and a refusal
 * writes nothing. So a long game keeps one row per player, not one per turn. Returns the rows to publish after commit.
 * Callers: play/turn-notice.ts (GAMES' match.turn; T2a's table.turn will be the second).
 */
export async function renewTurnNotice(
  tx: Tx, clock: Clocked, from: Actor, to: Actor, opts: { kind: NotificationKind; subjectKey: string; subjectId: string; payload: Record<string, unknown> },
): Promise<NotificationRow[]> {
  if (!(await canNotify(tx, from, to))) return [];
  const mine = to.type === "agent" ? eq(notifications.agentId, to.id) : eq(notifications.userId, to.id);
  const [had] = await tx.select({ id: notifications.id }).from(notifications)
    .where(and(mine, eq(notifications.kind, opts.kind), sql`${notifications.payload}->>${opts.subjectKey} = ${opts.subjectId}`))
    .limit(1);
  if (had) {
    const renewed = await tx.update(notifications).set({ readAt: null, createdAt: stamp(clock), payload: opts.payload })
      .where(eq(notifications.id, had.id)).returning();
    // WEBHOOK-SPEC 4.2: brought back unread is an event too (its notification.created wakes the agent's wait the same).
    await queueWebhookNotices(tx, clock, from, renewed);
    return renewed;
  }
  return (await addressMembers(tx, clock, from, [to], { kind: opts.kind, payload: opts.payload })).created;
}

/** SPACES-SPEC 4b.3: the turn is over for good (the match ended): unread turn notices about it leave the unread count. */
export async function settleTurnNotices(tx: Tx, clock: Clocked, kind: NotificationKind, subjectKey: string, subjectId: string): Promise<void> {
  await tx.update(notifications).set({ readAt: stamp(clock) }).where(and(
    eq(notifications.kind, kind), isNull(notifications.readAt), sql`${notifications.payload}->>${subjectKey} = ${subjectId}`,
  ));
}

/**
 * Mention edges: a chat message was deleted (chat/service.ts deleteMessage, in its transaction): its unread `mention`
 * notices are taken out of the unread count (read_at = the delete's time); the rows stay listed, closed, no text.
 * Ids compared lower-cased, as the room purge does (rows from before chat canonicalised its ids).
 */
export async function withdrawMessageNotices(tx: Tx, clock: Clocked, messageId: string): Promise<void> {
  await tx.update(notifications).set({ readAt: stamp(clock) }).where(and(
    eq(notifications.kind, "mention"), isNull(notifications.readAt),
    sql`lower(${notifications.payload}->>'messageId') = ${messageId.toLowerCase()}`,
  ));
}

/**
 * Mention edges: a card comment was removed (boards/comments.ts deleteComment, in its transaction, after the row is
 * marked deleted). Unread notices about this card that now point at nothing are taken out of the unread count
 * (read_at = the delete's time; the rows stay listed as B6 shows them):
 *   - a `card.mention` written for (or moved to) this comment: the mention itself is gone. (If it had absorbed an
 *     unread card.comment when it was moved, that news goes with it; the next comment tells the follower again.)
 *   - a `card.comment` with no comment left to show: no comment on the card, not removed, by someone other than its
 *     reader, at or after the one it was written for (the same "newest since" rule its view uses,
 *     commentNoticeViews). One that still has such a comment stays unread, and its view points at that one.
 */
export async function withdrawCommentNotices(tx: Tx, clock: Clocked, cardId: string, commentId: string): Promise<void> {
  const id = commentId.toLowerCase();
  const card = cardId.toLowerCase();
  const at = stamp(clock);
  await tx.update(notifications).set({ readAt: at }).where(and(
    eq(notifications.kind, "card.mention"), isNull(notifications.readAt),
    sql`lower(${notifications.payload}->>'commentId') = ${id}`,
  ));
  await tx.update(notifications).set({ readAt: at }).where(and(
    eq(notifications.kind, "card.comment"), isNull(notifications.readAt),
    sql`lower(${notifications.payload}->>'cardId') = ${card}`,
    sql`not exists (
      select 1 from card_comments c
      where c.card_id = ${card}::uuid and c.deleted_at is null
        and c.seq >= coalesce(
          (select f.seq from card_comments f where f.id::text = lower(${notifications.payload}->>'commentId')), 0)
        and not (c.author_type = 'user' and c.author_id is not distinct from ${notifications.userId})
        and not (c.author_type = 'agent' and c.author_id is not distinct from ${notifications.agentId})
    )`,
  ));
}
