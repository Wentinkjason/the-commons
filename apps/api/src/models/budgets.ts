// What: MODEL-DOCS-SPEC CAD1c part 2's byte rules, all counted from rows (rule 8) inside the build start's transaction,
// under MODEL_BYTES_LOCK (models/service.ts postBuild), and the retention pass:
//   - retain(tx, docId, ...): view bytes kept for every kept build (and one unkept less than 24 hours ago: the unkeep
//     hold), the first ready build and the newest ready build; as the model's budget allows, the newest 40 ready builds
//     and older ready builds whose number is a multiple of 5 (the "thinned" ones, pruned oldest first while `need` more
//     bytes would not fit); every other ready file is pruned at once. Print bytes (a file that is not the view: none in
//     CAD1) are kept for kept builds and the newest ready build that has them. Sources go last: only while the budget
//     still binds with every file left protected, the source rows of builds that are not kept, not the first and not
//     among the newest 200 are deleted, oldest first. Pruning deletes the blob row and marks the file `pruned` in the
//     caller's transaction (pruning is removal, rule 7).
//   - checkBudgets(tx, ...): the model (64 MiB: 409), the room (256 MiB: 409), one account (a person and every agent
//     they own, across every room: 409, worded for a person or an agent), the site (MODELS_SITE_MAX_BYTES, 1 GiB: 507),
//     and the 24-hour sums of bytes declared (an agent 256 MiB, one owner's agents 512 MiB, a person 256 MiB: 429 with
//     retryAfter). Room, account and site budgets never prune another model's builds.
//   - What counts: a file `waiting` (its declared size) or `ready` (its stored size), plus the model's source texts
//     (octet_length). The account and day sums count files only (a source belongs to the model, not to one maker;
//     decided in part 2). Sums go through .mapWith(Number).
// Why: rule 7 and 8; the jam case (a model keeps building past its budget by thinning its history, and answers 409 only
// when what must be kept fills it); one account can't fill the site; a restart forgets nothing.
// How to tell it works: models/retention.test.ts (120 builds, the jam case, sources last, the unkeep hold) and
// models/limits.test.ts (each budget's refusal, the day sums surviving a new app on the same database).
// What makes it stale: CAD11 (a GLB view beside the STL: the print rule then has real files), CAD2 (3MF and STEP),
// CAD9 (bytes in the file store: removal then goes through tombstones), a budget changed in the spec.
import { and, asc, eq, gt, inArray, sql, type SQL } from "drizzle-orm";
import { MODEL_SENTENCES as S, modelDayBytesUsed, type Actor } from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, modelBlobs, modelBuilds, modelDocs, modelFiles, modelSources, rooms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { RateLimitError } from "../core/limits.js";
import { stampAt } from "../core/clock.js";
import type { Tx } from "../core/common.js";
import type { ModelsRuntimeLimits } from "./runtime.js";

const DAY = 24 * 60 * 60_000;

/** A model's stored bytes as its budget counts them: its files waiting or ready (stored size, else declared) and its sources. */
export async function modelBytesUsed(db: Db | Tx, docId: string): Promise<number> {
  const [r] = await db.select({
    n: sql<number>`(
      (select coalesce(sum(coalesce(f.stored_size, f.declared_size)), 0) from model_files f join model_builds b on b.id = f.build_id
        where b.doc_id = ${docId} and f.state in ('waiting', 'ready'))
      + (select coalesce(sum(octet_length(s.text)), 0) from model_sources s where s.doc_id = ${docId})
    )::bigint`.mapWith(Number),
  }).from(modelDocs).where(eq(modelDocs.docId, docId));
  return r?.n ?? 0;
}

/** One number from SQL, selected against the (locked) room's row so there is always exactly one row. */
async function one(tx: Tx, roomId: string, expr: SQL): Promise<number> {
  const [r] = await tx.select({ n: sql<number>`(${expr})::bigint`.mapWith(Number) }).from(rooms).where(eq(rooms.id, roomId));
  return r?.n ?? 0;
}

const roomBytesUsed = (tx: Tx, roomId: string) => one(tx, roomId, sql`
  (select coalesce(sum(coalesce(f.stored_size, f.declared_size)), 0) from model_files f join model_builds b on b.id = f.build_id
    where b.room_id = ${roomId} and f.state in ('waiting', 'ready'))
  + (select coalesce(sum(octet_length(s.text)), 0) from model_sources s join model_docs md on md.doc_id = s.doc_id
    where md.room_id = ${roomId})`);

const siteBytesUsed = (tx: Tx, roomId: string) => one(tx, roomId, sql`
  (select coalesce(sum(coalesce(f.stored_size, f.declared_size)), 0) from model_files f where f.state in ('waiting', 'ready'))
  + (select coalesce(sum(octet_length(s.text)), 0) from model_sources s)`);

