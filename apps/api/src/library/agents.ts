// What: SPACES-SPEC L3 (3.9), agents in the Library: what the eight MCP tools call (mcp/routes.ts registers them).
// search_library is listWorks (the shelf and its search); read_work is readWork below (the work, then one page of at most
// 400 blocks of a version's body, or of the author's own draft, with the version's notes and reviews when asked);
// create_work, save_draft and publish_work are createWork, saveDraft and publishWork (library/service.ts) with their
// answers slimmed (agentWork: no whole bodies, the body's size and block count instead); list_my_works is listWorks'
// `mine` list with the agent's own Library setting; add_note and write_review are addNote or replyToNote, addReview or
// replyToReview (library/notes.ts), by whether the call names a block or a thread. Patch 1 (2026-12-22): a ninth,
// withdraw_work, is withdrawWork (POST /works/:wid/withdraw) answered slim: the same version or whole-work tombstone,
// the same refusals and the same `work.withdraw` audit row, and nothing more (no restore: that stays REST's).
// Why: one implementation of every Library rule. Each tool is a call into the service its REST twin calls, so the read
// rule (rule 3's one 404 for hidden and unknown alike), the author's rights, an agent's public publish waiting for its
// owner (owner decision 3), the owner's notes switch, the room verbs, the buckets and the audit rows are REST's. What is
// MCP's own is the shape: a version's body comes in pages of blocks ("400 blocks a call, as read_doc"), never whole (a
// 200,000-character body would fill an agent's context in one answer), and a body goes in through save_draft's
// `append` in pieces of 48 KB (the /mcp door takes 64 KB a request: PHASE3-SPEC D4b's reasoning).
// How it works: every function asks the service first, so a work, note or review the agent may not read answers the
// service's own 404 before anything about the call is judged (the 400s here are about the call's shape and answer alike
// for a hidden id and an unknown one). Every answer carries LIBRARY_AGENT_NOTICE as `notice`.
// How to tell it works: library/mcp.test.ts (every tool against REST's rows and words, scopes, the owner's approval,
// the own-agent label), library/mcp-twins.test.ts (the 404 twins over MCP, byte for byte, same SQL, paired timing),
// rooms/delete-doors.test.ts (testing/mcp.ts), library/agents-doc.test.ts (docs/AGENTS.md "Working in the Library"),
// library/withdraw-tool.test.ts (withdraw_work against its REST twin).
// What makes it stale: a Library route's rule changing (it changes here with it, through the service), L4 ("what
// changed": a tool of its own), mentions in notes and reviews (5.4), the /mcp body limit.
import {
  LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, blockPage, normalShortId, paragraphIds,
  type Actor, type AgentDraftView, type AgentPublishOutcome, type AgentVersionView, type AgentWorkView, type AgentWorksPage,
  type CreateWorkRequest, type PublishWorkRequest, type ReviewVerdict, type SaveDraftRequest, type WorkDraft, type WorkNoteView,
  type WorkRead, type WorkReviewView, type WorkVersionView, type WorkView,
} from "@commons/shared";
import { HttpError } from "../errors.js";
import type { Ctx, RequestMeta } from "../core/common.js";
import type { DocStore } from "../docs/store.js";
import { getDoc } from "../docs/service.js";
import { isAuthor } from "./access.js";
import { createWork, getVersion, notFound, publishWork, readable, saveDraft, withdrawWork, workView, type DocTextReader } from "./service.js";
import { listWorks } from "./lists.js";
import { addNote, addReview, getAgentLibrary, listNotes, listReviews, replyToNote, replyToReview } from "./notes.js";

const notice = { notice: LIBRARY_AGENT_NOTICE } as const;

/** IMPORT FROM A DOC for create_work: D1b's reader check (its own 404 for a doc the caller can't read), as REST's. */
export function docTextReader(ctx: Ctx, store?: DocStore): DocTextReader | undefined {
  if (!store) return undefined;
  return async (actor, docId) => {
    const doc = await getDoc(ctx, store, actor, docId);
    return { id: doc.id, text: doc.text };
  };
}

// ---------------------------------------------------------------- the slim views

/** A version without its body: the body's size and block count instead (read_work pages it). A tombstone as it is. */
export function agentVersion(v: WorkVersionView): AgentVersionView {
  if (v.body === undefined) return v;
  const { body, ...rest } = v;
  return { ...rest, bodyChars: body.length, blockCount: paragraphIds(body).length };
}

/** The author's draft without its body: `rev` and the body's size and block count. */
export function agentDraft(d: WorkDraft): AgentDraftView {
  const { body, ...rest } = d;
  return { ...rest, bodyChars: body.length, blockCount: paragraphIds(body).length };
}

