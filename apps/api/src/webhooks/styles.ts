// What: the save rules for an address's style (K1, 2026-12-05; WAKE-WHERE-IT-LIVES 5.1; docs/WEBHOOK-SPEC.md 11.1),
// checked before the address rules of 3.1 (rules.ts), each refusal a 400 with its sentence (WEBHOOK_SENTENCES):
//   - `standard` (W1): a URL only; a token, a header or a wake gap is refused.
//   - `claude_routine`: the URL must be exactly a routine's fire URL (https://api.anthropic.com/v1/claude_code/routines/
//     trig_<id>/fire) and the token must start `sk-ant-oat01-`; the token is needed when the address becomes a routine
//     or its URL changes (a token belongs to one routine).
//   - `header`: any address 3.1 allows (never a routine's fire URL: that one has its own style) plus one header the owner
//     names and fills; both are needed when the address becomes a header address.
//   - `gapSec` (the two new styles only): a whole number of seconds, 120..3600.
//   - Grok walk fix 1 (2026-12-06): an `Authorization` value may be the key alone; "Bearer " is put in front at save
//     (shared withBearer), and an older client's whole "Bearer xxx" is kept as it was.
// Why: each wake of a routine or a header address costs the owner a model run, so the rules make a wrong pairing (a
// routine rung without its token, a token sent somewhere else, a header that would smuggle a second Host or body length)
// impossible to save. A Commons agent key is never accepted in a header: notices never carry a key (WEBHOOK-SPEC 2).
// How: pure checks on the request's fields and the address as it stands (`had`), in a fixed order; the URL's own rules
// (3.1, with the DNS lookup) run after these, in service.ts.
// How to tell it works: webhooks/styles.test.ts (each rule and sentence through the route).
// What makes it stale: Anthropic changing the fire URL or the token's prefix (shared WEBHOOK_ROUTINE), a fourth style.
import {
  containsAgentKey, isWebhookStyle, WEBHOOK_LIMITS, WEBHOOK_RESERVED_HEADER_PREFIXES, WEBHOOK_RESERVED_HEADERS, WEBHOOK_ROUTINE,
  WEBHOOK_SENTENCES as S, withBearer, type WebhookStyle,
} from "@commons/shared";
import { HttpError } from "../errors.js";

/** The fields PUT /agents/:id/webhook takes (refuseUnknownKeys refuses any other). */
export const WEBHOOK_PUT_FIELDS = ["url", "style", "token", "headerName", "headerValue", "gapSec"] as const;

/** What the address is now, as far as these rules care. */
export interface StyleNow { url: string; style: WebhookStyle; headerName: string | null }

/** The settings to store, after these rules (the URL still goes through 3.1). Secrets are raw here; service.ts seals them. */
export interface StyleSettings {
  style: WebhookStyle;
  /** The routine's token or the header's value, when this request sets one. */
  secretValue?: string;
  headerName?: string;
  gapSec?: number;
}

const refuse = (sentence: string): never => {
  throw new HttpError(400, sentence);
};

const HEADER_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
/** One line of printable ASCII, no space at either end (a header value can't start or end with one). */
const ONE_LINE = /^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/;
/** A token: printable ASCII with no space at all (it follows "Bearer " in one header). */
const TOKEN_CHARS = /^[\x21-\x7e]+$/;

/** True when `raw` names a Claude routine's fire URL, however it is spelled (the style rule for the other two styles). */
function looksLikeRoutine(raw: string): boolean {
  try {
    const u = new URL(raw.trim());
    return u.hostname.toLowerCase() === WEBHOOK_ROUTINE.host && /^\/v1\/claude_code\/routines\//i.test(u.pathname);
  } catch {
    return false;
  }
}

/** A URL as the address rules store it (rules.ts keeps `u.href`), or the raw text when it doesn't parse. */
function hrefOf(raw: string): string {
  try {
    return new URL(raw.trim()).href;
  } catch {
    return raw.trim();
  }
}

/** The last 4 characters, what the card shows of a token or a header's value. */
export const hintOf = (value: string): string => value.slice(-4);

/**
 * A header name's problem as its 400 sentence, or undefined. Used at save (checkStyle) and again at every send
 * (sender.ts requestFor, review #5): a name the server writes itself, in any case, never goes out as the owner's.
 */
export function headerNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || !HEADER_NAME.test(name)) return S.headerName;
  const lower = name.toLowerCase();
  if ((WEBHOOK_RESERVED_HEADERS as readonly string[]).includes(lower) || WEBHOOK_RESERVED_HEADER_PREFIXES.some((p) => lower.startsWith(p))) {
    return S.headerReserved;
  }
  return undefined;
}

