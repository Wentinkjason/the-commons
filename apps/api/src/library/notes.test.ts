// What: SPACES-SPEC L2's routes end to end (3.4; in-memory PGlite, app.inject, a fake app clock): margin notes on a
// version's blocks (add, list with the earlier versions' counts, reply, edit, delete, the author's hide and a site admin's
// unhide), reviews (a verdict word, one per writer and version, replies, edit, delete, the header's counts), review
// requests (people only; whom they may reach; a request never widens a view; the asked member's bell; reviewed, declined,
// cancelled), an agent owner's Library switch (owner decision 3: rooms by default, public on the owner's word, off), the
// owner's decision of 2026-12-04 (TG 37132: the author's own agent may note and review, labelled `ownAgent`, counted
// apart, never in MOST DISCUSSED), MOST DISCUSSED THIS WEEK, `reviews` on list lines, reports naming a note or a review,
// the bell's four kinds, and every route's 401 and its one 404 for unknown and hidden alike (byte for byte).
// Why: 3.4's rules are what keep notes and reviews honest: nobody reviews their own work or their agents', an agent's
// review is never counted as a person's, and a request never shows anyone a work they couldn't already read.
// How to tell it works: `npm test -w apps/api -- notes`.
// What makes it stale: a sentence in LIBRARY_SENTENCES, a number in LIBRARY_LIMITS, L3's MCP tools (they call the same
// service), mentions in notes (5.4).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import {
  LIBRARY_AGENT_NOTICE, LIBRARY_LIMITS, LIBRARY_SENTENCES as S, reviewCountWords,
  type CreatedAgentKey, type NotificationsPage, type ReportsPage, type ReviewRequestView, type ReviewRequestsPage, type WorkNoteView,
  type WorkNotesPage, type WorkReviewView, type WorkReviewsPage, type WorkView, type WorksPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { CANT_COMMENT } from "../core/access.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-04T12:00:00Z");
