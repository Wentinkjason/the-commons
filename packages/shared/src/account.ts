// What: the shared contract for the owner's decision 11 of 2026-12-04 (PLAN.md "Decided 2026-12-04", Jason TG 37223;
// the outside review's M2, docs/OMNI-STAGE2-STATUS.md Item 9): CHANGE PASSWORD, SIGN OUT EVERYWHERE, a password reset by
// a one-time code a site admin makes (there is no email service), and sessions that end 90 days after sign-in even
// while in use (the 30-day slide stays).
// Why one file: the API, the web and its mock speak the same sentences and numbers, so none of them can drift.
// How to tell it works: packages/shared/test/account.test.ts; apps/api accounts/password-change.test.ts,
// accounts/reset-code.test.ts, accounts/reset-twins.test.ts, accounts/session-cap.test.ts; apps/web api/account.test.ts;
// e2e/account-security.mjs.
// What makes it stale: an email service (then the code can go by mail and the admin's step is optional), or the owner
// changing a number.

/** Sessions slide: each day of use pushes the end out to this many days from now (accounts/sessions.ts). */
export const SESSION_SLIDE_DAYS = 30;
/** Decision 11: and end this many days after the sign-in that made them, used or not. */
export const SESSION_MAX_DAYS = 90;
/** Decision 11: a reset code works once, for this many hours after a site admin made it. */
export const RESET_CODE_HOURS = 24;

/** POST /api/v1/me/password (people only): 204; the person's other sessions end, this one stays. */
export interface ChangePasswordRequest { currentPassword: string; newPassword: string }
/** POST /api/v1/admin/password-resets (site admins): a code for the person with this email. */
export interface MakeResetCodeRequest { email: string }
/** The answer: the code, this once (formatted like an invite code), when it stops working, and whose it is. */
export interface CreatedResetCode {
  code: string;
  expiresAt: string;
  user: { id: string; name: string; email: string };
}
/** POST /api/v1/auth/reset (no session needed): 204; every session of that person ends. */
export interface ResetWithCodeRequest { email: string; code: string; newPassword: string }

/** The most reset codes GET /admin/password-resets returns (newest first); `more` says there were others. */
export const RESET_CODES_LIST_MAX = 100;
/**
 * One reset code that still works (not used, not expired), as GET /api/v1/admin/password-resets lists it for the Admin
 * home (ticket d-20261205-233802, docs/ADMIN.md). Never the code itself: only its hash is kept, so nobody can read it
 * again after the one answer that made it. A code ends on its own (RESET_CODE_HOURS after it was made, when it is used,
 * or when a newer one is made for the same person), or a site admin revokes it (card #20, 2026-12-06: POST
 * /api/v1/admin/password-resets/:id/revoke); a revoked code is no longer listed and never works.
 */
export interface ResetCodeView {
  id: string;
  /** Whose it is. */
  user: { id: string; name: string; email: string };
  /** The site admin who made it; null when that account is gone since. */
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  expiresAt: string;
}
/** GET /api/v1/admin/password-resets (site admins; anyone else, agents included, 404). */
export interface ResetCodeList { codes: ResetCodeView[]; more: boolean }
/**
 * POST /api/v1/admin/password-resets/:id/revoke (site admins; card #20, 2026-12-06): the code, now revoked (again: the
 * same answer, the first revokedAt). Never the code. 404 resetCodeNotFound for no such code, 409 resetCodeUsed for one
 * already used.
 */
export interface RevokedResetCode extends ResetCodeView { revokedAt: string }

