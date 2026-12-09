// S5 notifications: list mine (newest first, paged like messages), mark read, and the live notification.created
// push to the notified member's own sockets (the member channel on the EventBus, live/bus.ts).
// WHY: @mentions already write `notifications` rows (chat/service.ts); without this nobody could see them.
// Privacy rule: a notification only reveals its room, message and author while the reader can still open that
// message (room exists and isn't deleted, reader still a member, message not deleted, and for an agent the message is
// inside its read scope); its excerpt is then cut from the message's CURRENT body, so an edit replaces the old text.
// Otherwise the row is listed with nothing but {id, kind, createdAt, readAt} plus, for a PERSON only, and only while the
// message itself still exists undeleted and unedited in a room that isn't deleted (I left the room), the stored excerpt
// I was shown when it arrived. A deleted message's text is never read back out (S3: deleted bodies are blanked in
// reads), nor text its author has since edited away (test crew run 2, bug 3; notifications/run2.test.ts), nor a deleted
// room's (room delete repair, 2026-12-02; rooms/delete.test.ts).
// Phase 2 A4b (PHASE2-SPEC "A4b"): agents have notifications too. postMessage writes an agent's row (agent_id) for each
// `mentions` id naming it; recipientWhere(actor) is the one "mine" for list, count, page cursor and mark-read, so a
// person and an agent never list or mark each other's rows; toViews keys a row's openness on its recipient's member key,
// and an agent's row is open only while core/access.ts visibleSql (the rule REST and the hub use) shows it the message;
// an agent's row that isn't open carries no text at all. publishCreated pushes each row to its recipient's member
// channel (`user:<id>` or `agent:<id>`), never to an agent's owner. Tests: notifications/agents.test.ts.
// Phase 3 C0b (2026-12-02): toViews dispatches each kind's rows to the builder registered for it
// (registerNotificationView); `mention` is this file's; a kind with no builder shows {id, kind, createdAt, readAt} only.
// Every row is written by notifications/write.ts addressMembers (canNotify). Tests: core/seams.test.ts.
// UPLOADS-SPEC F1d (2026-12-03): a mention of a message with pictures carries `pictures: <count>` (ready, not held) only
// while the row is open to its reader, and nothing else about a file (files/attach.test.ts). Files off after on (owner's
// decision 2026-12-03, item 6): toViews takes NotificationViewOpts ({files}, from ctx via viewOptsOf) for every builder,
// and a mention carries no `pictures` while files are off (files/off-views.test.ts).
// Every message rings (2026-12-05, the owner): kind `message` (notifications/write.ts renewRoomMessageNotices), one row a
// member a room renewed in place; messageViews below opens it while the reader is in the room and shows the newest
// message's current text only while the reader may read it (notifications/room-messages.test.ts).
// Outside review 33 (2026-12-08, GPT 12/8 handoff, NT01/NT02): a renewed row shows `generation` (absent means 1), and
// markNotificationsRead's `seen` acknowledges an (id, generation) pair, never newer work under the same id.
// Tests: notifications/review33.test.ts.
// Works when: notifications.test.ts and notifications/agents.test.ts pass. Stale when: a new read scope (visibleSql
// changes with it), or the payload shape written in chat/service.ts changes without this reader changing with it.
import { and, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Actor, Author, NotificationKind, NotificationView, NotificationsPage, ServerEvent } from "@commons/shared";
import type { Db } from "../db/index.js";
import { files, messages, notifications, roomMembers, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, keyOf, loadAuthors, type Ctx } from "../core/common.js";
import { visibleSql } from "../core/access.js";
import { nowOf, stamp } from "../core/clock.js";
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

/** A4b: the member a row belongs to (exactly one of user_id / agent_id, a CHECK), or null for a row with neither. */
const recipientOf = (r: NotificationRow): Actor | null =>
  r.userId ? { type: "user", id: r.userId } : r.agentId ? { type: "agent", id: r.agentId } : null;

/** A4b: "mine": a person's rows by user_id, an agent's by agent_id. The one filter list, count, cursor and mark-read use. */
export function recipientWhere(actor: Actor): SQL {
  return actor.type === "agent" ? eq(notifications.agentId, actor.id) : eq(notifications.userId, actor.id);
}