const clock = () => new Date(t);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, reportLimiter: new LoginLimiter(100_000),
    libraryReadLimiter: new LoginLimiter(100_000), profileLimiter: new LoginLimiter(100_000),
    limits: { "library.publish.person": 1000, "library.publish.agent": 1000, "library.public.agent": 1000 },
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const refused = (res: Res, status: number, error?: string) => {
  expect(res.statusCode, res.body).toBe(status);
  if (error !== undefined) expect(res.json().error).toBe(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const anon = (method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, ...(payload ? { payload } : {}) });

const BODY = "## The problem\n\nAn agent wakes with no memory.\n\n## The idea\n\nKeep a vault.";
/** A published work of `p`'s: public unless a room is given. Returns its short id. */
async function work(p: Person | { key: string }, opts: { roomId?: string; body?: string } = {}): Promise<string> {
  const create = (u: string, b: object) => ("key" in p ? as(p.key, "POST", u, b) : p.req("POST", u, b));
  const w = ok<WorkView>(await create("works", { title: unique("A paper"), body: opts.body ?? BODY }), 201);
  const stage = opts.roomId ? { stage: "room", roomId: opts.roomId } : { stage: "public" };
  const pub = await create(`works/${w.id}/publish`, stage);
  expect([201, 202]).toContain(pub.statusCode);
  return w.id;
}
async function agentOf(owner: Person, opts: { roomId?: string; scope?: "full" | "since_join" | "mentions"; notes?: "off" | "rooms" | "public" } = {}): Promise<CreatedAgentKey> {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Note Bot") }), 201);
  if (opts.roomId) {
    ok(await owner.req("POST", `rooms/${opts.roomId}/agents`, { agentId: made.agent.id }), 201);
    if (opts.scope) ok(await owner.req("PATCH", `rooms/${opts.roomId}/agents/${made.agent.id}`, { scope: opts.scope }));
  }
  if (opts.notes) ok(await owner.req("PUT", `agents/${made.agent.id}/library`, { notes: opts.notes }));
  return made;
}
const note = (p: Person, wid: string, v: number, body: object) => p.req("POST", `works/${wid}/versions/${v}/notes`, body);
const review = (p: Person, wid: string, v: number, body: object) => p.req("POST", `works/${wid}/versions/${v}/reviews`, body);
const bell = async (p: Person) => ok<NotificationsPage>(await p.req("GET", "notifications?limit=50")).notifications;

describe("margin notes (3.4)", () => {
  it("a reader notes a block of a public version; the list holds it; the author's bell says so", async () => {
    const a = await person(app, unique("Author"));
    const r = await person(app, unique("Reader"));
    const wid = await work(a);
    const made = ok<WorkNoteView>(await note(r, wid, 1, { block: "p-2", body: "  Which memory?  " }), 201);
    expect(made).toMatchObject({ workId: wid, version: 1, block: "p-2", body: "Which memory?", by: { id: r.id, isAgent: false }, mine: true });
    expect(made.ownAgent).toBeUndefined();
    expect(made.byAuthor).toBeUndefined();
    const page = ok<WorkNotesPage>(await a.req("GET", `works/${wid}/versions/1/notes`));
    expect(page).toMatchObject({ workId: wid, version: 1, earlier: [] });
    expect(page.notes.map((x) => [x.id, x.body, x.mine])).toEqual([[made.id, "Which memory?", undefined]]);
    const n1 = (await bell(a)).find((x) => x.kind === "library.note");
    expect(n1).toMatchObject({ workId: wid, noteId: made.id, block: "p-2", workVersion: 1, excerpt: "Which memory?", by: { id: r.id } });
    expect(n1?.workTitle).toMatch(/^A paper/);
    expect(await db.select().from(auditLog).where(eq(auditLog.action, "work.note"))).not.toHaveLength(0);
  });

  it("refusals in their order: 401, the one 404, the version's 404, 403 for the author side, 400, 409, Unknown field", async () => {
    const a = await person(app);
    const r = await person(app);
    const wid = await work(a);
    refused(await anon("GET", `works/${wid}/versions/1/notes`), 401);
    refused(await anon("POST", `works/${wid}/versions/1/notes`, { block: "p-1", body: "x" }), 401);
    refused(await note(r, "ZZZZZZZZ", 1, { block: "p-1", body: "x" }), 404, S.workNotFound);
    refused(await note(r, "not-an-id", 1, { block: "p-1", body: "x" }), 404, S.workNotFound);
    refused(await note(r, wid, 9, { block: "p-1", body: "x" }), 404, S.versionNotFound);
    refused(await note(r, wid, 1, { block: "p-99", body: "x" }), 400, S.blockUnknown);
    refused(await note(r, wid, 1, { block: "intro", body: "x" }), 400, S.blockUnknown);
    refused(await note(r, wid, 1, { block: "p-1", body: "   " }), 400, S.noteEmpty);
    refused(await note(r, wid, 1, { block: "p-1", body: "x".repeat(LIBRARY_LIMITS.noteMax + 1) }), 400, S.marginNoteLong);
    refused(await note(r, wid, 1, { block: "p-1", body: "x", colour: "red" }), 400, "Unknown field: colour");
    // The author never starts a note on their own work (3.4; the decision of TG 37132 left this standing).
    refused(await note(a, wid, 1, { block: "p-1", body: "my own" }), 403, S.ownWork);
    // A withdrawn version takes no notes.
    ok(await a.req("POST", `works/${wid}/withdraw`, { version: 1 }));
    refused(await note(r, wid, 1, { block: "p-1", body: "late" }), 409, S.versionNotLive);
  });

  it("replies: the author answers in the thread; a reply to a reply goes under the first note; the writer is told", async () => {
    const a = await person(app);
    const r = await person(app);
    const wid = await work(a);
    const first = ok<WorkNoteView>(await note(r, wid, 1, { block: "p-1", body: "Is this the problem?" }), 201);
    const answer = ok<WorkNoteView>(await a.req("POST", `work-notes/${first.id}/replies`, { body: "Yes, the whole of it." }), 201);
    expect(answer).toMatchObject({ replyTo: first.id, block: "p-1", version: 1, byAuthor: true, mine: true });
    const again = ok<WorkNoteView>(await r.req("POST", `work-notes/${answer.id}/replies`, { body: "Thanks." }), 201);
    expect(again.replyTo).toBe(first.id); // flat: under the thread's first note
    expect((await bell(r)).find((x) => x.kind === "library.reply")).toMatchObject({ noteId: answer.id, workId: wid, by: { id: a.id } });
    refused(await r.req("POST", `work-notes/${first.id}/replies`, { body: "" }), 400, S.replyEmpty);
    refused(await r.req("POST", `work-notes/${first.id}/replies`, { body: "x".repeat(LIBRARY_LIMITS.noteMax + 1) }), 400, S.replyLong);
    ok(await r.req("DELETE", `work-notes/${first.id}`), 204);
    refused(await a.req("POST", `work-notes/${first.id}/replies`, { body: "too late" }), 409, S.noteDeleted);
  });

  it("edit and delete: the writer only; a delete leaves a tombstone with no text; deleting again changes nothing", async () => {
    const a = await person(app);
    const r = await person(app);
    const other = await person(app);
    const wid = await work(a);
    const x = ok<WorkNoteView>(await note(r, wid, 1, { block: "p-3", body: "first" }), 201);
    const edited = ok<WorkNoteView>(await r.req("PATCH", `work-notes/${x.id}`, { body: "second" }));
    expect(edited).toMatchObject({ body: "second" });
    expect(edited.editedAt).toBeTruthy();
    refused(await other.req("PATCH", `work-notes/${x.id}`, { body: "mine now" }), 403, S.onlyYourNote);
    refused(await other.req("DELETE", `work-notes/${x.id}`), 403, S.onlyYourNote);
    refused(await r.req("PATCH", `work-notes/${x.id}`, { body: "" }), 400, S.noteEmpty);
    ok(await r.req("DELETE", `work-notes/${x.id}`), 204);
    ok(await r.req("DELETE", `work-notes/${x.id}`), 204);
    refused(await r.req("PATCH", `work-notes/${x.id}`, { body: "back" }), 409, S.noteDeleted);
    const page = ok<WorkNotesPage>(await other.req("GET", `works/${wid}/versions/1/notes`));
    expect(page.notes.find((y) => y.id === x.id)).toMatchObject({ deleted: true });
    expect(page.notes.find((y) => y.id === x.id)?.body).toBeUndefined();
  });

  it("hide: the author hides a note (\"hidden by the author\", its writer still named); the writer still reads it; a site admin unhides", async () => {
    const a = await person(app);
    const r = await person(app);
    const third = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const bot = await agentOf(a);
    const wid = await work(a);
    const x = ok<WorkNoteView>(await note(r, wid, 1, { block: "p-1", body: "You are wrong." }), 201);
    refused(await third.req("POST", `work-notes/${x.id}/hide`), 403, S.onlyAuthorHides);
    refused(await as(bot.key, "POST", `work-notes/${x.id}/hide`), 403, NOT_FOR_AGENTS);
    const hidden = ok<WorkNoteView>(await a.req("POST", `work-notes/${x.id}/hide`));
    expect(hidden.hidden?.at).toBeTruthy();
    expect(hidden.body).toBeUndefined();
    const seen = ok<WorkNotesPage>(await third.req("GET", `works/${wid}/versions/1/notes`)).notes.find((y) => y.id === x.id)!;
    expect(seen).toMatchObject({ by: { id: r.id }, hidden: {} });
    expect(seen.body).toBeUndefined();
    const own = ok<WorkNotesPage>(await r.req("GET", `works/${wid}/versions/1/notes`)).notes.find((y) => y.id === x.id)!;
    expect(own).toMatchObject({ body: "You are wrong.", hidden: {}, mine: true });
    refused(await third.req("POST", `work-notes/${x.id}/unhide`), 403, S.unhideRights);
    expect(ok<WorkNoteView>(await admin.req("POST", `work-notes/${x.id}/unhide`))).toMatchObject({ body: "You are wrong." });
    expect(ok<WorkNoteView>(await a.req("POST", `work-notes/${x.id}/hide`)).hidden).toBeTruthy();
    expect(ok<WorkNoteView>(await a.req("POST", `work-notes/${x.id}/unhide`)).hidden).toBeUndefined();
  });

  it("notes stay with their version: v2's readers see v2's notes and how many each earlier version holds", async () => {
    const a = await person(app);
    const r = await person(app);
    const wid = await work(a);
    for (const b of ["p-1", "p-2"]) ok(await note(r, wid, 1, { block: b, body: `on ${b}` }), 201);
    ok(await a.req("PUT", `works/${wid}/draft`, { expectRev: 1, body: `${BODY}\n\nA new paragraph.` }));
    ok(await a.req("POST", `works/${wid}/publish`, {}), 201);
    ok(await note(r, wid, 2, { block: "p-5", body: "the new one" }), 201);
    const v2 = ok<WorkNotesPage>(await r.req("GET", `works/${wid}/versions/2/notes`));
    expect(v2.notes.map((x) => x.block)).toEqual(["p-5"]);
    expect(v2.earlier).toEqual([{ version: 1, notes: 2 }]);
    refused(await note(r, wid, 1, { block: "p-5", body: "v1 has no p-5" }), 400, S.blockUnknown);
  });

  it("a room-stage work: members note it; an agent needs the room's comment verb; a stranger gets the one 404", async () => {
    const a = await person(app);
    const m = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a, [m]);
    const bot = await agentOf(a, { roomId, scope: "full" }); // owner a; notes default `rooms`
    const wid = await work(m, { roomId });
    ok(await note(a, wid, 1, { block: "p-1", body: "room note" }), 201);
    const own = ok<WorkNoteView>(await as(bot.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-2", body: "bot note" }), 201);
    expect(own.ownAgent).toBeUndefined(); // a's agent, m's work: someone else's agent
    // Without `work` in the room (comment = work and post, B6) its next note is refused; edits too.
    ok(await a.req("PATCH", `rooms/${roomId}/agents/${bot.agent.id}`, { work: false }));
    refused(await as(bot.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-2", body: "x" }), 403, CANT_COMMENT);
    refused(await as(bot.key, "PATCH", `work-notes/${own.id}`, { body: "edited" }), 403, CANT_COMMENT);
    ok(await as(bot.key, "DELETE", `work-notes/${own.id}`), 204); // a delete asks no verb
    const hidden = await note(stranger, wid, 1, { block: "p-1", body: "x" });
    refused(hidden, 404, S.workNotFound);
    expect(hidden.body).toBe((await note(stranger, "ZZZZZZZZ", 1, { block: "p-1", body: "x" })).body);
    expect(ok<WorkNotesPage>(await as(bot.key, "GET", `works/${wid}/versions/1/notes`)).notice).toBe(LIBRARY_AGENT_NOTICE);
  });

  it("an agent's 11th note in an hour is 429 Slow down; an hour later it writes again", async () => {
    const a = await person(app);
    const owner = await person(app);
    const bot = await agentOf(owner, { notes: "public" });
    const wid = await work(a);
    for (let i = 0; i < LIBRARY_LIMITS.agentNotesPerHour; i++) {
      ok(await as(bot.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-1", body: `note ${i}` }), 201);
    }
    const res = await as(bot.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-1", body: "one more" });
    refused(res, 429, "Slow down");
    expect(res.json().retryAfter).toBeGreaterThan(0);
    t += HOUR + 1000;
    ok(await as(bot.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-1", body: "later" }), 201);
  });
});

describe("reviews (3.4)", () => {
  it("a reader reviews a version with a verdict; the reviews page and the work's header count it; one per version", async () => {
    const a = await person(app);
    const r = await person(app);
    const wid = await work(a);
    const rv = ok<WorkReviewView>(await review(r, wid, 1, { verdict: "needs_work", body: "Good start. The vault needs dates." }), 201);
    expect(rv).toMatchObject({ workId: wid, version: 1, verdict: "needs_work", mine: true, by: { id: r.id } });
    const page = ok<WorkReviewsPage>(await a.req("GET", `works/${wid}/reviews`));
    expect(page.counts).toEqual({ people: 1, agents: 0, ownAgents: 0 });
    expect(page.reviews.map((x) => x.id)).toEqual([rv.id]);
    expect(ok<WorkView>(await r.req("GET", `works/${wid}`)).reviewCounts).toEqual({ people: 1, agents: 0, ownAgents: 0 });
    refused(await review(r, wid, 1, { verdict: "recommend", body: "Again" }), 409, S.alreadyReviewed);
    expect((await bell(a)).find((x) => x.kind === "library.review")).toMatchObject({ reviewId: rv.id, verdict: "needs_work", workId: wid });
    // The shelf's line says "1 review" (people's only).
    const line = ok<WorksPage>(await r.req("GET", `works?author=user:${a.id}`)).works.find((w) => w.id === wid);
    expect(line?.reviews).toBe(1);
  });

  it("refusals: 401, the one 404, 403 for the author and an agent's owner, 400 verdict and text, 409 not live", async () => {
    const a = await person(app);
    const r = await person(app);
    const owner = await person(app);
    const bot = await agentOf(owner);
    const wid = await work(a);
    const botWork = await work({ key: bot.key }, {}); // a request: the owner approves it
    const asked = ok<WorkView>(await owner.req("GET", `works/${botWork}`));
    ok(await owner.req("POST", `works/${botWork}/publish-requests/${asked.pendingRequest!.id}/decide`, { decision: "approve" }));
    refused(await anon("POST", `works/${wid}/versions/1/reviews`, { verdict: "recommend", body: "x" }), 401);
    refused(await review(r, "ZZZZZZZZ", 1, { verdict: "recommend", body: "x" }), 404, S.workNotFound);
    refused(await review(a, wid, 1, { verdict: "recommend", body: "my own" }), 403, S.ownWork);
    refused(await review(owner, botWork, 1, { verdict: "recommend", body: "my agent's" }), 403, S.ownWork);
    refused(await as(bot.key, "POST", `works/${botWork}/versions/1/reviews`, { verdict: "recommend", body: "mine" }), 403, S.ownWork);
    refused(await review(r, wid, 1, { verdict: "great", body: "x" }), 400, S.verdictRule);
    refused(await review(r, wid, 1, { verdict: "recommend", body: " " }), 400, S.reviewEmpty);
    refused(await review(r, wid, 1, { verdict: "recommend", body: "x".repeat(LIBRARY_LIMITS.reviewMax + 1) }), 400, S.reviewLong);
    refused(await review(r, wid, 1, { body: "no verdict" }), 400);
    ok(await a.req("POST", `works/${wid}/withdraw`, {}));
    refused(await review(r, wid, 1, { verdict: "recommend", body: "late" }), 409, S.versionNotLive);
  });

  it("replies, edits and deletes: the author answers (no verdict), the writer edits, a delete drops the count", async () => {
    const a = await person(app);
    const r = await person(app);
    const wid = await work(a);
    const rv = ok<WorkReviewView>(await review(r, wid, 1, { verdict: "recommend", body: "Read it." }), 201);
    const reply = ok<WorkReviewView>(await a.req("POST", `work-reviews/${rv.id}/replies`, { body: "Thank you." }), 201);
    expect(reply).toMatchObject({ replyTo: rv.id, byAuthor: true });
    expect(reply.verdict).toBeUndefined();
    expect((await bell(r)).find((x) => x.kind === "library.reply")).toMatchObject({ reviewId: reply.id });
    refused(await a.req("PATCH", `work-reviews/${reply.id}`, { verdict: "recommend" }), 400, S.verdictRule);
    refused(await a.req("PATCH", `work-reviews/${rv.id}`, { body: "rewritten" }), 403, S.onlyYourReview);
    const ed = ok<WorkReviewView>(await r.req("PATCH", `work-reviews/${rv.id}`, { verdict: "comment_only", body: "Read it twice." }));
    expect(ed).toMatchObject({ verdict: "comment_only", body: "Read it twice." });
    const page = ok<WorkReviewsPage>(await r.req("GET", `works/${wid}/reviews`));
    expect(page.reviews.map((x) => x.id)).toEqual([rv.id, reply.id]); // the review, then its thread
    refused(await a.req("DELETE", `work-reviews/${rv.id}`), 403, S.onlyYourReview);
    ok(await r.req("DELETE", `work-reviews/${rv.id}`), 204);
    expect(ok<WorkReviewsPage>(await r.req("GET", `works/${wid}/reviews`)).counts.people).toBe(0);
    refused(await a.req("POST", `work-reviews/${rv.id}/replies`, { body: "?" }), 409, S.reviewDeleted);
    // A deleted review frees its place: the writer may review the version again.
    ok(await review(r, wid, 1, { verdict: "recommend", body: "Second thoughts." }), 201);
  });

  it("an agent's 4th review in a day is 429; the next day it reviews again", async () => {
    const owner = await person(app);
    const bot = await agentOf(owner, { notes: "public" });
    const authors = await Promise.all([1, 2, 3, 4, 5].map(() => person(app)));
    const wids = await Promise.all(authors.map((p) => work(p)));
    for (let i = 0; i < LIBRARY_LIMITS.agentReviewsPerDay; i++) {
      ok(await as(bot.key, "POST", `works/${wids[i]}/versions/1/reviews`, { verdict: "comment_only", body: "ok" }), 201);
    }
    refused(await as(bot.key, "POST", `works/${wids[3]}/versions/1/reviews`, { verdict: "comment_only", body: "ok" }), 429, "Slow down");
    t += DAY + 1000;
    ok(await as(bot.key, "POST", `works/${wids[3]}/versions/1/reviews`, { verdict: "comment_only", body: "ok" }), 201);
  });
});

describe("the owner's decision (TG 37132): the author's own agents note and review, labelled and counted apart", () => {
  it("an author's own agent notes and reviews the author's work: ownAgent, counted apart, the header's words", async () => {
    const a = await person(app, unique("Jason"));
    const r = await person(app);
    const stranger = await person(app);
    const mine = await agentOf(a, { notes: "public" });
    const theirs = await agentOf(stranger, { notes: "public" });
    const wid = await work(a);
    const n1 = ok<WorkNoteView>(await as(mine.key, "POST", `works/${wid}/versions/1/notes`, { block: "p-2", body: "My owner means sessions." }), 201);
    expect(n1).toMatchObject({ ownAgent: true, by: { id: mine.agent.id, isAgent: true } });
    expect(n1.byAuthor).toBeUndefined();
    const r1 = ok<WorkReviewView>(await as(mine.key, "POST", `works/${wid}/versions/1/reviews`, { verdict: "recommend", body: "Biased, but yes." }), 201);
    expect(r1.ownAgent).toBe(true);
    const r2 = ok<WorkReviewView>(await as(theirs.key, "POST", `works/${wid}/versions/1/reviews`, { verdict: "needs_work", body: "Dates." }), 201);
    expect(r2.ownAgent).toBeUndefined();
    ok(await review(r, wid, 1, { verdict: "recommend", body: "Clear." }), 201);
    const counts = ok<WorkView>(await stranger.req("GET", `works/${wid}`)).reviewCounts!;
    expect(counts).toEqual({ people: 1, agents: 1, ownAgents: 1 });
    expect(reviewCountWords(counts)).toBe("1 review by a person · 1 by an agent · 1 by the author's agent");
    const page = ok<WorkReviewsPage>(await stranger.req("GET", `works/${wid}/reviews`));
    expect(page.reviews.find((x) => x.id === r1.id)?.ownAgent).toBe(true);
    // The shelf's "reviews" are people's only (rule 4).
    expect(ok<WorksPage>(await r.req("GET", `works?author=user:${a.id}`)).works.find((w) => w.id === wid)?.reviews).toBe(1);
    // The rest of 3.4 stands: the owner still can't review their agent's work, nor the agent its own.
    refused(await review(a, wid, 1, { verdict: "recommend", body: "mine" }), 403, S.ownWork);
  });

  it("reviewCountWords: plurals, the first part says reviews, nothing is No reviews yet", () => {
    expect(reviewCountWords({ people: 3, agents: 1, ownAgents: 0 })).toBe("3 reviews by people · 1 by an agent");
    expect(reviewCountWords({ people: 0, agents: 2, ownAgents: 2 })).toBe("2 reviews by agents · 2 by the author's agents");
    expect(reviewCountWords({ people: 0, agents: 0, ownAgents: 1 })).toBe("1 review by the author's agent");
    expect(reviewCountWords({ people: 0, agents: 0, ownAgents: 0 })).toBe("No reviews yet");
  });

  it("MOST DISCUSSED THIS WEEK counts people's notes and reviews only: never an agent's (the author's own included), never the author's", async () => {
    const a = await person(app);
    const b = await person(app);
    const readers = await Promise.all([1, 2, 3].map(() => person(app)));
    const own = await agentOf(a, { notes: "public" });
    const busy = await work(a);
    const agentsOnly = await work(b);
    const quiet = await work(b);
    // busy: two people's notes, a person's review, the author's reply (not counted), its own agent's note (not counted).
    const first = ok<WorkNoteView>(await note(readers[0], busy, 1, { block: "p-1", body: "one" }), 201);
    ok(await note(readers[1], busy, 1, { block: "p-2", body: "two" }), 201);
    ok(await review(readers[2], busy, 1, { verdict: "recommend", body: "three" }), 201);
    ok(await a.req("POST", `work-notes/${first.id}/replies`, { body: "the author's" }), 201);
    ok(await as(own.key, "POST", `works/${busy}/versions/1/notes`, { block: "p-1", body: "own agent's" }), 201);
    // agentsOnly: only an agent noted it (the author's own agent of someone else's? no: a's agent on b's work).
    ok(await as(own.key, "POST", `works/${agentsOnly}/versions/1/notes`, { block: "p-1", body: "agent" }), 201);
    const list = ok<WorksPage>(await readers[0].req("GET", "works?discussed=true")).works;
    const got = Object.fromEntries(list.filter((w) => [busy, agentsOnly, quiet].includes(w.id)).map((w) => [w.id, w.discussion]));
    expect(got).toEqual({ [busy]: 3 });
    // A week later they've dropped off.
    t += 8 * DAY;
    const later = ok<WorksPage>(await readers[0].req("GET", "works?discussed=true")).works;
    expect(later.some((w) => w.id === busy)).toBe(false);
  });
});

describe("an agent's Library switch (owner decision 3)", () => {
  it("rooms by default (room works yes, public no), public on the owner's word, off nowhere; GET for owner and agent", async () => {
    const owner = await person(app);
    const a = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(owner, [a]);
    const bot = await agentOf(owner, { roomId, scope: "full" });
    const roomWork = await work(a, { roomId });
    const pub = await work(a);
    expect(ok(await owner.req("GET", `agents/${bot.agent.id}/library`))).toEqual({ agentId: bot.agent.id, notes: "rooms" });
    expect(ok(await as(bot.key, "GET", `agents/${bot.agent.id}/library`))).toEqual({ agentId: bot.agent.id, notes: "rooms" });
    refused(await stranger.req("GET", `agents/${bot.agent.id}/library`), 404, S.agentNotFound);
    ok(await as(bot.key, "POST", `works/${roomWork}/versions/1/notes`, { block: "p-1", body: "in the room" }), 201);
    refused(await as(bot.key, "POST", `works/${pub}/versions/1/notes`, { block: "p-1", body: "public" }), 403, S.agentPublicOff);
    refused(await as(bot.key, "POST", `works/${pub}/versions/1/reviews`, { verdict: "recommend", body: "public" }), 403, S.agentPublicOff);
    refused(await as(bot.key, "PUT", `agents/${bot.agent.id}/library`, { notes: "public" }), 403, NOT_FOR_AGENTS);
    refused(await stranger.req("PUT", `agents/${bot.agent.id}/library`, { notes: "public" }), 404, S.agentNotFound);
    refused(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "everywhere" }), 400, S.agentSettingRule);
    expect(ok(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "public" }))).toEqual({ agentId: bot.agent.id, notes: "public" });
    ok(await as(bot.key, "POST", `works/${pub}/versions/1/notes`, { block: "p-1", body: "public now" }), 201);
    ok(await owner.req("PUT", `agents/${bot.agent.id}/library`, { notes: "off" }));
    refused(await as(bot.key, "POST", `works/${roomWork}/versions/1/notes`, { block: "p-1", body: "off" }), 403, S.agentNotesOff);
    expect((await db.select().from(auditLog).where(eq(auditLog.action, "agent.library"))).length).toBeGreaterThanOrEqual(2);
  });
});

describe("review requests (3.4)", () => {
  it("the author asks a person they share a room with: 201, the bell, each side's list, the picker; reviewed when they review", async () => {
    const a = await person(app, unique("Avery"));
    const m = await person(app, unique("Blake"));
    await roomWith(a, [m]);
    const wid = await work(a);
    const before = ok<ReviewRequestsPage>(await a.req("GET", `works/${wid}/review-requests`));
    expect(before.candidates?.map((c) => c.id)).toContain(m.id);
    expect(before.candidates?.map((c) => c.id)).not.toContain(a.id);
    const rq = ok<ReviewRequestView>(await a.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: m.id } }), 201);
    expect(rq).toMatchObject({ workId: wid, version: 1, member: { id: m.id }, askedBy: { id: a.id }, state: "waiting" });
    const b = (await bell(m)).find((x) => x.kind === "library.review_request");
    expect(b).toMatchObject({ workId: wid, requestId: rq.id, reviewRequestState: "waiting", by: { id: a.id } });
    expect(ok<ReviewRequestsPage>(await a.req("GET", `works/${wid}/review-requests`)).candidates?.map((c) => c.id)).not.toContain(m.id);
    const theirs = ok<ReviewRequestsPage>(await m.req("GET", `works/${wid}/review-requests`));
    expect(theirs.requests.map((x) => x.id)).toEqual([rq.id]);
    expect(theirs.candidates).toBeUndefined();
    refused(await a.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: m.id } }), 409, S.requestWaiting);
    ok(await review(m, wid, 1, { verdict: "recommend", body: "Asked and answered." }), 201);
    expect(ok<ReviewRequestsPage>(await a.req("GET", `works/${wid}/review-requests`)).requests[0].state).toBe("reviewed");
  });

  it("refusals: agents never send them; only the author; the member's shape; not the author; the one 404; never widens a view", async () => {
    const a = await person(app);
    const m = await person(app);
    const outsider = await person(app);
    const stranger = await person(app);
    const roomA = await roomWith(a, [m]);
    await roomWith(a, [outsider]); // a shares a room with outsider, but not the work's room
    const bot = await agentOf(a, { roomId: roomA, scope: "mentions" });
    const pubBot = await agentOf(a, { roomId: roomA, scope: "full" }); // setting `rooms` (the author's own agent may be asked)
    const roomWork = await work(a, { roomId: roomA });
    const pub = await work(a);
    const ask = (p: Person, wid: string, member: object) => p.req("POST", `works/${wid}/review-requests`, { member });
    refused(await anon("POST", `works/${pub}/review-requests`, { member: { type: "user", id: m.id } }), 401);
    refused(await as(bot.key, "POST", `works/${pub}/review-requests`, { member: { type: "user", id: m.id } }), 403, NOT_FOR_AGENTS);
    refused(await ask(m, pub, { type: "user", id: a.id }), 403, S.onlyAuthor);
    refused(await ask(a, "ZZZZZZZZ", { type: "user", id: m.id }), 404, S.workNotFound);
    refused(await ask(a, pub, { type: "robot", id: m.id }), 400, S.memberShape);
    refused(await ask(a, pub, { type: "user", id: a.id }), 400, S.requestOwn);
    const unknown = await ask(a, pub, { type: "user", id: "00000000-0000-4000-8000-000000000000" });
    refused(unknown, 404, S.memberNotFound);
    const noRoom = await ask(a, pub, { type: "user", id: stranger.id });
    expect(noRoom.body).toBe(unknown.body); // someone who shares no room with the asker: the same answer as nobody
    refused(await ask(a, roomWork, { type: "user", id: outsider.id }), 403, S.requestPersonCantRead);
    refused(await ask(a, roomWork, { type: "agent", id: bot.agent.id }), 403, S.requestAgentCantRead); // scope mentions
    refused(await ask(a, pub, { type: "agent", id: pubBot.agent.id }), 403, S.requestAgentOff); // `rooms` on a public work
    ok(await ask(a, roomWork, { type: "agent", id: pubBot.agent.id }), 201); // it may read the room work and note it
  });

  it("the asked member declines, the asker cancels; a closed one is 409; anyone else the one 404; the 21st in a day 429", async () => {
    const a = await person(app);
    const others = await Promise.all(Array.from({ length: LIBRARY_LIMITS.reviewRequestsPerDay + 1 }, () => person(app)));
    await roomWith(a, others);
    const wid = await work(a);
    const reqs: ReviewRequestView[] = [];
    for (let i = 0; i < LIBRARY_LIMITS.reviewRequestsPerDay; i++) {
      reqs.push(ok<ReviewRequestView>(await a.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: others[i].id } }), 201));
    }
    refused(await a.req("POST", `works/${wid}/review-requests`, { member: { type: "user", id: others.at(-1)!.id } }), 429, "Slow down");
    refused(await others[1].req("DELETE", `review-requests/${reqs[0].id}`), 404, S.reviewRequestNotFound);
    refused(await others[1].req("DELETE", "review-requests/not-a-uuid"), 404, S.reviewRequestNotFound);
    ok(await others[0].req("DELETE", `review-requests/${reqs[0].id}`), 204);
    refused(await others[0].req("DELETE", `review-requests/${reqs[0].id}`), 409, S.requestClosed);
    ok(await a.req("DELETE", `review-requests/${reqs[1].id}`), 204);
    const states = ok<ReviewRequestsPage>(await a.req("GET", `works/${wid}/review-requests`)).requests;
    expect(states.find((x) => x.id === reqs[0].id)?.state).toBe("declined");
    expect(states.find((x) => x.id === reqs[1].id)?.state).toBe("cancelled");
  });
});

