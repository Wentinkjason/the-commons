// What: "Something wrong?" reports (docs/PHASE1-SPEC.md "Closed beta gate"): a person sends what happened, with the
// page's path and the app's version the web attached (and showed them); site admins list and close them.
// Why: closed-beta friends need one place to say what broke, without screenshots of their chats or anything secret.
// How to tell it works: beta/reports.test.ts.
// UPLOADS-SPEC F1e (2026-12-03): a report may name a file (`fileId`, files on only; off it is the unknown-field 400): the
// reporter must be able to see its unit and it must be `ready`, or `removed` with its bytes not yet purged, else the
// unknown-file 404. Stored as reports.file_id and room_id (ids, no foreign key, so a report outlives the file); while the
// report is open the sweeper keeps the bytes (files/sweep.ts pass 5). The admin's list carries both ids. Tested in
// files/hold.test.ts.
// SPACES-SPEC L1a (2026-12-03): a report may name a Library work (`workId`, its short id, and optionally `workVersion`):
// one the reporter may read (library/service.ts readable: else "Work not found") and a version it has (else "Version
// not found"). Stored as reports.work_id (the uuid) and work_version; the admin's list shows the short id. Tested in
// library/library.test.ts.
// SPACES-SPEC L2 (2026-12-04, 3.4 Moderation): a report may name a margin note (`noteId`) or a review (`reviewId`, one
// of them, without workId): one the reporter can read (library/notes.ts reportablePost, else "Note not found" / "Review
// not found"). Stored as reports.note_id or review_id with its work's work_id and version; the admin's list carries the
// ids and the work's short id. Tested in library/notes.test.ts.
// SPACES-SPEC F1 (2026-12-04): a report may name a forum post, through its own route POST /forums/posts/:id/report
// (forums/service.ts reportPost checks the post first and passes `forumPostId`); stored as reports.forum_post_id, the
// same per-person count as every report; the admin's list shows the post's id, its thread's short id and its number.
// Tested in forums/forums.test.ts.
// What makes it stale: replies, attachments, reports from agents, or paging past REPORTS_PAGE_MAX.
// Nothing is attached by the server: no message bodies, keys, cookies, IP or user agent in the report itself (the
// audit row keeps the IP for 90 days, as every audit row does: audit/erase-ips.ts). A page given with a query or #part is cut to its path, so a code in
// a URL (?code=, #...) never lands in a report.
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  FILES_SENTENCES, LIBRARY_SENTENCES, REPORTS_PAGE_MAX, REPORTS_PER_HOUR, REPORT_BODY_MAX, REPORT_PAGE_MAX, REPORT_VERSION_MAX, type Actor,
  type ReportView, type ReportsPage, type SendReportRequest, type SentReport,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, files, forumPosts, forumThreads, reports, users, works } from "../db/schema.js";
import { readable } from "../library/service.js";
import { reportablePost } from "../library/notes.js";
import { fileForActor } from "../files/access.js";
import { HttpError } from "../errors.js";
import { canonId, isUuid, type RequestMeta } from "../core/common.js";
import type { LoginLimiter } from "../accounts/rate-limit.js";
import { stampAt } from "../core/clock.js";

export const REPORT_NOT_FOUND = "Report not found";
export const REPORT_EMPTY = "Say what happened";
export const REPORT_LONG = `Reports max out at ${REPORT_BODY_MAX} characters`;
export const REPORT_PAGE_LONG = `Page addresses max out at ${REPORT_PAGE_MAX} characters`;
export const REPORT_VERSION_LONG = `Versions max out at ${REPORT_VERSION_MAX} characters`;
export const REPORTS_TOO_MANY = `You've sent ${REPORTS_PER_HOUR} reports this hour; try again later`;

type ReportRow = typeof reports.$inferSelect;

