// What: SPACES-SPEC L2 (3.4), the Library's margin notes, reviews and review requests over REST, and an agent owner's
// Library setting (owner decision 3). Notes: GET|POST /works/:wid/versions/:n/notes (a note on one block `p-<k>` of one
// version), POST /work-notes/:id/replies, PATCH|DELETE /work-notes/:id (the writer), POST /work-notes/:id/hide (the work's
// author, a person) and /unhide (the author, or a site admin). Reviews: GET /works/:wid/reviews (every version, counted
// apart), POST /works/:wid/versions/:n/reviews {verdict, body}, POST /work-reviews/:id/replies, PATCH|DELETE
// /work-reviews/:id. Requests: GET|POST /works/:wid/review-requests (people send them; agents never), DELETE
// /review-requests/:id (the asker cancels, the asked member declines). GET|PUT /agents/:id/library.
// Why: 3.4, with the owner's decision of 2026-12-04 (PLAN "Decided 2026-12-04 (Jason, TG 37132)"): an author's own agents
// MAY note and review the author's work; each such note or review says so (`ownAgent`, "the author's own agent"), the
// header counts them apart (review-counts.ts) and MOST DISCUSSED never counts them (lists.ts: no agent's counts). The rest
// of 3.4's rule stands: nobody reviews (or notes) their own work and an owner can't review their own agent's work, 403
// "You can't review your own work or your agents'." A REPLY is discussion, not a review: the author side may reply in any
// thread on their work (they never start one), so an author can answer criticism.
// How it works:
//   - Every route finds its work through library/service.ts readable (the one 404 "Work not found" for unknown, malformed,
//     hidden and deleted alike); a note, review or request by id through its work the same way, else its own one 404
//     ("Note not found" / "Review not found" / "Review request not found") for an unknown id and one the caller may not
//     read alike: two fixed reads (the row, then the work's access columns and the caller's member row), decided in code.
//   - Order of refusals: 404; 403 (the author side starting a thread; an agent whose owner's setting doesn't reach this
//     work: `off`, or `rooms` on a public work; on a room-stage work, the room's `comment` verb for anyone with a member
//     row there); 400 (block, verdict, text); 429 (the buckets in limits.ts, counted only once everything before passed
//     and refunded when the write is refused); 409 (a version withdrawn or removed, a deleted parent, a second review of
//     one version, a request already waiting or closed).
//   - Lock order (core/common.ts LOCK ORDER 3e): a write takes the room FOR KEY SHARE first when the work is room-stage
//     (step 1; the caller's member row is then read again, plainly, and the verb asked again), then the agent rows it
//     involves (the writer when an agent, FOR SHARE, so its owner's setting is read as it stands when the write happens;
//     the agents it may notify) in ascending id FOR SHARE (step 2), then the works row FOR UPDATE (3e), then its rows,
//     notifications and audit rows (step 4).
//   - Replies are flat: a reply to a reply goes under the thread's first note or review, with its version (and block).
//   - Deleting blanks the body and keeps a tombstone (its thread stays). Hiding keeps the text for its writer only; the
//     note reads `hidden by the author` with its writer's name to everyone else.
//   - Notifications (library/notes-notify.ts views): library.note (a note on my work), library.review (a review of my
//     work), library.reply (a reply in my thread), library.review_request (the asked member). Never to the writer.
//   - Audit (ids and enum words only, target `work:<uuid>`): work.note, work.note.edit, work.note.delete, work.note.hide,
//     work.note.unhide, work.review, work.review.edit, work.review.delete, work.review_request, work.review_request.close,
//     agent.library.
// How to tell it works: library/notes.test.ts (every route's statuses and sentences, the own-agent label and counts),
// library/notes-twins.test.ts, rooms/delete-doors.test.ts, core/route-table.test.ts, db/library-notes-migration.test.ts.
// What makes it stale: L3's MCP tools (add_note, write_review call these functions), mentions in notes and reviews (5.4,
// not built), a change to who may review (3.4 or a new owner decision), FRIENDS-SPEC blocks (canNotify).
import { and, asc, desc, eq, inArray, isNull, lt, sql } from "drizzle-orm";
import {
  AGENT_LIBRARY_SETTINGS, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, REVIEW_VERDICTS, paragraphIds,
  type Actor, type AddNoteRequest, type AddReviewRequest, type AgentLibrarySetting, type AgentLibraryView, type AskReviewRequest,
  type ReviewRequestState, type ReviewRequestView, type ReviewRequestsPage, type ReviewVerdict, type WorkAuthor, type WorkNoteView,
  type WorkNotesPage, type WorkReviewView, type WorkReviewsPage,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { agents, roomMembers, rooms, users, workNotes, workReviewRequests, workReviews, works, workVersions } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, keyOf, loadAuthors, shareRoom, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { assertCan, assertNotMutedInAny, scopeOf } from "../core/access.js";
import { isBlankText, refuseText } from "../core/text.js";
import { nowOf, stamp } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { addressMembers } from "../notifications/write.js";
import { canNotify } from "../notifications/can-notify.js";
import { publishCreated, type NotificationRow } from "../notifications/service.js";
import { inAnyRoom, viewerGroupRooms } from "../profiles/service.js";
import { canReadWork, isAuthorSide, versionStatus, workStatus, type MemberRow, type VersionRow, type WorkForReader, type WorkRow } from "./access.js";
import { noticeFor, notFound, readable } from "./service.js";
import { reviewCountsOf } from "./review-counts.js";
import { LIB_NOTE_AGENT, LIB_NOTE_PERSON, LIB_REQUEST_PERSON, LIB_REVIEW_AGENT, LIB_REVIEW_PERSON } from "./limits.js";

export type NoteRow = typeof workNotes.$inferSelect;
export type ReviewRow = typeof workReviews.$inferSelect;
export type ReviewRequestRow = typeof workReviewRequests.$inferSelect;

const target = (w: Pick<WorkRow, "id">) => `work:${w.id}`;
const writerOf = (r: Pick<NoteRow, "authorType" | "authorId">): Actor => ({ type: r.authorType, id: r.authorId });
const isOneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

// ---------------------------------------------------------------- who the caller is to the work

/** The accountable person of an actor (themselves, or an agent's owner) and, for an agent, its Library setting now. */
async function whoIs(db: Db | Tx, actor: Actor): Promise<{ owner: string; setting?: AgentLibrarySetting }> {
  if (actor.type === "user") return { owner: actor.id };
  const [a] = await db.select({ owner: agents.ownerUserId, setting: agents.libraryNotes }).from(agents).where(eq(agents.id, actor.id)).limit(1);
  if (!a) throw notFound();
  return { owner: a.owner, setting: a.setting as AgentLibrarySetting };
}

/** 403 when an agent's owner hasn't let it write notes and reviews on this work (owner decision 3). */
function agentMay(w: Pick<WorkRow, "stage">, setting: AgentLibrarySetting | undefined): void {
  if (setting === undefined) return;
  if (setting === "off") throw new HttpError(403, S.agentNotesOff);
  if (w.stage === "public" && setting !== "public") throw new HttpError(403, S.agentPublicOff);
}

/** On a room-stage work, the room's `comment` verb for anyone with a member row there (the author side may have none). */
async function roomVerb(ctx: Ctx, db: Db | Tx, found: WorkForReader): Promise<void> {
  if (found.work.stage !== "room" || !found.member) return;
  await assertCan(db, found.member, "comment", nowOf(ctx));
}

/** A note's or a review's standing: written by the author side, or by an agent of the work's accountable person. */
function standing(w: WorkRow, r: Pick<NoteRow, "authorType" | "authorId" | "authorOwnerId">): { byAuthor: boolean; ownAgent: boolean } {
  const byAuthor = isAuthorSide(w, writerOf(r));
  return { byAuthor, ownAgent: !byAuthor && r.authorType === "agent" && r.authorOwnerId === w.ownerUserId };
}

/** The version `rawN` of the work (404 "Version not found" for a number never published). */
async function versionOf(db: Db | Tx, w: WorkRow, rawN: unknown): Promise<VersionRow> {
  const n = typeof rawN === "number" ? rawN : /^[1-9][0-9]{0,5}$/.test(String(rawN)) ? Number(rawN) : 0;
  const [v] = n ? await db.select().from(workVersions).where(and(eq(workVersions.workId, w.id), eq(workVersions.n, n))).limit(1) : [];
  if (!v) throw new HttpError(404, S.versionNotFound);
  return v;
}

/** Notes and reviews go only on a live version of a live work (3.6's tombstones take none). */
const isLive = (w: WorkRow, v: VersionRow) => versionStatus(w, v) === "live";
/** A removed or erased work lists no notes or reviews at all (its tombstone carries nothing else). */
const shows = (w: WorkRow) => { const s = workStatus(w); return s === "live" || s === "withdrawn"; };

function textOf(raw: unknown, max: number, empty: string, long: string): string {
  if (typeof raw !== "string") throw new HttpError(400, empty);
  const t = raw.trim();
  if (isBlankText(t)) throw new HttpError(400, empty);
  if (t.length > max) throw new HttpError(400, long);
  refuseText(t);
  return t;
}

function verdictOf(raw: unknown): ReviewVerdict {
  if (!isOneOf(REVIEW_VERDICTS, raw)) throw new HttpError(400, S.verdictRule);
  return raw;
}

/** A buckets slot for a note or a reply (or an edit), a review, by person or agent. */
function noteSlot(ctx: Ctx, actor: Actor): Slot {
  return actor.type === "user"
    ? ctx.limits.hit(LIB_NOTE_PERSON, limitKey({ person: actor.id }))
    : ctx.limits.hit(LIB_NOTE_AGENT, limitKey({ agent: actor.id }));
}
function reviewSlot(ctx: Ctx, actor: Actor): Slot {
  return actor.type === "user"
    ? ctx.limits.hit(LIB_REVIEW_PERSON, limitKey({ person: actor.id }))
    : ctx.limits.hit(LIB_REVIEW_AGENT, limitKey({ agent: actor.id }));
}

/**
 * Inside a write's transaction, in the lock order: the room (room-stage works: FOR KEY SHARE, its deletion since the first
 * check is the work's 404), the agents (the writer, so its setting is read under the lock, and those it may notify),
 * then the works row FOR UPDATE and the caller's member row again, the room verb asked again. Returns the work as it now
 * stands for the caller, and the writer's setting.
 */
async function lockFor(
  ctx: Ctx, tx: Tx, actor: Actor, wid: unknown, roomId: string | null, notify: readonly Actor[],
): Promise<{ found: WorkForReader; setting?: AgentLibrarySetting }> {
  if (roomId) {
    try {
      await shareRoom(tx, roomId);
    } catch (e) {
      if (e instanceof HttpError && e.status === 404) throw notFound();
      throw e;
    }
  }
  const agentIds = [...new Set([...(actor.type === "agent" ? [actor.id] : []), ...notify.filter((a) => a.type === "agent").map((a) => a.id)])].sort();
  let setting: AgentLibrarySetting | undefined;
  if (agentIds.length) {
    const rows = await tx.select({ id: agents.id, setting: agents.libraryNotes }).from(agents)
      .where(inArray(agents.id, agentIds)).orderBy(asc(agents.id)).for("share");
    if (actor.type === "agent") setting = rows.find((r) => r.id === actor.id)?.setting as AgentLibrarySetting | undefined;
  }
  const found = await readable(tx, actor, wid, { lock: true });
  if (found.work.deletedAt) throw notFound();
  if (actor.type === "agent" && setting === undefined) throw notFound();
  await roomVerb(ctx, tx, found);
  return { found, ...(setting ? { setting } : {}) };
}

// ---------------------------------------------------------------- views

const workAuthorOf = (a: { type: "user" | "agent"; id: string; name: string; isAgent: boolean; ownerName?: string; gone?: boolean }): WorkAuthor => ({
  type: a.type, id: a.id, name: a.name, isAgent: a.isAgent, ...(a.ownerName !== undefined ? { ownerName: a.ownerName } : {}),
  ...(a.gone ? { gone: true as const } : {}),
});

async function writers(db: Db | Tx, rows: Pick<NoteRow, "authorType" | "authorId">[]): Promise<Map<string, WorkAuthor>> {
  const authors = await loadAuthors(db as Db, rows.map(writerOf));
  return new Map([...authors].map(([k, a]) => [k, workAuthorOf(a)]));
}

function postBase(w: WorkRow, r: NoteRow | ReviewRow, by: WorkAuthor, viewer: Actor) {
  const s = standing(w, r);
  return {
    id: r.id, workId: w.shortId, version: r.version, ...(r.replyTo ? { replyTo: r.replyTo } : {}), by,
    ...(s.ownAgent ? { ownAgent: true as const } : {}), ...(s.byAuthor ? { byAuthor: true as const } : {}),
    createdAt: r.createdAt.toISOString(), ...(r.editedAt && !r.deletedAt ? { editedAt: r.editedAt.toISOString() } : {}),
    ...(keyOf(writerOf(r)) === keyOf(viewer) ? { mine: true as const } : {}),
  };
}

export async function noteViews(db: Db | Tx, w: WorkRow, rows: NoteRow[], viewer: Actor): Promise<WorkNoteView[]> {
  const by = await writers(db, rows);
  return rows.map((r) => {
    const base = { ...postBase(w, r, by.get(keyOf(writerOf(r)))!, viewer), block: r.block };
    if (r.deletedAt) return { ...base, deleted: true as const };
    if (r.hiddenAt) return { ...base, hidden: { at: r.hiddenAt.toISOString() }, ...(base.mine ? { body: r.body } : {}) };
    return { ...base, body: r.body };
  });
}

export async function reviewViews(db: Db | Tx, w: WorkRow, rows: ReviewRow[], viewer: Actor): Promise<WorkReviewView[]> {
  const by = await writers(db, rows);
  return rows.map((r) => {
    const base = { ...postBase(w, r, by.get(keyOf(writerOf(r)))!, viewer), ...(r.verdict ? { verdict: r.verdict as ReviewVerdict } : {}) };
    return r.deletedAt ? { ...base, deleted: true as const } : { ...base, body: r.body };
  });
}

// ---------------------------------------------------------------- finding a note or a review for a reader

function rowsOf<R>(res: unknown): R[] {
  return ((res as { rows?: R[] }).rows ?? (res as R[])) as R[];
}

/** What a gate reads: the work's access columns and the reader's member row in its live room, all null when none. */
interface GateRow {
  author_type: "user" | "agent" | null; author_id: string | null; owner_user_id: string | null; stage: string | null;
  room_id: string | null; shared_at: string | Date | null; deleted_at: string | Date | null;
  m_type: "user" | "agent" | null; m_permissions: unknown; m_joined_at: string | Date | null;
}

/** canReadWork over a gate's row (false when the row names no work, or an erased one). */
function gateReads(g: GateRow | undefined, viewer: Actor): boolean {
  if (!g?.author_type || !g.author_id || !g.owner_user_id || !g.stage || g.deleted_at) return false;
  const perms = typeof g.m_permissions === "string" ? JSON.parse(g.m_permissions) : g.m_permissions;
  return canReadWork(
    {
      authorType: g.author_type, authorId: g.author_id, ownerUserId: g.owner_user_id, stage: g.stage, roomId: g.room_id,
      sharedAt: g.shared_at ? new Date(g.shared_at) : null,
    },
    viewer,
    g.m_type && g.m_joined_at ? { memberType: g.m_type, permissions: perms, joinedAt: new Date(g.m_joined_at) } : null,
  );
}

const NIL = "00000000-0000-0000-0000-000000000000";

/**
 * Reads 2 and 3 of every L2 gate, ALWAYS both, each by a constant key (the nil id when there is nothing to look up), so a
 * real key and the nil key cost the same index probe and return one row of the same shape (2026-12-04, the coordinator's
 * paired timing on a quiet box: the first gate was one statement whose joins hung off the found row, and Postgres skips
 * a join whose key is null, so an unknown id skipped three probes a real one made: a request between two others answered
 * slower in 0.79, 0.74 and 0.77 of pairs). 2: the work's access columns. 3: my member row in its room, kept only while the
 * room is live. The shape copies access.ts workGateForReader (L1a's fix).
 */
async function workGateById(db: Db | Tx, viewer: Actor, workId: string | null): Promise<GateRow> {
  const [w] = rowsOf<Pick<GateRow, "author_type" | "author_id" | "owner_user_id" | "stage" | "room_id" | "shared_at" | "deleted_at">>(await db.execute(sql`
    select w.author_type, w.author_id, w.owner_user_id, w.stage, w.room_id, w.shared_at, w.deleted_at
    from (values (1)) as one(x) left join works w on w.id = ${workId ?? NIL}::uuid`));
  const [m] = rowsOf<Pick<GateRow, "m_type" | "m_permissions" | "m_joined_at"> & { live: boolean | null }>(await db.execute(sql`
    select r.deleted_at is null and r.id is not null as live, rm.member_type as m_type, rm.permissions as m_permissions, rm.joined_at as m_joined_at
    from (values (1)) as one(x)
    left join rooms r on r.id = ${w?.room_id ?? NIL}::uuid
    left join room_members rm on rm.room_id = ${w?.room_id ?? NIL}::uuid and rm.member_type = ${viewer.type} and rm.member_id = ${viewer.id}::uuid`));
  const keep = !!m?.live;
  return {
    author_type: w?.author_type ?? null, author_id: w?.author_id ?? null, owner_user_id: w?.owner_user_id ?? null, stage: w?.stage ?? null,
    room_id: w?.room_id ?? null, shared_at: w?.shared_at ?? null, deleted_at: w?.deleted_at ?? null,
    m_type: keep ? m!.m_type : null, m_permissions: keep ? m!.m_permissions : null, m_joined_at: keep ? m!.m_joined_at : null,
  };
}

/**
 * Read 1 of a gate by uuid: ONE row for every id, the first row AT OR AFTER the id in the primary key (else the first of
 * all), so an unknown id fetches a neighbour exactly as a real one fetches itself (an index hit and a heap fetch cost
 * about 40 us more than a miss on PGlite: L1a's gate, access.ts workGateForReader, does the same). `hit` says whether it
 * is the one asked for; a neighbour's columns are only ever used to make the same reads, never to decide or answer.
 */
async function rowAtOrAfter<R extends { id: string }>(db: Db | Tx, table: string, columns: string, id: string): Promise<{ row?: R; hit: boolean }> {
  const T = sql.raw(table);
  const C = sql.raw(columns);
  const [row] = rowsOf<R>(await db.execute(sql`
    (select ${C} from ${T} where id >= ${id}::uuid order by id limit 1)
    union all
    (select ${C} from ${T} order by id limit 1)
    limit 1`));
  return { ...(row ? { row } : {}), hit: !!row && row.id === id };
}

/**
 * The 404 twins' gate for a note or a review by id: read 1 (rowAtOrAfter), then workGateById on that row's work (a real
 * work's reads whether or not the row is the one asked for), decided in code. Only a reader who passes pays for the full
 * rows. Before 2026-12-04 a hidden note read the note and the whole works row (its draft) where an unknown id read
 * neither.
 */
async function postGate(db: Db | Tx, viewer: Actor, id: string, table: "work_notes" | "work_reviews"): Promise<boolean> {
  const { row, hit } = await rowAtOrAfter<{ id: string; work_id: string }>(db, table, "id, work_id", id);
  const g = await workGateById(db, viewer, row?.work_id ?? null);
  return hit && gateReads(g, viewer);
}

/**
 * The one read of a note (or review) by id for a reader: the gate above (one fixed statement, the same for an unknown id
 * and one the reader may not read; a malformed id makes none), then, for a reader who passes, the row and the whole work.
 * 404 `missing` for an unknown id and one the reader may not read alike.
 */
async function postForReader<T extends NoteRow | ReviewRow>(
  db: Db | Tx, viewer: Actor, rawId: unknown, table: typeof workNotes | typeof workReviews, missing: string,
): Promise<{ row: T; found: WorkForReader }> {
  const id = canonId(rawId);
  if (!isUuid(id) || !(await postGate(db, viewer, id, table === workNotes ? "work_notes" : "work_reviews"))) throw new HttpError(404, missing);
  const [row] = await db.select().from(table as typeof workNotes).where(eq((table as typeof workNotes).id, id)).limit(1);
  const workId = (row as T | undefined)?.workId;
  if (!row || !workId) throw new HttpError(404, missing);
  const [w] = await db
    .select({ work: works, room: { id: rooms.id, name: rooms.name, settings: rooms.settings }, member: roomMembers })
    .from(works)
    .leftJoin(rooms, and(eq(rooms.id, works.roomId), sql`${rooms.deletedAt} is null`))
    .leftJoin(roomMembers, and(eq(roomMembers.roomId, rooms.id), eq(roomMembers.memberType, viewer.type), eq(roomMembers.memberId, viewer.id)))
    .where(eq(works.id, workId))
    .limit(1);
  if (!row || !w) throw new HttpError(404, missing);
  const found: WorkForReader = { work: w.work, room: w.room?.id ? w.room : null, member: w.member?.roomId ? w.member : null };
  if (!canReadWork(found.work, viewer, found.member) || found.work.deletedAt) throw new HttpError(404, missing);
  return { row: row as T, found };
}

const noteForReader = (db: Db | Tx, viewer: Actor, id: unknown) => postForReader<NoteRow>(db, viewer, id, workNotes, S.noteNotFound);
const reviewForReader = (db: Db | Tx, viewer: Actor, id: unknown) => postForReader<ReviewRow>(db, viewer, id, workReviews, S.reviewNotFound);

// ---------------------------------------------------------------- notes

/** GET /works/:wid/versions/:n/notes: the version's notes and replies, oldest first, and the earlier versions' counts. */
export async function listNotes(ctx: Ctx, viewer: Actor, wid: string, rawN: string): Promise<WorkNotesPage> {
  const { work } = await readable(ctx.db, viewer, wid);
  const v = await versionOf(ctx.db, work, rawN);
  if (!shows(work)) return { workId: work.shortId, version: v.n, notes: [], earlier: [], ...noticeFor(viewer) };
  const rows = await ctx.db.select().from(workNotes)
    .where(and(eq(workNotes.workId, work.id), eq(workNotes.version, v.n)))
    .orderBy(asc(workNotes.createdAt), asc(workNotes.id)).limit(LIBRARY_LIMITS.notesPageMax);
  const earlier = await ctx.db
    .select({ version: workNotes.version, notes: sql<number>`count(*)::int` })
    .from(workNotes)
    .where(and(eq(workNotes.workId, work.id), lt(workNotes.version, v.n), isNull(workNotes.deletedAt), isNull(workNotes.hiddenAt)))
    .groupBy(workNotes.version).orderBy(desc(workNotes.version));
  return { workId: work.shortId, version: v.n, notes: await noteViews(ctx.db, work, rows, viewer), earlier, ...noticeFor(viewer) };
}

/** The 403s every new note, review or reply asks, before any value: the agent's setting and the room's verb. */
async function mayWrite(ctx: Ctx, actor: Actor, found: WorkForReader): Promise<void> {
  const me = await whoIs(ctx.db, actor);
  agentMay(found.work, me.setting);
  await roomVerb(ctx, ctx.db, found);
}

/** The owner of the work's author when the author is an agent, else the author: who gets a note's or a review's notice. */
const workAuthor = (w: WorkRow): Actor => ({ type: w.authorType, id: w.authorId });

interface Written<T> { row: T; created: NotificationRow[] }

/** POST /works/:wid/versions/:n/notes {block, body}: a new margin note (201). The author side never starts one. */
export async function addNote(ctx: Ctx, actor: Actor, wid: string, rawN: string, req: AddNoteRequest, meta: RequestMeta): Promise<WorkNoteView> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  const v = await versionOf(ctx.db, pre.work, rawN);
  if (isAuthorSide(pre.work, actor)) throw new HttpError(403, S.ownWork);
  await mayWrite(ctx, actor, pre);
  // Security review B-01: the note is counted before the version's body is split (a refused note is refunded below).
  const slot: Slot = noteSlot(ctx, actor);
  let out: Written<NoteRow>;
  const author = workAuthor(pre.work);
  try {
    const block = typeof req.block === "string" ? req.block.trim().toLowerCase() : "";
    if (!paragraphIds(v.body).includes(block)) throw new HttpError(400, S.blockUnknown);
    const body = textOf(req.body, LIBRARY_LIMITS.noteMax, S.noteEmpty, S.marginNoteLong);
    out = await ctx.db.transaction(async (tx) => {
      const { found, setting } = await lockFor(ctx, tx, actor, wid, pre.work.stage === "room" ? pre.work.roomId : null, [author]);
      const w = found.work;
      agentMay(w, setting);
      if (isAuthorSide(w, actor)) throw new HttpError(403, S.ownWork);
      const [now] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, w.id), eq(workVersions.n, v.n))).limit(1);
      if (!now || !isLive(w, now)) throw new HttpError(409, S.versionNotLive);
      const me = await whoIs(tx, actor);
      const [row] = await tx.insert(workNotes).values({
        workId: w.id, version: v.n, block, authorType: actor.type, authorId: actor.id, authorOwnerId: me.owner, body, createdAt: stamp(ctx),
      }).returning();
      const { created } = await addressMembers(tx, ctx, actor, keyOf(author) === keyOf(actor) ? [] : [author], {
        kind: "library.note", payload: { workId: w.id, noteId: row.id },
      });
      await audit(tx, ctx, actor, "work.note", meta, undefined, target(w));
      return { row, created };
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, out.created);
  return (await noteViews(ctx.db, pre.work, [out.row], actor))[0];
}

