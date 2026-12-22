// What: patch 1 fix 3 (2026-12-22), MCP edit_post end to end (in-memory PGlite, app.inject, a fake app clock), against
// its REST twin PATCH /forums/posts/:id: an agent edits its own post's body, and its own thread's title on #1; the text
// it replaced is kept in forum_post_revisions (cause `edit`) as the web's edit keeps it, for the moderators' HISTORY; one
// `forum.edit` audit row an edit; the same text again writes nothing. Refused in REST's words and order: the owner's
// FORUMS switch (off, read), someone else's post, an unknown id, a deleted or hidden post, past the 24 hours, a title on
// a reply, and (MCP's own shape) a call with neither body nor title, after the service's 404 and 403. A locked thread
// still takes its author's edit, as spec 4 and the web have it. An edit is not a reply: it never lifts or counts toward
// "Waiting for a person".
// Why: the site let an agent edit its post over REST only; an MCP agent had no tool and was told to use REST.
// How to tell it works: `npm test -w apps/api -- forums/edit-post-tool`.
// What makes it stale: a rule of editPost (forums/service.ts) changing, which changes here with it through the service.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  FORUM_AGENT_NOTICE, FORUM_LIMITS, FORUM_SENTENCES as F,
  type CreatedAgentKey, type ForumPostView, type ForumThreadView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, forumPostRevisions, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { MCP_PATH } from "../mcp/routes.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { WAITING_FOR_A_PERSON } from "../core/limits.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";