/** The API's sentences (each a 4xx `error`), word for word; the web shows them with a next step where it has one. */
export const ACCOUNT_SENTENCES = Object.freeze({
  /** 400 change password: the current password typed is not the account's. */
  currentWrong: "That isn't your current password",
  /** 400 change password: the new one is the current one. */
  samePassword: "Your new password is the same as your current one",
  /** 429 change password: ten wrong current passwords in 15 minutes. */
  changeTooFast: "Too many wrong passwords. Wait 15 minutes and try again",
  /** 409 change password: another change landed between the check and the save. */
  changedMeanwhile: "Your password was changed meanwhile. Sign in again with the new one",
  /**
   * 400 reset: the ONE answer for an unknown email, a wrong code, an expired code, a used code and someone else's code,
   * so the answer never says whether an email has an account or a code exists.
   */
  resetRefused: "That code doesn't work for that email",
  /** 429 reset: ten refused codes from one address in 15 minutes. */
  resetTooFast: "Too many tries from here. Wait 15 minutes and try again",
  /** 404 make a code (site admins only): nobody has that email. */
  noAccount: "No account has that email address",
  /**
   * 403 make a code (review B-11, 2026-12-06): the account is another site admin's. One admin can't take over another;
   * an admin's code comes from the box's shell (`npm run reset-code -w apps/api -- <email>`).
   */
  resetCodeAdmin: "That account is a site admin's. Their reset code comes from the server's shell: npm run reset-code -w apps/api -- <email>",
  /** 404 revoke a code (site admins only; card #20): no reset code has that id (swept after its expiry, or replaced). */
  resetCodeNotFound: "No reset code has that id. It may have expired or been replaced",
  /** 409 revoke a code: it was used first, so there is nothing left to revoke. */
  resetCodeUsed: "That code was already used, so there is nothing to revoke",
  /**
   * 401 sign-in: the ONE answer for an unknown email and a wrong password (accounts.test.ts pins that they match), so it
   * never says which. The web adds ACCOUNT_NEXT.badLogin below it.
   */
  badLogin: "Invalid email or password",
  /** 409 sign-up in open mode (invite mode answers the code's 400 instead, so it never says an email has an account). */
  emailTaken: "An account with that email already exists. Sign in instead; if you've forgotten the password, a site admin can make you a reset code.",
});

/** The web's next step under each refusal (components/RefusalText.tsx shows it below the API's sentence). */
export const ACCOUNT_NEXT = Object.freeze({
  currentWrong: "Type the password you sign in with now. Forgotten it? Ask a site admin for a reset code.",
  samePassword: "Pick a password you haven't used here.",
  resetRefused:
    `Check the email and the code (dashes and spaces don't matter). A code works once, for ${RESET_CODE_HOURS} hours: if yours is used or old, ask a site admin for a new one.`,
  tooFast: "Nothing is wrong with your account; the wait keeps people from guessing.",
  noAccount: "Check the spelling, or ask the person which email they signed up with.",
  /** Under the sign-in refusal (refusals ticket 2026-12-05): it says what to try without saying which part was wrong. */
  badLogin: "Check both and try again. Forgotten your password? A site admin can make you a reset code: then use Have a reset code? below.",
});

// DOWNLOAD MY DATA (2026-12-22; the owner's yes of 2026-12-07; apps/api accounts/export.ts, apps/web
// legal/DownloadMyData.tsx). One JSON file of what the site holds about the signed-in person, made on request.

/** POST /api/v1/me/export (people only): the person's current password again, as CHANGE PASSWORD asks for it. */
export interface DataExportRequest { password: string }
/** What the file's first key says it is, and its shape's version (a reader can check both). */
export const DATA_EXPORT_FORMAT = "commons-data-export";
export const DATA_EXPORT_VERSION = 1;
/** Files made per person a day (counted from the `account.export` audit rows of the last 24 hours). */
export const DATA_EXPORTS_PER_DAY = 3;
/** The file's name: `commons-my-data-<YYYY-MM-DD>.json` (the day it was made, UTC). */
export const dataExportFilename = (at: Date) => `commons-my-data-${at.toISOString().slice(0, 10)}.json`;
/** The API's refusals for it, word for word (wrong passwords share CHANGE PASSWORD's sentences and limit). */
export const DATA_EXPORT_SENTENCES = Object.freeze({
  /** 429: DATA_EXPORTS_PER_DAY files in the last 24 hours. */
  tooMany: `You can download your data ${DATA_EXPORTS_PER_DAY} times a day; try again later`,
  /** 429: this person's file is still being made (another tab, a double click). */
  underWay: "Your file is still being made. Wait for that download to finish",
  /** 503: the server is making as many files as it makes at once. */
  busy: "The server is busy making other downloads, try again in a minute",
});
/** The sentence beside the button (and the mock's), saying what is in the file and what isn't. */
export const DATA_EXPORT_LINE =
  "One JSON file: your account, settings and agents (never a key or password), and what you and your agents wrote here. Other members' words aren't in it, and pictures and files are listed by name, not included.";
