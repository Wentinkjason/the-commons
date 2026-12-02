// S5 notifications: list mine (newest first, paged like messages), mark read, and the live notification.created
// push to the notified user's own sockets (the user channel on the EventBus, live/bus.ts).
// WHY: @mentions already write `notifications` rows (chat/service.ts); without this nobody could see them.
// Privacy rule: a notification only reveals its room, message and author while the reader can still open that
// message (room exists and isn't deleted, reader still a member, message not deleted); its excerpt is then cut from
// the message's CURRENT body, so an edit replaces the old text. Otherwise the row is listed with nothing but {id, kind,
// createdAt, readAt} plus, only while the message itself still exists undeleted and unedited in a room that isn't
// deleted (I left the room), the stored excerpt I was shown when it arrived. A deleted message's text is never read
// back out (S3: deleted bodies are blanked in reads), nor text its author has since edited away (test crew run 2,
// bug 3; notifications/run2.test.ts), nor a deleted room's (room delete repair, 2026-12-02; rooms/delete.test.ts).
// Works when: notifications.test.ts passes. Stale when: a second notification kind arrives (invite, reply), A4b lists
// agents' rows (agent_id; written by postMessage since "A3 mentions by id", listed by nobody yet), or the payload shape
// written in chat/service.ts changes without this reader changing with it.
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import type { Actor, Author, NotificationKind, NotificationView, NotificationsPage, ServerEvent } from "@commons/shared";
import type { Db } from "../db/index.js";
import { messages, notifications, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, keyOf, loadAuthors, type Ctx } from "../core/common.js";
import { cutText } from "../core/text.js";

export const DEFAULT_NOTIFICATIONS_PAGE = 30;
export const MAX_NOTIFICATIONS_PAGE = 100;
/** Cap on ids in one POST /notifications/read (the route schema enforces it too). */
export const MAX_MARK_IDS = 500;

export type NotificationRow = typeof notifications.$inferSelect;

/** What chat/service.ts stores for a mention: {roomId, messageId, by: Author, excerpt}. Read defensively. */
interface Parsed { roomId?: string; messageId?: string; by?: { type: string; id: string }; excerpt?: string }

function parsePayload(p: unknown): Parsed {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const by = o.by as { type?: unknown; id?: unknown } | undefined;
  // Ids canonicalised on the way out too: rows written before chat canonicalised its room id (an uppercased URL)
  // still match the stored room/message ids below.
  return {
    ...(isUuid(o.roomId) ? { roomId: canonId(o.roomId) } : {}),
    ...(isUuid(o.messageId) ? { messageId: canonId(o.messageId) } : {}),
    ...(by && (by.type === "user" || by.type === "agent") && isUuid(by.id) ? { by: { type: by.type, id: canonId(by.id) } } : {}),
    ...(typeof o.excerpt === "string" ? { excerpt: o.excerpt } : {}),
  };
}

/**
 * The excerpt a mention notification carries: at most 140 UTF-16 units of the body, "…" included. chat/service.ts
 * stores it. Cut between whole characters (cutText): cutting through an emoji's surrogate pair stored a lone
 * surrogate, which Postgres refused, so the whole message post 500'd (test crew run 1, bug 5).
 */
export const EXCERPT_MAX = 140;
export const excerptOf = (body: string) => cutText(body, EXCERPT_MAX);

const isDm = (settings: unknown) => (settings as { dm?: unknown } | null)?.dm === true;

/**
 * Rows (any users) -> views. Three batched reads: rooms the row's owner is still a member of, the messages, and
 * the mentioners' CURRENT names (so a rename shows up; a deleted account reads "(gone)" like message authors do).
 */
