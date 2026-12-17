// What: the closed beta gate's page rules (docs/PHASE1-SPEC.md "Closed beta gate"): the ready-to-send sign-up link for
// a minted code, what a "Something wrong?" report carries (the page's path and the app version, nothing else), the
// report text check in the API's words, and how an invite's state and expiry read on /admin/invites.
// Repair (review): what the sign-up page does with a code from the link (showInviteField, signupCode, authSwitchHref,
// loadSignupMode), so a failed mode request or a visit to Sign in never drops it.
// Why: pure functions the pages and the mock share, tested without a DOM (admin/beta-state.test.ts).
// How to tell it works: `npm test -w apps/web`.
// What makes it stale: the API's limits or wording changing (they come from packages/shared and beta/reports.ts).
import { REPORT_BODY_MAX, type SignupMode, type SiteInviteView } from "@commons/shared";

/** The app's version as built: vite.config.ts defines __APP_VERSION__ (COMMONS_VERSION, else the git commit, else "dev"). */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" && __APP_VERSION__ ? __APP_VERSION__ : "dev";

/** The link a site admin sends: this site's sign-up page with the code filled in. */
export function inviteLink(origin: string, code: string): string {
  return `${origin.replace(/\/+$/, "")}/signup?code=${encodeURIComponent(code)}`;
}

/**
 * What a report sends besides the text, and shows before sending: the page's PATH only (a query can hold an invite code
 * and a #part anything, so neither goes) and the app version. Never a message body, key or cookie.
 */
export function reportContext(loc: { pathname: string; search?: string; hash?: string }, appVersion = APP_VERSION): { page: string; appVersion: string } {
  return { page: loc.pathname || "/", appVersion };
}

/** The API's refusal for this text, or null when it would be taken (trimmed, then 1..REPORT_BODY_MAX UTF-16 units). */
export function reportTextProblem(text: string): string | null {
  const t = text.trim();
  if (!t) return "Say what happened";
  if (t.length > REPORT_BODY_MAX) return `Reports max out at ${REPORT_BODY_MAX} characters`;
  return null;
}

export function inviteStateLabel(v: SiteInviteView): string {
  switch (v.state) {
    case "used": return "USED UP";
    case "expired": return "EXPIRED";
    case "revoked": return "REVOKED";
    default: return v.maxUses === 1 ? "ACTIVE · 1 USE" : `ACTIVE · ${v.usesLeft} OF ${v.maxUses} LEFT`;
  }
}

const DAY = 24 * 60 * 60 * 1000;

export function expiryLabel(expiresAt: string | undefined, now = Date.now()): string {
  if (!expiresAt) return "never expires";
  const at = Date.parse(expiresAt);
  if (at <= now) return `expired ${expiresAt.slice(0, 10)}`;
  const days = Math.floor((at - now) / DAY);
  if (days < 1) return "expires today";
  return days === 1 ? "expires in 1 day" : `expires in ${days} days`;
}

// Repair (2026-12-02, review finding): the sign-up page keeps a good code from the link. It used to show the code field
// and send the code only once GET /auth/signup-mode had said "invite", with one try: during an API restart a friend
// with a good link got no field, no code was sent, and the answer was "That invite code isn't valid". And the
// Sign in / Make an account link carried ?next= only, so the round trip dropped ?code=.

/** What the sign-up page knows of the mode: the API's answer, still asking, or given up after the retries. */
export type SignupModeState = SignupMode | "loading" | "unknown";

/** Whether the sign-up form shows INVITE CODE: in invite mode; mode unknown; or still asking and the link had a code. */
export function showInviteField(state: SignupModeState, code: string): boolean {
  if (state === "invite" || state === "unknown") return true;
  if (state === "open") return false;
  return code.trim() !== "";
}

/**
 * Walk card #37 (2026-12-17): the sign-up door's lead line in invite mode. A link that carried a code is welcomed
 * ("invited": the code is sitting in the box, so "invite-only" read like a refusal); with no code in the link the
 * page says it is invite-only, as before. Outside invite mode (open, or the mode not known) it says neither.
 */
export function signupDoor(state: SignupModeState, linkCode: string | null): "invited" | "invite-only" | undefined {
  if (state !== "invite") return undefined;
  return linkCode?.trim() ? "invited" : "invite-only";
}

/** The welcome when the link carried a code, and the line under it. */
export const SIGNUP_INVITED_LINE = "You've been invited. Welcome to The Commons!";
export const SIGNUP_INVITED_NEXT = "Your invite code is already in the box below. Fill in the rest to make your account.";

/** The sign-up body's code part: any non-empty code, whatever the mode (the API ignores, and never spends, it in open mode). */
export function signupCode(code: string): { inviteCode?: string } {
  const c = code.trim();
  return c ? { inviteCode: c } : {};
}

/**
 * Where to go after signing in: `next` when it is a path on this site, else "/". Review (low, 2026-12-06): a path
 * starting // or /\ (or their escapes) is another host to the browser or the router, and a control character is never
 * part of one of our paths.
 */
export function safeNext(next: string): string {
  return /^\/(?![/\\]|%2f|%5c)/i.test(next) && !/[\u0000-\u001f\u007f\\]/.test(next) ? next : "/";
}

/** The other auth page's link (/signin <-> /signup), carrying next= (already made safe) and the code across. */
export function authSwitchHref(path: string, next: string | null, code: string): string {
  const q = new URLSearchParams();
  if (next) q.set("next", next);
  if (code.trim()) q.set("code", code.trim());
  const s = q.toString();
  return s ? `${path}?${s}` : path;
}

const MODE_RETRY_MS = [1000, 2000, 4000];

/** GET /auth/signup-mode, retried 1 s, 2 s and 4 s apart; "unknown" when every try failed. */
export async function loadSignupMode(
  ask: () => Promise<{ mode: SignupMode }>,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<SignupModeState> {
  for (let i = 0; ; i++) {
    try {
      return (await ask()).mode;
    } catch {
      if (i >= MODE_RETRY_MS.length) return "unknown";
      await wait(MODE_RETRY_MS[i]);
    }
  }
}
