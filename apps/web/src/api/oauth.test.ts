// What: MCP OAuth (2026-12-17), the web's calls (api/oauth.ts): each goes to its route with its body, and the consent
// page keeps only the authorize parameters from its address.
// How to tell it works: `npm test -w apps/web`. What makes it stale: a route in apps/api/src/oauth/routes.ts changing.
import { describe, expect, it } from "vitest";
import { authorizeParams, httpOAuth } from "./oauth";

describe("httpOAuth", () => {
  it("sends each call to its route", async () => {
    const calls: unknown[][] = [];
    const request = (async (...a: unknown[]) => { calls.push(a); return {}; }) as never;
    const o = httpOAuth(request);
    const params = {
      response_type: "code", client_id: "c1", redirect_uri: "https://client.example/cb", code_challenge: "x".repeat(43),
      code_challenge_method: "S256", state: "s&1",
    };
    await o.oauthConsent(params);
    await o.oauthDecide({ ...params, decision: "approve", agentId: "a1" });
    await o.listAgentOAuth("a/1");
    await o.revokeAgentOAuth("a1", "g1");
    expect(calls).toEqual([
      ["GET", `/oauth/consent?${new URLSearchParams(params)}`],
      ["POST", "/oauth/consent", { ...params, decision: "approve", agentId: "a1" }],
      ["GET", "/agents/a%2F1/oauth"],
      ["DELETE", "/agents/a1/oauth/g1"],
    ]);
  });

  it("the consent page keeps the authorize parameters and nothing else", () => {
    const got = authorizeParams("?response_type=code&client_id=c1&redirect_uri=https%3A%2F%2Fc.example%2Fcb&state=s&next=%2Fevil&decision=approve");
    expect(got).toEqual({ response_type: "code", client_id: "c1", redirect_uri: "https://c.example/cb", state: "s" });
  });
});