export async function toViews(db: Db, rows: NotificationRow[]): Promise<NotificationView[]> {
  if (!rows.length) return [];
  const parsed = rows.map((r) => parsePayload(r.payload));
  const roomIds = [...new Set(parsed.flatMap((p) => (p.roomId ? [p.roomId] : [])))];
  // Phase 2 schema: user_id is nullable (a row is a person's or an agent's). Since "A3 mentions by id" postMessage
  // writes agents' rows (a `mentions` id); listing them is A4b's. Until then they reach here only through
  // publishCreated, read as not open, and are skipped there.
  const userIds = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
  const messageIds = [...new Set(parsed.flatMap((p) => (p.messageId ? [p.messageId] : [])))];

  const open = new Map<string, { name: string; dm: boolean }>(); // `${roomId}:${userId}` -> room, reader still in it
  if (roomIds.length && userIds.length) {
    const rs = await db
      .select({ roomId: rooms.id, userId: roomMembers.memberId, name: rooms.name, settings: rooms.settings })
      .from(rooms)
      .innerJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, "user")))
      .where(and(inArray(rooms.id, roomIds), inArray(roomMembers.memberId, userIds)));
    for (const r of rs) open.set(`${r.roomId}:${r.userId}`, { name: r.name, dm: isDm(r.settings) });
  }
  // `${roomId}:${messageId}` -> current body, for messages that exist, aren't deleted, and whose room isn't deleted.
  // Room delete repair (2026-12-02, verifier, critical): a deleted room's message reads as missing here, as it will
  // after the purge, so its stored excerpt is not shown either (it was, to everyone it mentioned, for the 30 days the
  // room is meant to be gone); a restore clears rooms.deleted_at and the text comes back with the room.
  const live = new Map<string, string>();
  if (messageIds.length) {
    const ms = await db
      .select({ id: messages.id, roomId: messages.roomId, body: messages.body })
      .from(messages)
      .innerJoin(rooms, and(eq(rooms.id, messages.roomId), isNull(rooms.deletedAt)))
      .where(and(inArray(messages.id, messageIds), isNull(messages.deletedAt)));
    for (const m of ms) live.set(`${m.roomId}:${m.id}`, m.body);
  }
  const visible = rows.map((r, i) => {
    const p = parsed[i];
    return !!(r.userId && p.roomId && p.messageId && open.has(`${p.roomId}:${r.userId}`) && live.has(`${p.roomId}:${p.messageId}`));
  });
  const authors = await loadAuthors(db, parsed.flatMap((p, i) => (visible[i] && p.by ? [p.by] : [])));

  return rows.map((r, i) => {
    const p = parsed[i];
    const base = {
      id: r.id,
      kind: r.kind as NotificationKind,
      createdAt: r.createdAt.toISOString(),
      ...(r.readAt ? { readAt: r.readAt.toISOString() } : {}),
    };
    const body = p.roomId && p.messageId ? live.get(`${p.roomId}:${p.messageId}`) : undefined;
    // Not open: the stored excerpt only while the message is still there undeleted AND still reads that way; a deleted
    // one shows no text, and neither does one whose text has been edited since (test crew run 2, bug 3: an author's
    // retraction came back in the bell once the reader left the room). Never the current text either: the reader can't
    // open the room any more, so later edits are not theirs to read.
    const unchanged = body !== undefined && p.excerpt !== undefined && excerptOf(body) === p.excerpt;
    if (!visible[i]) return { ...base, ...(unchanged ? { excerpt: p.excerpt } : {}) };
    const room = open.get(`${p.roomId}:${r.userId}`)!;
    const by: Author | undefined = p.by ? authors.get(keyOf(p.by)) : undefined;
    return {
      ...base,
      roomId: p.roomId,
      // A DM's stored name is only a placeholder (S4: reads show the other person's live name). In a two-person DM
      // the mentioner IS the other person, so their current name is the DM's name for this reader.
      roomName: room.dm && by ? by.name : room.name,
      ...(room.dm ? { dm: true } : {}),
      messageId: p.messageId,
      ...(by ? { by } : {}),
      excerpt: excerptOf(body!), // the current text (visible implies live): an edit replaces what the bell shows
    };
  });
}

async function unreadCount(db: Db, userId: string): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(notifications)
    .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

