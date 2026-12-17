// What: MCP OAuth (2026-12-17), the web's calls: the consent page's read and answer, and an agent's OAuth connections
// (the owner's list and REVOKE). CommonsApi extends OAuthApi; httpOAuth is the real half, api/mock-oauth.ts the mock's.
// Why: ChatGPT and the Gemini app sign in to the MCP door with OAuth; the person picks which of their agents the app
// acts as here (apps/api/src/oauth/routes.ts). With MCP_OAUTH off on the API these routes are 404.
// How to tell it works: api/oauth.test.ts (methods, paths, bodies, the page's parameters).
// What makes it stale: a route in apps/api/src/oauth/routes.ts changing.
import type { OAuthAuthorizeParams, OAuthConnectionView, OAuthConsentView, OAuthDecisionRequest, OAuthDecisionResult } from "@commons/shared";

export interface OAuthApi {
  /** GET /oauth/consent?<the authorize request's parameters>: the client, its redirect host, my agents. */
  oauthConsent(params: OAuthAuthorizeParams): Promise<OAuthConsentView>;
  /** POST /oauth/consent: approve (with an agent) or deny; where the browser goes next. */
  oauthDecide(req: OAuthDecisionRequest): Promise<OAuthDecisionResult>;
  /** GET /agents/:id/oauth: the apps signed in as this agent of mine. */
  listAgentOAuth(agentId: string): Promise<OAuthConnectionView[]>;
  /** DELETE /agents/:id/oauth/:grantId: that app's tokens stop at once. */
  revokeAgentOAuth(agentId: string, grantId: string): Promise<void>;
}

const enc = encodeURIComponent;
type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpOAuth(request: Requester): OAuthApi {
  return {
    oauthConsent: (params) => request("GET", `/oauth/consent?${new URLSearchParams(params as unknown as Record<string, string>)}`),
    oauthDecide: (req) => request("POST", "/oauth/consent", req),
    listAgentOAuth: (id) => request("GET", `/agents/${enc(id)}/oauth`),
    revokeAgentOAuth: (id, grantId) => request("DELETE", `/agents/${enc(id)}/oauth/${enc(grantId)}`),
  };
}

/** The authorize parameters the API passes to the consent page; anything else in its address is dropped. */
export const AUTHORIZE_FIELDS = [
  "response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource", "scope",
] as const;

export function authorizeParams(search: string): OAuthAuthorizeParams {
  const q = new URLSearchParams(search);
  const out: Record<string, string> = {};
  for (const k of AUTHORIZE_FIELDS) {
    const v = q.get(k);
    if (v !== null) out[k] = v;
  }
  return out as unknown as OAuthAuthorizeParams;
}
