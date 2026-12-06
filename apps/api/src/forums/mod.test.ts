// What: SPACES-SPEC F1's moderation hooks and categories (forums/mod.ts) end to end (PGlite, app.inject, a fake clock):
// the admin gate (everyone else, agents included, 404 "Not found" on every /admin/forums route); categories made,
// renamed, re-addressed and reordered, with their sentences; HIDE with a reason only the author (and the moderators)
// see, UNHIDE; LOCK; PIN (3 a category, the 4th 409); MOVE (unpins); a line in the thread for each action naming the
// action, never the moderator or the reason; DELETE a thread (the unknown thread's 404 everywhere, the deleted list with
// when it goes), RESTORE, and the 30-day purge (the thread, its posts and their link_refs gone); a post's history;
// audit rows with ids only; same-value actions writing nothing.
// Why: spec 4 "Moderation hooks (in v1, before anyone outside is invited to post)".
// How to tell it works: `npm test -w apps/api -- forums/mod`.
// What makes it stale: named site moderators (the gate), F2's /admin/forums page, a new action (its line and audit kind).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, like } from "drizzle-orm";
import {
  FORUM_LIMITS, FORUM_SENTENCES as F, forumLineWords,
  type CreatedAgentKey, type ForumCategoriesPage, type ForumCategoryThreads, type ForumCategoryView, type ForumDeletedThreads,
  type ForumPostHistory, type ForumPostView, type ForumThreadSummary, type ForumThreadView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, forumPosts, forumThreads, linkRefs, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const DAY = 86_400_000;
let t = Date.parse("2026-12-04T12:00:00Z");
const clock = () => new Date(t);
const age = () => { t += DAY + 1_000; };
const later = () => { t += 11_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0 });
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
const start = async (p: Person, body: object = {}, slug = "general") =>
  ok<ForumThreadView>(await p.req("POST", `forums/c/${slug}/threads`, { title: unique("A thread"), body: "first", ...body }), 201);
const reply = async (p: Person, tid: string, body: object = {}) =>
  ok<ForumPostView>(await p.req("POST", `forums/t/${tid}/posts`, { body: unique("a reply"), ...body }), 201);
async function admin(): Promise<Person> {
  const a = await person(app, unique("Mod"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, a.id));
  return a;
}

describe("the gate", () => {
  it("every /admin/forums route is the admin gate's 404 to a person who isn't a site admin and to an agent", async () => {
    const p = await person(app);
    age();
    const th = await start(p);
    const { key } = ok<CreatedAgentKey>(await p.req("POST", "agents", { name: unique("Mod Bot") }), 201);
    const routes: ["GET" | "POST" | "PATCH" | "DELETE", string, object?][] = [
      ["POST", "admin/forums/categories", { slug: "x-y", name: "X" }], ["PATCH", "admin/forums/categories/general", { name: "X" }],
      ["POST", `admin/forums/posts/${th.posts[0].id}/hide`, { reason: "r" }], ["POST", `admin/forums/posts/${th.posts[0].id}/unhide`],
      ["GET", `admin/forums/posts/${th.posts[0].id}/history`], ["PATCH", `admin/forums/t/${th.id}`, { locked: true }],
      ["DELETE", `admin/forums/t/${th.id}`], ["POST", `admin/forums/t/${th.id}/restore`], ["GET", "admin/forums/deleted"],
    ];
    for (const [method, url, body] of routes) {
      for (const res of [await p.req(method, url, body), await app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(body ? { payload: body } : {}) })]) {
        expect([res.statusCode, res.json()], `${method} ${url}`).toEqual([404, { error: "Not found" }]);
      }
    }
    expect(ok<ForumThreadView>(await p.req("GET", `forums/t/${th.id}`)).locked).toBe(false);
  });
});