/** POST /work-notes/:id/replies {body}: a reply in a note's thread (flat: a reply to a reply goes under the first note). */
export async function replyToNote(ctx: Ctx, actor: Actor, noteId: string, req: { body?: unknown }, meta: RequestMeta): Promise<WorkNoteView> {
  const { row: parent, found: pre } = await noteForReader(ctx.db, actor, noteId);
  let root = parent;
  if (parent.replyTo) [root] = await ctx.db.select().from(workNotes).where(eq(workNotes.id, parent.replyTo)).limit(1);
  await mayWrite(ctx, actor, pre);
  const body = textOf(req.body, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong);
  const to = writerOf(root);
  const slot: Slot = noteSlot(ctx, actor);
  let out: Written<NoteRow>;
  try {
    out = await ctx.db.transaction(async (tx) => {
      const { found, setting } = await lockFor(ctx, tx, actor, pre.work.shortId, pre.work.stage === "room" ? pre.work.roomId : null, [to]);
      const w = found.work;
      agentMay(w, setting);
      const [r] = await tx.select().from(workNotes).where(eq(workNotes.id, root.id)).limit(1);
      if (!r || r.deletedAt) throw new HttpError(409, S.noteDeleted);
      const [v] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, w.id), eq(workVersions.n, r.version))).limit(1);
      if (!v || !isLive(w, v)) throw new HttpError(409, S.versionNotLive);
      const me = await whoIs(tx, actor);
      const [row] = await tx.insert(workNotes).values({
        workId: w.id, version: r.version, block: r.block, replyTo: r.id, authorType: actor.type, authorId: actor.id, authorOwnerId: me.owner,
        body, createdAt: stamp(ctx),
      }).returning();
      const { created } = await addressMembers(tx, ctx, actor, keyOf(to) === keyOf(actor) ? [] : [to], {
        kind: "library.reply", payload: { workId: w.id, noteId: row.id },
      });
      await audit(tx, ctx, actor, "work.note", meta, undefined, target(w));
      return { row, created };
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, out.created);
  return (await noteViews(ctx.db, pre.work, [out.row], actor))[0];
}

