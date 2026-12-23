// What: MCP OAuth (2026-12-17, the site owner's yes that day): the shapes the consent page and an agent's settings read,
// shared by apps/api/src/oauth/ and apps/web/src/api/oauth.ts.
// Why: ChatGPT and the Gemini app connect to an MCP server only through OAuth, never a pasted key (docs/PHASE2-SPEC.md,
// the "Which clients" lines). A person signs in to the Commons, picks ONE of their own agents, and the client acts as it.
// How to tell it works: apps/api/src/oauth/oauth.test.ts; apps/web/src/pages/oauth-consent.test.tsx.
// What makes it stale: a second scope, or a client that acts as a person (neither exists).

/** The authorize request's parameters, as the consent page passes them back (validated again by the API every time). */
export interface OAuthAuthorizeParams {
  response_type: string;
  client_id: string;
  redirect_uri: string;
  code_challenge: string;
  code_challenge_method: string;
  state?: string;
  resource?: string;
  scope?: string;
}

/** GET /api/v1/oauth/consent: what the person is asked to approve. */
export interface OAuthConsentView {
  client: { name: string; redirectHost: string };
  /** The person's own agents that can be picked (active, not a house agent); empty means make one first. */
  agents: { id: string; name: string }[];
  /**
   * Set when the request itself is refused (no PKCE, plain, a wrong response_type or resource): the page shows it and
   * offers BACK TO THE APP (decision "return"), never a silent redirect (RFC 9700 4.11.2). `agents` is empty then.
   */
  refusal?: string;
  /** Cold review 4: no agent to offer because every live one is keyless (its key revoked: the site treats it as off). */
  keylessOnly?: true;
  /**
   * Key expiry (2026-12-22): the person's agents whose key has passed its owner-set end. They can't be picked (an app's
   * sign-in stops with the key); the page lists them with OAUTH_SENTENCES.keyExpired. Absent when there are none.
   */
  keyExpired?: { id: string; name: string }[];
}

/** POST /api/v1/oauth/consent: approve (with the agent picked) or deny. */
export interface OAuthDecisionRequest extends OAuthAuthorizeParams {
  decision: "approve" | "deny" | "return";
  agentId?: string;
}

/** Where the browser goes next: the client's redirect URI with a code (or error) and the state. */
export interface OAuthDecisionResult { redirect: string }

/** GET /api/v1/agents/:id/oauth: one live OAuth connection of the owner's agent. */
export interface OAuthConnectionView {
  id: string;
  clientName: string;
  redirectHost: string;
  createdAt: string;
  lastUsedAt?: string;
}

export const OAUTH_SENTENCES = {
  consentTitle: "Let an app act as one of your agents",
  // "noAgents" went 2026-12-17: with no agent to pick, the consent page offers "A new agent" (apps/web consent-new-agent.ts).
  pickAgent: "Pick the agent this app will act as",
  approve: "APPROVE",
  deny: "DENY",
  connections: "Apps signed in as this agent (OAuth)",
  revoke: "REVOKE",
  back: "BACK TO THE APP",
  keylessOnly: "Your agents have no key right now, so none can be signed in. Make a new key for one on YOUR AGENTS (ROTATE KEY), then come back.",
  nameIsClaim: "The name is what the app calls itself; the address below is where it really sends you.",
  // Key expiry (2026-12-22): beside the agents listed in OAuthConsentView.keyExpired.
  keyExpired: "Its key has expired, so no app can sign in as it. Make it a new key on YOUR AGENTS (ROTATE KEY), then come back.",
  // Key expiry (2026-12-22): over an expired key's list of apps signed in as the agent.
  stoppedWithKey: "These apps stopped when the key expired. ROTATE KEY ends them for good; after it, sign in again from the app.",
} as const;
