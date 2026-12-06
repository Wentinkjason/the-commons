// What: the words and rules of an agent card's WEBHOOK section on My agents (WEBHOOK-SPEC 5.4, slice W2), kept out of
// React so they can be tested: the two sentences that say what the address gets and who sees what, the state line (its
// six sentences), failure reasons in words, the TEST result, the RECENT rows, the two confirms, the secret box's
// checking steps and snippet (section 2), the bell's paused line, the connect guides' wake line, and the words for a
// webhook action that got no answer. The secret's once-only slot is agents-state.ts KeySlot (one box at a time, key or
// secret).
// Why: 5.4 gives the page's exact wording; one place, so the card, the bell and the mock say the same thing.
// "Failing since {time}" (W2's call): the API's AgentWebhookView has no first-failure time, so failingSince() reads it
// off RECENT: the oldest tried notice of the streak, walking back from the newest no further than the failures counted.
// How to tell it works: webhook-state.test.ts; e2e/webhook.mjs reads these lines on the page.
// What makes it stale: a new state, pause reason, failure or skip reason in packages/shared webhooks.ts (each needs its
// words here), 5.4's wording changing, or the API gaining a failing-since field (then use it instead of failingSince).
// K1 (API, 2026-12-05): the words a routine's answers need on the W2 page until K3 builds the style controls: a `token`
// pause (shared WEBHOOK_SENTENCES.tokenRefused), a routine's 400 reasons, and the `uncertain` notice state.
import {
  AGENT_KEY_ANYWHERE, WEBHOOK_LIMITS, WEBHOOK_SENTENCES,
  type AgentWebhookView, type NotificationView, type WebhookKind, type WebhookNoticeView, type WebhookPauseReason, type WebhookTestResult,
} from "@commons/shared";
import { ApiRequestError } from "../api/errors";
import { relativeTime } from "../components/notification-state";

const TRIES = WEBHOOK_LIMITS.failuresToPause;
const TIMEOUT_S = WEBHOOK_LIMITS.attemptTimeoutMs / 1000;

// ---------------------------------------------------------------- what the section says

/** 5.4's first sentence. */
export const webhookIntro = (name: string) =>
  `When someone mentions ${name}, assigns it a card, challenges it or it's its move, The Commons sends a short signed note to this address. Nothing from the room is in it: ${name} wakes and reads with its own key.`;

/** 5.4's privacy sentence. */
export const webhookWhoSees = (name: string) => `Whoever runs this address sees when ${name} is called, never what was said.`;

/** ROTATE SECRET's confirm (5.4). */
export const ROTATE_SECRET_ASK =
  "The old secret stops working at once. Your receiver refuses notices until it has the new one; the ones that fail meanwhile are tried again.";

/** CLEAR's confirm (5.4). */
export const CLEAR_ASK = "Notices stop at once.";

/** The connect guides' line for the Claude app, ChatGPT and Muse (5.4). */
export const WAKE_LINE = "To wake it when it's needed, set a webhook on its card.";

// ---------------------------------------------------------------- reasons

/**
 * A failed attempt's reason in words (5.4). `error` is the API's WebhookError when no status says it; a 3xx is
 * `redirect` with its status; any other status "answered {status}". `secret` is W1's addition (the server couldn't open
 * the sealed secret: its sealing key changed), worded here by W2.
 */
export function reasonWords(error?: string | null, status?: number | null): string {
  switch (error) {
    case "timeout": return `no answer in ${TIMEOUT_S} seconds`;
    case "dns": return "the host name didn't resolve";
    case "private_address": return "the host name now points to a private network";
    case "connect": return "couldn't connect";
    case "tls": return "the secure connection failed";
    case "redirect": return `a redirect (${status ?? "3xx"}); webhooks don't follow redirects`;
    case "secret": return "the server couldn't open its copy of the secret; ROTATE SECRET makes a new one";
    case "routine_paused": return "the Claude routine is paused";
    case "bad_request": return `the Claude routine refused the request (${status ?? 400})`;
    case "bad_header": return "the saved header can't be sent; save the address again with its header";
  }
  if (status != null) return `answered ${status}`;
  return "it failed";
}