/** PATCH /work-notes/:id {body}: the writer edits their note (the same text writes nothing). */
export async function editNote(ctx: Ctx, actor: Actor, noteId: string, req: { body?: unknown }, meta: RequestMeta): Promise<WorkNoteView> {
  const { row: pre, found } = await noteForReader(ctx.db, actor, noteId);
  if (keyOf(writerOf(pre)) !== keyOf(actor)) throw new HttpError(403, S.onlyYourNote);
  await mayWrite(ctx, actor, found);
  const body = textOf(req.body, LIBRARY_LIMITS.noteMax, pre.replyTo ? S.replyEmpty : S.noteEmpty, pre.replyTo ? S.replyLong : S.marginNoteLong);
  const slot: Slot = noteSlot(ctx, actor);
  let row: NoteRow;
  try {
    row = await ctx.db.transaction(async (tx) => {
      const { found: now, setting } = await lockFor(ctx, tx, actor, found.work.shortId, found.work.stage === "room" ? found.work.roomId : null, []);
      agentMay(now.work, setting);
      const [r] = await tx.select().from(workNotes).where(eq(workNotes.id, pre.id)).limit(1);
      if (!r || r.deletedAt) throw new HttpError(409, S.noteDeleted);
      const [v] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, now.work.id), eq(workVersions.n, r.version))).limit(1);
      if (!v || !isLive(now.work, v)) throw new HttpError(409, S.versionNotLive);
      if (r.body === body) return r;
      const [next] = await tx.update(workNotes).set({ body, editedAt: stamp(ctx) }).where(eq(workNotes.id, r.id)).returning();
      await audit(tx, ctx, actor, "work.note.edit", meta, undefined, target(now.work));
      return next;
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  return (await noteViews(ctx.db, found.work, [row], actor))[0];
}

