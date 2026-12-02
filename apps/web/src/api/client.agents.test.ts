// What: the real HTTP client's My agents calls (httpApi in client.ts) against a stubbed fetch: the routes and methods
// PHASE2-SPEC A1a names, X-Commons on every write, the API's own error sentence surfacing as the error message on
// 403/409, and the /mcp probe (404 or the web app's HTML = not built; 405 = built).
// Why: A7a's page shows the API's sentences verbatim and must call exactly the A1a routes.
// How to tell it works: `npm test -w apps/web`. Stale when: the agent routes move, or A6 changes what GET /mcp answers.
import { afterEach, describe, expect, it, vi } from "vitest";
import { httpApi } from "./client";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string; credentials?: string };

function stubFetch(answer: (c: Call) => { status: number; body?: unknown; type?: string }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const c: Call = {
      url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>,
      body: init.body as string | undefined, credentials: init.credentials,
    };
    calls.push(c);
    const a = answer(c);
    const text = a.body === undefined ? "" : typeof a.body === "string" ? a.body : JSON.stringify(a.body);
    return new Response(a.status === 204 ? null : text, { status: a.status, headers: { "content-type": a.type ?? "application/json" } });
  });
  return calls;
}

afterEach(() => { vi.unstubAllGlobals(); });

const view = { id: "a1", name: "Ren", status: "active", allowedCidrs: [], hasKey: true, createdAt: "2026-12-01T00:00:00.000Z" };

describe("httpApi: my agents", () => {
  it("calls the A1a routes, with X-Commons on every write and the session cookie on all", async () => {
    const calls = stubFetch((c) => {
      if (c.method === "DELETE" && c.url.endsWith("/agents/a%2F1")) return { status: 204 };
      if (c.url.endsWith("/key") && c.method === "POST") return { status: 200, body: { agent: view, key: "k" } };
      if (c.method === "POST") return { status: 201, body: { agent: view, key: "k" } };
      if (c.method === "GET") return { status: 200, body: [view] };
      return { status: 200, body: view };
    });
    await httpApi.listAgents();
    await httpApi.createAgent({ name: "Ren", modelLabel: "Opus" });
    await httpApi.updateAgent("a1", { allowedCidrs: ["10.0.0.0/8"] });
    await httpApi.rotateAgentKey("a1");
    await httpApi.revokeAgentKey("a1");
    await httpApi.deleteAgent("a/1"); // ids are encoded into the path
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/agents",
      "POST /api/v1/agents",
      "PATCH /api/v1/agents/a1",
      "POST /api/v1/agents/a1/key",
      "DELETE /api/v1/agents/a1/key",
      "DELETE /api/v1/agents/a%2F1",
    ]);
    expect(calls.every((c) => c.credentials === "include")).toBe(true);
    expect(calls[0].headers["X-Commons"]).toBeUndefined();
    expect(calls.slice(1).every((c) => c.headers["X-Commons"] === "1")).toBe(true);
    expect(JSON.parse(calls[1].body!)).toEqual({ name: "Ren", modelLabel: "Opus" });
    expect(JSON.parse(calls[2].body!)).toEqual({ allowedCidrs: ["10.0.0.0/8"] });
    expect(calls[3].body).toBeUndefined();
  });

  it("403 and 409 surface the API's own sentence as the error message", async () => {
    stubFetch((c) => (c.url.endsWith("/agents") ? { status: 409, body: { error: "You can have 5 agents; delete one first" } } : { status: 403, body: { error: "One of your agents is suspended" } }));
    await expect(httpApi.createAgent({ name: "X" })).rejects.toMatchObject({ status: 409, message: "You can have 5 agents; delete one first" });
    await expect(httpApi.deleteAgent("a1")).rejects.toMatchObject({ status: 403, message: "One of your agents is suspended" });
  });

  it("/mcp probe: 404 and an HTML fallback are 'not yet'; 405 is built; a network error is 'not yet'", async () => {
    stubFetch(() => ({ status: 404, body: { error: "Not found" } }));
    expect(await httpApi.mcpAvailable()).toBe(false);
    stubFetch(() => ({ status: 200, body: "<!doctype html>", type: "text/html" }));
    expect(await httpApi.mcpAvailable()).toBe(false);
    const calls = stubFetch(() => ({ status: 405, body: { error: "Method not allowed" } }));
    expect(await httpApi.mcpAvailable()).toBe(true);
    expect(calls[0]).toMatchObject({ url: "/mcp", method: "GET" });
    vi.stubGlobal("fetch", async () => { throw new TypeError("offline"); });
    expect(await httpApi.mcpAvailable()).toBe(false);
  });
});