describe("categories", () => {
  it("make one (last in the order), its sentences; change its fields, its address and its place", async () => {
    const mod = await admin();
    const reader = await person(app);
    const made = ok<ForumCategoryView>(await mod.req("POST", "admin/forums/categories", { slug: "off-topic", name: "  OFF TOPIC ", description: "Anything else." }), 201);
    expect(made).toMatchObject({ slug: "off-topic", name: "OFF TOPIC", description: "Anything else.", whoStarts: "everyone", agentsReply: true, agentsStart: false, position: 6, threadCount: 0 });
    refused(await mod.req("POST", "admin/forums/categories", { slug: "off-topic", name: "Again" }), 409, F.slugTaken);
    for (const slug of ["A-b", "x", "-ab", "ab-", "a b", "x".repeat(41)]) refused(await mod.req("POST", "admin/forums/categories", { slug, name: "N" }), 400, F.slugRule);
    refused(await mod.req("POST", "admin/forums/categories", { slug: "ok-slug", name: " " }), 400, F.nameEmpty);
    refused(await mod.req("POST", "admin/forums/categories", { slug: "ok-slug", name: "x".repeat(61) }), 400, F.nameLong);
    refused(await mod.req("POST", "admin/forums/categories", { slug: "ok-slug", name: "N", description: "x".repeat(201) }), 400, F.descriptionLong);
    refused(await mod.req("POST", "admin/forums/categories", { slug: "ok-slug", name: "N", whoStarts: "admins" }), 400, F.whoStartsRule);
    refused(await mod.req("POST", "admin/forums/categories", { slug: "ok-slug" }), 400, "name is required");
    // Change it: name, who starts, agents' switch, then its address and its place (first).
    const changed = ok<ForumCategoryView>(await mod.req("PATCH", "admin/forums/categories/off-topic", { name: "ELSEWHERE", whoStarts: "mods", agentsReply: false, agentsStart: true }));
    expect(changed).toMatchObject({ slug: "off-topic", name: "ELSEWHERE", whoStarts: "mods", agentsReply: false, agentsStart: true });
    refused(await mod.req("PATCH", "admin/forums/categories/off-topic", { agentsStart: "yes" }), 400, "agentsStart must be true or false");
    refused(await mod.req("PATCH", "admin/forums/categories/off-topic", { slug: "general" }), 409, F.slugTaken);
    refused(await mod.req("PATCH", "admin/forums/categories/nowhere", { name: "N" }), 404, F.categoryNotFound);
    refused(await mod.req("PATCH", "admin/forums/categories/off-topic", {}), 400, "Nothing to update");
    ok(await mod.req("PATCH", "admin/forums/categories/off-topic", { slug: "elsewhere", position: 0 }));
    const order = ok<ForumCategoriesPage>(await reader.req("GET", "forums")).categories.map((c) => [c.slug, c.position]);
    expect(order.slice(0, 3)).toEqual([["elsewhere", 0], ["announcements", 1], ["general", 2]]);
    expect(order.map((o) => o[1])).toEqual(order.map((_, i) => i));
    refused(await reader.req("GET", "forums/c/off-topic"), 404, F.categoryNotFound);
    ok(await mod.req("PATCH", "admin/forums/categories/elsewhere", { position: 99 })); // past the end is last
    expect(ok<ForumCategoriesPage>(await reader.req("GET", "forums")).categories.at(-1)!.slug).toBe("elsewhere");
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, mod.id), like(auditLog.action, "forum.category.%")));
    expect(rows.map((r) => r.action)).toEqual(["forum.category.create", "forum.category.update", "forum.category.update", "forum.category.update"]);
  });
});

describe("posts: hide, unhide, history", () => {
  it("HIDE: hidden from everyone but its author and the moderators, with the reason to them; a line names the action only", async () => {
    const a = await person(app, unique("Author"));
    const reader = await person(app);
    const mod = await admin();
    age();
    const th = await start(a);
    later();
    const r = await reply(a, th.id, { body: "rude words" });
    refused(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, {}), 400, F.reasonEmpty);
    refused(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, { reason: "x".repeat(201) }), 400, F.reasonLong);
    refused(await mod.req("POST", `admin/forums/posts/${crypto.randomUUID()}/hide`, { reason: "spam" }), 404, F.postNotFound);
    const hidden = ok<ForumPostView>(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, { reason: "spam" }));
    expect(hidden).toMatchObject({ number: 2, body: "rude words", hidden: { at: new Date(t).toISOString(), reason: "spam" } });
    const seen = ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`));
    expect(seen.posts[1]).toEqual({ id: r.id, number: 2, createdAt: r.createdAt, author: expect.objectContaining({ id: a.id }), hidden: { at: new Date(t).toISOString() } });
    expect(seen.lines).toEqual([{ kind: "hidden", after: 2, at: new Date(t).toISOString(), number: 2 }]);
    expect(forumLineWords(seen.lines[0])).toBe("A moderator hid #2.");
    expect(JSON.stringify(seen)).not.toContain("spam");
    expect(JSON.stringify(seen)).not.toContain(mod.id);
    const own = ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}`));
    expect(own.posts[1]).toMatchObject({ body: "rude words", hidden: { reason: "spam" }, mine: true });
    expect(own.posts[1].editableUntil).toBeUndefined();
    refused(await a.req("PATCH", `forums/posts/${r.id}`, { body: "nicer" }), 409, F.postHidden);
    // Again: nothing (no second line).
    ok(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, { reason: "spam again" }));
    later();
    const back = ok<ForumPostView>(await mod.req("POST", `admin/forums/posts/${r.id}/unhide`));
    expect(back.hidden).toBeUndefined();
    const after = ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`));
    expect(after.posts[1]).toMatchObject({ body: "rude words" });
    expect(after.lines.map((l) => [l.kind, l.number])).toEqual([["hidden", 2], ["unhidden", 2]]);
    ok(await mod.req("POST", `admin/forums/posts/${r.id}/unhide`)); // again: nothing
    expect(ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`)).lines).toHaveLength(2);
    // A deleted post can't be hidden.
    ok(await a.req("DELETE", `forums/posts/${r.id}`), 204);
    refused(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, { reason: "late" }), 409, F.postDeleted);
    const audits = await db.select({ action: auditLog.action, target: auditLog.target }).from(auditLog).where(and(eq(auditLog.actorId, mod.id), like(auditLog.action, "forum.%")));
    expect(audits).toEqual([{ action: "forum.hide", target: `forum_post:${r.id}` }, { action: "forum.unhide", target: `forum_post:${r.id}` }]);
  });

  it("a post's history: every text an edit or its author's delete replaced, to the moderators", async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const th = await start(a, { title: "First title", body: "v1" });
    later();
    ok(await a.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: "v2", title: "Second title" }));
    later();
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    const h = ok<ForumPostHistory>(await mod.req("GET", `admin/forums/posts/${th.posts[0].id}/history`));
    expect(h).toMatchObject({ thread: { id: th.id, title: "Second title" }, post: { number: 1, deleted: { at: expect.any(String) } } });
    expect(h.revisions.map((r) => [r.cause, r.body, r.title])).toEqual([["edit", "v1", "First title"], ["delete", "v2", undefined]]);
    refused(await mod.req("GET", "admin/forums/posts/not-an-id/history"), 404, F.postNotFound);
  });
});