/**
 * PHASE3-SPEC C0b: one view builder per notification kind. toViews hands each kind's rows (batched, any recipients) to
 * its builder and puts the answers back in row order; a kind with no builder shows only {id, kind, createdAt, readAt}
 * (nothing a stored payload says reaches anyone until a builder decides what may). `mention` is registered below;
 * card.assigned is registered by boards/assignees.ts (B5, 2026-12-03), card.mention and card.comment by
 * boards/comments.ts (B6, 2026-12-03); M2a registers moderation from its own file.
 * A builder returns one view per row, in the order given.
 */
export type NotificationViewBuilder = (db: Db, rows: NotificationRow[], opts: NotificationViewOpts) => Promise<NotificationView[]>;
/**
 * What a builder may need from the app beyond its database: whether files are on (ctx.files; item 6, 2026-12-03), and
 * the app clock's time, for a view that says whether something has run out by now (MOD-CONTROLS-SPEC 2026-12-04: the
 * moderation rows; 2026-12-05: dm.request's lapse); absent in tests that build views by hand, which then read the real
 * time. (Both slices added the same `now`; merged 2026-12-05.)
 */
export interface NotificationViewOpts { files: boolean; now?: Date }
/** The options for this app's views, from its ctx. */
export const viewOptsOf = (ctx: Pick<Ctx, "files"> & { now?: Ctx["now"] }): NotificationViewOpts => ({ files: !!ctx.files, now: nowOf(ctx) });
const viewBuilders = new Map<string, NotificationViewBuilder>();

/** Register the view builder for `kind`; returns its unregister function. One builder a kind. */
export function registerNotificationView(kind: NotificationKind, build: NotificationViewBuilder): () => void {
  if (viewBuilders.has(kind)) throw new Error(`a notification view for "${kind}" is registered already`);
  viewBuilders.set(kind, build);
  return () => {
    if (viewBuilders.get(kind) === build) viewBuilders.delete(kind);
  };
}

/** What every notification row shows, whatever its kind. */
export const baseView = (r: NotificationRow): NotificationView => ({
  id: r.id,
  kind: r.kind as NotificationKind,
  createdAt: r.createdAt.toISOString(),
  ...(r.readAt ? { readAt: r.readAt.toISOString() } : {}),
  // Outside review 33 (NT01): only once renewed (absent means 1), so every row's shape before a renewal is as it was.
  ...(r.generation > 1 ? { generation: r.generation } : {}),
});

/** Rows (any recipients, any kinds) -> views, in row order, each kind through its builder (above). */
export async function toViews(db: Db, rows: NotificationRow[], opts: NotificationViewOpts): Promise<NotificationView[]> {
  if (!rows.length) return [];
  const out: NotificationView[] = rows.map(baseView);
  const byKind = new Map<string, number[]>();
  rows.forEach((r, i) => {
    if (!viewBuilders.has(r.kind)) return;
    const list = byKind.get(r.kind);
    if (list) list.push(i);
    else byKind.set(r.kind, [i]);
  });
  for (const [kind, idx] of byKind) {
    const views = await viewBuilders.get(kind)!(db, idx.map((i) => rows[i]), opts);
    idx.forEach((rowIndex, j) => { out[rowIndex] = views[j]; });
  }
  return out;
}

/**
 * `mention` rows -> views. Batched reads: where each recipient may open the row's message (its room exists, the
 * recipient is a member, and visibleSql shows it the message: always true for a person, the read scope for an agent),
 * the messages themselves, and the mentioners' CURRENT names (so a rename shows up; a deleted account reads "(gone)"
 * like message authors do).
 */
