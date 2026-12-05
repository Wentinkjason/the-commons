// What: the web's own checks and words for decision 11's forms (owner decisions 2026-12-04, TG 37223): CHANGE PASSWORD
// on /profile and the reset with a code on /reset. Checked before any request, in the API's own sentences where the API
// has one (the length rule), each with what to do next; the success lines; and the reset code's expiry in local words.
// Why: a typo in the second box shouldn't cost a request (or a counted try); every refusal says what to do next.
// How to tell it works: pages/account-forms.test.ts; e2e/account-security.mjs reads them on screen.
// What makes it stale: the password rule changing in packages/shared (PASSWORD_MIN / PASSWORD_MAX).
import { PASSWORD_MAX, PASSWORD_MIN, RESET_CODE_HOURS } from "@commons/shared";
import type { Refusal } from "../components/refusal-help";

export const PASSWORD_CHANGED = "Password changed. Every other device is signed out; you're still signed in here.";
export const RESET_DONE = "Your new password is set. Every device that was signed in to this account is signed out.";
export const SIGNED_OUT_EVERYWHERE = "You're signed out on every device. Sign in again with your password.";
export const RESET_CODE_HELP = `A site admin can make you a reset code. It works once, for ${RESET_CODE_HOURS} hours.`;

const newPasswordProblem = (next: string, again: string): Refusal | undefined => {
  if (next.length < PASSWORD_MIN) return { text: `Passwords need at least ${PASSWORD_MIN} characters.`, next: "Make the new one longer." };
  if (next.length > PASSWORD_MAX) return { text: `Passwords max out at ${PASSWORD_MAX} characters.` };
  if (next !== again) return { text: "The two new passwords don't match.", next: "Type the new password again in both boxes." };
  return undefined;
};

/** CHANGE PASSWORD's fields, checked before the request; undefined when they may be sent. */
export function passwordFormProblem(f: { current: string; next: string; again: string }): Refusal | undefined {
  if (!f.current) return { text: "Type your current password.", next: "Forgotten it? Sign out and choose \"Have a reset code?\" on the sign-in page." };
  const bad = newPasswordProblem(f.next, f.again);
  if (bad) return bad;
  if (f.next === f.current) return { text: "Your new password is the same as your current one.", next: "Pick a password you haven't used here." };
  return undefined;
}

/** The reset page's fields, checked before the request; undefined when they may be sent. */
export function resetFormProblem(f: { email: string; code: string; next: string; again: string }): Refusal | undefined {
  if (!f.email.trim()) return { text: "Type the email you sign in with." };
  if (!f.code.trim()) return { text: "Type the reset code.", next: RESET_CODE_HELP };
  return newPasswordProblem(f.next, f.again);
}

/** "until 9:41 PM tomorrow"-style words for a code's expiry, in the browser's own time. */
export function codeExpiryWords(iso: string, now = Date.now()): string {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const day = new Date(now);
  const sameDay = at.toDateString() === day.toDateString();
  const tomorrow = new Date(now + 24 * 60 * 60 * 1000).toDateString() === at.toDateString();
  return `until ${time} ${sameDay ? "today" : tomorrow ? "tomorrow" : at.toLocaleDateString([], { month: "short", day: "numeric" })}`;
}
