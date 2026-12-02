// What: the real HTTP client's closed-beta calls (httpApi in client.ts) against a stubbed fetch: the routes and methods
// docs/PHASE1-SPEC.md "Closed beta gate" names, X-Commons on every write, the invite code in the sign-up body, and the
// API's sentence surfacing as the error message.
// Why: the sign-up page and both admin pages show the API's sentences verbatim and must call exactly these routes.
// How to tell it works: `npm test -w apps/web`; written before the methods existed.
// What makes it stale: the routes moving.
import { afterEach, describe, expect, it, vi } from "vitest";
import { INVITE_CODE_INVALID } from "@commons/shared";
import { httpApi } from "./client";

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function stubFetch(answer: (c: Call) => { status: number; body?: unknown }) {
  const calls: Call[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const c: Call = { url, method: init.method ?? "GET", headers: (init.headers ?? {}) as Record<string, string>, body: init.body as string | undefined };
    calls.push(c);
    const a = answer(c);
    return new Response(a.body === undefined ? null : JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  });
  return calls;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe("httpApi: closed beta gate", () => {
  it("calls the routes, with X-Commons on every write", async () => {
    const calls = stubFetch((c) => ({ status: c.method === "GET" ? 200 : 201, body: c.url.includes("reports?") ? { reports: [], more: false } : c.method === "GET" ? [] : {} }));
    await httpApi.signupMode();
    await httpApi.listSiteInvites();
    await httpApi.createSiteInvite({ uses: 2, expiresInDays: 7, note: "n" });
    await httpApi.revokeSiteInvite("i/1");
    await httpApi.sendReport({ body: "b", page: "/", appVersion: "v" });
    await httpApi.listReports("closed");
    await httpApi.closeReport("r1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET /api/v1/auth/signup-mode",
      "GET /api/v1/admin/invites",
      "POST /api/v1/admin/invites",
      "POST /api/v1/admin/invites/i%2F1/revoke",
      "POST /api/v1/reports",
      "GET /api/v1/admin/reports?state=closed",
      "POST /api/v1/admin/reports/r1/close",
    ]);
    for (const c of calls.filter((x) => x.method === "POST")) expect(c.headers["X-Commons"]).toBe("1");
    expect(JSON.parse(calls[2].body!)).toEqual({ uses: 2, expiresInDays: 7, note: "n" });
  });

  it("the sign-up sends the code; a refusal carries the API's sentence", async () => {
    const calls = stubFetch(() => ({ status: 400, body: { error: INVITE_CODE_INVALID } }));
    await expect(httpApi.signup({ email: "a@example.com", password: "long enough password", displayName: "A", inviteCode: "X" })).rejects.toThrow(INVITE_CODE_INVALID);
    expect(JSON.parse(calls[0].body!).inviteCode).toBe("X");
  });
});