async function mentionViews(db: Db, rows: NotificationRow[], opts: NotificationViewOpts): Promise<NotificationView[]> {
  if (!rows.length) return [];
  const parsed = rows.map((r) => parsePayload(r.payload));
  const recipients = rows.map(recipientOf);
  const userIds = [...new Set(recipients.flatMap((r) => (r?.type === "user" ? [r.id] : [])))];
  const agentIds = [...new Set(recipients.flatMap((r) => (r?.type === "agent" ? [r.id] : [])))];
  const messageIds = [...new Set(parsed.flatMap((p) => (p.messageId ? [p.messageId] : [])))];

  // `${roomId}:${messageId}:${memberKey}` -> the room, for a recipient who may open that message there (A4b: keyed on
  // the recipient's member key, and visibleSql decides an agent's read scope, as REST and the hub do).
  const open = new Map<string, { name: string; dm: boolean }>();
  if (messageIds.length && (userIds.length || agentIds.length)) {
    const who: SQL[] = [];
    if (userIds.length) who.push(and(eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, userIds))!);
    if (agentIds.length) who.push(and(eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, agentIds))!);
    const rs = await db
      .select({
        roomId: rooms.id, messageId: messages.id, memberType: roomMembers.memberType, memberId: roomMembers.memberId,
        name: rooms.name, settings: rooms.settings,
      })
      .from(messages)
      .innerJoin(rooms, and(eq(rooms.id, messages.roomId), isNull(rooms.deletedAt)))
      .innerJoin(roomMembers, eq(roomMembers.roomId, messages.roomId))
      .where(and(inArray(messages.id, messageIds), or(...who), visibleSql("messages", "room_members")));
    for (const r of rs) {
      open.set(`${r.roomId}:${r.messageId}:${keyOf({ type: r.memberType, id: r.memberId })}`, { name: r.name, dm: isDm(r.settings) });
    }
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
  // UPLOADS-SPEC F1d: how many pictures the message carries (ready, not held), shown only on a row open to its reader,
  // and never while files are off (owner's decision 2026-12-03, item 6: not counted, not read).
  const pictures = new Map<string, number>();
  if (live.size && opts.files) {
    const counts = await db
      .select({ messageId: files.unitId, n: sql<number>`count(*)::int`.mapWith(Number) })
      .from(files)
      .where(and(eq(files.unitType, "message"), inArray(files.unitId, messageIds), eq(files.state, "ready"), isNull(files.heldAt)))
      .groupBy(files.unitId);
    for (const c of counts) if (c.messageId && c.n > 0) pictures.set(c.messageId, c.n);
  }
  const openKey = (i: number) => {
    const p = parsed[i];
    const r = recipients[i];
    return r && p.roomId && p.messageId ? `${p.roomId}:${p.messageId}:${keyOf(r)}` : undefined;
  };
  const visible = rows.map((_, i) => {
    const p = parsed[i];
    const k = openKey(i);
    return !!(k && open.has(k) && live.has(`${p.roomId}:${p.messageId}`));
  });
  const authors = await loadAuthors(db, parsed.flatMap((p, i) => (visible[i] && p.by ? [p.by] : [])));

  return rows.map((r, i) => {
    const p = parsed[i];
    const base = baseView(r);
    const body = p.roomId && p.messageId ? live.get(`${p.roomId}:${p.messageId}`) : undefined;
    // Not open: the stored excerpt only while the message is still there undeleted AND still reads that way; a deleted
    // one shows no text, and neither does one whose text has been edited since (test crew run 2, bug 3: an author's
    // retraction came back in the bell once the reader left the room). Never the current text either: the reader can't
    // open the room any more, so later edits are not theirs to read. A4b: an agent's row that isn't open shows no text
    // at all (its read scope, not only its membership, decides what it may read, and that can narrow).
    const unchanged = body !== undefined && p.excerpt !== undefined && excerptOf(body) === p.excerpt;
    // Test crew run 3 (UX 35): a row that can't be opened says so with one reason-free flag (an agent's bare row read as
    // a broken one).
    if (!visible[i]) return { ...base, closed: true as const, ...(unchanged && recipients[i]?.type === "user" ? { excerpt: p.excerpt } : {}) };
    const room = open.get(openKey(i)!)!;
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
      ...(pictures.has(p.messageId!) ? { pictures: pictures.get(p.messageId!)! } : {}), // F1d: never anything else about a file
    };
  });
}

registerNotificationView("mention", mentionViews);

