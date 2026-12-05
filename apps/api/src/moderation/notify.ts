// What: the `moderation` bell rows of MOD-CONTROLS-SPEC (MC) section 3: written through notifications/write.ts
// addressMembers (writeModerationNotices) with the payload {sanctionId, what, replaced?}, and read by the view builder
// registered here, which reads the sanction row each time, so a row reads the same whether or not its reader can open
// the room, and after the person is out.
// Why: the person must learn what happened, why, and until when (and the owner must hear of every suspension a mod
// does), without the room's other members, any agent, or an error message ever carrying the reason.
// Two readers, told apart by the row's recipient:
//   - the person it is about: kind, what, the issuer's ROLE (never their name: owner's decision 2026-12-04, TG 37223
//     item 2, "the person sees 'a mod'"; a site admin reading their own row is the one exception), the reason, until when,
//     how and when it ended, a lift's note;
//   - the room's owner (a mod's suspension): the person (`subject`) and the mod (`by`) by name, until when, and the reason
//     only while the reader is still the room's owner or a mod.
// The room's name is the one stored at issue (it reads the same after a rename); `roomId` only while the room exists
// and isn't deleted (rooms/delete-doors.test.ts: no door names a deleted room's id; the stored name is the person's own
// record, allowed here and in GET /me/sanctions only).
// How to tell it works: moderation/notices.test.ts.
// What makes it stale: appeals (M4: an `appealed` row kind), a new SanctionWhat, or a room rename feature (then decide
// whether the bell shows the old name).
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { Actor, Author, NotificationView, SanctionWhat } from "@commons/shared";
import type { Db } from "../db/index.js";
import { roomMembers, roomSanctions, rooms, users } from "../db/schema.js";
import { keyOf, loadAuthors, type Tx } from "../core/common.js";
import { nowOf, type Clocked } from "../core/clock.js";
import { addressMembers } from "../notifications/write.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewOpts } from "../notifications/service.js";
import { displayEnd } from "./views.js";

export interface ModerationPayload { sanctionId: string; what: SanctionWhat; replaced?: string }

/** Write the moderation rows (one per recipient) in the caller's transaction; returns them for publishCreated after commit. */
export async function writeModerationNotices(
  tx: Tx, clock: Clocked, from: Actor, to: Actor[], payload: ModerationPayload,
): Promise<NotificationRow[]> {
  if (!to.length) return [];
  return (await addressMembers(tx, clock, from, to, { kind: "moderation", payload: { ...payload } })).created;
}

function parse(p: unknown): ModerationPayload | null {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  if (typeof o.sanctionId !== "string") return null;
  const what = o.what === "changed" || o.what === "lifted" ? o.what : "issued";
  return { sanctionId: o.sanctionId, what, ...(typeof o.replaced === "string" ? { replaced: o.replaced } : {}) };
}

async function moderationViews(db: Db, rows: NotificationRow[], opts: NotificationViewOpts): Promise<NotificationView[]> {
  const parsed = rows.map((r) => parse(r.payload));
  const ids = [...new Set(parsed.flatMap((p) => (p ? [p.sanctionId] : [])))];
  const sanctions = ids.length ? await db.select().from(roomSanctions).where(inArray(roomSanctions.id, ids)) : [];
  const byId = new Map(sanctions.map((s) => [s.id, s]));
  const roomIds = [...new Set(sanctions.flatMap((s) => (s.roomId ? [s.roomId] : [])))];
  const live = new Set(roomIds.length
    ? (await db.select({ id: rooms.id }).from(rooms).where(and(inArray(rooms.id, roomIds), isNull(rooms.deletedAt)))).map((r) => r.id)
    : []);
  const readers = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
  const admins = new Set(readers.length
    ? (await db.select({ id: users.id }).from(users).where(and(inArray(users.id, readers), eq(users.isSiteAdmin, true)))).map((u) => u.id)
    : []);
  // Owner and mods now, per live room, for the reason on a row to someone who is not its subject.
  const staff = new Set(roomIds.length && readers.length
    ? (await db.select({ roomId: roomMembers.roomId, id: roomMembers.memberId }).from(roomMembers).where(and(
      inArray(roomMembers.roomId, roomIds), eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, readers),
      inArray(roomMembers.role, ["owner", "mod"]),
    ))).map((m) => `${m.roomId}:${m.id}`)
    : []);
  const who = sanctions.flatMap((s) => [
    { type: s.targetType, id: s.targetId },
    ...(s.byUserId ? [{ type: "user", id: s.byUserId }] : []),
    ...(s.endedBy ? [{ type: "user", id: s.endedBy }] : []),
  ]);
  const authors = await loadAuthors(db, who);
  const author = (type: string, id: string | null): Author | undefined => (id ? authors.get(keyOf({ type, id })) : undefined);
  const now = opts.now ?? nowOf(undefined); // display only: a run-out row reads as ended at its end (views.ts displayEnd)

  return rows.map((r, i) => {
    const base = baseView(r);
    const p = parsed[i];
    const s = p ? byId.get(p.sanctionId) : undefined;
    if (!p || !s || !r.userId) return { ...base, closed: true as const };
    const end = displayEnd(s, now);
    const isSubject = s.targetType === "user" && s.targetId === r.userId;
    const view: NotificationView = {
      ...base,
      sanctionId: s.id,
      sanctionKind: s.kind as NotificationView["sanctionKind"],
      sanctionWhat: p.what,
      roomName: s.roomName,
      ...(s.roomId && live.has(s.roomId) ? { roomId: s.roomId } : {}),
      byRole: s.byRole === "owner" ? "owner" : "mod",
      ...(s.expiresAt ? { until: s.expiresAt.toISOString() } : {}),
      ...(end.endedHow ? { endedHow: end.endedHow } : {}),
    };
    if (isSubject) {
      if (p.what !== "lifted") view.reason = s.reason;
      if (p.what === "lifted" && s.endReason) view.endReason = s.endReason;
      if (admins.has(r.userId)) { // a site admin reads the name, as the owner does (TG 37223 item 2)
        const by = author("user", s.byUserId);
        if (by) view.by = by;
      }
      return view;
    }
    view.subject = author(s.targetType, s.targetId);
    const by = author("user", s.byUserId);
    if (by) view.by = by;
    if (p.what === "lifted") {
      const endedBy = author("user", s.endedBy);
      if (endedBy) view.endedBy = endedBy;
    }
    if (s.roomId && live.has(s.roomId) && staff.has(`${s.roomId}:${r.userId}`)) view.reason = s.reason;
    return view;
  });
}

registerNotificationView("moderation", moderationViews);