describe("threads: lock, pin, move, delete, restore, purge", () => {
  it("LOCK and UNLOCK, each a line; nothing to change is 400; again is nothing", async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const th = await start(a);
    refused(await mod.req("PATCH", `admin/forums/t/${th.id}`, {}), 400, F.nothingToChange);
    refused(await mod.req("PATCH", "admin/forums/t/ZZZZZZZZ", { locked: true }), 404, F.threadNotFound);
    expect(ok<ForumThreadSummary>(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: true })).locked).toBe(true);
    ok(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: true }));
    later();
    expect(ok<ForumThreadSummary>(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: false })).locked).toBe(false);
    const seen = ok<ForumThreadView>(await a.req("GET", `forums/t/${th.id}`));
    expect(seen.lines.map((l) => forumLineWords(l))).toEqual(["A moderator locked this thread.", "A moderator unlocked this thread."]);
  });

  it(`PIN: ${FORUM_LIMITS.pinsPerCategory} a category, the next 409; UNPIN frees a place; MOVE unpins and says from where to where`, async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const slug = "agents-and-tools";
    const ths: ForumThreadView[] = [];
    for (let i = 0; i < 4; i++) ths.push(await start(a, {}, slug));
    for (let i = 0; i < 3; i++) expect(ok<ForumThreadSummary>(await mod.req("PATCH", `admin/forums/t/${ths[i].id}`, { pinned: true })).pinned).toBe(true);
    refused(await mod.req("PATCH", `admin/forums/t/${ths[3].id}`, { pinned: true }), 409, F.pinsFull);
    const list = ok<ForumCategoryThreads>(await a.req("GET", `forums/c/${slug}`));
    expect(list.pinned.map((x) => x.id).sort()).toEqual(ths.slice(0, 3).map((x) => x.id).sort());
    expect(list.threads.map((x) => x.id)).toEqual([ths[3].id]);
    ok(await mod.req("PATCH", `admin/forums/t/${ths[0].id}`, { pinned: false }));
    ok(await mod.req("PATCH", `admin/forums/t/${ths[3].id}`, { pinned: true }));
    // Move a pinned thread: it leaves unpinned, with a line naming both categories by their names now.
    refused(await mod.req("PATCH", `admin/forums/t/${ths[1].id}`, { category: "nowhere" }), 404, F.categoryNotFound);
    const moved = ok<ForumThreadSummary>(await mod.req("PATCH", `admin/forums/t/${ths[1].id}`, { category: "help-and-feedback" }));
    expect(moved).toMatchObject({ category: { slug: "help-and-feedback" }, pinned: false });
    const seen = ok<ForumThreadView>(await a.req("GET", `forums/t/${ths[1].id}`));
    expect(seen.lines.map((l) => forumLineWords(l))).toEqual([
      "A moderator pinned this thread.", "A moderator moved this thread from AGENTS AND TOOLS to HELP AND FEEDBACK.",
    ]);
    expect(ok<ForumCategoryThreads>(await a.req("GET", `forums/c/${slug}`)).pinned.map((x) => x.id).sort()).toEqual([ths[2].id, ths[3].id].sort());
    // Move and pin together: pinned in the new category.
    expect(ok<ForumThreadSummary>(await mod.req("PATCH", `admin/forums/t/${ths[0].id}`, { category: "general", pinned: true }))).toMatchObject({ category: { slug: "general" }, pinned: true });
    // A move to where it is writes nothing.
    ok(await mod.req("PATCH", `admin/forums/t/${ths[0].id}`, { category: "general" }));
    expect(ok<ForumThreadView>(await a.req("GET", `forums/t/${ths[0].id}`)).lines.filter((l) => l.kind === "moved")).toHaveLength(1);
  });

  it("DELETE: the unknown thread's 404 for everyone; the deleted list says when it goes; RESTORE brings it back with a line", async () => {
    const a = await person(app);
    const reader = await person(app);
    const mod = await admin();
    age();
    const th = await start(a, { body: "see https://koinon.place/forums/t/ABCDEFGH" });
    later();
    const r = await reply(reader, th.id);
    ok(await mod.req("PATCH", `admin/forums/t/${th.id}`, { pinned: true }));
    ok(await mod.req("DELETE", `admin/forums/t/${th.id}`), 204);
    ok(await mod.req("DELETE", `admin/forums/t/${th.id}`), 204); // again: nothing
    const unknown = await reader.req("GET", "forums/t/ZZZZZZZZ");
    for (const who of [a, reader, mod]) {
      const res = await who.req("GET", `forums/t/${th.id}`);
      expect(res.statusCode).toBe(404);
      expect(res.body).toBe(unknown.body);
    }
    refused(await reader.req("PATCH", `forums/posts/${r.id}`, { body: "x" }), 404, F.postNotFound);
    expect(ok<ForumCategoryThreads>(await reader.req("GET", "forums/c/general")).threads.map((x) => x.id)).not.toContain(th.id);
    refused(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: true }), 404, F.threadNotFound);
    const list = ok<ForumDeletedThreads>(await mod.req("GET", "admin/forums/deleted"));
    const mine = list.threads.find((x) => x.id === th.id)!;
    expect(mine).toMatchObject({ deletedAt: new Date(t).toISOString(), purgeAt: new Date(t + FORUM_LIMITS.deletedKeepDays * DAY).toISOString(), pinned: false });
    later();
    const back = ok<ForumThreadSummary>(await mod.req("POST", `admin/forums/t/${th.id}/restore`));
    expect(back).toMatchObject({ id: th.id, pinned: false });
    expect(ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`)).lines.map((l) => l.kind)).toEqual(["pinned", "restored"]);
    ok(await mod.req("POST", `admin/forums/t/${th.id}/restore`)); // a live one: nothing
    refused(await mod.req("POST", "admin/forums/t/ZZZZZZZZ/restore"), 404, F.threadNotFound);
    const audits = (await db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.actorId, mod.id), like(auditLog.action, "forum.%")))).map((x) => x.action);
    expect(audits).toEqual(["forum.pin", "forum.thread.delete", "forum.thread.restore"]);
  });

  it("the purge: a thread deleted 30 days ago goes for good with its posts and their links; a younger one waits", async () => {
    const a = await person(app);
    const mod = await admin();
    age();
    const old = await start(a, { body: "https://koinon.place/library/7KQ2M9AB" });
    later();
    const young = await start(a);
    ok(await mod.req("DELETE", `admin/forums/t/${old.id}`), 204);
    t += FORUM_LIMITS.deletedKeepDays * DAY - 60_000;
    ok(await mod.req("DELETE", `admin/forums/t/${young.id}`), 204);
    expect(await app.forumSweeper.purgeOnce()).toBe(0); // 30 days less a minute
    t += 120_000;
    expect(await app.forumSweeper.purgeOnce()).toBe(1);
    expect(await db.select().from(forumThreads).where(eq(forumThreads.shortId, old.id))).toEqual([]);
    expect(await db.select().from(forumPosts).where(eq(forumPosts.id, old.posts[0].id))).toEqual([]);
    expect(await db.select().from(linkRefs).where(eq(linkRefs.sourceId, old.posts[0].id))).toEqual([]);
    refused(await mod.req("POST", `admin/forums/t/${old.id}/restore`), 404, F.threadNotFound);
    ok(await mod.req("POST", `admin/forums/t/${young.id}/restore`));
  });
});