/**
 * Every message rings (2026-12-05): `message` rows -> views. A row is OPEN while its reader is still a member of the room
 * and the room isn't deleted: then `roomId`, `roomName` and `count`, and, from the newest message the row names while
 * that message is there undeleted and the reader may read it (visibleSql), `messageId`, `by` (current name) and
 * `excerpt` (its current text; `pictures` beside it as a mention's, while files are on). Otherwise the row is
 * `closed: true` with nothing else: no text of a room the reader left is ever shown (none is stored either). A row is
 * never a DM's (postMessage writes none there).
 */
async function messageViews(db: Db, rows: NotificationRow[], opts: NotificationViewOpts): Promise<NotificationView[]> {
  if (!rows.length) return [];
  const parsed = rows.map((r) => {
    const p = parsePayload(r.payload);
    const c = (r.payload as { count?: unknown } | null)?.count;
    return { ...p, count: typeof c === "number" && Number.isInteger(c) && c > 0 ? c : 1 };
  });
  const recipients = rows.map(recipientOf);
  const userIds = [...new Set(recipients.flatMap((r) => (r?.type === "user" ? [r.id] : [])))];
  const agentIds = [...new Set(recipients.flatMap((r) => (r?.type === "agent" ? [r.id] : [])))];
  const roomIds = [...new Set(parsed.flatMap((p) => (p.roomId ? [p.roomId] : [])))];
  const messageIds = [...new Set(parsed.flatMap((p) => (p.messageId ? [p.messageId] : [])))];
  const who: SQL[] = [];
  if (userIds.length) who.push(and(eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, userIds))!);
  if (agentIds.length) who.push(and(eq(roomMembers.memberType, "agent"), inArray(roomMembers.memberId, agentIds))!);
  // `${roomId}:${memberKey}` -> the room's name, where the reader is a member of a room that isn't deleted.
  const inRoom = new Map<string, string>();
  if (roomIds.length && who.length) {
    const rs = await db
      .select({ roomId: rooms.id, name: rooms.name, memberType: roomMembers.memberType, memberId: roomMembers.memberId })
      .from(roomMembers)
      .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
      .where(and(inArray(roomMembers.roomId, roomIds), or(...who)));
    for (const r of rs) inRoom.set(`${r.roomId}:${keyOf({ type: r.memberType, id: r.memberId })}`, r.name);
  }
  // `${messageId}:${memberKey}` -> the message's current body, where the reader may read it there now.
  const readable = new Map<string, string>();
  if (messageIds.length && who.length && inRoom.size) {
    const ms = await db
      .select({ id: messages.id, body: messages.body, memberType: roomMembers.memberType, memberId: roomMembers.memberId })
      .from(messages)
      .innerJoin(roomMembers, eq(roomMembers.roomId, messages.roomId))
      .where(and(inArray(messages.id, messageIds), isNull(messages.deletedAt), or(...who), visibleSql("messages", "room_members")));
    for (const m of ms) readable.set(`${m.id}:${keyOf({ type: m.memberType, id: m.memberId })}`, m.body);
  }
  const pictures = new Map<string, number>();
  if (readable.size && opts.files) {
    const counts = await db
      .select({ messageId: files.unitId, n: sql<number>`count(*)::int`.mapWith(Number) })
      .from(files)
      .where(and(eq(files.unitType, "message"), inArray(files.unitId, messageIds), eq(files.state, "ready"), isNull(files.heldAt)))
      .groupBy(files.unitId);
    for (const c of counts) if (c.messageId && c.n > 0) pictures.set(c.messageId, c.n);
  }
  const bodyOf = (i: number) => {
    const p = parsed[i];
    const r = recipients[i];
    return r && p.messageId ? readable.get(`${p.messageId}:${keyOf(r)}`) : undefined;
  };
  const authors = await loadAuthors(db, parsed.flatMap((p, i) => (p.by && bodyOf(i) !== undefined ? [p.by] : [])));
  return rows.map((r, i) => {
    const p = parsed[i];
    const reader = recipients[i];
    const base = baseView(r);
    const room = reader && p.roomId ? inRoom.get(`${p.roomId}:${keyOf(reader)}`) : undefined;
    if (room === undefined) return { ...base, closed: true as const };
    const body = bodyOf(i);
    const by: Author | undefined = body !== undefined && p.by ? authors.get(keyOf(p.by)) : undefined;
    return {
      ...base,
      roomId: p.roomId,
      roomName: room,
      count: p.count,
      ...(body !== undefined ? { messageId: p.messageId, excerpt: excerptOf(body) } : {}),
      ...(by ? { by } : {}),
      ...(body !== undefined && pictures.has(p.messageId!) ? { pictures: pictures.get(p.messageId!)! } : {}),
    };
  });
}