/** DELETE /work-notes/:id: the writer takes their note back (a tombstone keeps the thread). No verb: always allowed. */
export async function deleteNote(ctx: Ctx, actor: Actor, noteId: string, meta: RequestMeta): Promise<void> {
  const { row: pre, found } = await noteForReader(ctx.db, actor, noteId);
  if (keyOf(writerOf(pre)) !== keyOf(actor)) throw new HttpError(403, S.onlyYourNote);
  if (pre.deletedAt) return;
  await ctx.db.transaction(async (tx) => {
    const rows = await tx.update(workNotes).set({ body: "", deletedAt: stamp(ctx) })
      .where(and(eq(workNotes.id, pre.id), isNull(workNotes.deletedAt))).returning({ id: workNotes.id });
    if (rows.length) await audit(tx, ctx, actor, "work.note.delete", meta, undefined, target(found.work));
  });
}

/** POST /work-notes/:id/hide: the work's author (a person: the author, or an agent author's owner) hides a note. */
export async function hideNote(ctx: Ctx, actor: Actor, noteId: string, meta: RequestMeta): Promise<WorkNoteView> {
  const { row: pre, found } = await noteForReader(ctx.db, actor, noteId);
  if (actor.type !== "user" || !isAuthorSide(found.work, actor)) throw new HttpError(403, S.onlyAuthorHides);
  if (pre.deletedAt) throw new HttpError(409, S.noteDeleted);
  const row = await ctx.db.transaction(async (tx) => {
    const [next] = await tx.update(workNotes).set({ hiddenAt: stamp(ctx), hiddenBy: actor.id })
      .where(and(eq(workNotes.id, pre.id), isNull(workNotes.hiddenAt), isNull(workNotes.deletedAt))).returning();
    if (!next) return pre;
    await audit(tx, ctx, actor, "work.note.hide", meta, undefined, target(found.work));
    return next;
  });
  return (await noteViews(ctx.db, found.work, [row], actor))[0];
}