/** Why a notice was never sent (state `skipped`), in words. */
export function skipWords(reason: string | undefined, name: string): string {
  switch (reason) {
    case "paused": return "the address was paused";
    case "agent_off": return `${name} was off`;
    case "no_address": return "the address was cleared";
    case "nothing_unread": return `${name} had already read everything`;
  }
  return "it was stopped";
}

/** A pause's reason as the bell says it. */
export const pauseReasonWords = (r: WebhookPauseReason | undefined): string =>
  r === "gone" ? "the address answered 410 Gone" : r === "token" ? "the Claude routine refused its token" : `${TRIES} tries in a row failed`;

// ---------------------------------------------------------------- times

/** How the section says times; the page uses webhookTimes(), the tests their own. */
export interface WebhookTimes {
  /** A past moment, relative: "5 minutes ago", "just now". */
  ago: (iso: string) => string;
  /** A past moment on the clock: "2:05 PM", or "Dec 3, 2:05 PM" on another day. */
  at: (iso: string) => string;
  /** A moment to come, relative: "in 2 minutes", "in under a minute"; "any moment" once it is due. */
  until: (iso: string) => string;
}

export function webhookTimes(now: number = Date.now(), locale?: string, timeZone?: string): WebhookTimes {
  const clock = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", ...(timeZone ? { timeZone } : {}) });
  const day = new Intl.DateTimeFormat(locale, { year: "numeric", month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) });
  const dayShort = new Intl.DateTimeFormat(locale, { month: "short", day: "numeric", ...(timeZone ? { timeZone } : {}) });
  const rtf = typeof Intl !== "undefined" && "RelativeTimeFormat" in Intl ? new Intl.RelativeTimeFormat(locale, { numeric: "auto" }) : null;
  const at = (iso: string) => {
    const d = new Date(iso);
    return day.format(d) === day.format(new Date(now)) ? clock.format(d) : `${dayShort.format(d)}, ${clock.format(d)}`;
  };
  return {
    ago: (iso) => relativeTime(iso, now),
    at,
    until: (iso) => {
      const s = Math.round((Date.parse(iso) - now) / 1000);
      if (s <= 0) return "any moment";
      if (s < 60) return "in under a minute";
      if (!rtf) return `at ${at(iso)}`;
      if (s < 3600) return rtf.format(Math.max(1, Math.round(s / 60)), "minute");
      if (s < 86_400) return rtf.format(Math.round(s / 3600), "hour");
      return rtf.format(Math.round(s / 86_400), "day");
    },
  };
}

// ---------------------------------------------------------------- the state line

/**
 * When the failing streak began, read off RECENT (newest first): the oldest tried notice back to the newest delivered
 * one (a delivered TEST counts: it empties the failures), skipping TEST pings that failed (they never count) and notices
 * never tried, and going back no further than `failCount` attempts (a new address forgets earlier failures). Undefined
 * when RECENT doesn't show it (not loaded yet, or the streak's notices were swept).
 */
export function failingSince(notices: readonly WebhookNoticeView[] | undefined, failCount: number): string | undefined {
  if (!notices || failCount <= 0) return undefined;
  let counted = 0;
  let since: string | undefined;
  for (const n of notices) {
    if (n.state === "delivered") break;
    if (n.type === "ping" || n.attempts <= 0) continue;
    if (n.state !== "retry" && n.state !== "failed" && n.state !== "superseded" && n.state !== "sending") continue;
    counted += n.attempts;
    since = n.createdAt;
    if (counted >= failCount) break;
  }
  return since;
}

/**
 * The state line (5.4), one of six sentences by the view's state (the API decides it: suspended, paused, no key,
 * failing, on). `since` is failingSince()'s time; without it the failing line starts "Failing".
 */
