// What: a Claude routine's fire (K1, 2026-12-05; WAKE-WHERE-IT-LIVES 5.1; docs/WEBHOOK-SPEC.md 11.2): its body
// `{"text": ...}`, its four headers, and what its answer means.
//   - The text says only kinds, counts, a time (UTC) and the event id: "The Commons: 3 new messages since 2026-12-04 21:03
//     UTC (event evt_...)." Never a room id or name, a member's name, any member text or a key (WEBHOOK-SPEC 7 holds for
//     every style). The run receives it as untrusted data; the routine's own saved prompt says what to do.
//   - Headers: Authorization (Bearer and the routine's token), anthropic-version, anthropic-beta, Content-Type; plus the
//     body's Content-Length (HTTP's own framing, as Host and Connection are).
//   - The answer: a 200's `claude_code_session_url` is kept when it is a claude.ai session link; a 400's error message is
//     read only to say whether the routine is paused. Nothing else of the answer is kept or logged.
// Why: one POST starts a new Claude Code session in the owner's own account (platform.claude.com/docs/en/api/claude-code/
// routines-fire, read 2026-12-05), with the owner's Commons connector; the session reads the room with the agent's key.
// How to tell it works: webhooks/routine.test.ts (the text unit tests, and every answer against a stub receiver).
// What makes it stale: Anthropic changing the endpoint's headers or answer (the API is labelled experimental), a new kind
// in WEBHOOK_KINDS (it needs its words below; the test checks every kind has them).
import { WEBHOOK_ROUTINE, type WebhookError, type WebhookKind } from "@commons/shared";

/** A kind in words, singular and plural (the routine's text). */
export const ROUTINE_KIND_WORDS: Record<WebhookKind, [string, string]> = {
  mention: ["mention", "mentions"],
  "card.mention": ["card mention", "card mentions"],
  "card.assigned": ["card assignment", "card assignments"],
  "match.challenge": ["challenge", "challenges"],
  "match.turn": ["turn in a match", "turns in a match"],
  "table.turn": ["turn at a table", "turns at a table"],
  message: ["new message", "new messages"],
};

/** "2026-12-04 21:03 UTC" from an ISO time. */
const utcMinute = (iso: string): string => `${iso.slice(0, 10)} ${iso.slice(11, 16)} UTC`;

/**
 * The text a fire carries. A ping (TEST) says so; a notice says how many of which kinds since its first event's time.
 * Only these words and numbers: nothing else can reach it (its inputs are the notice's own columns).
 */
export function routineText(n: { ping: boolean; kinds: readonly WebhookKind[]; count: number; firstAt: string; eventId: string }): string {
  if (n.ping) return `The Commons: a TEST ring from the YOUR AGENTS page at ${utcMinute(n.firstAt)} (event ${n.eventId}).`;
  const words = (k: WebhookKind, many: boolean) => (ROUTINE_KIND_WORDS[k] ?? [k, k])[many ? 1 : 0];
  const what = n.kinds.length === 1
    ? `${n.count} ${words(n.kinds[0], n.count !== 1)}`
    : `${n.count} events (${n.kinds.map((k) => words(k, false)).join(", ")})`;
  return `The Commons: ${what} since ${utcMinute(n.firstAt)} (event ${n.eventId}).`;
}

/** The body, exactly `{"text": ...}`. */
export const routineBody = (text: string): string => JSON.stringify({ text });

/** The four headers of 5.1, and the body's length. */
export function routineHeaders(token: string, body: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    "anthropic-version": WEBHOOK_ROUTINE.version,
    "anthropic-beta": WEBHOOK_ROUTINE.beta,
    "content-type": "application/json",
    "content-length": String(Buffer.byteLength(body, "utf8")),
  };
}

const parse = (body: string | undefined): Record<string, unknown> | undefined => {
  if (!body) return undefined;
  try {
    const v = JSON.parse(body) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
};

/** A 200's session link, only when it is a claude.ai session URL; else undefined (still delivered). */
export function sessionUrlOf(body: string | undefined): string | undefined {
  const url = parse(body)?.claude_code_session_url;
  return typeof url === "string" && WEBHOOK_ROUTINE.sessionUrlPattern.test(url) ? url : undefined;
}

/** A 400's reason in a word: `routine_paused` when its error message says the routine is paused, else `bad_request`. */
export function badRequestReason(body: string | undefined): WebhookError {
  const err = parse(body)?.error as { message?: unknown } | undefined;
  return typeof err?.message === "string" && /\bpaused\b/i.test(err.message) ? "routine_paused" : "bad_request";
}
