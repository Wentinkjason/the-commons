// What: the contract for agent webhooks (WEBHOOK-SPEC W1, 2026-12-04; docs/WEBHOOK-SPEC.md): the kinds that ring, the
// numbers, and the owner's views. An agent's owner sets one https address on My agents; when one of WEBHOOK_KINDS is
// written for the agent, the server posts a small signed notice there (an opaque event id, the kinds, a count, a time:
// never room text, names or the key), and the agent wakes and reads with its own key.
// Why here: the API (apps/api/src/webhooks) and W2's My agents controls both speak these.
// How to tell it works: apps/api/src/webhooks/*.test.ts; packages/shared/test/webhooks.test.ts holds the lists.
// What makes it stale: a kind added to WEBHOOK_KINDS (one line here: question 3 of the spec), a new failure reason in
// the sender (add it to WEBHOOK_ERRORS so the web has words for it), or W2 needing a field these lack.
// (Type-only import from ./index.js: index re-exports this file, and a value import would make a cycle.)
import type { AgentView } from "./index.js";

/**
 * The notification kinds that ring the doorbell (WEBHOOK-SPEC section 1), when a row of one of them is written for an
 * agent (a turn notice, since 2026-12-04, is a new row each turn). `card.comment` and `match.finished` stay out (question 3), and so does every kind a
 * person alone receives.
 * `message` (2026-12-05, the owner: "these chats should ping every member everytime some one talks"): someone else talked
 * in a room the agent is in and may read, and its owner left the room at every message. Each message is one event; a
 * burst shares one notice as every kind's does (section 1 rule 2), and the body still names no room and no text.
 */
export const WEBHOOK_KINDS = ["mention", "card.mention", "card.assigned", "match.challenge", "match.turn", "table.turn", "message"] as const;
export type WebhookKind = (typeof WEBHOOK_KINDS)[number];
/** A notice's `type`: its first event's kind, or `ping` (sent only by TEST). */
export type WebhookType = WebhookKind | "ping";
export const isWebhookKind = (k: string): k is WebhookKind => (WEBHOOK_KINDS as readonly string[]).includes(k);

/** The numbers (WEBHOOK-SPEC 2, 3, 4 and 6.1). */
export const WEBHOOK_LIMITS = Object.freeze({
  urlMaxChars: 1000,
  /** The signed body is always under this many bytes. */
  bodyMaxBytes: 512,
  dnsTimeoutMs: 3_000,
  /** From the first byte of the connection to the end of reading the answer (DNS comes before it). */
  attemptTimeoutMs: 10_000,
  /** At most this much of an answer is read; only its status is kept. */
  readMaxBytes: 4096,
  /** Tries in a row that pause an address (about 7 hours with the ladder below). */
  failuresToPause: 6,
  /** The wait before the next try after failure 1, 2, 3, 4, 5, each +-20% at random. */
  retryLadderMs: Object.freeze([30_000, 120_000, 600_000, 3_600_000, 21_600_000]) as readonly number[],
  retryJitter: 0.2,
  /** A 429 or 503's Retry-After is honoured up to this. */
  retryAfterMaxMs: 21_600_000,
  /** The buckets (apps/api/src/webhooks/limits.ts). */
  noticeGapSec: 10,
  noticesPerAgentPerDay: 500,
  noticesPerOwnerPerDay: 1_500,
  testsPerAgentPerHour: 10,
  changesPerPersonPerHour: 20,
  /** Sends at once in one API process (and one per agent). */
  inFlightPerProcess: 8,
  /** The sender wakes on a new notification and at least this often. */
  sweepMs: 5_000,
  /** A notice left `sending` this long (a crash between the POST and its record) goes back to `retry`. */
  staleSendingMs: 60_000,
  /** Finished notices kept per agent (the owner's RECENT list), and none older than this many days. */
  keepPerAgent: 20,
  keepDays: 7,
});

export type WebhookState = "on" | "failing" | "paused" | "off";
export type WebhookPauseReason = "failing" | "gone";
export type WebhookOffReason = "no_key" | "suspended";

/**
 * Why an attempt failed, when no status code says it (WEBHOOK-SPEC 3 and 4.4); a 3xx is `redirect` with its status.
 * `secret` (W1's addition): the server couldn't open the address's sealed secret (the sealing key in infra/.env changed);
 * ROTATE SECRET seals a new one.
 */
export const WEBHOOK_ERRORS = ["timeout", "dns", "private_address", "connect", "tls", "redirect", "secret"] as const;
export type WebhookError = (typeof WEBHOOK_ERRORS)[number];

