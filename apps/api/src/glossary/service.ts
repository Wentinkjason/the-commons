// What: the GLOSSARY (2026-12-06, the owner: "a terminology tab... one place where you could have a list of commonly used
// words in AI across all the different communities. If somebody said something you could just search the word and it
// would tell you what the word meant (and if it was connected to other words that essentially mean the same things in
// different communities)"; and "people can submit new words. Or if they think a word that they're using matches the word
// that we're using in the glossary, they can submit a request to have it added or defined").
//   - Reading: every term A-Z, or the matches for a query (packages/shared searchGlossary, the one rule the web's box and
//     MCP lookup_term run too); a term's page (its meaning, ALSO CALLED with communities, RELATED both ways, an example,
//     "not to be confused with", who added it and when it last changed); lookup (a word that names a term, by its name,
//     address or an also-called name, else the nearest matches).
//   - Suggesting (people; agents their owner set to `suggest`): NEW TERM (name, meaning, example), MY WORD FOR THIS
//     (`also_called`: an also-called name for a term, with the submitter's community) or a FIX (a better meaning, an
//     example). Each waits, `pending`, in one queue. Order of refusals: 403 (an agent without `suggest`), 400 (the values),
//     404 (the term), 409 (the word is already in the glossary; nothing changed), 429 (the buckets: glossary/limits.ts),
//     then under the member's lock 409 when GLOSSARY_LIMITS.pendingPerMember of theirs already wait.
//   - Deciding (an editor: a site admin, glossary/access.ts): APPROVE (as sent), EDIT AND APPROVE (the same route with the
//     editor's changes), DECLINE with a short reason the submitter sees on MY SUGGESTIONS. And an editor's own change to a
//     term (PATCH: its words, its also-called list, its related list, retire or bring back).
//   - Who changed a term: an approved suggestion's submitter (their word went in); an editor's own edit, the editor.
// LOCK ORDER: a suggestion takes the agent's own row FOR SHARE (lockAgentGlossary), then the member's GLOSSARY_LOCK
// (its pending count is exact), then inserts. A decision takes the suggestion FOR UPDATE, then its term FOR UPDATE; an
// edit takes the term FOR UPDATE. The unique indexes (a term's slug and name, an also-called name) are the last word on
// a race between two approvals: the loser is 409 termExists or aliasExists.
// Each write: one audit row, ids only (glossary.suggest, glossary.approve, glossary.decline, glossary.edit), target
// glossary_submission:<uuid> or glossary_term:<uuid>.
// Text: every value is member text (data); names and communities are one line; nothing here reads it as an instruction.
// How to tell it works: glossary/glossary.test.ts, glossary/agents.test.ts (MCP), glossary/migration.test.ts.
// What makes it stale: thousands of terms (the search moves into SQL: today it loads every live term, a few hundred
// rows), named glossary editors (glossary/access.ts), notifications for a decided suggestion (today MY SUGGESTIONS).
import { and, asc, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import {
  GLOSSARY_KINDS, GLOSSARY_LIMITS as L, GLOSSARY_RESERVED_SLUGS, GLOSSARY_SENTENCES as G, GLOSSARY_SLUG_MAX, GLOSSARY_SLUG_RULE, glossarySlug,
  normalTerm, searchGlossary,
  type Actor, type GlossaryAlias, type GlossaryApproveRequest, type GlossaryApproveResult, type GlossaryEditRequest,
  type GlossaryKind, type GlossaryListPage, type GlossaryLookup, type GlossaryStatus, type GlossarySubmissionView,
  type GlossarySubmissionsPage, type GlossarySuggestRequest, type GlossaryTermSummary, type GlossaryTermView, type GlossaryWho,
} from "@commons/shared";
import type { Db } from "../db/index.js";
import { glossaryAliases, glossaryRelated, glossarySubmissions, glossaryTerms } from "../db/schema.js";
import { HttpError } from "../errors.js";
import { audit, canonId, isUuid, loadProfiles, type Ctx, type RequestMeta, type Tx } from "../core/common.js";
import { isBlankText, refuseText } from "../core/text.js";
import { stamp } from "../core/clock.js";
import { limitKey, type Slot } from "../core/limits.js";
import { agentMaySuggest, isGlossaryEditor, lockAgentGlossary } from "./access.js";
import { GLOSSARY_SUGGEST_AGENT, GLOSSARY_SUGGEST_OWNER, GLOSSARY_SUGGEST_PERSON } from "./limits.js";

type TermRow = typeof glossaryTerms.$inferSelect;
type SubmissionRow = typeof glossarySubmissions.$inferSelect;

/** pg_advisory_xact_lock's first key for a member's suggestions (its second: hashtext of the member's key). */
export const GLOSSARY_LOCK = 0x636d6e10;

const termNotFound = () => new HttpError(404, G.termNotFound);
const tight = (s: string) => normalTerm(s).replace(/ /g, "");
const iso = (d: Date | string) => new Date(d).toISOString();

function isUniqueViolation(err: unknown): string | undefined {
  const e = err as { code?: string; constraint?: string; constraint_name?: string; cause?: { code?: string; constraint?: string; constraint_name?: string } };
  const hit = e?.code === "23505" ? e : e?.cause?.code === "23505" ? e.cause : undefined;
  if (!hit) return undefined;
  return hit.constraint ?? hit.constraint_name ?? "";
}

// ---------------------------------------------------------------- the values

/** A one-line name (a term's, an also-called name, a community): trimmed, one line, within `max`. */
function line(raw: unknown, max: number, empty: string, long: string): string {
  if (typeof raw !== "string" || isBlankText(raw.trim())) throw new HttpError(400, empty);
  const t = raw.trim();
  if (/[\r\n]/.test(t)) throw new HttpError(400, G.oneLine);
  if (t.length > max) throw new HttpError(400, long);
  refuseText(t);
  return t;
}
/** An optional one-line value: undefined or blank is null. */
function optionalLine(raw: unknown, max: number, long: string): string | null {
  if (raw === undefined || raw === null || (typeof raw === "string" && isBlankText(raw.trim()))) return null;
  return line(raw, max, long, long);
}
/** A text (meaning, example, note): trimmed, within `max`; `empty` set: required. */
function text(raw: unknown, max: number, long: string, empty?: string): string {
  if (raw === undefined || raw === null || (typeof raw === "string" && isBlankText(raw.trim()))) {
    if (empty) throw new HttpError(400, empty);
    return "";
  }
  if (typeof raw !== "string") throw new HttpError(400, empty ?? long);
  const t = raw.trim();
  if (t.length > max) throw new HttpError(400, long);
  refuseText(t);
  return t;
}
const termName = (raw: unknown) => line(raw, L.nameMax, G.nameRequired, G.nameLong);
const aliasName = (raw: unknown) => line(raw, L.aliasMax, G.aliasRequired, G.aliasLong);
const community = (raw: unknown) => optionalLine(raw, L.communityMax, G.communityLong);
const meaning = (raw: unknown, required = true) => text(raw, L.meaningMax, G.meaningLong, required ? G.meaningRequired : undefined);
const example = (raw: unknown) => text(raw, L.exampleMax, G.exampleLong);
const notConfused = (raw: unknown) => text(raw, L.notConfusedMax, G.notConfusedLong);
const note = (raw: unknown) => text(raw, L.noteMax, G.noteLong);

function slugOf(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  return GLOSSARY_SLUG_RULE.test(s) && s.length <= GLOSSARY_SLUG_MAX ? s : null;
}

// ---------------------------------------------------------------- reads

async function whoMap(db: Db | Tx, who: { type: string | null; id: string | null }[]): Promise<Map<string, GlossaryWho>> {
  const list = who.filter((w): w is { type: "user" | "agent"; id: string } => !!w.type && !!w.id);
  const profiles = await loadProfiles(db as Db, list);
  const out = new Map<string, GlossaryWho>();
  for (const [k, p] of profiles) {
    const a = p.author;
    out.set(k, { type: a.type as "user" | "agent", id: a.id, name: a.name, isAgent: a.isAgent, ...(a.ownerName ? { ownerName: a.ownerName } : {}), ...(a.ownerId ? { ownerId: a.ownerId } : {}) });
  }
  return out;
}
const whoOf = (m: Map<string, GlossaryWho>, type: string | null, id: string | null): GlossaryWho | null =>
  type && id ? m.get(`${type}:${id}`) ?? { type: type as "user" | "agent", id, name: "Someone no longer here", isAgent: type === "agent" } : null;

/** Every live term with its also-called names (the list and the search read this; a few hundred rows). */
async function liveSummaries(db: Db | Tx): Promise<(GlossaryTermSummary & { id: string })[]> {
  const terms = await db.select({ id: glossaryTerms.id, slug: glossaryTerms.slug, name: glossaryTerms.name, meaning: glossaryTerms.meaning })
    .from(glossaryTerms).where(isNull(glossaryTerms.retiredAt));
  const aliases = await db.select({ termId: glossaryAliases.termId, name: glossaryAliases.name, community: glossaryAliases.community })
    .from(glossaryAliases).innerJoin(glossaryTerms, and(eq(glossaryTerms.id, glossaryAliases.termId), isNull(glossaryTerms.retiredAt)))
    .orderBy(asc(glossaryAliases.termId), asc(glossaryAliases.position));
  const byTerm = new Map<string, GlossaryAlias[]>();
  for (const a of aliases) {
    const list = byTerm.get(a.termId) ?? [];
    list.push({ name: a.name, community: a.community });
    byTerm.set(a.termId, list);
  }
  return terms.map((t) => ({ id: t.id, slug: t.slug, name: t.name, meaning: t.meaning, alsoCalled: byTerm.get(t.id) ?? [] }));
}
const summary = ({ slug, name, meaning, alsoCalled }: GlossaryTermSummary): GlossaryTermSummary => ({ slug, name, meaning, alsoCalled });

/** GET /glossary?q=: every term A-Z, or the matches for `q`, best first. */
export async function listTerms(ctx: Ctx, _actor: Actor, q?: string): Promise<GlossaryListPage> {
  const all = await liveSummaries(ctx.db);
  const query = typeof q === "string" ? q.slice(0, L.searchMax) : "";
  return { terms: searchGlossary(all, query).map(summary), ...(query.trim() ? { q: query } : {}) };
}

async function termView(db: Db | Tx, t: TermRow): Promise<GlossaryTermView> {
  const aliases = await db.select({ name: glossaryAliases.name, community: glossaryAliases.community }).from(glossaryAliases)
    .where(eq(glossaryAliases.termId, t.id)).orderBy(asc(glossaryAliases.position));
  const pairs = await db.select({ a: glossaryRelated.termA, b: glossaryRelated.termB }).from(glossaryRelated)
    .where(or(eq(glossaryRelated.termA, t.id), eq(glossaryRelated.termB, t.id)));
  const otherIds = pairs.map((p) => (p.a === t.id ? p.b : p.a));
  const related = otherIds.length
    ? await db.select({ slug: glossaryTerms.slug, name: glossaryTerms.name }).from(glossaryTerms)
      .where(and(inArray(glossaryTerms.id, otherIds), isNull(glossaryTerms.retiredAt)))
    : [];
  related.sort((x, y) => normalTerm(x.name).localeCompare(normalTerm(y.name)));
  const who = await whoMap(db, [{ type: t.addedByType, id: t.addedById }, { type: t.changedByType, id: t.changedById }]);
  return {
    slug: t.slug, name: t.name, meaning: t.meaning, alsoCalled: aliases, example: t.example, notConfused: t.notConfused, related,
    addedBy: whoOf(who, t.addedByType, t.addedById), addedAt: iso(t.addedAt),
    changedBy: whoOf(who, t.changedByType, t.changedById), changedAt: iso(t.changedAt),
    ...(t.retiredAt ? { retired: true } : {}),
  };
}

async function termBySlug(db: Db | Tx, raw: unknown, opts: { lock?: boolean } = {}): Promise<TermRow | null> {
  const slug = slugOf(raw);
  if (!slug) return null;
  const q = db.select().from(glossaryTerms).where(eq(glossaryTerms.slug, slug)).limit(1);
  const [t] = opts.lock ? await q.for("update") : await q;
  return t ?? null;
}

/** GET /glossary/t/:slug: a live term's page (an editor reads a retired one too, marked). */
export async function getTerm(ctx: Ctx, actor: Actor, rawSlug: string): Promise<GlossaryTermView> {
  const t = await termBySlug(ctx.db, rawSlug);
  if (!t || (t.retiredAt && !(await isGlossaryEditor(ctx.db, actor)))) throw termNotFound();
  return termView(ctx.db, t);
}

/** MCP lookup_term: the term a word names (its name, address or an also-called name), else the nearest matches. */
export async function lookupTerm(ctx: Ctx, _actor: Actor, word: string): Promise<GlossaryLookup> {
  const all = await liveSummaries(ctx.db);
  const k = tight(word ?? "");
  const exact = k ? all.find((t) => tight(t.slug) === k || tight(t.name) === k || t.alsoCalled.some((a) => tight(a.name) === k)) : undefined;
  if (exact) {
    const [row] = await ctx.db.select().from(glossaryTerms).where(eq(glossaryTerms.id, exact.id)).limit(1);
    return { term: await termView(ctx.db, row), matches: [] };
  }
  return { term: null, matches: searchGlossary(all, String(word ?? "").slice(0, L.searchMax)).slice(0, L.lookupMatches).map(summary) };
}

// ---------------------------------------------------------------- what the glossary already has

/** 409 when `name` is already a word of the glossary: a term's name (another term's: aliasIsName) or an also-called name. */
async function refuseKnownWord(db: Db | Tx, name: string, opts: { asTerm: boolean; ownTermId?: string; ignoreAliasOf?: string }): Promise<void> {
  const k = tight(name);
  const terms = await db.select({ id: glossaryTerms.id, name: glossaryTerms.name, slug: glossaryTerms.slug }).from(glossaryTerms);
  for (const t of terms) {
    if (t.id === opts.ownTermId) continue;
    if (tight(t.name) === k || (opts.asTerm && tight(t.slug) === k)) throw new HttpError(409, opts.asTerm ? G.termExists : G.aliasIsName);
  }
  const aliases = await db.select({ termId: glossaryAliases.termId, name: glossaryAliases.name }).from(glossaryAliases);
  for (const a of aliases) {
    if (a.termId === opts.ignoreAliasOf) continue;
    if (tight(a.name) === k) throw new HttpError(409, opts.asTerm ? G.termExists : G.aliasExists);
  }
}

/** Related slugs to term ids (each a live term, never `selfId`), at most relatedMax. */
async function relatedIds(db: Db | Tx, raw: unknown, selfId?: string, selfSlug?: string): Promise<string[]> {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) throw new HttpError(400, G.relatedUnknown);
  if (raw.length > L.relatedMax) throw new HttpError(400, G.relatedMany);
  const slugs = [...new Set(raw.map((s) => slugOf(s)))];
  if (slugs.some((s) => !s)) throw new HttpError(400, G.relatedUnknown);
  if (selfSlug && slugs.includes(selfSlug)) throw new HttpError(400, G.relatedSelf);
  if (!slugs.length) return [];
  const rows = await db.select({ id: glossaryTerms.id }).from(glossaryTerms)
    .where(and(inArray(glossaryTerms.slug, slugs as string[]), isNull(glossaryTerms.retiredAt)));
  if (rows.length !== slugs.length) throw new HttpError(400, G.relatedUnknown);
  return rows.map((r) => r.id).filter((id) => id !== selfId);
}