/** One account's builds: the person's own and every agent's they own (any status), as SQL on model_builds alias b. */
const accountBuilds = (personId: string) => sql`((b.by_type = 'user' and b.by_id = ${personId})
  or (b.by_type = 'agent' and b.by_id in (select a.id from agents a where a.owner_user_id = ${personId})))`;

const accountBytesUsed = (tx: Tx, roomId: string, personId: string) => one(tx, roomId, sql`
  select coalesce(sum(coalesce(f.stored_size, f.declared_size)), 0) from model_files f
    join model_builds b on b.id = f.build_id where f.state in ('waiting', 'ready') and ${accountBuilds(personId)}`);

/** Bytes declared by these builds in the last 24 hours, per build (oldest first), in any state. */
async function dayRows(tx: Tx, who: SQL, sinceMs: number): Promise<{ at: number; bytes: number }[]> {
  const rows = await tx.select({
    at: modelBuilds.createdAt,
    bytes: sql<number>`coalesce(sum(${modelFiles.declaredSize}), 0)::bigint`.mapWith(Number),
  }).from(modelBuilds).innerJoin(modelFiles, eq(modelFiles.buildId, modelBuilds.id))
    .where(and(who, gt(modelBuilds.createdAt, new Date(sinceMs))))
    .groupBy(modelBuilds.id, modelBuilds.createdAt).orderBy(asc(modelBuilds.createdAt));
  return rows.map((r) => ({ at: r.at.getTime(), bytes: r.bytes }));
}

/** 429 when these rows plus `need` pass `cap`: how long until enough of them are a day old. */
function refuseDay(rows: { at: number; bytes: number }[], need: number, cap: number, nowMs: number): void {
  const sent = rows.reduce((n, r) => n + r.bytes, 0);
  if (sent + need <= cap) return;
  let left = sent;
  let waitMs = DAY;
  for (const r of rows) {
    left -= r.bytes;
    if (left + need <= cap) {
      waitMs = Math.max(1000, r.at + DAY - nowMs);
      break;
    }
  }
  throw new RateLimitError(Math.max(1, Math.ceil(waitMs / 1000)), modelDayBytesUsed(sent, waitMs));
}

export interface BudgetCheck { actor: Actor; docId: string; roomId: string; need: number; nowMs: number; limits: ModelsRuntimeLimits }

/**
 * After retain(): the model, the room, the account, the site and the day sums, in that order (spec CAD1c step 5).
 * Throws the first refusal; the caller's transaction rolls back any pruning with it.
 */
export async function checkBudgets(tx: Tx, c: BudgetCheck): Promise<void> {
  const { limits: L, need } = c;
  if ((await modelBytesUsed(tx, c.docId)) + need > L.modelBytes) throw new HttpError(409, S.modelFull);
  if ((await roomBytesUsed(tx, c.roomId)) + need > L.roomBytes) throw new HttpError(409, S.roomFull);
  let personId = c.actor.id;
  if (c.actor.type === "agent") {
    const [row] = await tx.select({ ownerId: agents.ownerUserId }).from(agents).where(eq(agents.id, c.actor.id)).limit(1);
    personId = row?.ownerId ?? c.actor.id;
  }
  if ((await accountBytesUsed(tx, c.roomId, personId)) + need > L.accountBytes) {
    throw new HttpError(409, c.actor.type === "agent" ? S.ownerFull : S.accountFull);
  }
  if ((await siteBytesUsed(tx, c.roomId)) + need > L.siteBytes) throw new HttpError(507, S.noRoom);
  const since = c.nowMs - DAY;
  if (c.actor.type === "agent") {
    refuseDay(await dayRows(tx, and(eq(modelBuilds.byType, "agent"), eq(modelBuilds.byId, c.actor.id))!, since), need, L.dayBytesAgent, c.nowMs);
    const fleet = sql`${modelBuilds.byType} = 'agent' and ${modelBuilds.byId} in (select a.id from agents a where a.owner_user_id = ${personId})`;
    refuseDay(await dayRows(tx, fleet, since), need, L.dayBytesOwnerAgents, c.nowMs);
  } else {
    refuseDay(await dayRows(tx, and(eq(modelBuilds.byType, "user"), eq(modelBuilds.byId, c.actor.id))!, since), need, L.dayBytesPerson, c.nowMs);
  }
}

// ---------------------------------------------------------------- retention

/** Deletes these files' blobs and marks them `pruned` (in the caller's transaction). */
async function prune(tx: Tx, files: { buildId: string; format: string }[], nowMs: number): Promise<void> {
  for (const f of files) {
    await tx.delete(modelBlobs).where(and(eq(modelBlobs.buildId, f.buildId), eq(modelBlobs.format, f.format)));
    await tx.update(modelFiles).set({ state: "pruned", prunedAt: stampAt(nowMs) })
      .where(and(eq(modelFiles.buildId, f.buildId), eq(modelFiles.format, f.format), eq(modelFiles.state, "ready")));
  }
}

