// What: DM requests (owner decision 2026-12-04 item 8, TG 37223; outside review M8): a first DM from someone I share
// only a public room with arrives as a request (dms/service.ts openDm makes it). Here: my inbox (GET /dms/requests: open,
// not lapsed, newest first, DM_REQUESTS_SHOWN at most), ACCEPT (POST /dms/requests/:id/accept: the DM is made, 201, or
// was there already, 200; the request is `accepted`) and DECLINE (POST /dms/requests/:id/decline: 204, quiet: the asker
// is told nothing and reads it as waiting until it lapses; again 204). And the `dm.request` notification's view.
// Rules: only the person asked answers; everything else is the one 404 "Request not found" (unknown, malformed, someone
// else's, withdrawn, lapsed, accepted; a declined one may not be accepted after, the asker must ask again once it lapses,
// or I open the DM myself, which is my yes: openDm rule 5). Both answers take the pair's lock first (blocks/pair.ts) and
// read the request again under it, so an answer and a block (which declines their request to me, or withdraws mine)
// never cross. The answer and its notice's read time share one stamp.
// Why: so someone met in a public room can't drop a message into my DMs without my yes; people I share a private room
// with still DM me at once.
// How to tell it works: dms/requests.test.ts.
// What makes it stale: FRIENDS-SPEC FR1b (a friend's DM needs no request), a note on a request (none: a note would be a
// message to a stranger, FRIENDS-SPEC rule 5).
import { and, desc, eq, gt, inArray, sql } from "drizzle-orm";
import {
  DM_REQUESTS_SHOWN, DM_REQUEST_SENTENCES, type Actor, type DmRequestView, type DmRequestsList, type NotificationView, type Room,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { dmRequests, rooms, users } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, loadAuthors, type Ctx, type RequestMeta } from "../core/common.js";
import { stamp } from "../core/clock.js";
import { sharedAvatar } from "../accounts/avatar.js";
import { getRoom } from "../rooms/service.js";
import { lockPair } from "../blocks/pair.js";
import { announceDm, dmKeyOf, findDm, insertDm, lapseCutoff, settleRequestNotices } from "./service.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";

const notFound = () => new HttpError(404, DM_REQUEST_SENTENCES.notFound);
type RequestRow = typeof dmRequests.$inferSelect;

/** GET /dms/requests: who is waiting to message me. People only (the route); nothing about anyone else. */
export async function listDmRequests(ctx: Ctx, actor: Actor): Promise<DmRequestsList> {
  if (actor.type !== "user") return { requests: [] };
  const rows = await ctx.db
    .select({ id: dmRequests.id, at: dmRequests.createdAt, uid: users.id, name: users.displayName, avatar: users.avatar })
    .from(dmRequests)
    .innerJoin(users, eq(users.id, dmRequests.fromUserId))
    .where(and(
      eq(dmRequests.toUserId, actor.id), eq(dmRequests.state, "open"),
      gt(dmRequests.createdAt, sql`${lapseCutoff(ctx).toISOString()}::timestamptz`), // the app clock's cutoff, as text
    ))
    .orderBy(desc(dmRequests.createdAt), desc(dmRequests.id))
    .limit(DM_REQUESTS_SHOWN);
  return {
    requests: rows.map((r): DmRequestView => {
      const avatar = sharedAvatar(r.avatar);
      return { id: r.id, from: { id: r.uid, name: r.name, ...(avatar ? { avatar } : {}) }, createdAt: r.at.toISOString() };
    }),
  };
}

/** The request `rawId` as the person it was sent to may answer it; 404 for anything else. Read before the lock. */
async function mine(ctx: Ctx, actor: Actor, rawId: string): Promise<RequestRow> {
  if (actor.type !== "user") throw notFound();
  const id = canonId(rawId);
  if (!isUuid(id)) throw notFound();
  const [row] = await ctx.db.select().from(dmRequests).where(eq(dmRequests.id, id)).limit(1);
  if (!row || row.toUserId !== actor.id) throw notFound();
  return row;
}

const lapsed = (ctx: Ctx, r: RequestRow) => r.createdAt.getTime() <= lapseCutoff(ctx).getTime();

