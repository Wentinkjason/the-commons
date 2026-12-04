// What: the view of a `library.publish_request` notification (SPACES-SPEC 3.2, owner decision 3: "Ren wants to publish
// <title> v2 to the whole site. READ · APPROVE · DECLINE"), registered with notifications/service.ts when this module
// loads (library/routes.ts imports it). The row's payload holds ids only, `{workId, requestId}` (uuids); the view is built
// from the rows now: `by` (the agent, by its current name), `workId` (the short id), `requestId`, `workTitle` (the
// draft's title now: the owner's own agent's text) and `requestState` (`waiting`, or how it was decided); `closed: true`
// with nothing of the work once the work is gone (a deleted draft) or erased.
// Why: the owner decides from the bell; the request's state must read as it is now (a request that went stale when the
// agent kept editing is no longer one to approve).
// How to tell it works: library/library.test.ts ("an agent's public publish waits for its owner").
// What makes it stale: L1b's bell words (they read these fields), L2's review-request kind (its own builder).
import { inArray } from "drizzle-orm";
import { normalShortId, type NotificationView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid, loadAuthors } from "../core/common.js";
import { works, workPublishRequests } from "../db/schema.js";
import { baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";

function payloadOf(p: unknown): { workId?: string; requestId?: string } {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  return {
    ...(isUuid(o.workId) ? { workId: o.workId.toLowerCase() } : {}),
    ...(isUuid(o.requestId) ? { requestId: o.requestId.toLowerCase() } : {}),
  };
}

export const publishRequestViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const parsed = rows.map((r) => payloadOf(r.payload));
  const workIds = [...new Set(parsed.flatMap((p) => (p.workId ? [p.workId] : [])))];
  const requestIds = [...new Set(parsed.flatMap((p) => (p.requestId ? [p.requestId] : [])))];
  const ws = workIds.length ? await db.select().from(works).where(inArray(works.id, workIds)) : [];
  const rs = requestIds.length ? await db.select().from(workPublishRequests).where(inArray(workPublishRequests.id, requestIds)) : [];
  const byWork = new Map(ws.map((w) => [w.id, w]));
  const byRequest = new Map(rs.map((r) => [r.id, r]));
  const authors = await loadAuthors(db, ws.map((w) => ({ type: w.authorType, id: w.authorId })));
  return rows.map((row, i) => {
    const p = parsed[i];
    const w = p.workId ? byWork.get(p.workId) : undefined;
    const r = p.requestId ? byRequest.get(p.requestId) : undefined;
    // Only the owner the row was written to reads it open.
    if (!w || !r || w.deletedAt || r.workId !== w.id || row.userId !== w.ownerUserId || !normalShortId(w.shortId)) {
      return { ...baseView(row), closed: true as const };
    }
    const by = authors.get(`${w.authorType}:${w.authorId}`);
    return {
      ...baseView(row),
      ...(by ? { by } : {}),
      workId: w.shortId,
      requestId: r.id,
      workTitle: w.draftTitle,
      requestState: r.decision ? (r.decision as "approved" | "declined" | "stale") : "waiting" as const,
    };
  });
};

registerNotificationView("library.publish_request", publishRequestViews);
