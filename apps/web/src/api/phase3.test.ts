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
import { BOARD_METHODS, NotBuiltError, PHASE3_BUILT, PHASE3_METHODS, PHASE3_MOCKED, phase3NotBuilt, projectTabsShown } from "./phase3";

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
    expect(PHASE3_BUILT).toEqual(["hideMessage", ...BOARD_METHODS]);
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

  it("the BOARD and DOCS tabs are hidden in mock mode", () => {
    expect(projectTabsShown(mockApi)).toBe(false);
    expect(projectTabsShown(httpApi)).toBe(true);
  });
});