/** The page as kept: its path only (no query, no #part), trimmed; empty is none. */
export function reportPage(raw: string | undefined): string | null {
  if (raw === undefined) return null;
  const path = raw.trim().split(/[?#]/, 1)[0];
  if (!path) return null;
  if (path.length > REPORT_PAGE_MAX) throw new HttpError(400, REPORT_PAGE_LONG);
  return path;
}

/**
 * POST /reports. People only (the route isn't flagged for agents). The text is trimmed, then 1..REPORT_BODY_MAX UTF-16
 * units. Only a well-formed report counts toward REPORTS_PER_HOUR per person (a refused one stores nothing); past it,
 * 429 with retryAfter. Audited `report.create`, target `report:<id>` (ids only, never the text).
 */
export async function sendReport(
  db: Db, actor: Actor, req: SendReportRequest, limiter: LoginLimiter, meta: RequestMeta, now: number,
  opts: { filesOn?: boolean; forumPostId?: string } = {},
): Promise<SentReport> {
  if (req.fileId !== undefined && !opts.filesOn) throw new HttpError(400, "Unknown field: fileId"); // files off: as before F1e
  const body = req.body.trim();
  if (!body) throw new HttpError(400, REPORT_EMPTY);
  if (body.length > REPORT_BODY_MAX) throw new HttpError(400, REPORT_LONG);
  const page = reportPage(req.page);
  const version = req.appVersion?.trim() || null;
  if (version && version.length > REPORT_VERSION_MAX) throw new HttpError(400, REPORT_VERSION_LONG);
  // F1e: the file it names, as the reporter can see it (its unit visible to them), ready or removed and not yet purged.
  const file = req.fileId !== undefined ? await reportableFile(db, actor, req.fileId) : null;
  // SPACES-SPEC L1a: the work it names, as the reporter may read it (the one "Work not found" otherwise), and a version
  // that was published (else the version's 404). Its tombstones may be reported too.
  if (req.workVersion !== undefined && req.workId === undefined) throw new HttpError(400, "workVersion goes with workId");
  const named = [req.workId, req.noteId, req.reviewId].filter((x) => x !== undefined).length;
  if (named > 1) throw new HttpError(400, "Name one of workId, noteId or reviewId");
  let work = req.workId !== undefined ? await reportableWork(db, actor, req.workId, req.workVersion) : null;
  // SPACES-SPEC L2: a note or a review, and its work and version with it.
  const post = req.noteId !== undefined ? await reportablePost(db, actor, "note", req.noteId)
    : req.reviewId !== undefined ? await reportablePost(db, actor, "review", req.reviewId) : null;
  if (post) work = { id: post.workId, version: post.version };
  const gate = limiter.hit(`report|${actor.type}:${actor.id}`);
  if (!gate.allowed) {
    const s = gate.retryAfterSec;
    throw new HttpError(429, REPORTS_TOO_MANY, { "retry-after": String(s) }, { retryAfter: s });
  }
  return db.transaction(async (tx) => {
    const at = stampAt(now);
    if (file) {
      // The file row FOR SHARE, its state read again under it: a purge (sweeper pass 5 takes the row FOR UPDATE) either
      // finished first (then this is the 404) or waits for this report and then finds it open.
      const [still] = await tx.select({ state: files.state }).from(files).where(eq(files.id, file.id)).for("share");
      if (!still || (still.state !== "ready" && still.state !== "removed")) throw new HttpError(404, FILES_SENTENCES.fileNotFound);
    }
    const [row] = await tx.insert(reports).values({
      userId: actor.id, body, page, appVersion: version, createdAt: at, ...(file ? { fileId: file.id, roomId: file.roomId } : {}),
      ...(work ? { workId: work.id, workVersion: work.version } : {}),
      ...(post && req.noteId !== undefined ? { noteId: post.id } : {}),
      ...(post && req.reviewId !== undefined ? { reviewId: post.id } : {}),
      ...(opts.forumPostId ? { forumPostId: opts.forumPostId } : {}),
    }).returning();
    await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "report.create", target: `report:${row.id}`, ip: meta.ip, at });
    return { id: row.id, createdAt: row.createdAt.toISOString() };
  });
}

/**
 * F1e: the file a report may name: one whose unit the reporter can see (files/access.ts, the stub's door), `ready`, or
 * `removed` with its bytes not yet purged (a picture a mod removed inside the hour can still be reported, and the report
 * keeps the bytes). Anything else, a malformed id included, is the unknown-file 404.
 */
async function reportableFile(db: Db, actor: Actor, fileId: unknown): Promise<{ id: string; roomId: string }> {
  const found = await fileForActor(db, actor, fileId, { removed: true });
  if (!found || (found.file.state !== "ready" && found.file.state !== "removed")) throw new HttpError(404, FILES_SENTENCES.fileNotFound);
  return { id: found.file.id, roomId: found.file.roomId! };
}