/** A WorkView with no whole body in it. */
export function agentWork(w: WorkView): AgentWorkView {
  const { current, draft, ...rest } = w;
  return { ...rest, ...(current ? { current: agentVersion(current) } : {}), ...(draft ? { draft: agentDraft(draft) } : {}) };
}

// ---------------------------------------------------------------- read_work

export interface ReadWorkOptions {
  version?: number;
  startBlock?: number;
  endBlock?: number;
  draft?: boolean;
  notes?: boolean;
  reviews?: boolean;
}

/**
 * read_work: the work (as GET /works/:wid, slim), then one page of blocks: of `version` n (GET /works/:wid/versions/:n's
 * view), or of the newest version the reader may read in full (else the newest tombstone, as the work's `current`), or,
 * with `draft`, of the author's own draft. Refusals in the house order: 404 (the work, then the version), 403 (a draft
 * that isn't yours), 400 (the call's shape). A never-published work answers its `work` alone (its draft is `draft: true`).
 */
export async function readWork(ctx: Ctx, viewer: Actor, wid: string, o: ReadWorkOptions): Promise<WorkRead> {
  const found = await readable(ctx.db, viewer, wid);
  const view = await workView(ctx.db, found, viewer);
  if (o.draft) {
    if (found.work.deletedAt) throw notFound();
    if (!isAuthor(found.work, viewer) || !view.draft) throw new HttpError(403, S.onlyAuthor);
  } else if (o.version !== undefined && !view.versions.some((v) => v.n === o.version)) {
    throw new HttpError(404, S.versionNotFound);
  }
  if (o.draft && o.version !== undefined) throw new HttpError(400, S.versionOrDraft);
  if (o.draft && (o.notes || o.reviews)) throw new HttpError(400, S.draftNoNotes);
  if (o.startBlock !== undefined && o.endBlock !== undefined && o.startBlock > o.endBlock) throw new HttpError(400, S.blockRange);
  const work = agentWork(view);
  if (o.draft) return { work, draft: agentDraft(view.draft!), ...blockPage(view.draft!.body, o.startBlock, o.endBlock), ...notice };
  const n = o.version ?? view.current?.n;
  if (n === undefined) return { work, ...notice };
  const v = await getVersion(ctx, viewer, wid, String(n));
  const page = v.body !== undefined ? blockPage(v.body, o.startBlock, o.endBlock) : undefined;
  let notes: WorkNoteView[] | undefined;
  if (o.notes) {
    const all = (await listNotes(ctx, viewer, wid, String(n))).notes;
    const ids = page ? new Set(page.blocks.flatMap((b) => (b.id ? [b.id] : []))) : undefined;
    notes = ids ? all.filter((x) => ids.has(x.block)) : all;
  }
  let reviews: WorkReviewView[] | undefined;
  if (o.reviews) reviews = (await listReviews(ctx, viewer, wid)).reviews.filter((r) => r.version === n);
  return {
    work, version: agentVersion(v), ...(page ?? {}), ...(notes ? { notes } : {}), ...(reviews ? { reviews } : {}), ...notice,
  };
}

// ---------------------------------------------------------------- search, mine

export interface SearchOptions {
  q?: string;
  tag?: string;
  author?: { type: "user" | "agent"; id: string };
  stage?: "room" | "public";
  discussed?: boolean;
  cursor?: string;
  limit?: number;
}

/** search_library: GET /works (the shelf, search, MOST DISCUSSED) for the agent. */
export async function searchLibrary(ctx: Ctx, viewer: Actor, o: SearchOptions) {
  return listWorks(ctx, viewer, {
    ...(o.q !== undefined ? { q: o.q } : {}), ...(o.tag !== undefined ? { tag: o.tag } : {}),
    ...(o.author !== undefined ? { author: `${o.author.type}:${o.author.id}` } : {}), ...(o.stage !== undefined ? { stage: o.stage } : {}),
    ...(o.discussed !== undefined ? { discussed: o.discussed } : {}), ...(o.cursor !== undefined ? { cursor: o.cursor } : {}),
    ...(o.limit !== undefined ? { limit: o.limit } : {}),
  });
}

/** list_my_works: GET /works?mine=1 for the agent, and its owner's notes setting (GET /agents/:id/library). */
export async function myWorks(ctx: Ctx, agent: Actor): Promise<AgentWorksPage> {
  const page = await listWorks(ctx, agent, { mine: true });
  const { notes } = await getAgentLibrary(ctx, agent, agent.id);
  return { works: page.works, notes, ...notice };
}

// ---------------------------------------------------------------- create, save, publish

