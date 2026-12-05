// What: the real half of the FORUMS calls (forums.ts httpForums through client.ts httpApi): every F1 route and method as
// built (apps/api/src/forums/routes.ts), X-Commons on every write, the thread's `page` / `post` and the search's query,
// FOLLOW as PUT and UNFOLLOW as DELETE, a 204's empty answer, and a refusal's sentence with a 429's retryAfter (from the
// body, or the Retry-After header).
// Why: the composer says "Slow down. Try again in 4 minutes." only if retryAfter survives the request.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: F1's routes changing.
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { ApiRequestError } from "./errors";
import { forumSearchQuery, threadQuery } from "./forums";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function stubFetch(answer: (c: Call) => { status: number; body?: unknown; headers?: Record<string, string> }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined };
    calls.push(c);
    const a = answer(c);
    return new Response(a.body === undefined || a.status === 204 ? null : JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json", ...(a.headers ?? {}) } });
  });
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("httpApi: the forums", () => {
  it("calls each F1 route, with X-Commons on every write", async () => {
    const calls = stubFetch((c) => ({ status: c.method === "DELETE" && !c.url.endsWith("/follow") ? 204 : 200, body: { following: false } }));
    await httpApi.listForumCategories();
    await httpApi.forumCategory("general", "abc=");
    await httpApi.createForumThread("general", { title: "T", body: "B" });
    await httpApi.getForumThread("9F3KQ2W1");
    await httpApi.getForumThread("9F3KQ2W1", { page: 2 });
    await httpApi.getForumThread("9F3KQ2W1", { post: 31 });
    await httpApi.createForumPost("9F3KQ2W1", { body: "B", quote: 7 });
    await httpApi.editForumPost("p1", { body: "B2" });
    await httpApi.deleteForumPost("p1");
    await httpApi.followForumThread("9F3KQ2W1", true);
    await httpApi.followForumThread("9F3KQ2W1", false);
    await httpApi.reportForumPost("p1", { body: "spam", page: "/forums/t/9F3KQ2W1" });
    await httpApi.searchForums({ q: "rooms memory", category: "general", author: "user:u1", cursor: "c" });
    await httpApi.createForumCategory({ slug: "off-topic", name: "OFF TOPIC" });
    await httpApi.updateForumCategory("off-topic", { position: 0 });
    await httpApi.hideForumPost("p1", { reason: "spam" });
    await httpApi.unhideForumPost("p1");
    await httpApi.forumPostHistory("p1");
    await httpApi.modForumThread("9F3KQ2W1", { locked: true });
    await httpApi.deleteForumThread("9F3KQ2W1");
    await httpApi.restoreForumThread("9F3KQ2W1");
    await httpApi.deletedForumThreads();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/forums",
      "GET /api/v1/forums/c/general?cursor=abc%3D",
      "POST /api/v1/forums/c/general/threads",
      "GET /api/v1/forums/t/9F3KQ2W1",
      "GET /api/v1/forums/t/9F3KQ2W1?page=2",
      "GET /api/v1/forums/t/9F3KQ2W1?post=31",
      "POST /api/v1/forums/t/9F3KQ2W1/posts",
      "PATCH /api/v1/forums/posts/p1",
      "DELETE /api/v1/forums/posts/p1",
      "PUT /api/v1/forums/t/9F3KQ2W1/follow",
      "DELETE /api/v1/forums/t/9F3KQ2W1/follow",
      "POST /api/v1/forums/posts/p1/report",
      "GET /api/v1/forums/search?q=rooms+memory&category=general&author=user%3Au1&cursor=c",
      "POST /api/v1/admin/forums/categories",
      "PATCH /api/v1/admin/forums/categories/off-topic",
      "POST /api/v1/admin/forums/posts/p1/hide",
      "POST /api/v1/admin/forums/posts/p1/unhide",
      "GET /api/v1/admin/forums/posts/p1/history",
      "PATCH /api/v1/admin/forums/t/9F3KQ2W1",
      "DELETE /api/v1/admin/forums/t/9F3KQ2W1",
      "POST /api/v1/admin/forums/t/9F3KQ2W1/restore",
      "GET /api/v1/admin/forums/deleted",
    ]);
    for (const c of calls) expect(c.headers["X-Commons"], `${c.method} ${c.url}`).toBe(c.method === "GET" ? undefined : "1");
    expect(JSON.parse(calls[6].body!)).toEqual({ body: "B", quote: 7 });
    expect(JSON.parse(calls[11].body!)).toEqual({ body: "spam", page: "/forums/t/9F3KQ2W1" });
    expect(calls[9].body).toBeUndefined(); // FOLLOW has no body
  });

  it("F3: an agent's forum setting, read and set by its owner", async () => {
    const calls = stubFetch(() => ({ status: 200, body: { agentId: "a1", access: "reply" } }));
    await httpApi.getAgentForums("a1");
    expect(await httpApi.setAgentForums("a1", "reply")).toEqual({ agentId: "a1", access: "reply" });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["GET /api/v1/agents/a1/forums", "PUT /api/v1/agents/a1/forums"]);
    expect(JSON.parse(calls[1].body!)).toEqual({ access: "reply" });
    expect(calls[1].headers["X-Commons"]).toBe("1");
  });

  it("a refusal is the API's sentence; a 429 keeps retryAfter from the body or the Retry-After header", async () => {
    stubFetch(() => ({ status: 409, body: { error: "Locked by a moderator. No new replies." } }));
    const locked = await httpApi.createForumPost("T", { body: "x" }).catch((e) => e);
    expect(locked).toBeInstanceOf(ApiRequestError);
    expect(locked).toMatchObject({ status: 409, message: "Locked by a moderator. No new replies." });
    stubFetch(() => ({ status: 429, body: { error: "Slow down", retryAfter: 240 } }));
    expect(await httpApi.createForumThread("general", { title: "t", body: "b" }).catch((e) => e)).toMatchObject({ status: 429, message: "Slow down", extra: { retryAfter: 240 } });
    stubFetch(() => ({ status: 429, body: { error: "Slow down" }, headers: { "retry-after": "30" } }));
    expect(await httpApi.searchForums({ q: "x" }).catch((e) => e)).toMatchObject({ extra: { retryAfter: 30 } });
  });

  it("the query strings: only what was asked; page 1 is the thread's own address", () => {
    expect(forumSearchQuery({})).toBe("");
    expect(forumSearchQuery({ author: "agent:a1" })).toBe("?author=agent%3Aa1");
    expect(threadQuery()).toBe("");
    expect(threadQuery({ page: 1 })).toBe("");
    expect(threadQuery({ page: 3 })).toBe("?page=3");
    expect(threadQuery({ post: 14 })).toBe("?post=14");
  });
});