async function setRelated(tx: Tx, termId: string, ids: string[]): Promise<void> {
  await tx.delete(glossaryRelated).where(or(eq(glossaryRelated.termA, termId), eq(glossaryRelated.termB, termId)));
  if (!ids.length) return;
  await tx.insert(glossaryRelated).values(ids.map((id) => (termId < id ? { termA: termId, termB: id } : { termA: id, termB: termId })))
    .onConflictDoNothing();
}

// ---------------------------------------------------------------- suggestions

async function submissionViews(db: Db | Tx, rows: SubmissionRow[]): Promise<GlossarySubmissionView[]> {
  const termIds = [...new Set(rows.flatMap((r) => [r.termId, r.resultTermId]).filter((x): x is string => !!x))];
  const terms = termIds.length
    ? await db.select({ id: glossaryTerms.id, slug: glossaryTerms.slug, name: glossaryTerms.name }).from(glossaryTerms).where(inArray(glossaryTerms.id, termIds))
    : [];
  const byId = new Map(terms.map((t) => [t.id, { slug: t.slug, name: t.name }]));
  const who = await whoMap(db, [
    ...rows.map((r) => ({ type: r.byType, id: r.byId })),
    ...rows.map((r) => ({ type: r.decidedByUserId ? "user" : null, id: r.decidedByUserId })),
  ]);
  return rows.map((r) => ({
    id: r.id, kind: r.kind as GlossaryKind, status: r.status as GlossaryStatus,
    term: byId.get(r.resultTermId ?? r.termId ?? "") ?? null,
    name: r.name, meaning: r.meaning, example: r.example, community: r.community, note: r.note,
    by: whoOf(who, r.byType, r.byId)!, at: iso(r.at),
    decidedAt: r.decidedAt ? iso(r.decidedAt) : null,
    decidedBy: whoOf(who, r.decidedByUserId ? "user" : null, r.decidedByUserId),
    reason: r.reason,
  }));
}

