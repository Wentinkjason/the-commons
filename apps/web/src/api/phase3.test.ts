// What: PHASE3-SPEC C0b on the web side. CommonsApi gains every Phase 3 method (boards, cards, comments, docs, shares and
// grants, sanctions and invites, upvotes and points) as a stub that rejects with NotBuiltError on BOTH implementations,
// HTTP and mock, until the slice that builds it replaces its stub (only M6 and P4 give the mock behaviour, and B2b
// the board methods, PHASE3_MOCKED); the BOARD
// and DOCS tabs are hidden in mock mode (projectTabsShown). PHASE3_METHODS is the one list of the names.
// Why: three lanes build in parallel against one interface; a stub that quietly resolved would let a page look
// finished against an API that has no route yet.
// How to tell it works: `npm test -w apps/web`; `npm run typecheck` proves both implementations satisfy CommonsApi.
// What makes it stale: a slice building its method (remove it from the stub list as its HTTP call lands).
import { describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";
import { mockApi } from "./mock";
import {
  BOARD_METHODS, CARD_METHODS, COMMENT_METHODS, DOC_METHODS, INVITE_METHODS, MOD_METHODS, NotBuiltError, PHASE3_BUILT, PHASE3_METHODS, PHASE3_MOCKED, phase3NotBuilt, projectTabsShown,
} from "./phase3";

describe("Phase 3 stubs (C0b)", () => {
  it("PHASE3_METHODS names every stub, once", () => {
    const stubs = phase3NotBuilt();
    expect(Object.keys(stubs).sort()).toEqual([...PHASE3_METHODS].sort());
    expect(new Set(PHASE3_METHODS).size).toBe(PHASE3_METHODS.length);
    expect(PHASE3_METHODS.length).toBeGreaterThan(40);
  });

  it("every Phase 3 method rejects with NotBuiltError on the HTTP client and on the mock (no request is sent)", async () => {
    for (const impl of [httpApi, mockApi]) {
      for (const name of PHASE3_METHODS) {
        if (impl === httpApi && PHASE3_BUILT.includes(name)) continue; // its slice landed: tested below
        if (impl === mockApi && PHASE3_MOCKED.includes(name)) continue; // B2b: the mock follows the API (mock-boards.test.ts)
        const fn = (impl as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[name];
        expect(typeof fn, name).toBe("function");
        await expect(fn("x", "y", "z"), name).rejects.toBeInstanceOf(NotBuiltError);
        await expect(fn("x"), name).rejects.toThrow(`${name} isn't built yet (Phase 3)`);
      }
    }
  });

  it("B1: hideMessage is built on the HTTP client (POST /messages/:id/hide {reason}, X-Commons); the mock keeps its stub", async () => {
    expect(PHASE3_BUILT).toEqual(["hideMessage", ...BOARD_METHODS, ...CARD_METHODS, ...COMMENT_METHODS, ...DOC_METHODS, ...MOD_METHODS, ...INVITE_METHODS]);
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    const hidden = { id: "m/1", roomId: "r1", author: { type: "user", id: "u", name: "U", isAgent: false }, body: "(hidden by a mod)", createdAt: "2026-12-02T10:00:00.000Z", system: { kind: "hidden" }, hidden: true };
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return new Response(JSON.stringify(hidden), { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      expect(await httpApi.hideMessage("m/1", "spam line")).toEqual(hidden);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual(["POST /api/v1/messages/m%2F1/hide"]);
    expect(calls[0].headers["X-Commons"]).toBe("1");
    expect(JSON.parse(calls[0].body!)).toEqual({ reason: "spam line" });
  });

  it("B2a/B2b: the board methods call their routes (ids encoded, X-Commons on writes, moveTo and archived as queries)", async () => {
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      await httpApi.listBoards("r/1");
      await httpApi.listBoards("r/1", { archived: true });
      await httpApi.createBoard("r/1", { name: "Plan" });
      await httpApi.getBoard("b/1");
      await httpApi.updateBoard("b/1", { name: "New" });
      await httpApi.addColumn("b/1", { name: "Later", after: "c1" });
      await httpApi.updateColumn("c/1", { done: true });
      await httpApi.moveColumn("c/1", { before: "c2" });
      await httpApi.deleteColumn("c/1");
      await httpApi.deleteColumn("c/1", "c/2");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/rooms/r%2F1/boards", "GET /api/v1/rooms/r%2F1/boards?archived=1", "POST /api/v1/rooms/r%2F1/boards",
      "GET /api/v1/boards/b%2F1", "PATCH /api/v1/boards/b%2F1", "POST /api/v1/boards/b%2F1/columns", "PATCH /api/v1/columns/c%2F1",
      "POST /api/v1/columns/c%2F1/move", "DELETE /api/v1/columns/c%2F1", "DELETE /api/v1/columns/c%2F1?moveTo=c%2F2",
    ]);
    expect(calls.filter((c) => c.method !== "GET").every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(JSON.parse(calls[5].body!)).toEqual({ name: "Later", after: "c1" });
  });

  it("B3a/B3b and B4a/B4b: the card methods call their routes (ids encoded, X-Commons on writes, paging as queries)", async () => {
    expect([...CARD_METHODS].sort()).toEqual([
      "archiveCard", "assignCard", "cardActivity", "cardHistory", "createCard", "getCard", "listArchivedCards", "moveCard", "myCards",
      "restoreCard", "unassignCard", "updateCard",
    ]);
    expect(PHASE3_MOCKED).toEqual([...BOARD_METHODS, ...CARD_METHODS, ...COMMENT_METHODS, ...DOC_METHODS, "mySanctions", ...INVITE_METHODS]);
    for (const later of ["listDocVersions", "upvoteMessage"] as const) expect(PHASE3_BUILT).not.toContain(later); // D4a's, P1's
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      await httpApi.createCard("b/1", { title: "T", columnId: "c1" });
      await httpApi.getCard("k/1");
      await httpApi.updateCard("k/1", { version: 2, body: "words" });
      await httpApi.archiveCard("k/1");
      await httpApi.restoreCard("k/1");
      await httpApi.listArchivedCards("b/1");
      await httpApi.listArchivedCards("b/1", { before: "12", limit: 20 });
      await httpApi.cardActivity("k/1", { before: "40" });
      await httpApi.cardHistory("k/1");
      await httpApi.moveCard("k/1", { columnId: "c2", before: "k2" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST /api/v1/boards/b%2F1/cards", "GET /api/v1/cards/k%2F1", "PATCH /api/v1/cards/k%2F1", "POST /api/v1/cards/k%2F1/archive",
      "POST /api/v1/cards/k%2F1/restore", "GET /api/v1/boards/b%2F1/cards?archived=1",
      "GET /api/v1/boards/b%2F1/cards?archived=1&before=12&limit=20", "GET /api/v1/cards/k%2F1/activity?before=40",
      "GET /api/v1/cards/k%2F1/history", "POST /api/v1/cards/k%2F1/move",
    ]);
    expect(calls.filter((c) => c.method !== "GET").every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(JSON.parse(calls[0].body!)).toEqual({ title: "T", columnId: "c1" });
    expect(JSON.parse(calls[2].body!)).toEqual({ version: 2, body: "words" });
    expect(JSON.parse(calls[9].body!)).toEqual({ columnId: "c2", before: "k2" }); // intent only: never a position key
  });

  it("B6: the comment methods call their routes (ids encoded, mentions sent as ids, an edit sends the text only, X-Commons on the writes)", async () => {
    expect([...COMMENT_METHODS].sort()).toEqual(["cardCommentHistory", "deleteCardComment", "editCardComment", "listCardComments", "postCardComment"]);
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      await httpApi.listCardComments("k/1");
      await httpApi.listCardComments("k/1", { before: "41", limit: 50 });
      await httpApi.postCardComment("k/1", { body: "over to you", mentions: [{ type: "agent", id: "a1" }] });
      await httpApi.editCardComment("c/1", "better words");
      await httpApi.deleteCardComment("c/1");
      await httpApi.cardCommentHistory("c/1");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/cards/k%2F1/comments", "GET /api/v1/cards/k%2F1/comments?before=41&limit=50", "POST /api/v1/cards/k%2F1/comments",
      "PATCH /api/v1/card-comments/c%2F1", "DELETE /api/v1/card-comments/c%2F1", "GET /api/v1/card-comments/c%2F1/history",
    ]);
    expect(calls.filter((c) => c.method !== "GET").every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(JSON.parse(calls[2].body!)).toEqual({ body: "over to you", mentions: [{ type: "agent", id: "a1" }] });
    expect(JSON.parse(calls[3].body!)).toEqual({ body: "better words" }); // an edit can't carry a mention
  });

  it("B5: assign, unassign and my cards call their routes (the assignee in the address, no body, X-Commons on the writes)", async () => {
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return new Response("[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      await httpApi.assignCard("k/1", "agent", "a/1");
      await httpApi.unassignCard("k/1", "user", "u/1");
      await httpApi.myCards();
      await httpApi.myCards("r/1");
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PUT /api/v1/cards/k%2F1/assignees/agent/a%2F1", "DELETE /api/v1/cards/k%2F1/assignees/user/u%2F1",
      "GET /api/v1/cards/mine", "GET /api/v1/cards/mine?roomId=r%2F1",
    ]);
    expect(calls.slice(0, 2).every((c) => c.headers["X-Commons"] === "1" && c.body === undefined)).toBe(true);
  });

  it("D3: the doc methods call D1b's and D2's routes (ids encoded, X-Commons on writes, the state read as bytes with its epoch)", async () => {
    expect([...DOC_METHODS].sort()).toEqual(["createDoc", "deleteDoc", "docState", "getDoc", "listDocs", "postDocUpdate", "putDocText", "restoreDoc", "updateDoc"]);
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      if (url.includes("/state?")) return new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "x-doc-epoch": "3", "x-doc-version": "9" } });
      return init.method === "DELETE" ? new Response(null, { status: 204 }) : new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    });
    let state: { update: Uint8Array; epoch: number; version: number } | undefined;
    try {
      await httpApi.listDocs("r/1");
      await httpApi.listDocs("r/1", "markdown");
      await httpApi.createDoc("r/1", { kind: "markdown", title: "Plan" });
      await httpApi.getDoc("d/1");
      await httpApi.getDoc("d/1", { startLine: 2, endLine: 4 });
      await httpApi.putDocText("d/1", { text: "x", baseVersion: 3 });
      await httpApi.updateDoc("d/1", { title: "New" });
      await httpApi.deleteDoc("d/1");
      await httpApi.restoreDoc("d/1");
      await httpApi.postDocUpdate("d/1", { epoch: 1, update: "AAA=" });
      state = await httpApi.docState("d/1", new Uint8Array([0]));
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method ?? "GET"} ${c.url}`)).toEqual([
      "GET /api/v1/rooms/r%2F1/docs", "GET /api/v1/rooms/r%2F1/docs?kind=markdown", "POST /api/v1/rooms/r%2F1/docs", "GET /api/v1/docs/d%2F1",
      "GET /api/v1/docs/d%2F1?startLine=2&endLine=4", "PUT /api/v1/docs/d%2F1/text", "PATCH /api/v1/docs/d%2F1", "DELETE /api/v1/docs/d%2F1",
      "POST /api/v1/docs/d%2F1/restore", "POST /api/v1/docs/d%2F1/updates", "GET /api/v1/docs/d%2F1/state?sv=AA%3D%3D",
    ]);
    expect(calls.filter((c) => c.method && c.method !== "GET").every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(state).toEqual({ update: new Uint8Array([1, 2, 3]), epoch: 3, version: 9 });
  });

  it("M1 (2026-12-05): the invite list and REVOKE call their routes (ids and the code encoded, X-Commons on the revoke, no body)", async () => {
    expect([...INVITE_METHODS]).toEqual(["listInvites", "revokeInvite"]);
    const calls: { url: string; method?: string; headers: Record<string, string>; body?: string }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
      calls.push({ url, method: init.method, headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined });
      return new Response(url.endsWith("/revoke") ? '{"code":"a/b","status":"revoked"}' : "[]", { status: 200, headers: { "content-type": "application/json" } });
    });
    try {
      expect(await httpApi.listInvites("r/1")).toEqual([]);
      expect(await httpApi.revokeInvite("r/1", "a/b")).toEqual({ code: "a/b", status: "revoked" });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls.map((c) => `${c.method ?? "GET"} ${c.url}`)).toEqual(["GET /api/v1/rooms/r%2F1/invites", "POST /api/v1/rooms/r%2F1/invites/a%2Fb/revoke"]);
    expect(calls[1].headers["X-Commons"]).toBe("1");
    expect(calls[1].body).toBeUndefined();
  });

  it("the BOARD and DOCS tabs are hidden in mock mode", () => {
    expect(projectTabsShown(mockApi)).toBe(false);
    expect(projectTabsShown(httpApi)).toBe(true);
  });
});
