// What: the views of SPACES-SPEC L2's four notification kinds (3.4), registered with notifications/service.ts when this
// module loads (library/routes.ts imports it): `library.note` (a margin note on my work), `library.review` (a review of my
// work), `library.reply` (a reply in my note's or review's thread) and `library.review_request` (the author asked me for
// a review). Each row's payload holds ids only: `{workId, noteId}`, `{workId, reviewId}` or `{workId, requestId}` (uuids).
// The view is built from the rows now: `by` (the writer, or the person who asked, by their current name), `workId` (the
// short id), `workTitle` (the version's frozen title), `workVersion`, `noteId` and `block`, or `reviewId` and `verdict`,
// `excerpt` (the text now, cut to 140; none for a hidden note), and for a request `reviewRequestState`.
// Why: the reader's right to read decides what a row shows, as for every other kind: once the reader can't read the work
// (left its room, or it was removed or erased), or the note or review was deleted, the row is `closed: true` with nothing
// of the work, the same for each cause (the timing-twin rule's spirit: a closed row never says why).
// How to tell it works: library/notes.test.ts ("the bell: library.note, review, reply and review_request").
// What makes it stale: the web's bell words (NotificationBell.tsx reads these fields), a new Library kind, mentions in
// notes (5.4: a `library.mention` kind would join here).
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { normalShortId, type NotificationView, type ReviewRequestState, type ReviewVerdict } from "@commons/shared";
import type { Db } from "../db/index.js";
import { isUuid, loadAuthors } from "../core/common.js";
import { cutText } from "../core/text.js";
import { roomMembers, rooms, workNotes, workReviewRequests, workReviews, works, workVersions } from "../db/schema.js";
import { EXCERPT_MAX, baseView, registerNotificationView, type NotificationRow, type NotificationViewBuilder } from "../notifications/service.js";
import { canReadWork, workStatus } from "./access.js";

function payloadOf(p: unknown): { workId?: string; noteId?: string; reviewId?: string; requestId?: string } {
  const o = (p && typeof p === "object" ? p : {}) as Record<string, unknown>;
  const out: Record<string, string> = {};
  for (const k of ["workId", "noteId", "reviewId", "requestId"]) if (isUuid(o[k])) out[k] = (o[k] as string).toLowerCase();
  return out;
}

export const libraryPostViews: NotificationViewBuilder = async (db: Db, rows: NotificationRow[]): Promise<NotificationView[]> => {
  const parsed = rows.map((r) => payloadOf(r.payload));
  const ids = (k: "workId" | "noteId" | "reviewId" | "requestId") => [...new Set(parsed.flatMap((p) => (p[k] ? [p[k]!] : [])))];
  const workIds = ids("workId");
  const ws = workIds.length ? await db.select().from(works).where(inArray(works.id, workIds)) : [];
  const notes = ids("noteId").length ? await db.select().from(workNotes).where(inArray(workNotes.id, ids("noteId"))) : [];
  const reviews = ids("reviewId").length ? await db.select().from(workReviews).where(inArray(workReviews.id, ids("reviewId"))) : [];
  const requests = ids("requestId").length ? await db.select().from(workReviewRequests).where(inArray(workReviewRequests.id, ids("requestId"))) : [];
  const byWork = new Map(ws.map((w) => [w.id, w]));
  // The readers' member rows in the works' live rooms (one read for the page).
  const roomIds = [...new Set(ws.flatMap((w) => (w.roomId ? [w.roomId] : [])))];
  const members = roomIds.length
    ? await db.select({ m: roomMembers }).from(roomMembers).innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
      .where(inArray(roomMembers.roomId, roomIds))
    : [];
  const memberOf = (roomId: string | null, type: string, id: string) =>
    (roomId ? members.find((x) => x.m.roomId === roomId && x.m.memberType === type && x.m.memberId === id)?.m : undefined) ?? null;
  // Titles: each row's version.
  const pairs = [...notes, ...reviews, ...requests].map((r) => sql`(${r.workId}::uuid, ${r.version}::int)`);
  const versions = pairs.length
    ? await db.select({ workId: workVersions.workId, n: workVersions.n, title: workVersions.title }).from(workVersions)
      .where(sql`(${workVersions.workId}, ${workVersions.n}) in (${sql.join(pairs, sql`, `)})`)
    : [];
  const titleOf = (workId: string, n: number) => versions.find((v) => v.workId === workId && v.n === n)?.title;
  const writers = await loadAuthors(db, [
    ...notes.map((n) => ({ type: n.authorType, id: n.authorId })), ...reviews.map((r) => ({ type: r.authorType, id: r.authorId })),
  ]);
  const askerIds = [...new Set(requests.map((r) => r.askedBy))];
  const askers = askerIds.length ? await loadAuthors(db, askerIds.map((id) => ({ type: "user", id }))) : new Map();

  return rows.map((row, i) => {
    const p = parsed[i];
    const closed = { ...baseView(row), closed: true as const };
    const w = p.workId ? byWork.get(p.workId) : undefined;
    const reader = row.userId ? { type: "user" as const, id: row.userId } : row.agentId ? { type: "agent" as const, id: row.agentId } : undefined;
    if (!w || !reader || !normalShortId(w.shortId)) return closed;
    const status = workStatus(w);
    if (status === "removed" || status === "erased") return closed;
    if (!canReadWork(w, reader, memberOf(w.roomId, reader.type, reader.id))) return closed;
    const common = { ...baseView(row), workId: w.shortId };
    if (p.noteId) {
      const n = notes.find((x) => x.id === p.noteId);
      if (!n || n.workId !== w.id || n.deletedAt) return closed;
      const by = writers.get(`${n.authorType}:${n.authorId}`);
      return {
        ...common, ...(by ? { by } : {}), noteId: n.id, block: n.block, workVersion: n.version,
        ...(titleOf(w.id, n.version) ? { workTitle: titleOf(w.id, n.version)! } : {}),
        ...(n.hiddenAt ? {} : { excerpt: cutText(n.body, EXCERPT_MAX) }),
      };
    }
    if (p.reviewId) {
      const r = reviews.find((x) => x.id === p.reviewId);
      if (!r || r.workId !== w.id || r.deletedAt) return closed;
      const by = writers.get(`${r.authorType}:${r.authorId}`);
      return {
        ...common, ...(by ? { by } : {}), reviewId: r.id, workVersion: r.version, ...(r.verdict ? { verdict: r.verdict as ReviewVerdict } : {}),
        ...(titleOf(w.id, r.version) ? { workTitle: titleOf(w.id, r.version)! } : {}), excerpt: cutText(r.body, EXCERPT_MAX),
      };
    }
    if (p.requestId) {
      const q = requests.find((x) => x.id === p.requestId);
      if (!q || q.workId !== w.id) return closed;
      const by = askers.get(`user:${q.askedBy}`);
      return {
        ...common, ...(by ? { by } : {}), requestId: q.id, workVersion: q.version, reviewRequestState: q.state as ReviewRequestState,
        ...(titleOf(w.id, q.version) ? { workTitle: titleOf(w.id, q.version)! } : {}),
      };
    }
    return closed;
  });
};

for (const kind of ["library.note", "library.review", "library.reply", "library.review_request"] as const) {
  registerNotificationView(kind, libraryPostViews);
}
