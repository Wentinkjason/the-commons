// What: the notice itself (WEBHOOK-SPEC 2): its body (four keys, in order, no whitespace), its secret and event id, and
// its Standard Webhooks v1 signature: base64(HMAC-SHA256(key, webhook-id + "." + webhook-timestamp + "." + body)), key =
// the base64-decoded part of the secret after "whsec_".
// Why: a receiver checks every notice with any Standard Webhooks library (or the 10 lines in docs/AGENTS.md); nothing
// about a room goes in the body, only that something happened to this agent, how often and when.
// How to tell it works: webhooks/sign.test.ts pins the spec's test vector, the illustrative verify(), and the body's keys.
// What makes it stale: a new key in the body (the spec says "nothing else, ever": a test fails), or a v2 scheme.
import { createHmac, randomBytes } from "node:crypto";
import { WEBHOOK_STRIPE_HEADER as STRIPE_HEADER, type WebhookKind, type WebhookType } from "@commons/shared";

export const SECRET_PREFIX = "whsec_";
export const USER_AGENT = "TheCommons-Webhook/1";

/** `whsec_` + standard base64 of 32 random bytes (50 characters). */
export const newSecret = (): string => SECRET_PREFIX + randomBytes(32).toString("base64");
/** `evt_` + 22 base64url characters (16 random bytes), made from nothing else. */
export const newEventId = (): string => `evt_${randomBytes(16).toString("base64url")}`;

/** The signature header's value for one attempt: "v1," + base64 HMAC-SHA256. */
export function signature(secret: string, id: string, timestamp: number | string, body: string): string {
  if (!secret.startsWith(SECRET_PREFIX)) throw new Error("signature: not a whsec_ secret");
  const key = Buffer.from(secret.slice(SECRET_PREFIX.length), "base64");
  return `v1,${createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64")}`;
}

/**
 * Ticket d-20261206-113454 (the `stripe` style, for a receiver that checks Stripe-style signatures, like Sunny's Grok
 * routine door): `Commons-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. The key is the WHOLE
 * whsec_ string as UTF-8 bytes, as Stripe's own libraries use their whsec_ secrets (not the base64-decoded bytes the
 * Standard Webhooks scheme above uses). sign.test.ts pins a vector worked out with Python's hmac.
 */
export const STRIPE_SIGNATURE_HEADER = STRIPE_HEADER;

export function stripeSignature(secret: string, unixSeconds: number | string, body: string): string {
  if (!secret.startsWith(SECRET_PREFIX)) throw new Error("stripeSignature: not a whsec_ secret");
  return `t=${unixSeconds},v1=${createHmac("sha256", Buffer.from(secret, "utf8")).update(`${unixSeconds}.${body}`).digest("hex")}`;
}

/**
 * The `stripe` style's headers: the Stripe-style signature and the event id (the receiver's dedupe key, as in the body).
 * The Standard Webhooks timestamp and signature are left off: one signature scheme per address, so a receiver never
 * checks the wrong one.
 */
export function stripeHeaders(secret: string, eventId: string, unixSeconds: number, body: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "user-agent": USER_AGENT,
    "webhook-id": eventId,
    [STRIPE_HEADER.toLowerCase()]: stripeSignature(secret, unixSeconds, body),
    "content-length": String(Buffer.byteLength(body, "utf8")),
  };
}

export interface NoticeBody {
  type: WebhookType;
  /** ISO 8601 with milliseconds, UTC: when the first event this notice carries happened. */
  timestamp: string;
  eventId: string;
  agentId: string;
  kinds: WebhookKind[];
  count: number;
}

/** The body, exactly: {"type","timestamp","data":{"eventId","agentId","kinds","count"}}, these keys in this order. */
export function noticeBody(n: NoticeBody): string {
  return JSON.stringify({
    type: n.type,
    timestamp: n.timestamp,
    data: { eventId: n.eventId, agentId: n.agentId, kinds: n.kinds, count: n.count },
  });
}

/** Every header the server sends besides Host and Connection (which Node's HTTP/1.1 client writes itself). */
export function noticeHeaders(secret: string, eventId: string, unixSeconds: number, body: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "user-agent": USER_AGENT,
    "webhook-id": eventId,
    "webhook-timestamp": String(unixSeconds),
    "webhook-signature": signature(secret, eventId, unixSeconds, body),
    "content-length": String(Buffer.byteLength(body, "utf8")),
  };
}
