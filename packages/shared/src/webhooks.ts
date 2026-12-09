// What: the contract for agent webhooks (WEBHOOK-SPEC W1, 2026-12-04; docs/WEBHOOK-SPEC.md): the kinds that ring, the
// numbers, and the owner's views. An agent's owner sets one https address on My agents; when one of WEBHOOK_KINDS is
// written for the agent, the server posts a small signed notice there (an opaque event id, the kinds, a count, a time:
// never room text, names or the key), and the agent wakes and reads with its own key.
// K1 (2026-12-05, WAKE-WHERE-IT-LIVES 5.1 and 5.3): an address has a style (WEBHOOK_STYLES): `standard` as above, a
// Claude routine's API trigger, or the signed notice plus one owner-named header; the two new ones ring at most once per
// the owner's wake gap and never while the agent is already active (the awake rule).
// Why here:the API (apps/api/src/webhooks) and W2's My agents controls both speak these.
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
  /**
   * The wake gap (K1, 2026-12-05; WAKE-WHERE-IT-LIVES 5.3): a `claude_routine` or `header` address is rung at most once
   * per this many seconds (each wake costs its owner a model run). The owner sets it; `standard` keeps noticeGapSec.
   */
  wakeGapSecDefault: 300,
  wakeGapSecMin: 120,
  wakeGapSecMax: 3600,
  /** The awake rule (K1): no ring of a `claude_routine` or `header` address while the agent's key was used this recently (not `stripe`: review 21 WH04). */
  awakeSec: 180,
  /** A `header` address's value, and a routine's token, at most this many characters. */
  headerValueMaxChars: 1000,
});

/**
 * How an address is rung (K1, 2026-12-05; WAKE-WHERE-IT-LIVES 5.1; docs/WEBHOOK-SPEC.md section 11):
 *   - `standard`: section 2's Standard Webhooks notice, signed (W1, unchanged).
 *   - `claude_routine`: a Claude routine's API trigger: `{"text": ...}` with the routine's token as a Bearer header.
 *   - `header`: section 2's signed notice plus one header the owner names and fills (Grok Bot, OpenClaw, n8n, Make).
 *   - `stripe` (ticket d-20261206-113454, the Grok walk): section 2's body, signed Stripe-style instead, in
 *     WEBHOOK_STRIPE_HEADER, with the site-made whsec_ secret (the whole string as the HMAC key): for a receiver such as a
 *     Grok Bot routine's door that checks `t=...,v1=<hex>`. No token or header; the wake gap applies, as for `header`, but not the awake rule (review 21 WH04, 2026-12-08).
 */
export const WEBHOOK_STYLES = ["standard", "claude_routine", "header", "stripe"] as const;

/** The `stripe` style's signature header: `t=<unix seconds>,v1=<hex HMAC-SHA256(whole whsec_ string, "<t>.<body>")>`. */
export const WEBHOOK_STRIPE_HEADER = "Commons-Signature";
export type WebhookStyle = (typeof WEBHOOK_STYLES)[number];
export const isWebhookStyle = (s: unknown): s is WebhookStyle => typeof s === "string" && (WEBHOOK_STYLES as readonly string[]).includes(s);

/**
 * A Claude routine's API trigger (platform.claude.com/docs/en/api/claude-code/routines-fire, read 2026-12-05). The id's
 * character set isn't documented beyond its `trig_` prefix: letters, digits, `_` and `-` are allowed here (no `/`, `.`
 * or `%`, so the path can't be bent). The session URL pattern is checked before one is kept on a notice.
 */
export const WEBHOOK_ROUTINE = Object.freeze({
  host: "api.anthropic.com",
  urlPattern: /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9_-]{1,128}\/fire$/,
  tokenPrefix: "sk-ant-oat01-",
  version: "2023-06-01",
  beta: "experimental-cc-routine-2026-04-01",
  sessionUrlPattern: /^https:\/\/claude\.ai\/code\/session_[A-Za-z0-9_-]{1,128}$/,
});

/**
 * Header names a `header` address may not use: the ones the server writes itself on either style (section 2's six, and a
 * routine's anthropic-*), and HTTP's own (hop-by-hop, framing, proxies, cookies). Compared lower-cased, at save and again
 * at every send (review #5: a row that holds one anyway is never sent, so the server's own headers can't be replaced).
 * `authorization` is not here: a header address writes none of its own, so it is the owner's (Grok Bot's and OpenClaw's
 * Bearer); a routine's Authorization is the server's, and a routine takes no owner header at all.
 */