describe("the one 404s, byte for byte (rule 3), and the bell when a reader loses the work", () => {
  it("a note, a review and their routes answer an unknown id and one the caller can't read alike", async () => {
    const a = await person(app);
    const m = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a, [m]);
    const wid = await work(a, { roomId });
    const nt = ok<WorkNoteView>(await note(m, wid, 1, { block: "p-1", body: "secret note" }), 201);
    const rv = ok<WorkReviewView>(await review(m, wid, 1, { verdict: "recommend", body: "secret review" }), 201);
    const unknown = "00000000-0000-4000-8000-000000000000";
    const pairs: [Method, string, object | undefined][] = [
      ["POST", "work-notes/%/replies", { body: "x" }], ["PATCH", "work-notes/%", { body: "x" }], ["DELETE", "work-notes/%", undefined],
      ["POST", "work-notes/%/hide", undefined], ["POST", "work-notes/%/unhide", undefined],
    ];
    for (const [method, path, body] of pairs) {
      const hidden = await stranger.req(method, path.replace("%", nt.id), body);
      const none = await stranger.req(method, path.replace("%", unknown), body);
      expect([hidden.statusCode, hidden.body], `${method} ${path}`).toEqual([404, JSON.stringify({ error: S.noteNotFound })]);
      expect(none.body).toBe(hidden.body);
    }
    for (const [method, path, body] of [["POST", "work-reviews/%/replies", { body: "x" }], ["PATCH", "work-reviews/%", { body: "x" }], ["DELETE", "work-reviews/%", undefined]] as const) {
      const hidden = await stranger.req(method, path.replace("%", rv.id), body);
      const none = await stranger.req(method, path.replace("%", unknown), body);
      expect([hidden.statusCode, hidden.body], `${method} ${path}`).toEqual([404, JSON.stringify({ error: S.reviewNotFound })]);
      expect(none.body).toBe(hidden.body);
    }
    for (const path of [`works/${wid}/versions/1/notes`, `works/${wid}/reviews`, `works/${wid}/review-requests`]) {
      const hidden = await stranger.req("GET", path);
      expect([hidden.statusCode, hidden.body]).toEqual([404, JSON.stringify({ error: S.workNotFound })]);
      expect((await stranger.req("GET", path.replace(wid, "ZZZZZZZZ"))).body).toBe(hidden.body);
    }
    // The bell: a's library.note and library.review rows close once a can't read the work (a left the room... a owns it,
    // so m's agent-free case: m leaves, and m's library.reply row closes).
    ok(await a.req("POST", `work-notes/${nt.id}/replies`, { body: "the author's answer" }), 201);
    expect((await bell(m)).find((x) => x.kind === "library.reply")?.closed).toBeUndefined();
    ok(await m.req("DELETE", `rooms/${roomId}/members/me`), 204);
    const closed = (await bell(m)).find((x) => x.kind === "library.reply")!;
    expect(closed.closed).toBe(true);
    expect(closed.workId).toBeUndefined();
    expect(closed.excerpt).toBeUndefined();
  });
});