/** The suggestion's buckets: a person's an hour; an agent's a day and its owner's agents' together. */
function suggestSlot(ctx: Ctx, actor: Actor, ownerId: string | undefined): Slot {
  if (actor.type !== "agent") return ctx.limits.hit(GLOSSARY_SUGGEST_PERSON, limitKey({ person: actor.id }));
  return ctx.limits.take([
    { bucket: GLOSSARY_SUGGEST_AGENT, key: limitKey({ agent: actor.id }) },
    { bucket: GLOSSARY_SUGGEST_OWNER, key: limitKey({ owner: ownerId ?? actor.id }) },
  ]);
}

/** POST /glossary/submissions (and MCP suggest_term): one suggestion into the editors' queue. */
export async function suggest(ctx: Ctx, actor: Actor, req: GlossarySuggestRequest, meta: RequestMeta): Promise<GlossarySubmissionView> {
  const { ownerId } = await agentMaySuggest(ctx.db, actor);
  const kind = req?.kind;
  if (typeof kind !== "string" || !(GLOSSARY_KINDS as readonly string[]).includes(kind)) throw new HttpError(400, G.kindRule);
  const values: { kind: GlossaryKind; termId: string | null; name: string; meaning: string; example: string; community: string | null; note: string } = {
    kind: kind as GlossaryKind, termId: null, name: "", meaning: "", example: "", community: null, note: note(req.note),
  };
  let term: TermRow | null = null;
  if (kind === "new_term") {
    values.name = termName(req.name);
    values.meaning = meaning(req.meaning);
    values.example = example(req.example);
  } else {
    if (req.term === undefined || req.term === null || req.term === "") throw new HttpError(400, G.termRequired);
    if (kind === "also_called") {
      values.name = aliasName(req.name);
      values.community = community(req.community);
    } else {
      values.meaning = meaning(req.meaning);
      values.example = example(req.example);
    }
    term = await termBySlug(ctx.db, req.term);
    if (!term || term.retiredAt) throw termNotFound();
    values.termId = term.id;
  }
  if (kind === "new_term") await refuseKnownWord(ctx.db, values.name, { asTerm: true });
  if (kind === "also_called") await refuseKnownWord(ctx.db, values.name, { asTerm: false });
  if (kind === "fix" && term && values.meaning === term.meaning && (!values.example || values.example === term.example)) {
    throw new HttpError(409, G.nothingChanged);
  }
  const slot = suggestSlot(ctx, actor, ownerId);
  let row: SubmissionRow | undefined;
  try {
    row = await ctx.db.transaction(async (tx) => {
      await lockAgentGlossary(tx, actor);
      await tx.execute(sql`select pg_advisory_xact_lock(${sql.raw(String(GLOSSARY_LOCK))}, hashtext(${`${actor.type}:${actor.id}`}))`);
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(glossarySubmissions)
        .where(and(eq(glossarySubmissions.byType, actor.type), eq(glossarySubmissions.byId, actor.id), eq(glossarySubmissions.status, "pending")));
      if (Number(n) >= L.pendingPerMember) throw new HttpError(409, G.pendingFull);
      const [r] = await tx.insert(glossarySubmissions).values({ ...values, byType: actor.type, byId: actor.id, at: stamp(ctx) }).returning();
      await audit(tx, ctx, actor, "glossary.suggest", meta, undefined, `glossary_submission:${r.id}`);
      return r;
    });
  } catch (err) {
    slot.failed(err);
  }
  slot.done();
  return (await submissionViews(ctx.db, [row!]))[0];
}