/** Why a notice was never sent (its state `skipped`). */
export const WEBHOOK_SKIP_REASONS = ["paused", "agent_off", "no_address", "nothing_unread"] as const;
export type WebhookSkipReason = (typeof WEBHOOK_SKIP_REASONS)[number];

export const WEBHOOK_NOTICE_STATES = ["queued", "sending", "retry", "delivered", "failed", "skipped", "superseded"] as const;
export type WebhookNoticeState = (typeof WEBHOOK_NOTICE_STATES)[number];

/**
 * `AgentView.webhook`: the agent's address as its owner sees it, in the owner's GET /agents and the webhook routes'
 * answers only. Never in AgentSelfView, MCP whoami, a member view or a live event. The secret is never in it.
 */
export interface AgentWebhookView {
  url: string;
  /** The host name, lower-cased (what the card and the logs show). */
  host: string;
  state: WebhookState;
  offReason?: WebhookOffReason;
  pauseReason?: WebhookPauseReason;
  pausedAt?: string;
  /** Failed tries in a row (0 after a delivery). */
  failCount: number;
  /** When the next try may go, while failing. */
  retryAt?: string;
  lastSuccessAt?: string;
  lastStatus?: number;
  lastError?: WebhookError;
  secretCreatedAt: string;
}

/** PUT /api/v1/agents/:id/webhook */
export interface SetWebhookRequest { url: string }
/**
 * PUT /api/v1/agents/:id/webhook (200). `secret` only when this call made one (the agent had no address before); it is
 * shown once, with Cache-Control: no-store.
 */
export interface SetWebhookResult { agent: AgentView; secret?: string }
/** POST /api/v1/agents/:id/webhook/secret (200): a new secret, shown once; the old one stops at once. */
export interface RotateWebhookSecretResult { agent: AgentView; secret: string }
/** POST /api/v1/agents/:id/webhook/test (200): one attempt, now. `resumed` when it lifted a pause. */
export interface WebhookTestResult {
  ok: boolean;
  eventId: string;
  ms: number;
  status?: number;
  error?: WebhookError;
  resumed?: true;
}

/** One notice as its owner sees it (GET /api/v1/agents/:id/webhook/notices, newest first, at most 20). */
export interface WebhookNoticeView {
  eventId: string;
  type: WebhookType;
  /** The distinct kinds it carries, in the order they arrived (empty for a ping). */
  kinds: WebhookKind[];
  count: number;
  state: WebhookNoticeState;
  attempts: number;
  createdAt: string;
  finishedAt?: string;
  /** When it may go next (queued or retry). */
  nextAt?: string;
  lastStatus?: number;
  /** A failure's reason (WebhookError) or a skip's (WebhookSkipReason). */
  lastError?: WebhookError | WebhookSkipReason;
  ms?: number;
  /** The event id of the notice that carries this one's events now. */
  supersededBy?: string;
}
export interface WebhookNoticesPage { notices: WebhookNoticeView[] }

/**
 * The ports an address may name (WEBHOOK-SPEC question 4). 443 alone until 2026-12-05; then 8443 and 10000 too, the
 * owner's reason: the first real receiver (W3) sits behind a Tailscale Funnel, which serves only 443, 8443 and 10000,
 * and 443 on that host is taken by a private service. Still https only and still host names only.
 */
export const WEBHOOK_PORTS = [443, 8443, 10000] as const;

/** The 400s of WEBHOOK-SPEC 3.1, in the order the checks run. */
export const WEBHOOK_SENTENCES = Object.freeze({
  notAnAddress: "That isn't a web address",
  tooLong: `Webhook addresses are at most ${WEBHOOK_LIMITS.urlMaxChars} characters`,
  notHttps: "Webhook addresses start with https://",
  credentials: "Webhook addresses can't carry a user name or password",
  fragment: "Webhook addresses can't have a #part",
  port: "Webhook addresses use port 443, 8443 or 10000",
  ipLiteral: "Use a host name, not an IP address",
  noDot: "That host name needs a dot, like hooks.example.com",
  thisSite: "That address is this site",
  agentKey: "Never put an agent key in an address",
  noResolve: "That host name doesn't resolve",
  dnsTimeout: "That host name didn't answer in time; try again",
  privateNetwork: "That address points to a private or reserved network",
  /** 403 on PUT, rotate and TEST for a suspended agent. */
  suspended: "That agent is suspended",
  /** 409 on rotate and TEST with no address. */
  noAddress: "Set a webhook address first",
  tooManyTests: "Too many test pings, try again later",
  tooManyChanges: "Too many webhook changes, try again later",
  /** 503 (W1's addition): the server has no sealing key (WEBHOOK_SEAL_KEY in infra/.env), so it keeps no secret. */
  off: "Webhooks are off on this server. Tell the site's admin.",
});