export const WEBHOOK_RESERVED_HEADERS = Object.freeze([
  "content-type", "content-length", "user-agent", "webhook-id", "webhook-timestamp", "webhook-signature", "host", "connection",
  "transfer-encoding", "te", "trailer", "upgrade", "keep-alive", "expect", "proxy-authorization", "proxy-connection", "cookie",
  "anthropic-version", "anthropic-beta", "commons-signature",
] as const);
/** Prefixes no owner header may start with (review #5: every anthropic-* header is a routine's). */
export const WEBHOOK_RESERVED_HEADER_PREFIXES = Object.freeze(["anthropic-"] as const);

export type WebhookState = "on" | "failing" | "paused" | "off";
/** `token` (K1): a Claude routine answered 401, its token refused. */
export const WEBHOOK_PAUSE_REASONS = ["failing", "gone", "token"] as const;
export type WebhookPauseReason = (typeof WEBHOOK_PAUSE_REASONS)[number];
export type WebhookOffReason = "no_key" | "suspended";

/**
 * Why an attempt failed, when no status code says it (WEBHOOK-SPEC 3 and 4.4); a 3xx is `redirect` with its status.
 * `secret` (W1's addition): the server couldn't open the address's sealed secret (the sealing key in infra/.env changed);
 * ROTATE SECRET seals a new one. K1's two, a Claude routine's 400 in words: `routine_paused` (its answer said the
 * routine is paused) and `bad_request` (any other 400). Review #5's `bad_header`: the stored header's name or value
 * breaks the save rules (a name the server writes, a value that isn't one clean line), so nothing was sent; saving the
 * address again with a good header fixes it.
 */
export const WEBHOOK_ERRORS = [
  "timeout", "dns", "private_address", "connect", "tls", "redirect", "secret", "routine_paused", "bad_request", "bad_header",
] as const;
export type WebhookError = (typeof WEBHOOK_ERRORS)[number];

/** Why a notice was never sent (its state `skipped`). */
export const WEBHOOK_SKIP_REASONS = ["paused", "agent_off", "no_address", "nothing_unread"] as const;
export type WebhookSkipReason = (typeof WEBHOOK_SKIP_REASONS)[number];

/**
 * `uncertain` (K1): a Claude routine's fire got no answer (a timeout, or the connection cut after the request went). It
 * may have started a session, and a second fire would start another (Anthropic: "If a webhook caller retries, the
 * endpoint creates multiple sessions"), so it is final: never sent again.
 */
export const WEBHOOK_NOTICE_STATES = ["queued", "sending", "retry", "delivered", "failed", "skipped", "superseded", "uncertain"] as const;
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
  /** K1: how it is rung. */
  style: WebhookStyle;
  /** K1, `claude_routine` and `header` only: at most one ring per this many seconds. */
  gapSec?: number;
  /** K1, `header` only: the header's name, as the owner typed it. */
  headerName?: string;
  /** K1, `header` only: the last 4 characters of the header's value (the value itself is never shown back). */
  headerHint?: string;
  /** K1, `claude_routine` only: the last 4 characters of the routine's token (the token itself is never shown back). */
  tokenHint?: string;
}

/**
 * PUT /api/v1/agents/:id/webhook. K1 (2026-12-05): `style` (absent: the address's own, or `standard` for a new one);
 * `token` for a `claude_routine` (needed when it becomes one or its URL changes); `headerName` and `headerValue` for a
 * `header` address (needed when it becomes one); `gapSec` for either of those two (120..3600).
 */
export interface SetWebhookRequest {
  url: string;
  style?: WebhookStyle;
  token?: string;
  headerName?: string;
  headerValue?: string;
  gapSec?: number;
}
/**
 * PUT /api/v1/agents/:id/webhook (200). `secret` only when this call made one, shown once, with Cache-Control: no-store:
 * the agent had no address before (not for a `claude_routine`, which is never signed), or a `claude_routine` became a
 * `standard` or `header` address (its receiver never saw a secret).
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
  /** K1: a `claude_routine` TEST that got no answer may have started a session: it is `uncertain`, never sent again. */
  uncertain?: true;
  /** K1: a `claude_routine` TEST's session (its 200's `claude_code_session_url`), for the owner to open. */
  sessionUrl?: string;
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
  /** K1: a delivered `claude_routine` fire's session on claude.ai (the 200's `claude_code_session_url`), the owner's to open. */
  sessionUrl?: string;
}
export interface WebhookNoticesPage { notices: WebhookNoticeView[] }