/**
 * Newest-first page of MY notifications. Same paging rule as messages: order (created_at desc, id desc) and
 * `before` compares on that pair, so ties never duplicate or skip. `before` must be one of mine, else 400.
 * Agents get an empty page rather than an error: postMessage writes their rows (`agent_id`, one per `mentions` id since
 * "A3 mentions by id"), but listing and pushing them is A4b's (recipientWhere replaces this early return).
 */
export async function listNotifications(
  ctx: Ctx, actor: Actor, opts: { before?: string; limit?: number },
): Promise<NotificationsPage> {
  if (actor.type !== "user") return { notifications: [], unread: 0, hasMore: false };
  opts = { ...opts, before: canonId(opts.before) };
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_NOTIFICATIONS_PAGE, 1), MAX_NOTIFICATIONS_PAGE);
  let where = eq(notifications.userId, actor.id);
  if (opts.before !== undefined) {
    const mine =
      isUuid(opts.before) &&
      (await ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.id, opts.before), eq(notifications.userId, actor.id)))
        .limit(1)).length > 0;
    if (!mine) throw new HttpError(400, "before is not one of your notifications");
    where = and(
      where,
      sql`(${notifications.createdAt}, ${notifications.id}) < (select c.created_at, c.id from notifications c where c.id = ${opts.before})`,
    )!;
  }
  const rows = await ctx.db
    .select()
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  return {
    notifications: await toViews(ctx.db, page),
    unread: await unreadCount(ctx.db, actor.id),
    hasMore: rows.length > limit,
  };
}

/**
 * Mark mine read: exactly one of `ids` / `all: true`. Ids that aren't mine (or aren't ids) are ignored, and rows
 * already read keep their first readAt. Decision: no audit_log row -- the reader's own bookkeeping, the same
 * exception room read markers have (PHASE1-SPEC S3/S5).
 */
export async function markNotificationsRead(
  ctx: Ctx, actor: Actor, req: { ids?: string[]; all?: boolean },
): Promise<{ unread: number }> {
  const hasIds = req.ids !== undefined;
  const hasAll = req.all !== undefined;
  if (hasIds === hasAll) throw new HttpError(400, "Give exactly one of ids or all");
  if (hasAll && req.all !== true) throw new HttpError(400, "all must be true");
  if (actor.type !== "user") return { unread: 0 };
  const mineUnread = and(eq(notifications.userId, actor.id), isNull(notifications.readAt));
  if (hasAll) {
    await ctx.db.update(notifications).set({ readAt: new Date() }).where(mineUnread);
  } else {
    const ids = [...new Set((req.ids ?? []).filter(isUuid).map(canonId))].slice(0, MAX_MARK_IDS);
    if (ids.length) await ctx.db.update(notifications).set({ readAt: new Date() }).where(and(mineUnread, inArray(notifications.id, ids)));
  }
  return { unread: await unreadCount(ctx.db, actor.id) };
}

/**
 * After the write that created `rows` has committed: push notification.created to each notified user's own
 * sockets (user channel). Best-effort like every live event: a failure here never turns a committed post into
 * a 500 -- the bell re-syncs from GET /notifications.
 */
export async function publishCreated(ctx: Ctx, rows: NotificationRow[]): Promise<void> {
  if (!rows.length) return;
  try {
    const views = await toViews(ctx.db, rows);
    const at = new Date().toISOString();
    for (let i = 0; i < rows.length; i++) {
      const userId = rows[i].userId;
      if (!userId) continue; // an agent's row: A4b sends those through publishToMember(`agent:<id>`)
      const ev: ServerEvent<NotificationView> = { event: "notification.created", roomId: views[i].roomId ?? "", data: views[i], at };
      try {
        await ctx.bus.publishToMember(`user:${userId}`, ev); // A4a: the member channel (was publishToUser)
      } catch {
        /* one failed delivery must not stop the others */
      }
    }
  } catch {
    /* live delivery is best-effort; clients re-sync from REST */
  }
}