/** POST /work-notes/:id/unhide: the work's author side person, or a site admin who can read the work. */
export async function unhideNote(ctx: Ctx, actor: Actor, noteId: string, meta: RequestMeta): Promise<WorkNoteView> {
  const { row: pre, found } = await noteForReader(ctx.db, actor, noteId);
  let may = actor.type === "user" && isAuthorSide(found.work, actor);
  if (!may && actor.type === "user") {
    const [u] = await ctx.db.select({ admin: users.isSiteAdmin }).from(users).where(eq(users.id, actor.id)).limit(1);
    may = !!u?.admin;
  }
  if (!may) throw new HttpError(403, S.unhideRights);
  const row = await ctx.db.transaction(async (tx) => {
    const [next] = await tx.update(workNotes).set({ hiddenAt: null, hiddenBy: null })
      .where(and(eq(workNotes.id, pre.id), sql`${workNotes.hiddenAt} is not null`)).returning();
    if (!next) return pre;
    await audit(tx, ctx, actor, "work.note.unhide", meta, undefined, target(found.work));
    return next;
  });
  return (await noteViews(ctx.db, found.work, [row], actor))[0];
}

// ---------------------------------------------------------------- reviews

/** GET /works/:wid/reviews: every version's reviews (newest first) with their replies (oldest first), and the counts. */
export async function listReviews(ctx: Ctx, viewer: Actor, wid: string): Promise<WorkReviewsPage> {
  const { work } = await readable(ctx.db, viewer, wid);
  if (!shows(work)) return { workId: work.shortId, counts: { people: 0, agents: 0, ownAgents: 0 }, reviews: [], ...noticeFor(viewer) };
  const rows = await ctx.db.select().from(workReviews).where(eq(workReviews.workId, work.id))
    .orderBy(asc(workReviews.createdAt), asc(workReviews.id)).limit(2_000);
  const tops = rows.filter((r) => !r.replyTo).reverse();
  const replies = rows.filter((r) => r.replyTo);
  return {
    workId: work.shortId,
    counts: await reviewCountsOf(ctx.db, work),
    reviews: await reviewViews(ctx.db, work, [...tops, ...replies], viewer),
    ...noticeFor(viewer),
  };
}

/** POST /works/:wid/versions/:n/reviews {verdict, body}: a review of one version (201). One live review per writer each. */
export async function addReview(ctx: Ctx, actor: Actor, wid: string, rawN: string, req: AddReviewRequest, meta: RequestMeta): Promise<WorkReviewView> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  const v = await versionOf(ctx.db, pre.work, rawN);
  if (isAuthorSide(pre.work, actor)) throw new HttpError(403, S.ownWork);
  await mayWrite(ctx, actor, pre);
  const verdict = verdictOf(req.verdict);
  const body = textOf(req.body, LIBRARY_LIMITS.reviewMax, S.reviewEmpty, S.reviewLong);
  const author = workAuthor(pre.work);
  const slot: Slot = reviewSlot(ctx, actor);
  let out: Written<ReviewRow>;
  try {
    out = await ctx.db.transaction(async (tx) => {
      const { found, setting } = await lockFor(ctx, tx, actor, wid, pre.work.stage === "room" ? pre.work.roomId : null, [author]);
      const w = found.work;
      agentMay(w, setting);
      if (isAuthorSide(w, actor)) throw new HttpError(403, S.ownWork);
      const [now] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, w.id), eq(workVersions.n, v.n))).limit(1);
      if (!now || !isLive(w, now)) throw new HttpError(409, S.versionNotLive);
      const [mine] = await tx.select({ id: workReviews.id }).from(workReviews).where(and(
        eq(workReviews.workId, w.id), eq(workReviews.version, v.n), eq(workReviews.authorType, actor.type), eq(workReviews.authorId, actor.id),
        isNull(workReviews.replyTo), isNull(workReviews.deletedAt),
      )).limit(1);
      if (mine) throw new HttpError(409, S.alreadyReviewed);
      const me = await whoIs(tx, actor);
      const [row] = await tx.insert(workReviews).values({
        workId: w.id, version: v.n, verdict, authorType: actor.type, authorId: actor.id, authorOwnerId: me.owner, body, createdAt: stamp(ctx),
      }).returning();
      // A request to this member for this work is answered.
      await tx.update(workReviewRequests).set({ state: "reviewed", closedAt: stamp(ctx) }).where(and(
        eq(workReviewRequests.workId, w.id), eq(workReviewRequests.memberType, actor.type), eq(workReviewRequests.memberId, actor.id),
        eq(workReviewRequests.state, "waiting"),
      ));
      const { created } = await addressMembers(tx, ctx, actor, [author], { kind: "library.review", payload: { workId: w.id, reviewId: row.id } });
      await audit(tx, ctx, actor, "work.review", meta, undefined, target(w));
      return { row, created };
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, out.created);
  return (await reviewViews(ctx.db, pre.work, [out.row], actor))[0];
}