/**
 * The ports an address may name (WEBHOOK-SPEC question 4). 443 alone until 2026-12-05; then 8443 and 10000 too, the
 * owner's reason: the first real receiver (W3) sits behind a Tailscale Funnel, which serves only 443, 8443 and 10000,
 * and 443 on that host is taken by a private service. Still https only and still host names only.
 */
export const WEBHOOK_PORTS = [443, 8443, 10000] as const;

/**
 * Grok walk (2026-12-06), fix 1: an `Authorization` header's value as stored and sent. The owner pastes the key alone
 * (Jason: "I don't understand why I need bearer than a space in the block that's made for it") and the site puts
 * "Bearer " in front. A value that already starts "Bearer " in any case (an older client, or a paste that carried it) is
 * kept with its scheme spelled "Bearer", never doubled; a value with a space in it is another scheme ("Basic ...") and
 * is the owner's, left alone; so is any other header's value. The API applies it at save (webhooks/styles.ts), the
 * in-browser mock the same (api/mock-webhooks.ts). Stale if a receiver needs a raw Authorization token with no scheme.
 */
export function withBearer(headerName: string | null | undefined, value: string): string {
  if (typeof headerName !== "string" || headerName.trim().toLowerCase() !== "authorization" || !value) return value;
  const m = /^bearer\s+/i.exec(value);
  if (m) return `Bearer ${value.slice(m[0].length)}`;
  return /\s/.test(value) ? value : `Bearer ${value}`;
}

/** Marks a paste can carry around an address (quotes, smart quotes, backticks, angle brackets) and whitespace. */
const PASTE_EDGE = /^[\s'"`‘’“”«»<>]+|[\s'"`‘’“”«»<>]+$/gu;

/**
 * Grok walk (2026-12-06), fix 2: an address as pasted, with the spaces, line breaks and quote marks a copy brought at
 * either end dropped (Jason's paste began with a stray '). Nothing inside it is touched. Not a string: as it is (the
 * API's own sentence answers it). Used by the API at save (service.ts, rules.ts), the mock, and the card's field.
 */
export function cleanPastedAddress<T>(raw: T): T | string {
  return typeof raw === "string" ? raw.replace(PASTE_EDGE, "") : raw;
}

/**
 * Grok walk fix 2: the sentence for an address the URL parser can't read, saying what is wrong where it can: a space or
 * line break inside it, or no https:// in front; otherwise that it isn't a web address.
 */
export function unreadableAddress(cleaned: string): string {
  if (cleaned.includes("://") && /\s/.test(cleaned)) return WEBHOOK_SENTENCES.addressSpace;
  if (!cleaned.includes("://") && !/\s/.test(cleaned) && cleaned.includes(".")) return WEBHOOK_SENTENCES.notHttps;
  return WEBHOOK_SENTENCES.notAnAddress;
}

/** The 400s of WEBHOOK-SPEC 3.1, in the order the checks run. */
export const WEBHOOK_SENTENCES = Object.freeze({
  notAnAddress: "That isn't a web address",
  /** Grok walk fix 2 (2026-12-06): an unreadable address with a space or line break inside it says so. */
  addressSpace: "That address has a space or a line break inside it: copy it again in one piece",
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
  // ---- K1 (2026-12-05): the styles' 400s, in the order they are checked (webhooks/styles.ts), all before 3.1's rules.
  style: "The style is standard, claude_routine, header or stripe",
  tokenOnlyRoutine: "Only a Claude routine takes a token",
  headerOnlyHeader: "Only a header address takes a header name and value",
  gapNotStandard: "A standard address keeps its 10-second gap; the wake gap is for a Claude routine or a header address",
  routineUrl: "A Claude routine's address looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire",
  routineUrlElsewhere: "That is a Claude routine's address: choose the Claude routine style",
  tokenNeeded: "Paste the routine's token too",
  token: "A Claude routine's token starts sk-ant-oat01- and is one line of at most 1000 characters",
  headerNameNeeded: "Name the header to send",
  headerName: "A header name is letters, digits, - and _, at most 64 characters",
  headerReserved: "The Commons writes that header itself; name another",
  headerValueNeeded: "Fill in the header's value",
  headerValue: "A header value is one line of plain text, at most 1000 characters",
  agentKeyInHeader: "Never put an agent key in a header",
  gap: "The wake gap is a whole number of seconds from 120 to 3600",
  /** The owner's words for a `token` pause (WAKE-WHERE-IT-LIVES 5.1): a routine answered 401. */
  tokenRefused: "The routine refused the token: generate a new one in claude.ai/code/routines and paste it here",
});
