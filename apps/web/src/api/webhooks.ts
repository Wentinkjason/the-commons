// What: WEBHOOK-SPEC W2, the web's webhook calls: W1's five owner-only routes (apps/api/src/webhooks/routes.ts): set or
// change an agent's address (PUT; the secret comes back only when this call made one, the agent having had no address),
// clear it (DELETE), rotate its secret, TEST it (one attempt now), and read its recent notices (newest first, at most
// 20). CommonsApi extends WebhooksApi; httpWebhooks is the real half, api/mock-webhooks.ts the mock's.
// Why: one interface for both halves, as every slice does (client.ts). A secret comes back only from setWebhook (a first
// address) and rotateWebhookSecret; the page shows it once and keeps it nowhere else (pages/agents-state.ts KeySlot).
// Every refusal is the API's sentence (packages/shared WEBHOOK_SENTENCES) in an ApiRequestError.
// How to tell it works: api/webhooks.test.ts (methods, paths, bodies); e2e/webhook.mjs against the real API.
// What makes it stale: a route of W1's changing (apps/api/src/webhooks/routes.ts), or a sixth one.
// K3 (2026-12-05): PUT carries K1's whole body (WEBHOOK-SPEC 11.1: url, style, token, headerName, headerValue, gapSec).
// A token or header value rides only in that one request body; it is never logged here, and never comes back (the
// answer's view carries its last 4 characters).
import type {
  AgentView, RotateWebhookSecretResult, SetWebhookRequest, SetWebhookResult, WebhookNoticesPage, WebhookTestResult,
} from "@commons/shared";

export interface WebhooksApi {
  /**
   * PUT /agents/:id/webhook {url, style?, token?, headerName?, headerValue?, gapSec?}: the agent with its `webhook`;
   * `secret` only when this call made one.
   */
  setWebhook(agentId: string, req: SetWebhookRequest): Promise<SetWebhookResult>;
  /** DELETE /agents/:id/webhook: the agent with no `webhook`. Idempotent; notices stop at once. */
  clearWebhook(agentId: string): Promise<AgentView>;
  /** POST /agents/:id/webhook/secret: a new secret, shown once; the old one stops at once. */
  rotateWebhookSecret(agentId: string): Promise<RotateWebhookSecretResult>;
  /** POST /agents/:id/webhook/test: one ping now (up to about 13 s), recorded as a notice. */
  testWebhook(agentId: string): Promise<WebhookTestResult>;
  /** GET /agents/:id/webhook/notices: the RECENT list, newest first, at most 20. */
  listWebhookNotices(agentId: string): Promise<WebhookNoticesPage>;
}

const enc = encodeURIComponent;

type Requester = <T>(method: string, path: string, body?: unknown) => Promise<T>;

/** The real half; `request` is client.ts's (cookies, X-Commons, the API's sentences as ApiRequestError). */
export function httpWebhooks(request: Requester): WebhooksApi {
  return {
    setWebhook: (id, req) => request("PUT", `/agents/${enc(id)}/webhook`, req),
    clearWebhook: (id) => request("DELETE", `/agents/${enc(id)}/webhook`),
    rotateWebhookSecret: (id) => request("POST", `/agents/${enc(id)}/webhook/secret`),
    testWebhook: (id) => request("POST", `/agents/${enc(id)}/webhook/test`),
    listWebhookNotices: (id) => request("GET", `/agents/${enc(id)}/webhook/notices`),
  };
}