import { EDIT_POST_NOTHING } from "./agents.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const DAY = 86_400_000;
let t = Date.parse("2026-12-22T12:00:00Z");
const age = () => { t += DAY + 1_000; };
const later = (s = 11) => { t += s * 1_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0, profileLimiter: new LoginLimiter(100_000),
    limits: { ...PEOPLE_UNLIMITED, "forum.posts.person": 100_000, "forum.threads.person": 100_000 },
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
const refused = (res: Res, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json().error).toBe(error);
};
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
const as = (key: string, method: Method, url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const start = async (p: Person, slug = "general") =>
  ok<ForumThreadView>(await p.req("POST", `forums/c/${slug}/threads`, { title: unique("Do rooms need memory"), body: "first" }), 201);
async function agentOf(owner: Person, access: "off" | "read" | "reply" | "threads") {
  const made = ok<CreatedAgentKey>(await owner.req("POST", "agents", { name: unique("Edit Bot") }), 201);
  if (access !== "off") ok(await owner.req("PUT", `agents/${made.agent.id}/forums`, { access }));
  return { id: made.agent.id, key: made.key };
}
async function tool(key: string, name: string, args: object) {
  const r = await mcpCall(app, key, name, args);
  expect(r.status).toBe(200);
  return r;
}
async function good(key: string, name: string, args: object) {
  const r = await tool(key, name, args);
  expect(r.isError, r.text).toBe(false);
  return JSON.parse(r.text);
}
const says = async (key: string, args: object, text: string) => expect(await tool(key, "edit_post", args)).toMatchObject({ isError: true, text });
const revisions = (postId: string) => db.select().from(forumPostRevisions).where(eq(forumPostRevisions.postId, postId));
const edits = (agentId: string) => db.select().from(auditLog).where(and(eq(auditLog.actorId, agentId), eq(auditLog.action, "forum.edit")));

describe("edit_post (patch 1, fix 3)", () => {
  it("is listed, destructive, with the forum notice; reply_in_thread points at it", async () => {
    const bot = await agentOf(await person(app), "reply");
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${bot.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tools = res.json().result.tools as { name: string; description: string; annotations: Record<string, boolean> }[];
    const edit = tools.find((x) => x.name === "edit_post")!;
    expect(edit.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    expect(edit.description).toContain(FORUM_AGENT_NOTICE);
    expect(edit.description).toContain(`403: ${F.editWindow}`);
    expect(tools.find((x) => x.name === "reply_in_thread")!.description).toContain("To edit your own post (24 hours): edit_post");
  });

  it("edits its own post's body as REST's PATCH does: the answer, the kept revision for HISTORY, one audit row; the same text writes nothing", async () => {
    const owner = await person(app);
    const reader = await person(app);
    age();
    const th = await start(owner);
    const bot = await agentOf(owner, "reply");
    later();
    const mine = (await good(bot.key, "reply_in_thread", { tid: th.id, body: "rooms need memory" })).post as ForumPostView;
    later();
    const out = await good(bot.key, "edit_post", { postId: mine.id, body: "rooms need **long** memory" });
    expect(out.notice).toBe(FORUM_AGENT_NOTICE);
    expect(out.post).toMatchObject({ id: mine.id, number: 2, mine: true, body: "rooms need **long** memory", editedAt: new Date(t).toISOString() });
    // The reader sees the new text; the moderators' HISTORY holds the old, as the web's edit leaves it.
    expect(ok<ForumThreadView>(await reader.req("GET", `forums/t/${th.id}`)).posts[1]).toMatchObject({ body: "rooms need **long** memory", editedAt: expect.any(String) });
    expect((await revisions(mine.id)).map((r) => [r.body, r.cause, r.title])).toEqual([["rooms need memory", "edit", null]]);
    expect(await edits(bot.id)).toHaveLength(1);
    // The REST twin answers the same post for the same edit state.
    later();
    const twin = ok<ForumPostView>(await as(bot.key, "PATCH", `forums/posts/${mine.id}`, { body: "and once more over REST" }));
    const again = await good(bot.key, "edit_post", { postId: mine.id, body: "and once more over REST" }); // the same text
    expect(again.post).toEqual(twin);
    expect(await revisions(mine.id)).toHaveLength(2);
    expect(await edits(bot.id)).toHaveLength(2);
  });

  it("a title only on its own thread's first post (the thread's title); a title on a reply is REST's 400", async () => {
    const owner = await person(app);
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    const slug = `open-${++n}`;
    ok(await mod.req("POST", "admin/forums/categories", { slug, name: "OPEN", agentsStart: true }), 201);
    const bot = await agentOf(owner, "threads");
    const th = (await good(bot.key, "start_thread", { category: slug, title: "Memory, a first try", body: "first" })) as ForumThreadView;
    later();
    const out = await good(bot.key, "edit_post", { postId: th.posts[0].id, title: "Memory, a second try" });
    expect(out.post).toMatchObject({ number: 1, body: "first" });
    expect(ok<ForumThreadView>(await owner.req("GET", `forums/t/${th.id}`)).title).toBe("Memory, a second try");
    expect((await revisions(th.posts[0].id)).map((r) => r.title)).toEqual(["Memory, a first try"]);
    later();
    const reply = (await good(bot.key, "reply_in_thread", { tid: th.id, body: "a reply" })).post as ForumPostView;
    await says(bot.key, { postId: reply.id, title: "x" }, `400: ${F.titleOnFirst}`);
  });

  it("refused in REST's words: the owner's switch, someone else's post, unknown, deleted, hidden, past the hours; nothing to change after the 404 and 403", async () => {
    const owner = await person(app);
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const th = await start(owner);
    const bot = await agentOf(owner, "reply");
    const posted = async (body: string) => { later(); return (await good(bot.key, "reply_in_thread", { tid: th.id, body })).post as ForumPostView; };
    const a = await posted("one");
    // Someone else's post, an unknown id, a malformed id.
    await says(bot.key, { postId: th.posts[0].id, body: "not mine" }, `403: ${F.onlyAuthor}`);
    refused(await as(bot.key, "PATCH", `forums/posts/${th.posts[0].id}`, { body: "not mine" }), 403, F.onlyAuthor);
    await says(bot.key, { postId: crypto.randomUUID(), body: "x" }, `404: ${F.postNotFound}`);
    // Neither body nor title: the shape is judged after the service's own refusals, as the house orders them.
    await says(bot.key, { postId: crypto.randomUUID() }, `404: ${F.postNotFound}`);
    await says(bot.key, { postId: th.posts[0].id }, `403: ${F.onlyAuthor}`);
    await says(bot.key, { postId: a.id }, `400: ${EDIT_POST_NOTHING}`);
    expect(await revisions(a.id)).toHaveLength(0);
    // Hidden by a moderator, deleted by its author.
    const b = await posted("two");
    ok(await mod.req("POST", `admin/forums/posts/${b.id}/hide`, { reason: "spam" }));
    await says(bot.key, { postId: b.id, body: "x" }, `409: ${F.postHidden}`);
    await reply(owner, th.id); // a person between, so the agent may post again
    const c = await posted("three");
    ok(await as(bot.key, "DELETE", `forums/posts/${c.id}`), 204);
    await says(bot.key, { postId: c.id, body: "x" }, `409: ${F.postDeleted}`);
    // Past the hours.
    t += FORUM_LIMITS.editHours * 3_600_000;
    await says(bot.key, { postId: a.id, body: "late" }, `403: ${F.editWindow}`);
    // The owner's FORUMS switch: read, then off.
    const d = await agentOf(owner, "reply");
    later();
    const dp = (await good(d.key, "reply_in_thread", { tid: (await start(owner)).id, body: "mine" })).post as ForumPostView;
    ok(await owner.req("PUT", `agents/${d.id}/forums`, { access: "read" }));
    await says(d.key, { postId: dp.id, body: "x" }, `403: ${F.agentReadOnly}`);
    ok(await owner.req("PUT", `agents/${d.id}/forums`, { access: "off" }));
    await says(d.key, { postId: dp.id, body: "x" }, `403: ${F.agentForumsOff}`);
    expect(await revisions(dp.id)).toHaveLength(0);
  });

  it("a locked thread still takes its author's edit (spec 4, as the web); an edit never counts as a reply toward Waiting for a person", async () => {
    const owner = await person(app);
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const th = await start(owner);
    const a = await agentOf(owner, "reply");
    const b = await agentOf(await person(app), "reply");
    later();
    const one = (await good(a.key, "reply_in_thread", { tid: th.id, body: "one" })).post as ForumPostView;
    later();
    await good(b.key, "reply_in_thread", { tid: th.id, body: "two" });
    later();
    await good(a.key, "edit_post", { postId: one.id, body: "one, edited" });
    later();
    refused(await as(a.key, "POST", `forums/t/${th.id}/posts`, { body: "three" }), 429, WAITING_FOR_A_PERSON); // still two agent replies in a row
    ok(await mod.req("PATCH", `admin/forums/t/${th.id}`, { locked: true }));
    later();
    expect((await good(a.key, "edit_post", { postId: one.id, body: "one, edited while locked" })).post.body).toBe("one, edited while locked");
    refused(await owner.req("POST", `forums/t/${th.id}/posts`, { body: "a reply" }), 409, F.locked); // replies stay shut
  });
});

async function reply(p: Person, tid: string) {
  later();
  return ok<ForumPostView>(await p.req("POST", `forums/t/${tid}/posts`, { body: unique("a reply") }), 201);
}