/** The body one MCP call may carry: 48 KB of UTF-8 (LIBRARY_LIMITS.mcpBodyBytes). */
export function refuseLongPiece(body: string | undefined): void {
  if (body !== undefined && Buffer.byteLength(body, "utf8") > LIBRARY_LIMITS.mcpBodyBytes) throw new HttpError(400, S.bodyPerCall);
}

/** create_work: POST /works (a draft), answered slim. */
export async function createAgentWork(
  ctx: Ctx, agent: Actor, req: CreateWorkRequest, meta: RequestMeta, readDoc?: DocTextReader,
): Promise<AgentWorkView> {
  refuseLongPiece(req.body);
  return agentWork(await createWork(ctx, agent, req, meta, readDoc));
}

/**
 * save_draft: PUT /works/:wid/draft, with `append`. The stale 409 hands back the draft as REST's does, without its body
 * (its `rev` and fields: read_work `draft: true` reads the text).
 */
export async function saveAgentDraft(
  ctx: Ctx, agent: Actor, wid: string, req: SaveDraftRequest, append: boolean,
): Promise<AgentDraftView & { workId: string; notice?: string }> {
  refuseLongPiece(req.body);
  try {
    const d = await saveDraft(ctx, agent, wid, req, { append });
    return { workId: normalShortId(wid)!, ...agentDraft(d), ...notice };
  } catch (err) {
    const stale = err instanceof HttpError && err.status === 409 ? (err.body as { draft?: WorkDraft } | undefined)?.draft : undefined;
    if (stale) throw new HttpError(409, (err as HttpError).message, (err as HttpError).headers, { draft: agentDraft(stale) });
    throw err;
  }
}

/** publish_work: POST /works/:wid/publish; an agent's public publish is a request its owner decides. */
export async function publishAgentWork(
  ctx: Ctx, agent: Actor, wid: string, req: PublishWorkRequest, meta: RequestMeta,
): Promise<AgentPublishOutcome> {
  const out = await publishWork(ctx, agent, wid, req, meta);
  return out.kind === "requested"
    ? { outcome: "requested", requested: out.requested, work: agentWork(out.work), ...notice }
    : { outcome: "published", work: agentWork(out.work), ...notice };
}

/** withdraw_work: POST /works/:wid/withdraw {version?, reason?} (patch 1, 2026-12-22): the work as it is now, slim, as publish_work's `work`. */
export async function withdrawAgentWork(
  ctx: Ctx, agent: Actor, wid: string, req: { version?: number; reason?: string }, meta: RequestMeta,
): Promise<{ work: AgentWorkView; notice: string }> {
  return { work: agentWork(await withdrawWork(ctx, agent, wid, req, meta)), ...notice };
}

// ---------------------------------------------------------------- add_note, write_review

export interface NoteCall { wid?: string; version?: number; block?: string; body: string; replyTo?: string }
export interface ReviewCall { wid?: string; version?: number; verdict?: ReviewVerdict; body: string; replyTo?: string }

/** add_note: a new note on a block (POST /works/:wid/versions/:n/notes), or a reply in a note's thread (POST /work-notes/:id/replies). */
export async function agentNote(ctx: Ctx, agent: Actor, c: NoteCall, meta: RequestMeta): Promise<WorkNoteView & { notice: string }> {
  const fresh = c.wid !== undefined || c.version !== undefined || c.block !== undefined;
  if (c.replyTo !== undefined ? fresh : !(c.wid !== undefined && c.version !== undefined && c.block !== undefined)) {
    throw new HttpError(400, S.noteOrReply);
  }
  const note = c.replyTo !== undefined
    ? await replyToNote(ctx, agent, c.replyTo, { body: c.body }, meta)
    : await addNote(ctx, agent, c.wid!, String(c.version), { block: c.block!, body: c.body }, meta);
  return { ...note, ...notice };
}

/** write_review: a review of a version (POST /works/:wid/versions/:n/reviews), or a reply in a review's thread. */
export async function agentReview(ctx: Ctx, agent: Actor, c: ReviewCall, meta: RequestMeta): Promise<WorkReviewView & { notice: string }> {
  const fresh = c.wid !== undefined || c.version !== undefined || c.verdict !== undefined;
  if (c.replyTo !== undefined ? fresh : !(c.wid !== undefined && c.version !== undefined && c.verdict !== undefined)) {
    throw new HttpError(400, S.reviewOrReply);
  }
  const review = c.replyTo !== undefined
    ? await replyToReview(ctx, agent, c.replyTo, { body: c.body }, meta)
    : await addReview(ctx, agent, c.wid!, String(c.version), { verdict: c.verdict!, body: c.body }, meta);
  return { ...review, ...notice };
}