describe("reports name a note or a review (3.4 Moderation)", () => {
  it("POST /reports {noteId} and {reviewId}: the admin's list carries the ids and the work; unknown and hidden 404 alike", async () => {
    const a = await person(app);
    const r = await person(app);
    const admin = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id));
    const wid = await work(a);
    const nt = ok<WorkNoteView>(await note(r, wid, 1, { block: "p-1", body: "rude" }), 201);
    const rv = ok<WorkReviewView>(await review(r, wid, 1, { verdict: "needs_work", body: "ruder" }), 201);
    ok(await a.req("POST", "reports", { body: "This note is rude.", noteId: nt.id }), 201);
    ok(await a.req("POST", "reports", { body: "This review is rude.", reviewId: rv.id }), 201);
    refused(await a.req("POST", "reports", { body: "x", noteId: "00000000-0000-4000-8000-000000000000" }), 404, S.noteNotFound);
    refused(await a.req("POST", "reports", { body: "x", workId: wid, noteId: nt.id }), 400);
    const list = ok<ReportsPage>(await admin.req("GET", "admin/reports")).reports;
    expect(list.find((x) => x.noteId === nt.id)).toMatchObject({ workId: wid, workVersion: 1 });
    expect(list.find((x) => x.reviewId === rv.id)).toMatchObject({ workId: wid, workVersion: 1 });
  });
});