registerNotificationView("message", messageViews);

/** How many of `actor`'s notifications are unread (the bell's number; B6: chat/wait.ts answers it to a waiting agent). */
export async function unreadCount(db: Db, actor: Actor): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int`.mapWith(Number) })
    .from(notifications)
    .where(and(recipientWhere(actor), isNull(notifications.readAt)));
  return row?.n ?? 0;
}

/** NT05: the page cursor, base64url of `<created_at in microseconds since the epoch>|<id>`, as the forums' is. */
const encodeNoticeCursor = (us: string, id: string) => Buffer.from(`${us}|${id}`).toString("base64url");
function decodeNoticeCursor(raw: string): { us: string; id: string } | undefined {
  const m = /^(\d{1,20})\|([0-9a-f-]{36})$/.exec(Buffer.from(raw, "base64url").toString("utf8"));
  return m && isUuid(m[2]) ? { us: m[1], id: m[2] } : undefined;
}
const createdUs = sql<string>`(extract(epoch from ${notifications.createdAt}) * 1000000)::bigint::text`;
const BEFORE_BAD = "before is not one of your notifications";

/**
 * Newest-first page of MY notifications. Same paging rule as messages: order (created_at desc, id desc) and
 * `before` compares on that pair, so ties never duplicate or skip. A4b: "mine" is recipientWhere(actor), a person's or
 * an agent's (agents got an empty page here before).
 * Outside review 33 (2026-12-08, NT05): a page that has more answers `next`, an opaque cursor carrying its last row's
 * (created_at at full precision, id) AS READ; `before` takes it, and compares on that pair, so a boundary row renewed
 * (a new created_at) or deleted between the two reads neither repeats rows nor breaks the next page. `before` may still
 * be one of my notification ids (older clients): that pair is read from the row as it is NOW, as before. Anything else
 * is the same 400.
 */
export async function listNotifications(
  ctx: Ctx, actor: Actor, opts: { before?: string; limit?: number },
): Promise<NotificationsPage> {
  const limit = Math.min(Math.max(opts.limit ?? DEFAULT_NOTIFICATIONS_PAGE, 1), MAX_NOTIFICATIONS_PAGE);
  let where = recipientWhere(actor);
  if (opts.before !== undefined) {
    const before = canonId(opts.before);
    if (isUuid(before)) {
      const mine = (await ctx.db
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(eq(notifications.id, before), recipientWhere(actor)))
        .limit(1)).length > 0;
      if (!mine) throw new HttpError(400, BEFORE_BAD);
      where = and(
        where,
        sql`(${notifications.createdAt}, ${notifications.id}) < (select c.created_at, c.id from notifications c where c.id = ${before})`,
      )!;
    } else {
      const c = decodeNoticeCursor(opts.before);
      if (!c) throw new HttpError(400, BEFORE_BAD);
      where = and(
        where,
        sql`(${notifications.createdAt}, ${notifications.id}) < (timestamptz 'epoch' + ${c.us}::bigint * interval '1 microsecond', ${c.id}::uuid)`,
      )!;
    }
  }
  const rows = await ctx.db
    .select({ row: notifications, us: createdUs })
    .from(notifications)
    .where(where)
    .orderBy(desc(notifications.createdAt), desc(notifications.id))
    .limit(limit + 1);
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const hasMore = rows.length > limit;
  return {
    notifications: await toViews(ctx.db, page.map((r) => r.row), viewOptsOf(ctx)),
    unread: await unreadCount(ctx.db, actor),
    hasMore,
    ...(hasMore && last ? { next: encodeNoticeCursor(String(last.us), last.row.id) } : {}),
  };
}

/**
 * Mark mine read: exactly one of `ids` / `seen` / `all: true`. Ids that aren't mine (or aren't ids) are ignored, and rows
 * already read keep their first readAt. Decision: no audit_log row -- the reader's own bookkeeping, the same
 * exception room read markers have (PHASE1-SPEC S3/S5). A4b: an agent marks its own rows the same way.
 * Outside review 33 (2026-12-08, NT01): `seen: [{id, generation}]` marks a row only while its generation is still at
 * most the one given (one UPDATE, so a renewal committing first is seen and left unread). `ids` and `all` are unchanged
 * (existing clients). The 400 for giving none or two keeps its words; `seen` is the third choice it doesn't name.
 */
export async function markNotificationsRead(
  ctx: Ctx, actor: Actor, req: { ids?: string[]; seen?: { id: string; generation: number }[]; all?: boolean },
): Promise<{ unread: number }> {
  const given = [req.ids, req.seen, req.all].filter((x) => x !== undefined).length;
  const hasAll = req.all !== undefined;
  if (given !== 1) throw new HttpError(400, "Give exactly one of ids or all");
  if (hasAll && req.all !== true) throw new HttpError(400, "all must be true");
  const mineUnread = and(recipientWhere(actor), isNull(notifications.readAt));
  if (hasAll) {
    await ctx.db.update(notifications).set({ readAt: stamp(ctx) }).where(mineUnread);
  } else if (req.seen !== undefined) {
    // Per id the highest generation given; an item that isn't an id or a positive whole generation is ignored, like an
    // id that isn't mine (the route's schema already refuses a bad generation; MCP's zod too).
    const top = new Map<string, number>();
    for (const s of req.seen.slice(0, MAX_MARK_IDS)) {
      if (!s || !isUuid(s.id) || !Number.isInteger(s.generation) || s.generation < 1) continue;
      const id = canonId(s.id);
      top.set(id, Math.max(top.get(id) ?? 0, s.generation));
    }
    if (top.size) {
      const pairs = sql.join([...top].map(([id, g]) => sql`(${id}::uuid, ${g}::int)`), sql`, `);
      await ctx.db.update(notifications).set({ readAt: stamp(ctx) }).where(and(mineUnread, sql`exists (
        select 1 from (values ${pairs}) as v(id, g) where v.id = ${notifications.id} and ${notifications.generation} <= v.g)`));
    }
  } else {
    const ids = [...new Set((req.ids ?? []).filter(isUuid).map(canonId))].slice(0, MAX_MARK_IDS);
    if (ids.length) await ctx.db.update(notifications).set({ readAt: stamp(ctx) }).where(and(mineUnread, inArray(notifications.id, ids)));
  }
  return { unread: await unreadCount(ctx.db, actor) };
}

/**
 * After the write that created `rows` has committed: push notification.created to each notified member's own sockets
 * (the member channel: `user:<id>`, or since A4b `agent:<id>`, which A4a's hub delivers to the agent's sockets; never to
 * an agent's owner). Best-effort like every live event: a failure here never turns a committed post into a 500 -- the
 * bell re-syncs from GET /notifications.
 */
export async function publishCreated(ctx: Ctx, rows: NotificationRow[]): Promise<void> {
  if (!rows.length) return;
  try {
    const views = await toViews(ctx.db, rows, viewOptsOf(ctx));
    const at = nowOf(ctx).toISOString();
    for (let i = 0; i < rows.length; i++) {
      const to = recipientOf(rows[i]);
      if (!to) continue;
      const ev: ServerEvent<NotificationView> = { event: "notification.created", roomId: views[i].roomId ?? "", data: views[i], at };
      try {
        await ctx.bus.publishToMember(keyOf(to), ev); // A4a: the member channel (was publishToUser)
      } catch {
        /* one failed delivery must not stop the others */
      }
    }
  } catch {
    /* live delivery is best-effort; clients re-sync from REST */
  }
}
