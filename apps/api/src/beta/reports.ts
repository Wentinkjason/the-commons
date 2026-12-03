// What: "Something wrong?" reports (docs/PHASE1-SPEC.md "Closed beta gate"): a person sends what happened, with the
// page's path and the app's version the web attached (and showed them); site admins list and close them.
// Why: closed-beta friends need one place to say what broke, without screenshots of their chats or anything secret.
// How to tell it works: beta/reports.test.ts.
// What makes it stale: replies, attachments, reports from agents, or paging past REPORTS_PAGE_MAX.
// Nothing is attached by the server: no message bodies, keys, cookies, IP or user agent in the report itself (the
// audit row keeps the IP as every audit row does). A page given with a query or #part is cut to its path, so a code in
// a URL (?code=, #...) never lands in a report.
import { and, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import {
  REPORTS_PAGE_MAX, REPORTS_PER_HOUR, REPORT_BODY_MAX, REPORT_PAGE_MAX, REPORT_VERSION_MAX, type Actor, type ReportView,
  type ReportsPage, type SendReportRequest, type SentReport,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, reports, users } from "../db/schema.js";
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
export async function sendReport(db: Db, actor: Actor, req: SendReportRequest, limiter: LoginLimiter, meta: RequestMeta, now: number): Promise<SentReport> {
  const body = req.body.trim();
  if (!body) throw new HttpError(400, REPORT_EMPTY);
  if (body.length > REPORT_BODY_MAX) throw new HttpError(400, REPORT_LONG);
  const page = reportPage(req.page);
  const version = req.appVersion?.trim() || null;
  if (version && version.length > REPORT_VERSION_MAX) throw new HttpError(400, REPORT_VERSION_LONG);
  const gate = limiter.hit(`report|${actor.type}:${actor.id}`);
  if (!gate.allowed) {
    const s = gate.retryAfterSec;
    throw new HttpError(429, REPORTS_TOO_MANY, { "retry-after": String(s) }, { retryAfter: s });
  }
  return db.transaction(async (tx) => {
    const at = stampAt(now);
    const [row] = await tx.insert(reports).values({ userId: actor.id, body, page, appVersion: version, createdAt: at }).returning();
    await tx.insert(auditLog).values({ actorType: actor.type, actorId: actor.id, action: "report.create", target: `report:${row.id}`, ip: meta.ip, at });
    return { id: row.id, createdAt: row.createdAt.toISOString() };
  });
}

async function views(db: Db, rows: ReportRow[]): Promise<ReportView[]> {
  const ids = [...new Set(rows.flatMap((r) => [r.userId, r.closedBy]).filter((x): x is string => !!x))];
  const names = new Map(
    ids.length ? (await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name]) : [],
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