/** POST /dms/requests/:id/accept. */
export async function acceptDmRequest(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<{ room: Room; created: boolean }> {
  const first = await mine(ctx, actor, rawId);
  const asker: Actor = { type: "user", id: first.fromUserId };
  const dmKey = dmKeyOf(asker, actor);
  const out = await ctx.db.transaction(async (tx) => {
    await lockPair(tx, actor.id, asker.id);
    const [row] = await tx.select().from(dmRequests).where(eq(dmRequests.id, first.id)).limit(1);
    if (!row || row.toUserId !== actor.id || row.state !== "open" || lapsed(ctx, row)) throw notFound();
    const at = stamp(ctx);
    await tx.update(dmRequests).set({ state: "accepted", answeredAt: at }).where(eq(dmRequests.id, row.id));
    await settleRequestNotices(tx, at, row.id);
    const had = await findDm(tx, dmKey);
    const made = had ? null : await insertDm(tx, ctx, asker, actor, dmKey);
    const roomId = had ?? made?.roomId ?? (await findDm(tx, dmKey));
    if (!roomId) throw new HttpError(409, "Couldn't open that conversation, try again");
    await audit(tx, ctx, actor, "dm.accept", meta, roomId, `dm_request:${row.id}`);
    return { roomId, made };
  });
  if (out.made) await announceDm(ctx, out.roomId, out.made.members);
  return { room: await getRoom(ctx, actor, out.roomId), created: !!out.made };
}

/** POST /dms/requests/:id/decline: quiet; again 204. */
export async function declineDmRequest(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  const first = await mine(ctx, actor, rawId);
  await ctx.db.transaction(async (tx) => {
    await lockPair(tx, actor.id, first.fromUserId);
    const [row] = await tx.select().from(dmRequests).where(eq(dmRequests.id, first.id)).limit(1);
    if (!row || row.toUserId !== actor.id) throw notFound();
    if (row.state === "declined") return; // again: nothing changes, no second audit row
    if (row.state !== "open" || lapsed(ctx, row)) throw notFound();
    const at = stamp(ctx);
    await tx.update(dmRequests).set({ state: "declined", answeredAt: at }).where(eq(dmRequests.id, row.id));
    await settleRequestNotices(tx, at, row.id);
    await audit(tx, ctx, actor, "dm.decline", meta, undefined, `dm_request:${row.id}`);
  });
}

// ---------------------------------------------------------------- the notification

/**
 * `dm.request` rows (payload `{requestId}`, ids only) as the person asked reads them now: `by` the asker by their
 * current name, `requestId`, and `dmRequest` open, accepted (with the DM's `roomId` and `dm: true`, so the bell opens
 * it) or declined. Closed (nothing else) when the request is gone, withdrawn, lapsed while open, or not the reader's.
 */
export const dmRequestViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[], opts): Promise<NotificationView[]> => {
  const cutoff = lapseCutoff({ now: () => opts.now ?? new Date() }).getTime();
  const ids = [...new Set(rows.flatMap((r) => {
    const id = (r.payload as { requestId?: unknown } | null)?.requestId;
    return isUuid(id) ? [id.toLowerCase()] : [];
  }))];
  const reqs = ids.length ? await db.select().from(dmRequests).where(inArray(dmRequests.id, ids)) : [];
  const byId = new Map(reqs.map((r) => [r.id, r]));
  const authors = await loadAuthors(db, reqs.map((r) => ({ type: "user", id: r.fromUserId })));
  const keys = reqs.filter((r) => r.state === "accepted").map((r) => dmKeyOf({ type: "user", id: r.fromUserId }, { type: "user", id: r.toUserId }));
  const dms = keys.length ? await db.select({ id: rooms.id, key: rooms.dmKey }).from(rooms).where(inArray(rooms.dmKey, keys)) : [];
  const dmOf = new Map(dms.map((d) => [d.key, d.id]));
  return rows.map((row) => {
    const id = (row.payload as { requestId?: unknown } | null)?.requestId;
    const r = isUuid(id) ? byId.get(id.toLowerCase()) : undefined;
    const by = r ? authors.get(`user:${r.fromUserId}`) : undefined;
    if (!r || !by || by.gone || row.userId !== r.toUserId) return { ...baseView(row), closed: true as const };
    if (r.state === "accepted") {
      const roomId = dmOf.get(dmKeyOf({ type: "user", id: r.fromUserId }, { type: "user", id: r.toUserId }));
      return { ...baseView(row), by, requestId: r.id, dmRequest: "accepted" as const, ...(roomId ? { roomId, dm: true } : {}) };
    }
    if (r.state === "declined") return { ...baseView(row), by, requestId: r.id, dmRequest: "declined" as const };
    if (r.state === "open" && r.createdAt.getTime() > cutoff) return { ...baseView(row), by, requestId: r.id, dmRequest: "open" as const };
    return { ...baseView(row), closed: true as const };
  });
};

registerNotificationView("dm.request", dmRequestViews);