/** GET /glossary/submissions/mine: the member's own suggestions, newest first (the 50 newest), with any decline's reason. */
export async function mySubmissions(ctx: Ctx, actor: Actor): Promise<GlossarySubmissionsPage> {
  const rows = await ctx.db.select().from(glossarySubmissions)
    .where(and(eq(glossarySubmissions.byType, actor.type), eq(glossarySubmissions.byId, actor.id)))
    .orderBy(desc(glossarySubmissions.at)).limit(50);
  return { submissions: await submissionViews(ctx.db, rows) };
}

// ---------------------------------------------------------------- the editors (site admins; the routes' gate is the admin gate)

/** GET /admin/glossary/submissions?status=: pending ones oldest first (the queue), decided ones newest first; 200 at most. */
export async function editorQueue(ctx: Ctx, status: string = "pending"): Promise<GlossarySubmissionsPage> {
  const st = (["pending", "approved", "declined"] as const).find((s) => s === status) ?? "pending";
  const rows = await ctx.db.select().from(glossarySubmissions).where(eq(glossarySubmissions.status, st))
    .orderBy(st === "pending" ? asc(glossarySubmissions.at) : desc(glossarySubmissions.decidedAt)).limit(200);
  return { submissions: await submissionViews(ctx.db, rows) };
}

