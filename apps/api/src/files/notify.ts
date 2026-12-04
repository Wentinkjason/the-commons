// What: the view of a `file.removed` notification (UPLOADS-SPEC F1e), registered with notifications/service.ts
// registerNotificationView when this module loads (files/routes.ts imports it, so every app that has the file routes has
// the builder). The row's payload holds ids only, `{roomId, fileId}`; the view is built from the files row now:
// `fileId`, `byRole` (`mod` or `admin`) and `reason` while the file is still removed by a mod or the site's admin (a
// restored file's row has neither, so the view is bare), and the room (`roomId`, `roomName`, `dm`) only while the
// uploader can still open it (a member, the room not deleted); otherwise `closed: true`, as a mention says it.
// Why: the uploader is told why a mod or the admin took their picture away, and nothing else: no hold, no report, not who
// (a mod's name is not in the view; `byRole` only). A reported and an unreported removal read alike (rule 7).
// How to tell it works: files/remove.test.ts (the uploader's notification carries the reason and loses the room's name
// once they leave), files/hold.test.ts (byte-for-byte equal with and without a report).
// What makes it stale: F3 (an agent's file: its owner is notified; the view may need the agent's name), F1g (the web's
// bell words read these fields), M8 (canNotify blocks: addressMembers already asks it).
import { and, eq, inArray, isNull } from "drizzle-orm";
import type { NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid } from "../core/common.js";
import { files, roomMembers, rooms } from "../db/schema.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";

const isDm = (settings: unknown) => (settings as { dm?: unknown } | null)?.dm === true;

function payloadOf(p: unknown): { roomId?: string; fileId?: string } {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    ...(isUuid(o.roomId) ? { roomId: o.roomId.toLowerCase() } : {}),
    ...(isUuid(o.fileId) ? { fileId: o.fileId.toLowerCase() } : {}),
  };
}

export const fileRemovedViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const parsed = rows.map((r) => payloadOf(r.payload));
  const fileIds = [...new Set(parsed.flatMap((p) => (p.fileId ? [p.fileId] : [])))];
  const byFile = new Map(
    fileIds.length
      ? (await db.select({ id: files.id, how: files.removedHow, reason: files.removeReason, state: files.state })
        .from(files).where(inArray(files.id, fileIds))).map((f) => [f.id, f])
      : [],
  );
  const roomIds = [...new Set(parsed.flatMap((p) => (p.roomId ? [p.roomId] : [])))];
  const userIds = [...new Set(rows.flatMap((r) => (r.userId ? [r.userId] : [])))];
  const open = new Map<string, { name: string; dm: boolean }>(); // `${roomId}:${userId}`
  if (roomIds.length && userIds.length) {
    const rs = await db
      .select({ roomId: rooms.id, userId: roomMembers.memberId, name: rooms.name, settings: rooms.settings })
      .from(rooms)
      .innerJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, "user"), inArray(roomMembers.memberId, userIds)))
      .where(and(inArray(rooms.id, roomIds), isNull(rooms.deletedAt)));
    for (const r of rs) open.set(`${r.roomId}:${r.userId}`, { name: r.name, dm: isDm(r.settings) });
  }
  return rows.map((r, i) => {
    const p = parsed[i];
    const f = p.fileId ? byFile.get(p.fileId) : undefined;
    const removed = f && (f.state === "removed" || f.state === "purged") && (f.how === "mod" || f.how === "admin");
    const room = p.roomId && r.userId ? open.get(`${p.roomId}:${r.userId}`) : undefined;
    return {
      ...baseView(r),
      ...(p.fileId ? { fileId: p.fileId } : {}),
      ...(removed ? { byRole: f.how as "mod" | "admin", ...(f.reason ? { reason: f.reason } : {}) } : {}),
      // A DM's stored name is a placeholder (S4); the web says "in a direct message" for it.
      ...(room ? { roomId: p.roomId, ...(room.dm ? { dm: true as const } : { roomName: room.name }) } : { closed: true as const }),
    };
  });
};

registerNotificationView("file.removed", fileRemovedViews);