/** POST /work-reviews/:id/replies {body}: a reply in a review's thread (flat; the author side may reply). */
export async function replyToReview(ctx: Ctx, actor: Actor, reviewId: string, req: { body?: unknown }, meta: RequestMeta): Promise<WorkReviewView> {
  const { row: parent, found: pre } = await reviewForReader(ctx.db, actor, reviewId);
  let root = parent;
  if (parent.replyTo) [root] = await ctx.db.select().from(workReviews).where(eq(workReviews.id, parent.replyTo)).limit(1);
  await mayWrite(ctx, actor, pre);
  const body = textOf(req.body, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong);
  const to = writerOf(root);
  const slot: Slot = noteSlot(ctx, actor);
  let out: Written<ReviewRow>;
  try {
    out = await ctx.db.transaction(async (tx) => {
      const { found, setting } = await lockFor(ctx, tx, actor, pre.work.shortId, pre.work.stage === "room" ? pre.work.roomId : null, [to]);
      const w = found.work;
      agentMay(w, setting);
      const [r] = await tx.select().from(workReviews).where(eq(workReviews.id, root.id)).limit(1);
      if (!r || r.deletedAt) throw new HttpError(409, S.reviewDeleted);
      const [v] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, w.id), eq(workVersions.n, r.version))).limit(1);
      if (!v || !isLive(w, v)) throw new HttpError(409, S.versionNotLive);
      const me = await whoIs(tx, actor);
      const [row] = await tx.insert(workReviews).values({
        workId: w.id, version: r.version, replyTo: r.id, authorType: actor.type, authorId: actor.id, authorOwnerId: me.owner, body, createdAt: stamp(ctx),
      }).returning();
      const { created } = await addressMembers(tx, ctx, actor, keyOf(to) === keyOf(actor) ? [] : [to], {
        kind: "library.reply", payload: { workId: w.id, reviewId: row.id },
      });
      await audit(tx, ctx, actor, "work.review", meta, undefined, target(w));
      return { row, created };
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, out.created);
  return (await reviewViews(ctx.db, pre.work, [out.row], actor))[0];
}

/** PATCH /work-reviews/:id {verdict?, body?}: the writer edits (a reply has no verdict). */
export async function editReview(
  ctx: Ctx, actor: Actor, reviewId: string, req: { verdict?: unknown; body?: unknown }, meta: RequestMeta,
): Promise<WorkReviewView> {
  const { row: pre, found } = await reviewForReader(ctx.db, actor, reviewId);
  if (keyOf(writerOf(pre)) !== keyOf(actor)) throw new HttpError(403, S.onlyYourReview);
  await mayWrite(ctx, actor, found);
  const patch: { verdict?: ReviewVerdict; body?: string } = {};
  if (req.verdict !== undefined) {
    if (pre.replyTo) throw new HttpError(400, S.verdictRule);
    patch.verdict = verdictOf(req.verdict);
  }
  if (req.body !== undefined) {
    patch.body = pre.replyTo
      ? textOf(req.body, LIBRARY_LIMITS.noteMax, S.replyEmpty, S.replyLong)
      : textOf(req.body, LIBRARY_LIMITS.reviewMax, S.reviewEmpty, S.reviewLong);
  }
  const slot: Slot = noteSlot(ctx, actor);
  let row: ReviewRow;
  try {
    row = await ctx.db.transaction(async (tx) => {
      const { found: now, setting } = await lockFor(ctx, tx, actor, found.work.shortId, found.work.stage === "room" ? found.work.roomId : null, []);
      agentMay(now.work, setting);
      const [r] = await tx.select().from(workReviews).where(eq(workReviews.id, pre.id)).limit(1);
      if (!r || r.deletedAt) throw new HttpError(409, S.reviewDeleted);
      const [v] = await tx.select().from(workVersions).where(and(eq(workVersions.workId, now.work.id), eq(workVersions.n, r.version))).limit(1);
      if (!v || !isLive(now.work, v)) throw new HttpError(409, S.versionNotLive);
      if ((patch.body === undefined || patch.body === r.body) && (patch.verdict === undefined || patch.verdict === r.verdict)) return r;
      const [next] = await tx.update(workReviews).set({ ...patch, editedAt: stamp(ctx) }).where(eq(workReviews.id, r.id)).returning();
      await audit(tx, ctx, actor, "work.review.edit", meta, undefined, target(now.work));
      return next;
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  return (await reviewViews(ctx.db, found.work, [row], actor))[0];
}

/** DELETE /work-reviews/:id: the writer takes it back (a tombstone keeps the thread; the counts drop it). */
export async function deleteReview(ctx: Ctx, actor: Actor, reviewId: string, meta: RequestMeta): Promise<void> {
  const { row: pre, found } = await reviewForReader(ctx.db, actor, reviewId);
  if (keyOf(writerOf(pre)) !== keyOf(actor)) throw new HttpError(403, S.onlyYourReview);
  if (pre.deletedAt) return;
  await ctx.db.transaction(async (tx) => {
    const rows = await tx.update(workReviews).set({ body: "", deletedAt: stamp(ctx) })
      .where(and(eq(workReviews.id, pre.id), isNull(workReviews.deletedAt))).returning({ id: workReviews.id });
    if (rows.length) await audit(tx, ctx, actor, "work.review.delete", meta, undefined, target(found.work));
  });
}

// ---------------------------------------------------------------- review requests

async function requestViews(db: Db | Tx, w: WorkRow, rows: ReviewRequestRow[]): Promise<ReviewRequestView[]> {
  const members = await writers(db, rows.map((r) => ({ authorType: r.memberType, authorId: r.memberId })));
  const askers = [...new Set(rows.map((r) => r.askedBy))];
  const names = new Map(askers.length
    ? (await db.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, askers))).map((u) => [u.id, u.name])
    : []);
  return rows.map((r) => ({
    id: r.id, workId: w.shortId, version: r.version, member: members.get(`${r.memberType}:${r.memberId}`)!,
    askedBy: { id: r.askedBy, name: names.get(r.askedBy) ?? "(gone)" }, createdAt: r.createdAt.toISOString(),
    state: r.state as ReviewRequestState, ...(r.closedAt ? { closedAt: r.closedAt.toISOString() } : {}),
  }));
}

/** The newest live version of a work (what a request asks about), or undefined. */
async function newestLive(db: Db | Tx, w: WorkRow): Promise<VersionRow | undefined> {
  const vs = await db.select().from(workVersions).where(eq(workVersions.workId, w.id)).orderBy(desc(workVersions.n));
  return vs.find((v) => isLive(w, v));
}

/** May this member read the work, and (an agent) write notes and reviews on it? `rm`: their member row in its room. */
async function memberStanding(
  db: Db | Tx, w: WorkRow, m: Actor,
): Promise<{ reads: boolean; agentOff: boolean }> {
  const [rm] = w.stage === "room" && w.roomId
    ? await db.select().from(roomMembers).innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
      .where(and(eq(roomMembers.roomId, w.roomId), eq(roomMembers.memberType, m.type), eq(roomMembers.memberId, m.id))).limit(1)
    : [];
  const reads = canReadWork(w, m, (rm?.room_members as MemberRow | undefined) ?? null);
  let agentOff = false;
  if (m.type === "agent") {
    const [a] = await db.select({ setting: agents.libraryNotes }).from(agents).where(eq(agents.id, m.id)).limit(1);
    const s = a?.setting as AgentLibrarySetting | undefined;
    agentOff = !s || s === "off" || (w.stage === "public" && s !== "public");
  }
  return { reads, agentOff };
}

/**
 * Whom the author may ask (the picker): on a room-stage work its room's members who may read it; on a public work the
 * people and agents of the asker's group rooms; never the author side; an agent only while its owner's setting reaches
 * this work; nobody with a request already waiting. Sorted by name, at most requestCandidatesMax.
 */
async function candidatesFor(ctx: Ctx, asker: Actor, w: WorkRow): Promise<WorkAuthor[]> {
  const roomIds = w.stage === "room" ? (w.roomId ? [w.roomId] : []) : await viewerGroupRooms(ctx, asker);
  if (!roomIds.length) return [];
  const rows = await ctx.db.selectDistinct({ type: roomMembers.memberType, id: roomMembers.memberId, permissions: roomMembers.permissions, joinedAt: roomMembers.joinedAt, roomId: roomMembers.roomId })
    .from(roomMembers).innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(inArray(roomMembers.roomId, roomIds));
  const waiting = new Set((await ctx.db.select({ t: workReviewRequests.memberType, id: workReviewRequests.memberId }).from(workReviewRequests)
    .where(and(eq(workReviewRequests.workId, w.id), eq(workReviewRequests.state, "waiting")))).map((r) => `${r.t}:${r.id}`));
  const agentIds = [...new Set(rows.filter((r) => r.type === "agent").map((r) => r.id))];
  const settings = new Map(agentIds.length
    ? (await ctx.db.select({ id: agents.id, s: agents.libraryNotes, status: agents.status }).from(agents).where(inArray(agents.id, agentIds)))
      .filter((a) => a.status !== "deleted").map((a) => [a.id, a.s as AgentLibrarySetting])
    : []);
  const seen = new Set<string>();
  const picks: Actor[] = [];
  for (const r of rows) {
    const who: Actor = { type: r.type, id: r.id };
    const k = keyOf(who);
    if (seen.has(k) || waiting.has(k) || isAuthorSide(w, who)) continue;
    if (r.type === "agent") {
      const s = settings.get(r.id);
      if (!s || s === "off" || (w.stage === "public" && s !== "public")) continue;
      if (w.stage === "room") {
        const scope = scopeOf((r.permissions as Record<string, unknown> | null)?.scope);
        const shows = scope === "full" || (scope === "since_join" && !!w.sharedAt && w.sharedAt.getTime() >= new Date(r.joinedAt).getTime());
        if (!shows) continue;
      }
    }
    seen.add(k);
    picks.push(who);
  }
  const named = await writers(ctx.db, picks.map((p) => ({ authorType: p.type, authorId: p.id })));
  return [...named.values()].filter((a) => !a.gone)
    .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)).slice(0, LIBRARY_LIMITS.requestCandidatesMax);
}