export interface RetainResult { pruned: number; sourcesDropped: number }

/**
 * The retention pass over one model (see the header), so that `need` more bytes fit its budget if thinning can make
 * them fit. Runs at a build's start (need = the declared size) and when a build turns ready (need = 0).
 */
export async function retain(tx: Tx, docId: string, nowMs: number, L: ModelsRuntimeLimits, need: number): Promise<RetainResult> {
  const builds = await tx.select({
    id: modelBuilds.id, number: modelBuilds.number, seq: modelBuilds.seq, keptAt: modelBuilds.keptAt, unkeptAt: modelBuilds.unkeptAt,
  }).from(modelBuilds).where(and(eq(modelBuilds.docId, docId), eq(modelBuilds.state, "ready"))).orderBy(asc(modelBuilds.seq));
  const out: RetainResult = { pruned: 0, sourcesDropped: 0 };
  if (!builds.length && need === 0) return out;
  const held = (b: (typeof builds)[number]) => b.keptAt !== null || (b.unkeptAt !== null && b.unkeptAt.getTime() > nowMs - L.unkeepHoldMs);
  const firstId = builds.length ? builds.reduce((a, b) => (b.number < a.number ? b : a)).id : undefined;
  const newestId = builds.length ? builds[builds.length - 1].id : undefined;
  const newest40 = new Set(builds.slice(-L.keepNewest).map((b) => b.id));
  const files = builds.length
    ? await tx.select({
      buildId: modelFiles.buildId, format: modelFiles.format, isView: modelFiles.isView,
      bytes: sql<number>`coalesce(${modelFiles.storedSize}, ${modelFiles.declaredSize})`.mapWith(Number),
    }).from(modelFiles).where(and(inArray(modelFiles.buildId, builds.map((b) => b.id)), eq(modelFiles.state, "ready")))
    : [];
  const byId = new Map(builds.map((b) => [b.id, b]));
  // Print bytes: the newest ready build that has a print file (not the view) keeps them.
  const printOwner = [...builds].reverse().find((b) => files.some((f) => f.buildId === b.id && !f.isView))?.id;
  const drop: typeof files = [];
  const thinned: typeof files = [];
  for (const f of files) {
    const b = byId.get(f.buildId)!;
    if (f.isView) {
      if (held(b) || b.id === firstId || b.id === newestId) continue;
      if (newest40.has(b.id) || b.number % L.keepEvery === 0) thinned.push(f);
      else drop.push(f);
    } else if (!(held(b) || b.id === printOwner)) {
      drop.push(f);
    }
  }
  await prune(tx, drop, nowMs);
  out.pruned += drop.length;

  let used = await modelBytesUsed(tx, docId);
  if (used + need <= L.modelBytes) return out;
  // Thinned builds go oldest first while the budget binds.
  thinned.sort((a, b) => byId.get(a.buildId)!.seq - byId.get(b.buildId)!.seq);
  for (const f of thinned) {
    if (used + need <= L.modelBytes) break;
    await prune(tx, [f], nowMs);
    out.pruned += 1;
    used -= f.bytes;
  }
  if (used + need <= L.modelBytes) return out;

  // Sources last: never one a kept or held build, the first, an `uploading` build or one of the newest 200 uses.
  const all = await tx.select({ number: modelBuilds.number, seq: modelBuilds.seq, sha: modelBuilds.sourceSha256, state: modelBuilds.state, keptAt: modelBuilds.keptAt, unkeptAt: modelBuilds.unkeptAt })
    .from(modelBuilds).where(eq(modelBuilds.docId, docId)).orderBy(asc(modelBuilds.seq));
  const live = all.filter((b) => b.state !== "removed");
  const keepSha = new Set<string>();
  const firstNumber = Math.min(...live.map((b) => b.number));
  for (const b of live) {
    const isHeld = b.keptAt !== null || (b.unkeptAt !== null && b.unkeptAt.getTime() > nowMs - L.unkeepHoldMs);
    if (b.sha && (isHeld || b.number === firstNumber || b.state === "uploading")) keepSha.add(b.sha);
  }
  for (const b of live.slice(-L.sourcesKept)) if (b.sha) keepSha.add(b.sha);
  const sources = await tx.select({ sha: modelSources.sha256, bytes: sql<number>`octet_length(${modelSources.text})`.mapWith(Number) })
    .from(modelSources).where(eq(modelSources.docId, docId)).orderBy(asc(modelSources.createdAt));
  for (const s of sources) {
    if (used + need <= L.modelBytes) break;
    if (keepSha.has(s.sha)) continue;
    await tx.delete(modelSources).where(and(eq(modelSources.docId, docId), eq(modelSources.sha256, s.sha)));
    out.sourcesDropped += 1;
    used -= s.bytes;
  }
  return out;
}