/** A header value's problem as its 400 sentence, or undefined (at save and at every send, like the name). */
export function headerValueProblem(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > WEBHOOK_LIMITS.headerValueMaxChars || !ONE_LINE.test(value)) return S.headerValue;
  if (containsAgentKey(value)) return S.agentKeyInHeader;
  return undefined;
}

/**
 * The style rules, in order (WEBHOOK-SPEC 11.1). `body` is the request's object; `had` the address as it stands (none for a
 * first save). Throws HttpError 400 with the rule's sentence.
 */
export function checkStyle(body: Record<string, unknown>, had: StyleNow | undefined): StyleSettings {
  const { url, token, headerName, gapSec } = body;
  let { headerValue } = body;
  if (body.style !== undefined && !isWebhookStyle(body.style)) refuse(S.style); // 1
  const style: WebhookStyle = (body.style as WebhookStyle | undefined) ?? had?.style ?? "standard";
  // 2-4: each field belongs to its style.
  if (token !== undefined && style !== "claude_routine") refuse(S.tokenOnlyRoutine);
  if ((headerName !== undefined || headerValue !== undefined) && style !== "header") refuse(S.headerOnlyHeader);
  if (gapSec !== undefined && style === "standard") refuse(S.gapNotStandard);
  const rawUrl = typeof url === "string" ? url.trim() : "";
  if (style === "claude_routine") {
    // 5: exactly a routine's fire URL (no port, no query, no #part, no other host).
    if (!WEBHOOK_ROUTINE.urlPattern.test(rawUrl)) refuse(S.routineUrl);
    // 6: a token is needed when it becomes a routine or names another routine (each token belongs to one routine).
    const sameRoutine = had?.style === "claude_routine" && had.url === rawUrl;
    if (token === undefined && !sameRoutine) refuse(S.tokenNeeded);
    // 7: the token's shape.
    if (token !== undefined) {
      if (typeof token !== "string" || !token.startsWith(WEBHOOK_ROUTINE.tokenPrefix) || token.length <= WEBHOOK_ROUTINE.tokenPrefix.length
        || token.length > WEBHOOK_LIMITS.headerValueMaxChars || !TOKEN_CHARS.test(token)) refuse(S.token);
    }
  } else if (looksLikeRoutine(rawUrl)) {
    refuse(S.routineUrlElsewhere); // 5': a routine's address is rung only as a routine (its token, no retry on a timeout)
  }
  let name: string | undefined;
  if (style === "header") {
    const already = had?.style === "header";
    // 8-11: the header's name: needed when it becomes a header address; its shape; not one the server writes itself.
    if (headerName === undefined && !already) refuse(S.headerNameNeeded);
    if (headerName !== undefined) {
      const problem = headerNameProblem(headerName);
      if (problem) refuse(problem);
      name = headerName as string;
    }
    // 12-14: its value: needed when it becomes a header address or its URL changes (review B-04, 2026-12-06: the value
    // is a credential to the owner's receiver, so like a routine's token it never follows the address to a new URL
    // unretyped); one line of plain text; never an agent key.
    // Grok walk fix 1 (2026-12-06): an Authorization value may be the key alone; "Bearer " goes in front of it here
    // (shared withBearer: an older client's whole "Bearer xxx" is kept, never doubled), before the checks, so the
    // value checked, sealed and sent is the one the receiver gets.
    // The `stripe` style (2026-12-06) needs no such rule: its key is the site's signing secret, which never leaves the
    // server (only an HMAC goes out), as for a standard address whose URL changes.
    const sameAddress = already && hrefOf(had!.url) === hrefOf(rawUrl);
    if (headerValue === undefined && !sameAddress) refuse(S.headerValueNeeded);
    if (headerValue !== undefined) {
      if (typeof headerValue === "string") headerValue = withBearer(name ?? (already ? had?.headerName : undefined), headerValue);
      const problem = headerValueProblem(headerValue);
      if (problem) refuse(problem);
    }
  }
  // 15: the wake gap.
  if (gapSec !== undefined) {
    if (typeof gapSec !== "number" || !Number.isInteger(gapSec) || gapSec < WEBHOOK_LIMITS.wakeGapSecMin || gapSec > WEBHOOK_LIMITS.wakeGapSecMax) refuse(S.gap);
  }
  const secretValue = style === "claude_routine" ? (token as string | undefined) : style === "header" ? (headerValue as string | undefined) : undefined;
  return {
    style,
    ...(secretValue !== undefined ? { secretValue } : {}),
    ...(name !== undefined ? { headerName: name } : {}),
    ...(gapSec !== undefined ? { gapSec: gapSec as number } : {}),
  };
}