/** The rooms among `roomIds` that `member` is in (live rooms only), in ascending id. */
async function roomsWithMember(db: Db | Tx, roomIds: readonly string[], member: Actor): Promise<string[]> {
  if (!roomIds.length) return [];
  const rows = await db.select({ id: roomMembers.roomId }).from(roomMembers)
    .innerJoin(rooms, and(eq(rooms.id, roomMembers.roomId), isNull(rooms.deletedAt)))
    .where(and(inArray(roomMembers.roomId, [...roomIds]), eq(roomMembers.memberType, member.type), eq(roomMembers.memberId, member.id)))
    .orderBy(asc(roomMembers.roomId));
  return [...new Set(rows.map((r) => r.id))];
}

/** GET /works/:wid/review-requests: the author side every request (and a person whom they may ask); others theirs. */
export async function listReviewRequests(ctx: Ctx, viewer: Actor, wid: string): Promise<ReviewRequestsPage> {
  const { work } = await readable(ctx.db, viewer, wid);
  const side = isAuthorSide(work, viewer);
  const rows = await ctx.db.select().from(workReviewRequests).where(and(
    eq(workReviewRequests.workId, work.id),
    side ? undefined : and(eq(workReviewRequests.memberType, viewer.type), eq(workReviewRequests.memberId, viewer.id)),
  )).orderBy(desc(workReviewRequests.createdAt), desc(workReviewRequests.id)).limit(200);
  const candidates = side && viewer.type === "user" && shows(work) && work.latestVersion > 0 ? await candidatesFor(ctx, viewer, work) : undefined;
  return { requests: await requestViews(ctx.db, work, rows), ...(candidates ? { candidates } : {}), ...noticeFor(viewer) };
}

/**
 * POST /works/:wid/review-requests {member} (people only: agents never send them, 3.4). The author side asks a member it
 * shares a room with (else the one 404 "Member not found"); the member must already be able to read the work (a request
 * never widens anyone's view) and, an agent, be allowed by its owner to review it. 201 the request; the member's bell.
 */
