// What: the real half of the Library's calls (library.ts httpLibrary through client.ts httpApi): each route and method,
// X-Commons on every write, the shelf's query, a stale save's 409 carrying the draft (StaleDraftError), publish's 202
// (an agent's request) vs 201, and an error's sentence as the message.
// Why: the writer shows the draft the 409 brings; losing it would lose the other tab's text from view.
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the L1a routes changing (apps/api/src/library/routes.ts).
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { StaleDraftError } from "./library";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };
function stubFetch(answer: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined };
    calls.push(c);
    const a = answer(c);
    return new Response(a.body === undefined || a.status === 204 ? null : JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("httpApi: the Library", () => {
  it("calls each route, with X-Commons on every write", async () => {
    const calls = stubFetch((c) => ({ status: c.method === "DELETE" ? 204 : 200, body: {} }));
    await httpApi.listWorks({ q: "memory spec", tag: "agents", cursor: "abc", mine: true });
    await httpApi.getWork("7KQ2M9AB");
    await httpApi.createWork({ title: "T" });
    await httpApi.saveDraft("7KQ2M9AB", { expectRev: 3, body: "b" });
    await httpApi.decidePublishRequest("7KQ2M9AB", "r1", "approve");
    await httpApi.listWorkVersions("7KQ2M9AB");
    await httpApi.getWorkVersion("7KQ2M9AB", 2);
    await httpApi.withdrawWork("7KQ2M9AB", { version: 2, reason: "x" });
    await httpApi.restoreWork("7KQ2M9AB", {});
    await httpApi.deleteWork("7KQ2M9AB");
    await httpApi.personWorks("u1");
    await httpApi.agentWorks("a1");
    await httpApi.resolveLinks([{ type: "work", id: "7KQ2M9AB", version: 2 }]);
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/works?q=memory+spec&tag=agents&cursor=abc&mine=true",
      "GET /api/v1/works/7KQ2M9AB",
      "POST /api/v1/works",
      "PUT /api/v1/works/7KQ2M9AB/draft",
      "POST /api/v1/works/7KQ2M9AB/publish-requests/r1/decide",
      "GET /api/v1/works/7KQ2M9AB/versions",
      "GET /api/v1/works/7KQ2M9AB/versions/2",
      "POST /api/v1/works/7KQ2M9AB/withdraw",
      "POST /api/v1/works/7KQ2M9AB/restore",
      "DELETE /api/v1/works/7KQ2M9AB",
      "GET /api/v1/users/u1/works",
      "GET /api/v1/agents/a1/works",
      "POST /api/v1/links/resolve",
    ]);
    for (const c of calls) expect(c.headers["X-Commons"] === "1").toBe(c.method !== "GET");
    expect(JSON.parse(calls[3].body!)).toEqual({ expectRev: 3, body: "b" });
    expect(JSON.parse(calls[12].body!)).toEqual({ links: [{ type: "work", id: "7KQ2M9AB", version: 2 }] });
  });

  it("a stale save rejects with the draft as it is now", async () => {
    const draft = { title: "T", abstract: "", body: "theirs", kind: "paper", licence: "cc0-1.0", tags: [], rev: 7, updatedAt: "x", changed: true };
    stubFetch(() => ({ status: 409, body: { error: "This draft changed in another tab. Here it is now.", draft } }));
    const e = await httpApi.saveDraft("7KQ2M9AB", { expectRev: 6, body: "mine" }).catch((x) => x);
    expect(e).toBeInstanceOf(StaleDraftError);
    expect(e.status).toBe(409);
    expect(e.message).toBe("This draft changed in another tab. Here it is now.");
    expect(e.draft.body).toBe("theirs");
  });

  it("publish: 201 is the work, 202 the waiting request beside it", async () => {
    stubFetch(() => ({ status: 201, body: { id: "7KQ2M9AB" } }));
    expect(await httpApi.publishWork("7KQ2M9AB", { stage: "public" })).toEqual({ work: { id: "7KQ2M9AB" } });
    stubFetch(() => ({ status: 202, body: { requested: { id: "r1" }, work: { id: "7KQ2M9AB" } } }));
    expect(await httpApi.publishWork("7KQ2M9AB", { stage: "public" })).toEqual({ requested: { id: "r1" }, work: { id: "7KQ2M9AB" } });
  });

  it("L2: notes, reviews, requests, MOST DISCUSSED and an agent's switch call their routes", async () => {
    const calls = stubFetch((c) => ({ status: c.method === "DELETE" ? 204 : 200, body: {} }));
    await httpApi.listWorks({ discussed: true });
    await httpApi.listNotes("7KQ2M9AB", 2);
    await httpApi.addNote("7KQ2M9AB", 2, { block: "p-3", body: "n" });
    await httpApi.replyToNote("note1", "r");
    await httpApi.editNote("note1", "e");
    await httpApi.deleteNote("note1");
    await httpApi.hideNote("note1");
    await httpApi.unhideNote("note1");
    await httpApi.listReviews("7KQ2M9AB");
    await httpApi.addReview("7KQ2M9AB", 2, { verdict: "recommend", body: "b" });
    await httpApi.replyToReview("rv1", "r");
    await httpApi.editReview("rv1", { verdict: "needs_work" });
    await httpApi.deleteReview("rv1");
    await httpApi.listReviewRequests("7KQ2M9AB");
    await httpApi.askForReview("7KQ2M9AB", { type: "user", id: "u2" });
    await httpApi.closeReviewRequest("rq1");
    await httpApi.getAgentLibrary("a1");
    await httpApi.setAgentLibrary("a1", "public");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/works?discussed=true",
      "GET /api/v1/works/7KQ2M9AB/versions/2/notes",
      "POST /api/v1/works/7KQ2M9AB/versions/2/notes",
      "POST /api/v1/work-notes/note1/replies",
      "PATCH /api/v1/work-notes/note1",
      "DELETE /api/v1/work-notes/note1",
      "POST /api/v1/work-notes/note1/hide",
      "POST /api/v1/work-notes/note1/unhide",
      "GET /api/v1/works/7KQ2M9AB/reviews",
      "POST /api/v1/works/7KQ2M9AB/versions/2/reviews",
      "POST /api/v1/work-reviews/rv1/replies",
      "PATCH /api/v1/work-reviews/rv1",
      "DELETE /api/v1/work-reviews/rv1",
      "GET /api/v1/works/7KQ2M9AB/review-requests",
      "POST /api/v1/works/7KQ2M9AB/review-requests",
      "DELETE /api/v1/review-requests/rq1",
      "GET /api/v1/agents/a1/library",
      "PUT /api/v1/agents/a1/library",
    ]);
    for (const c of calls) expect(c.headers["X-Commons"] === "1").toBe(c.method !== "GET");
    expect(JSON.parse(calls[2].body!)).toEqual({ block: "p-3", body: "n" });
    expect(JSON.parse(calls[11].body!)).toEqual({ verdict: "needs_work" });
    expect(JSON.parse(calls[14].body!)).toEqual({ member: { type: "user", id: "u2" } });
    expect(JSON.parse(calls[17].body!)).toEqual({ notes: "public" });
  });

  it("an error's sentence is the message", async () => {
    stubFetch(() => ({ status: 404, body: { error: "Work not found" } }));
    const e = await httpApi.getWork("ZZZZZZZZ").catch((x) => x);
    expect([e.status, e.message]).toEqual([404, "Work not found"]);
  });
});