async function lockSubmission(tx: Tx, rawId: string): Promise<SubmissionRow> {
  const id = canonId(rawId);
  if (!isUuid(id)) throw new HttpError(404, G.suggestionNotFound);
  const [s] = await tx.select().from(glossarySubmissions).where(eq(glossarySubmissions.id, id)).for("update");
  if (!s) throw new HttpError(404, G.suggestionNotFound);
  if (s.status !== "pending") throw new HttpError(409, G.decided);
  return s;
}

/** The unique indexes' word on a race (two approvals of one name): 409 in the glossary's own words. */
function raceWords(err: unknown, asTerm: boolean): never {
  const c = isUniqueViolation(err);
  if (c !== undefined) throw new HttpError(409, c.includes("alias") && !asTerm ? G.aliasExists : G.termExists);
  throw err;
}

/** POST /admin/glossary/submissions/:id/approve: as sent, or with the editor's edits; the term goes in or changes. */
export async function approve(ctx: Ctx, editor: Actor, rawId: string, edits: GlossaryApproveRequest, meta: RequestMeta): Promise<GlossaryApproveResult> {
  const e = edits ?? {};
  let termId = "";
  let subId = "";
  try {
    await ctx.db.transaction(async (tx) => {
      const s = await lockSubmission(tx, rawId);
      subId = s.id;
      const at = stamp(ctx);
      const by = { type: s.byType, id: s.byId };
      if (s.kind === "new_term") {
        const name = termName(e.name ?? s.name);
        const slug = e.slug !== undefined ? slugOf(e.slug) : glossarySlug(name);
        if (!slug || GLOSSARY_RESERVED_SLUGS.includes(slug)) throw new HttpError(400, G.slugRule);
        const values = { slug, name, meaning: meaning(e.meaning ?? s.meaning), example: example(e.example ?? s.example), notConfused: notConfused(e.notConfused) };
        const related = await relatedIds(tx, e.related, undefined, slug);
        await refuseKnownWord(tx, name, { asTerm: true });
        if (await termBySlug(tx, slug)) throw new HttpError(409, G.termExists);
        const [t] = await tx.insert(glossaryTerms).values({ ...values, addedByType: by.type, addedById: by.id, addedAt: at, changedAt: at }).returning({ id: glossaryTerms.id });
        termId = t.id;
        await setRelated(tx, t.id, related);
      } else {
        const [t] = await tx.select().from(glossaryTerms).where(eq(glossaryTerms.id, s.termId!)).for("update");
        if (!t || t.retiredAt) throw new HttpError(409, G.termGone);
        termId = t.id;
        if (s.kind === "also_called") {
          const name = aliasName(e.name ?? s.name);
          const comm = community(e.community !== undefined ? e.community : s.community);
          await refuseKnownWord(tx, name, { asTerm: false });
          const [{ n, top }] = await tx.select({ n: sql<number>`count(*)::int`, top: sql<number>`coalesce(max(${glossaryAliases.position}), -1)::int` })
            .from(glossaryAliases).where(eq(glossaryAliases.termId, t.id));
          if (Number(n) >= L.aliasesMax) throw new HttpError(409, G.aliasesMany);
          await tx.insert(glossaryAliases).values({ termId: t.id, name, community: comm, position: Number(top) + 1, addedByType: by.type, addedById: by.id, addedAt: at });
        } else {
          const m = meaning(e.meaning ?? s.meaning);
          const ex = e.example !== undefined ? example(e.example) : s.example ? example(s.example) : t.example;
          await tx.update(glossaryTerms).set({
            meaning: m, example: ex, ...(e.notConfused !== undefined ? { notConfused: notConfused(e.notConfused) } : {}),
          }).where(eq(glossaryTerms.id, t.id));
        }
        await tx.update(glossaryTerms).set({ changedByType: by.type, changedById: by.id, changedAt: at }).where(eq(glossaryTerms.id, t.id));
      }
      await tx.update(glossarySubmissions).set({
        status: "approved", decidedAt: at, decidedByUserId: editor.id, resultTermId: termId,
      }).where(eq(glossarySubmissions.id, s.id));
      await audit(tx, ctx, editor, "glossary.approve", meta, undefined, `glossary_submission:${s.id}`);
    });
  } catch (err) {
    raceWords(err, false);
  }
  const [row] = await ctx.db.select().from(glossarySubmissions).where(eq(glossarySubmissions.id, subId));
  const [t] = await ctx.db.select().from(glossaryTerms).where(eq(glossaryTerms.id, termId));
  return { submission: (await submissionViews(ctx.db, [row]))[0], term: await termView(ctx.db, t) };
}