export async function askForReview(ctx: Ctx, actor: Actor, wid: string, req: AskReviewRequest, meta: RequestMeta): Promise<ReviewRequestView> {
  const pre = await readable(ctx.db, actor, wid);
  if (pre.work.deletedAt) throw notFound();
  if (!isAuthorSide(pre.work, actor)) throw new HttpError(403, S.onlyAuthor);
  const m = req.member as { type?: unknown; id?: unknown } | undefined;
  if (!m || typeof m !== "object" || (m.type !== "user" && m.type !== "agent") || typeof m.id !== "string") throw new HttpError(400, S.memberShape);
  const member: Actor = { type: m.type, id: canonId(m.id) };
  if (isAuthorSide(pre.work, member)) throw new HttpError(400, S.requestOwn);
  // Whom the asker may reach: someone they share a group room with (the same reads for an id that names nobody).
  const myRooms = await viewerGroupRooms(ctx, actor);
  const shares = isUuid(member.id) && await inAnyRoom(ctx, myRooms, member.type, member.id);
  const [alive] = isUuid(member.id)
    ? member.type === "user"
      ? await ctx.db.select({ id: users.id }).from(users).where(eq(users.id, member.id)).limit(1)
      : await ctx.db.select({ id: agents.id }).from(agents).where(and(eq(agents.id, member.id), sql`${agents.status} <> 'deleted'`)).limit(1)
    : [];
  // Review B-16 (2026-12-06): someone who blocked the asker (or whose owner did) reads as nobody, as an assignment does
  // (boards/assignees.ts): asked for every id, so a block costs what a stranger costs. The one writer asks again below.
  const reachable = await canNotify(ctx.db, actor, member, "library.review_request");
  if (!shares || !alive || !reachable) throw new HttpError(404, S.memberNotFound);
  // MOD-CONTROLS-SPEC (the coordinator's decision at the merge, 2026-12-05): a request to a member of a room I'm muted in
  // is speech into that room: 403 in the mute's words. Asked only after the 404 above, so an id that names nobody (or
  // nobody I share a room with) reads exactly what it read before; again under the rooms' KEY SHARE in the write.
  const sharedRooms = await roomsWithMember(ctx.db, myRooms, member);
  await assertNotMutedInAny(ctx.db, sharedRooms, actor, nowOf(ctx));
  const st = await memberStanding(ctx.db, pre.work, member);
  if (!st.reads) throw new HttpError(403, member.type === "agent" ? S.requestAgentCantRead : S.requestPersonCantRead);
  if (st.agentOff) throw new HttpError(403, S.requestAgentOff);
  const slot: Slot = ctx.limits.hit(LIB_REQUEST_PERSON, limitKey({ person: actor.id }));
  let out: Written<ReviewRequestRow>;
  try {
    out = await ctx.db.transaction(async (tx) => {
      // MC: the shared rooms FOR KEY SHARE first (LOCK ORDER step 1, ascending id, one statement), then the mute again: a
      // mute takes its room FOR UPDATE, so one that committed since the check above is seen here and none commits meanwhile.
      if (sharedRooms.length) {
        await tx.select({ id: rooms.id }).from(rooms).where(inArray(rooms.id, sharedRooms)).orderBy(asc(rooms.id)).for("key share");
        await assertNotMutedInAny(tx, sharedRooms, actor, nowOf(ctx));
      }
      if (member.type === "agent") await tx.select({ id: agents.id }).from(agents).where(eq(agents.id, member.id)).for("key share");
      const { work: w } = await readable(tx, actor, wid, { lock: true });
      const v = await newestLive(tx, w);
      if (!v || workStatus(w) !== "live") throw new HttpError(409, S.versionNotLive);
      const [waiting] = await tx.select({ id: workReviewRequests.id }).from(workReviewRequests).where(and(
        eq(workReviewRequests.workId, w.id), eq(workReviewRequests.memberType, member.type), eq(workReviewRequests.memberId, member.id),
        eq(workReviewRequests.state, "waiting"),
      )).limit(1);
      if (waiting) throw new HttpError(409, S.requestWaiting);
      const [row] = await tx.insert(workReviewRequests).values({
        workId: w.id, version: v.n, askedBy: actor.id, memberType: member.type, memberId: member.id, createdAt: stamp(ctx),
      }).returning();
      const { written, created } = await addressMembers(tx, ctx, actor, [member], { kind: "library.review_request", payload: { workId: w.id, requestId: row.id } });
      if (!written.length) throw new HttpError(404, S.memberNotFound); // a block that committed since the check: nothing is written
      await audit(tx, ctx, actor, "work.review_request", meta, undefined, target(w));
      return { row, created };
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  await publishCreated(ctx, out.created);
  return (await requestViews(ctx.db, pre.work, [out.row]))[0];
}

/** DELETE /review-requests/:id: the asker cancels it, the asked member declines it (a closed one is 409). */
export async function closeReviewRequest(ctx: Ctx, actor: Actor, rawId: string, meta: RequestMeta): Promise<void> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, S.reviewRequestNotFound);
  // The twins' gate (2026-12-04): read 1 (rowAtOrAfter: the request, or its neighbour when the id names nothing), then
  // ALWAYS workGateById on that row's work, so a request between two others, one to me on a work I can no longer read,
  // and an unknown id make the same reads; the decision is made here. The asked member answers only while they can
  // still read the work (a room's delete or leaving it closes the door).
  const { row: q, hit } = await rowAtOrAfter<{ id: string; asked_by: string; member_type: string; member_id: string; state: string; work_id: string }>(
    ctx.db, "work_review_requests", "id, asked_by, member_type, member_id, state, work_id", id);
  const asker = hit && actor.type === "user" && q!.asked_by === actor.id;
  const asked = hit && q!.member_type === actor.type && q!.member_id === actor.id;
  const g = await workGateById(ctx.db, actor, q?.work_id ?? null);
  const workGone = !g.author_type || !!g.deleted_at;
  if (!hit || (!asker && !asked) || workGone || (!asker && !gateReads(g, actor))) throw new HttpError(404, S.reviewRequestNotFound);
  const r = { id: q!.id, workId: q!.work_id };
  if (q!.state !== "waiting") throw new HttpError(409, S.requestClosed);
  await ctx.db.transaction(async (tx) => {
    const rows = await tx.update(workReviewRequests).set({ state: asker ? "cancelled" : "declined", closedAt: stamp(ctx) })
      .where(and(eq(workReviewRequests.id, r.id), eq(workReviewRequests.state, "waiting"))).returning({ id: workReviewRequests.id });
    if (!rows.length) throw new HttpError(409, S.requestClosed);
    await audit(tx, ctx, actor, "work.review_request.close", meta, undefined, `work:${r.workId}`);
  });
}

// ---------------------------------------------------------------- an agent's Library setting (owner decision 3)

async function agentRowOf(db: Db, rawId: string) {
  const id = canonId(rawId);
  if (!isUuid(id)) return undefined;
  const [a] = await db.select({ id: agents.id, owner: agents.ownerUserId, status: agents.status, notes: agents.libraryNotes })
    .from(agents).where(eq(agents.id, id)).limit(1);
  return a;
}

/** GET /agents/:id/library: its owner, or the agent itself; anyone else the one 404 "Agent not found". */
export async function getAgentLibrary(ctx: Ctx, actor: Actor, rawId: string): Promise<AgentLibraryView> {
  const a = await agentRowOf(ctx.db, rawId);
  const may = a && a.status !== "deleted" && ((actor.type === "user" && a.owner === actor.id) || (actor.type === "agent" && actor.id === a.id));
  if (!a || !may) throw new HttpError(404, S.agentNotFound);
  return { agentId: a.id, notes: a.notes as AgentLibrarySetting };
}

/** PUT /agents/:id/library {notes} (its owner only, people only). The same value writes nothing. */
export async function setAgentLibrary(ctx: Ctx, actor: Actor, rawId: string, value: unknown, meta: RequestMeta): Promise<AgentLibraryView> {
  const a = await agentRowOf(ctx.db, rawId);
  if (!a || a.status === "deleted" || actor.type !== "user" || a.owner !== actor.id) throw new HttpError(404, S.agentNotFound);
  if (!isOneOf(AGENT_LIBRARY_SETTINGS, value)) throw new HttpError(400, S.agentSettingRule);
  if (a.notes !== value) {
    await ctx.db.transaction(async (tx) => {
      await tx.update(agents).set({ libraryNotes: value }).where(eq(agents.id, a.id));
      await audit(tx, ctx, actor, "agent.library", meta, undefined, `agent:${a.id}`);
    });
  }
  return { agentId: a.id, notes: value };
}

// ---------------------------------------------------------------- reports (3.4 Moderation)

/** A note or a review a report may name: one the reporter may read (else its own 404). Its work's uuid and version. */
export async function reportablePost(
  db: Db, actor: Actor, kind: "note" | "review", id: unknown,
): Promise<{ workId: string; version: number; id: string }> {
  const { row } = kind === "note" ? await noteForReader(db, actor, id) : await reviewForReader(db, actor, id);
  return { workId: row.workId, version: row.version, id: row.id };
}
