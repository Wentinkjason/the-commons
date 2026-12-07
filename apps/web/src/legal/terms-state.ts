// What: the web's rules for the terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md), kept out of the components so
// they are tested alone: when the sign-up form shows the birth year and the box, what it sends, what it refuses before
// sending, and when the one-time box blocks the app.
// Why: the form must show the box whenever the API needs it, even when GET /auth/signup-mode didn't answer (then the
// API's own refusal turns the box on), and must never send the box half-filled.
// How to tell it works: legal/terms-state.test.ts.
// What makes it stale: the API's sentences (packages/shared TERMS_SENTENCES) or the sign-up body changing.
import { TERMS_SENTENCES, TERMS_VERSION, type Me } from "@commons/shared";

/** A sign-up refusal that means "this API wants the box": the form shows it from then on. */
export function refusalNeedsTerms(said: string | undefined): boolean {
  return said === TERMS_SENTENCES.birthYearMissing || said === TERMS_SENTENCES.birthdayMissing || said === TERMS_SENTENCES.notAgreed;
}

/** The birthday question's answer on the form: not answered yet, yes or no (card #25 point 2). */
export type BirthdayAnswer = "" | "yes" | "no";

/**
 * The sign-up body's terms part: nothing when the box isn't shown; else the year as typed, the birthday answer and the
 * version agreed. Neither age answer is kept anywhere after the request (the API checks and drops them).
 */
export function termsSignupFields(
  shown: boolean, birthYear: string, agreed: boolean, birthday: BirthdayAnswer = "",
): { birthYear?: number; hadBirthday?: boolean; acceptTerms?: string } {
  if (!shown) return {};
  const year = birthYear.trim() === "" ? undefined : Number(birthYear);
  return {
    ...(year !== undefined ? { birthYear: year } : {}),
    ...(birthday ? { hadBirthday: birthday === "yes" } : {}),
    ...(agreed ? { acceptTerms: TERMS_VERSION } : {}),
  };
}

/** The form's own refusal before sending (the API says the same words): an empty year, no birthday answer, an unticked box. */
export function termsFormProblem(shown: boolean, birthYear: string, agreed: boolean, birthday: BirthdayAnswer | null = null): string | undefined {
  if (!shown) return undefined;
  if (!birthYear.trim()) return `${TERMS_SENTENCES.birthYearMissing}.`;
  if (birthday === "") return `${TERMS_SENTENCES.birthdayMissing}.`;
  if (!agreed) return `${TERMS_SENTENCES.notAgreed}.`;
  return undefined;
}

/** The one-time box blocks every signed-in page (but the three pages it links to) while this is true. */
export function termsGateShown(me: Me | undefined): boolean {
  return me?.termsNeeded === true;
}
