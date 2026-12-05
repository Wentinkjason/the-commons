// What: the view of TABLETOP's notification kind `table.turn` ("It's your turn", TABLETOP-SPEC T2a), registered with
// notifications/service.ts when this module loads (tabletop/routes.ts imports it). The row's payload holds the table's
// uuid, the turn number and the id of the row it replaced (play/turn-notice.ts: one row per member per table, written
// anew, with a new id, each time the turn comes to them: 2026-12-04's repair);
// the view is built from the rows now: `tableId` (the short id, the table's address), `roomId` and `roomName` (the
// table's name: member text) while the reader is still a member of the table's room and it isn't deleted; otherwise
// `closed: true` and nothing else ("the table's name only while the reader can open the room": the B1 rule for names).
// Why: the bell (and an agent's list_notifications) must say where the turn is without trusting anything stored but ids,
// and must never name a table to someone who has left it.
// How to tell it works: tabletop/turn-notify.test.ts.
// What makes it stale: T2b's bell words (`It's your turn at <table name> in #<room>.`: they read these fields).
import { and, inArray, isNull, eq } from "drizzle-orm";
import type { NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid } from "../core/common.js";
import { roomMembers, rooms, tables } from "../db/schema.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";
import { turnFields } from "../play/turn-notice.js"; // turn notices (2026-12-04): `turn` and `replaces`, as match.turn's

const tableIdOf = (p: unknown): string | undefined => {
  const v = p && typeof p === "object" ? (p as Record<string, unknown>).tableId : undefined;
  return isUuid(v) ? v.toLowerCase() : undefined;
};

export const tableTurnViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const ids = [...new Set(rows.flatMap((r) => { const id = tableIdOf(r.payload); return id ? [id] : []; }))];
  const found = ids.length
    ? await db
      .select({ id: tables.id, shortId: tables.shortId, roomId: rooms.id, roomName: rooms.name })
      .from(tables)
      .innerJoin(rooms, and(eq(rooms.id, tables.roomId), isNull(rooms.deletedAt)))
      .where(inArray(tables.id, ids))
    : [];
  const roomIds = [...new Set(found.map((t) => t.roomId))];
  const members = roomIds.length
    ? await db.select({ roomId: roomMembers.roomId, type: roomMembers.memberType, id: roomMembers.memberId })
      .from(roomMembers).where(inArray(roomMembers.roomId, roomIds))
    : [];
  const inRoom = new Set(members.map((m) => `${m.roomId}|${m.type}:${m.id}`));
  const byId = new Map(found.map((t) => [t.id, t]));
  return rows.map((row) => {
    const id = tableIdOf(row.payload);
    const t = id ? byId.get(id) : undefined;
    const reader = row.userId ? `user:${row.userId}` : row.agentId ? `agent:${row.agentId}` : "";
    if (!t || !inRoom.has(`${t.roomId}|${reader}`)) return { ...baseView(row), closed: true as const };
    return { ...baseView(row), roomId: t.roomId, roomName: t.roomName, tableId: t.shortId, ...turnFields(row.payload) };
  });
};

registerNotificationView("table.turn", tableTurnViews);
