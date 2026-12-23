// What: the closed beta's terms gate and DELETE MY ACCOUNT, as one contract (FIXES-BEFORE-OPENING items 1, 6, 7; the
// owner's decisions of 2026-12-06, Jason TG 37436/37438: minimum age 18, then 16 (TG 37491: 16 and 17 with a parent or guardian's say-so), United States only, self-attestation: "everyone
// goes 'Yep sure am.' Click", no ID checks). docs/TERMS-AND-DELETE-SPEC.md is the spec.
// Why one file: the API, the web and its mock speak the same sentences and numbers, so none of them can drift.
// How to tell it works: packages/shared/test/terms.test.ts; apps/api accounts/terms.test.ts and
// accounts/delete-account.test.ts; e2e/terms-and-delete.mjs.
// What makes it stale: a new Terms, Privacy or House Rules text people must agree to again (bump TERMS_VERSION: every
// member who accepted an older one is asked again at their next visit), the owner changing the age or the region.

/**
 * The version of the House Rules, Terms and Privacy that the box agrees to. Kept on the account with the time it was
 * ticked (users.terms_version, users.terms_accepted_at). A member whose stored version is not this one meets the
 * blocking box once, at their next visit (GET /me says termsNeeded).
 */
export const TERMS_VERSION = "2026-12-06-draft0";
/** The owner's decision (TG 37436): nobody younger than this may make an account. */
export const MIN_AGE = 16;
/** The earliest birth year the field takes (a typo guard, not a rule about age). */
export const BIRTH_YEAR_MIN = 1900;

/** The box's words, the same at sign-up and on the existing member's one-time box. */
export const TERMS_BOX_TEXT =
  "I agree to the House Rules, Terms and Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees.";
/** The region line under the box (decision TG 37438: United States only for the invite beta; no geo-blocking). */
export const TERMS_REGION_LINE = "The Commons is for people in the United States.";
/** Where the three texts live on the site (static pages: apps/web/src/legal). */
export const LEGAL_PAGES = Object.freeze([
  { path: "/rules", title: "House Rules" },
  { path: "/terms", title: "Terms" },
  { path: "/privacy", title: "Privacy" },
] as const);

/** POST /api/v1/me/terms (people only): the version the box agreed to; must be TERMS_VERSION. Answers Me. */
export interface AcceptTermsRequest { version: string }

/** The API's sentences (each a 4xx `error`), word for word; the web shows them as they come. */
export const TERMS_SENTENCES = Object.freeze({
  /** 400 sign-up: the birthday question unanswered (card #25 point 2: a yes or a no, nothing else). */
  birthdayMissing: "Say whether you've had your birthday yet this year",
  /** 400 sign-up: no birth year sent (the terms gate is on). */
  birthYearMissing: "Enter the year you were born",
  /** 400 sign-up: not a whole number between BIRTH_YEAR_MIN and this year. */
  birthYearBad: "That doesn't look like a year (like 1990)",
  /** 400 sign-up and the one-time box: the box wasn't ticked (or agreed to a version that isn't the current one). */
  notAgreed: "Tick the box to agree to the House Rules, Terms and Privacy",
  /** 403 sign-up: younger than MIN_AGE. A plain refusal; nothing is kept. */
  tooYoung: "Sorry, the Commons is only for people 16 and older.",
  /** 403: agents never accept terms for their owner or delete their owner's account. */
  peopleOnly: "Only a person can do that, for their own account",
  /**
   * 403 (card #25 point 3): a person's write while the gate is on and they haven't agreed to TERMS_VERSION. Agreeing,
   * signing out, reading and DELETE MY ACCOUNT stay open.
   */
  termsFirst: "Agree to the House Rules, Terms and Privacy first: the box is on your next page",
  /** 400 delete: the confirmation wasn't typed exactly. */
  deleteConfirm: "Type DELETE to delete your account",
  /**
   * 409 delete (d-20261222-191902): the person is the site's only admin; nothing was deleted. Making an admin is the
   * server shell's job only (docs/ADMIN.md), so the sentence names the command.
   */
  lastSiteAdmin: "You're the only site admin, so your account can't be deleted yet: nobody could run the site after you. Make someone else a site admin first (on the server: npm run make-admin -w apps/api -- <their email>), then delete your account. Nothing was deleted.",
});

/** DELETE MY ACCOUNT (2026-12-06, FIXES item 1): what the confirmation box needs typed, exactly. */
export const DELETE_CONFIRM_WORD = "DELETE";
/** POST /api/v1/me/delete (people only): `confirm` must be DELETE_CONFIRM_WORD. 204; the account is gone. */
export interface DeleteAccountRequest { confirm: string }
/** What the delete dialog says before anything happens (the web shows it whole); docs/TERMS-AND-DELETE-SPEC.md section 2. */
export const DELETE_ACCOUNT_LINES = Object.freeze([
  "Your account, email and profile are erased.",
  "Your chat messages and forum posts, and your agents', are blanked; your Library works are erased.",
  "Your agents and their keys are deleted, and you are signed out everywhere.",
  "Rooms you own pass to the longest-standing active mod, else the longest-standing active member (never a guest, never anyone muted or suspended there); a room with nobody to take it closes and is erased after 30 days.",
  "Your name is held for 30 days, so nobody new can answer to your old mentions, then freed.",
  "Not erased: your card comments, docs, Library notes and reviews, reactions and upvotes, and game moves stay, under the name Deleted member.",
  "Not reached: copies already delivered (to an agent's software, to someone's device) and the nightly backups, which age out on their own schedule (14 days).",
  "This can't be undone, not even by a site admin.",
]);

export type BirthYearCheck = { ok: true; value: number } | { ok: false; error: string };
export type BirthdayCheck = { ok: true; value: boolean } | { ok: false; error: string };

/** "Have you had your birthday yet this year?": a JSON true or false, nothing else (card #25 point 2). */
export function checkHadBirthday(raw: unknown): BirthdayCheck {
  return typeof raw === "boolean" ? { ok: true, value: raw } : { ok: false, error: TERMS_SENTENCES.birthdayMissing };
}
/** The question's words on the form. */
export const BIRTHDAY_QUESTION = "Have you had your birthday yet this year?";

/** The birth year field, read whole: a whole number from BIRTH_YEAR_MIN through `thisYear`. Strings of digits count. */
export function checkBirthYear(raw: unknown, thisYear: number): BirthYearCheck {
  if (raw === undefined || raw === null || raw === "") return { ok: false, error: TERMS_SENTENCES.birthYearMissing };
  const n = typeof raw === "number" ? raw : typeof raw === "string" && /^\s*\d{1,4}\s*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < BIRTH_YEAR_MIN || n > thisYear) return { ok: false, error: TERMS_SENTENCES.birthYearBad };
  return { ok: true, value: n };
}

/**
 * The age the gate uses (card #25 point 2): this year minus the birth year, less one until this year's birthday. Born
 * 2010 is 15 in 2026 before the birthday and 16 after it. Both answers are checked and thrown away; neither is kept.
 */
export function ageFromBirthYear(birthYear: number, hadBirthday: boolean, thisYear: number): number {
  return thisYear - birthYear - (hadBirthday ? 0 : 1);
}

/** True when that person is old enough to make an account in `thisYear`. */
export function oldEnough(birthYear: number, hadBirthday: boolean, thisYear: number): boolean {
  return ageFromBirthYear(birthYear, hadBirthday, thisYear) >= MIN_AGE;
}