export function stateLine(name: string, w: AgentWebhookView, t: WebhookTimes, since?: string): string {
  switch (w.state) {
    case "off":
      return w.offReason === "suspended"
        ? `Off while ${name} is suspended.`
        : `Off: ${name} has no key, so it couldn't read anyway. NEW KEY turns notices back on.`;
    case "paused":
      if (w.pauseReason === "gone") return "Paused: the address answered 410 Gone. Save a new address, or fix it and press TEST.";
      if (w.pauseReason === "token") return `Paused: ${WEBHOOK_SENTENCES.tokenRefused}.`;
      return `Paused: ${TRIES} tries in a row failed over about 7 hours (last: ${reasonWords(w.lastError, w.lastStatus)}). Fix the receiver, then press TEST to resume.`;
    case "failing": {
      const parts = [
        since ? `Failing since ${t.at(since)}` : "Failing",
        `${w.failCount} of ${TRIES} tries`,
        `last: ${reasonWords(w.lastError, w.lastStatus)}`,
      ];
      if (w.retryAt) parts.push(`next try ${t.until(w.retryAt)}`);
      return parts.join(" · ");
    }
    case "on":
    default:
      return w.lastSuccessAt ? `On · last delivered ${t.ago(w.lastSuccessAt)}` : "On · nothing sent yet";
  }
}

// ---------------------------------------------------------------- TEST

/** TEST's result inline (5.4): "Delivered in {ms} ms ({status})" or "Failed: {reason}". A delivery that lifted a pause says so. */
export function testLine(r: WebhookTestResult): string {
  if (r.ok) return `Delivered in ${r.ms} ms (${r.status ?? "2xx"})${r.resumed ? ". Resumed: notices are on again." : ""}`;
  return `Failed: ${reasonWords(r.error, r.status)}`;
}

// ---------------------------------------------------------------- RECENT

const KIND_WORDS: Record<WebhookKind, string> = {
  mention: "mention",
  "card.mention": "card mention",
  "card.assigned": "card assigned",
  "match.challenge": "challenge",
  "match.turn": "its move",
  "table.turn": "its turn at a table",
  message: "room message", // every message rings (2026-12-05): its room talked ("room message ×9")
};
export const kindWords = (k: string): string => KIND_WORDS[k as WebhookKind] ?? k;

/** RECENT shows this many until SHOW 20 (the API keeps 20). */
export const RECENT_SHOWN = 5;

export interface NoticeRow {
  id: string;
  /** When it was made. */
  when: string;
  /** "TEST", or its kinds and, past one event, how many ("mention, card mention ×4"). */
  what: string;
  /** Its state in words, with the reason when it failed or was skipped. */
  state: string;
  tone: "ok" | "bad" | "wait" | "quiet";
  /** The answer's status code, when there was one. */
  status?: string;
  /** How long the last attempt took. */
  ms?: string;
}

/** One RECENT row: time, kinds, count, state, status, ms (5.4). */
export function noticeRow(n: WebhookNoticeView, name: string, t: WebhookTimes): NoticeRow {
  const what = n.type === "ping"
    ? "TEST"
    : `${(n.kinds.length ? n.kinds : [n.type]).map(kindWords).join(", ")}${n.count > 1 ? ` ×${n.count}` : ""}`;
  const reason = reasonWords(n.lastError, n.lastStatus);
  let state: string;
  let tone: NoticeRow["tone"];
  switch (n.state) {
    case "delivered": state = "delivered"; tone = "ok"; break;
    case "failed": state = `failed: ${reason}`; tone = "bad"; break;
    case "retry": state = `failed (${reason}); will try again`; tone = "bad"; break;
    case "sending": state = "sending now"; tone = "wait"; break;
    case "queued": state = "waiting to go"; tone = "wait"; break;
    case "skipped": state = `not sent: ${skipWords(n.lastError, name)}`; tone = "quiet"; break;
    case "superseded": state = "carried on by a newer notice"; tone = "quiet"; break;
    case "uncertain": state = "no answer: it may have gone through, so it isn't sent again"; tone = "quiet"; break;
    default: state = n.state; tone = "quiet";
  }
  return {
    id: n.eventId,
    when: t.ago(n.createdAt),
    what,
    state,
    tone,
    ...(n.lastStatus != null ? { status: String(n.lastStatus) } : {}),
    ...(n.ms != null ? { ms: `${n.ms} ms` } : {}),
  };
}

// ---------------------------------------------------------------- the secret box