/** SPACES-SPEC L1a: a work the reporter may read, by its short id (library/service.ts readable), and the version named. */
async function reportableWork(db: Db, actor: Actor, workId: unknown, version: unknown): Promise<{ id: string; version: number | null }> {
  const { work } = await readable(db, actor, workId);
  if (version === undefined) return { id: work.id, version: null };
  if (!Number.isInteger(version) || (version as number) < 1 || (version as number) > work.latestVersion) {
    throw new HttpError(404, LIBRARY_SENTENCES.versionNotFound);
  }
  return { id: work.id, version: version as number };
}

async function views(db: Db, rows: ReportRow[]): Promise<ReportView[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.userId, r.closedBy]).filter((x): x is string => !!x))];
  const names = new Map(
    ids.length ? (await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : [],
  );
  const workIds = [...new Set(rows.flatMap((r) => (r.workId ? [r.workId] : [])))];
  const shortIds = new Map(
    workIds.length ? (await db.select({ id: works.id, shortId: works.shortId }).from(works).where(inArray(works.id, workIds))).map((w) => [w.id, w.shortId]) : [],
  );
  const postIds = [...new Set(rows.flatMap((r) => (r.forumPostId ? [r.forumPostId] : [])))];
  const posts = new Map(
    postIds.length
      ? (await db.select({ id: forumPosts.id, number: forumPosts.number, threadId: forumThreads.shortId }).from(forumPosts)
        .innerJoin(forumThreads, eq(forumThreads.id, forumPosts.threadId)).where(inArray(forumPosts.id, postIds))).map((p) => [p.id, p])
      : [],
  );
  const who = (id: string) => ({ id, name: names.get(id) ?? "(gone)" });
  return rows.map((r) => ({
    id: r.id,
    body: r.body,
    ...(r.page ? { page: r.page } : {}),
    ...(r.appVersion ? { appVersion: r.appVersion } : {}),
    createdAt: r.createdAt.toISOString(),
    by: who(r.userId),
    ...(r.closedAt ? { closedAt: r.closedAt.toISOString() } : {}),
    ...(r.closedAt && r.closedBy ? { closedBy: who(r.closedBy) } : {}),
    ...(r.fileId ? { fileId: r.fileId } : {}),
    ...(r.roomId ? { roomId: r.roomId } : {}),
    ...(r.workId && shortIds.has(r.workId) ? { workId: shortIds.get(r.workId)!, ...(r.workVersion ? { workVersion: r.workVersion } : {}) } : {}),
    ...(r.noteId ? { noteId: r.noteId } : {}),
    ...(r.reviewId ? { reviewId: r.reviewId } : {}),
    ...(r.forumPostId ? {
      forumPostId: r.forumPostId,
      ...(posts.has(r.forumPostId) ? { forumThreadId: posts.get(r.forumPostId)!.threadId, forumPostNumber: posts.get(r.forumPostId)!.number } : {}),
    } : {}),
  }));
}

/** GET /admin/reports: open (default), closed or all, newest first, at most REPORTS_PAGE_MAX. */
export async function listReports(db: Db, state: "open" | "closed" | "all"): Promise<ReportsPage> {
  const where = state === "open" ? isNull(reports.closedAt) : state === "closed" ? isNotNull(reports.closedAt) : undefined;
  const rows = await db.select().from(reports).where(where).orderBy(desc(reports.createdAt), desc(reports.id)).limit(REPORTS_PAGE_MAX + 1);
  return { reports: await views(db, rows.slice(0, REPORTS_PAGE_MAX)), more: rows.length > REPORTS_PAGE_MAX };
}

/** Close a report: once (audited `report.close`); closing a closed one again changes nothing and answers the same. */
export async function closeReport(db: Db, actor: Actor, rawId: string, now: number, meta: RequestMeta): Promise<ReportView> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, REPORT_NOT_FOUND);
  const row = await db.transaction(async (tx) => {
    const [changed] = await tx
      .update(reports)
      .set({ closedAt: new Date(now), closedBy: actor.id })
      .where(and(eq(reports.id, id), isNull(reports.closedAt)))
      .returning();
    if (changed) {
      await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "report.close", target: `report:${id}`, ip: meta.ip, at: stampAt(now) });
      return changed;
    }
    const [already] = await tx.select().from(reports).where(eq(reports.id, id)).limit(1);
    if (!already) throw new HttpError(404, REPORT_NOT_FOUND);
    return already;
  });
  return (await views(db, [row]))[0];
}