/** POST /admin/glossary/submissions/:id/decline {reason}: the reason (1-200) is what its submitter reads. */
export async function decline(ctx: Ctx, editor: Actor, rawId: string, rawReason: unknown, meta: RequestMeta): Promise<GlossarySubmissionView> {
  const reason = text(rawReason, L.reasonMax, G.reasonLong, G.reasonRequired);
  let id = "";
  await ctx.db.transaction(async (tx) => {
    const s = await lockSubmission(tx, rawId);
    id = s.id;
    await tx.update(glossarySubmissions).set({ status: "declined", decidedAt: stamp(ctx), decidedByUserId: editor.id, reason })
      .where(eq(glossarySubmissions.id, s.id));
    await audit(tx, ctx, editor, "glossary.decline", meta, undefined, `glossary_submission:${s.id}`);
  });
  const [row] = await ctx.db.select().from(glossarySubmissions).where(eq(glossarySubmissions.id, id));
  return (await submissionViews(ctx.db, [row]))[0];
}

/** PATCH /admin/glossary/terms/:slug: an editor's own change; a list given replaces the list. The slug never changes. */
export async function editTerm(ctx: Ctx, editor: Actor, rawSlug: string, req: GlossaryEditRequest, meta: RequestMeta): Promise<GlossaryTermView> {
  const r = req ?? {};
  let id = "";
  try {
    await ctx.db.transaction(async (tx) => {
      const t = await termBySlug(tx, rawSlug, { lock: true });
      if (!t) throw termNotFound();
      id = t.id;
      const at = stamp(ctx);
      const set: Partial<typeof glossaryTerms.$inferInsert> = {};
      if (r.name !== undefined) {
        set.name = termName(r.name);
        if (tight(set.name) !== tight(t.name)) await refuseKnownWord(tx, set.name, { asTerm: true, ownTermId: t.id, ignoreAliasOf: t.id });
      }
      if (r.meaning !== undefined) set.meaning = meaning(r.meaning);
      if (r.example !== undefined) set.example = example(r.example);
      if (r.notConfused !== undefined) set.notConfused = notConfused(r.notConfused);
      const retired = r.retired === undefined ? {} : { retiredAt: r.retired ? at : null };
      if (r.alsoCalled !== undefined) {
        if (!Array.isArray(r.alsoCalled)) throw new HttpError(400, G.aliasRequired);
        if (r.alsoCalled.length > L.aliasesMax) throw new HttpError(400, G.aliasesMany);
        const old = await tx.select().from(glossaryAliases).where(eq(glossaryAliases.termId, t.id));
        const keep = new Map(old.map((a) => [tight(a.name), a]));
        const list = r.alsoCalled.map((a) => ({ name: aliasName(a?.name), community: community(a?.community) }));
        const seen = new Set<string>();
        for (const a of list) {
          const k = tight(a.name);
          if (seen.has(k) || k === tight(set.name ?? t.name)) throw new HttpError(409, G.aliasExists);
          seen.add(k);
          if (!keep.has(k)) await refuseKnownWord(tx, a.name, { asTerm: false, ignoreAliasOf: t.id });
        }
        await tx.delete(glossaryAliases).where(eq(glossaryAliases.termId, t.id));
        if (list.length) {
          await tx.insert(glossaryAliases).values(list.map((a, position) => {
            const was = keep.get(tight(a.name));
            return {
              termId: t.id, name: a.name, community: a.community, position,
              addedByType: was?.addedByType ?? null, addedById: was?.addedById ?? null, addedAt: was?.addedAt ?? at,
            };
          }));
        }
      }
      if (r.related !== undefined) await setRelated(tx, t.id, await relatedIds(tx, r.related, t.id, t.slug));
      await tx.update(glossaryTerms).set({ ...set, ...retired, changedByType: editor.type, changedById: editor.id, changedAt: at }).where(eq(glossaryTerms.id, t.id));
      await audit(tx, ctx, editor, "glossary.edit", meta, undefined, `glossary_term:${t.id}`);
    });
  } catch (err) {
    raceWords(err, true);
  }
  const [t] = await ctx.db.select().from(glossaryTerms).where(eq(glossaryTerms.id, id));
  return termView(ctx.db, t);
}

/** How many suggestions wait (the Admin home's GLOSSARY panel reads the queue itself; this is for tests and numbers). */
export async function pendingCount(db: Db): Promise<number> {
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(glossarySubmissions).where(eq(glossarySubmissions.status, "pending"));
  return Number(n);
}