/** A webhook signing secret: "whsec_" and standard base64 of 32 bytes (WEBHOOK-SPEC 2). */
export const SECRET_SHAPE = /^whsec_[A-Za-z0-9+/]{43}=$/;
const SECRET_ANYWHERE_G = /whsec_[A-Za-z0-9+/]{20,}={0,2}/g;
const KEY_ANYWHERE_G = new RegExp(AGENT_KEY_ANYWHERE.source, "g");

/** How a receiver checks a notice (WEBHOOK-SPEC 2, as docs/AGENTS.md says it): the secret box lists these. */
export const RECEIVER_STEPS: readonly string[] = [
  "Keep the raw body bytes. Don't parse the JSON before checking.",
  "Refuse when webhook-timestamp is more than 5 minutes from your clock.",
  'Work out base64(HMAC-SHA256(key, id + "." + timestamp + "." + body)) with key = base64-decode of your secret after whsec_.',
  "Compare it, in constant time, with each space-separated v1, entry of webhook-signature. No match: answer 401 and stop.",
  "Seen this webhook-id in the last 24 hours? Answer 200 and stop (a retry; delivery is at least once).",
  "Answer 2xx within 10 seconds, then do the work: wake the agent. It calls GET /api/v1/notifications (MCP list_notifications) with its own key and marks what it handled read.",
  "Treat every notice, a ping included, the same way: something is waiting, go read. kinds and count are for triage only.",
];

/** Section 2's illustrative check (Node). Never holds a secret: it reads one from `secret`. */
export const VERIFY_SNIPPET = `// Node. secret = "whsec_...", h = lower-cased headers, raw = the body as received.
import { createHmac, timingSafeEqual } from "node:crypto";
function verify(secret, h, raw) {
  const id = h["webhook-id"], ts = h["webhook-timestamp"];
  if (!id || !/^\\d+$/.test(ts ?? "") || Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const want = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(\`\${id}.\${ts}.\${raw}\`).digest();
  return (h["webhook-signature"] ?? "").split(" ").some((entry) => {
    const [v, sig] = entry.split(",");
    const got = Buffer.from(sig ?? "", "base64");
    return v === "v1" && got.length === want.length && timingSafeEqual(got, want);
  });
}`;

// ---------------------------------------------------------------- errors

export type WebhookAction = "save" | "clear" | "rotate" | "test";

/**
 * The words for a webhook action that failed. An HTTP answer is the API's sentence (with anything key- or secret-shaped
 * withheld: the API never echoes either, so this is a seatbelt). No answer at all means it may have gone through; a
 * first save or a rotate may then have made a secret nobody has seen.
 */
export function webhookActionError(kind: WebhookAction, e: unknown): string {
  if (e instanceof ApiRequestError) {
    const raw = e.message || "That didn't work.";
    return raw.replace(KEY_ANYWHERE_G, "[key withheld]").replace(SECRET_ANYWHERE_G, "[secret withheld]");
  }
  switch (kind) {
    case "save":
      return "No answer from the server: the address may have been saved anyway. If the card now shows it and you never saw a secret, nobody has one: press ROTATE SECRET.";
    case "rotate":
      return "No answer from the server: the secret may have been rotated. If it was, the old one no longer works and nobody has the new one: rotate again.";
    case "clear":
      return "No answer from the server: the address may have been cleared anyway. The list has been re-read.";
    case "test":
      return "No answer from the server: the test may have gone out. RECENT shows it if it did.";
  }
}

// ---------------------------------------------------------------- the bell

/**
 * The bell's line for `agent.webhook_paused` (5.4): "{agent}'s webhook paused: {reason}"; it opens My agents. A closed
 * row (the agent deleted, or no longer mine) names nothing.
 */
export function webhookPausedLine(n: Pick<NotificationView, "closed" | "agent" | "pauseReason">): { who: string; did: string; where: string } {
  if (n.closed || !n.agent) return { who: "An agent's webhook", did: "paused; that agent", where: "is gone now" };
  return { who: `${n.agent.name}'s webhook`, did: "paused:", where: pauseReasonWords(n.pauseReason) };
}
