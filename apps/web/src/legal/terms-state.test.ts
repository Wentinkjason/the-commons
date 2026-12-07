// What: legal/terms-state.ts, the sign-up form's and the one-time box's rules (the terms gate, 2026-12-06).
// How to tell it works: `npm test -w apps/web -- terms-state`.
import { describe, expect, it } from "vitest";
import { TERMS_SENTENCES, TERMS_VERSION, type Me } from "@commons/shared";
import { refusalNeedsTerms, termsFormProblem, termsGateShown, termsSignupFields } from "./terms-state";

describe("the terms gate on the web", () => {
  it("sends nothing when the box isn't shown, else the year and the version agreed", () => {
    expect(termsSignupFields(false, "1990", true)).toEqual({});
    expect(termsSignupFields(true, "1990", true)).toEqual({ birthYear: 1990, acceptTerms: TERMS_VERSION });
    expect(termsSignupFields(true, "1990", false)).toEqual({ birthYear: 1990 });
    expect(termsSignupFields(true, "", true)).toEqual({ acceptTerms: TERMS_VERSION });
    // Card #25 point 2: the birthday answer goes as a boolean.
    expect(termsSignupFields(true, "2010", true, "no")).toEqual({ birthYear: 2010, hadBirthday: false, acceptTerms: TERMS_VERSION });
    expect(termsSignupFields(true, "2010", true, "yes")).toEqual({ birthYear: 2010, hadBirthday: true, acceptTerms: TERMS_VERSION });
  });

  it("refuses an empty year, then an unticked box, before sending; the age is the API's to refuse", () => {
    expect(termsFormProblem(false, "", false)).toBeUndefined();
    expect(termsFormProblem(true, "", true)).toBe(`${TERMS_SENTENCES.birthYearMissing}.`);
    expect(termsFormProblem(true, "1990", false)).toBe(`${TERMS_SENTENCES.notAgreed}.`);
    expect(termsFormProblem(true, "2015", true)).toBeUndefined();
    expect(termsFormProblem(true, "2010", true, "")).toBe(`${TERMS_SENTENCES.birthdayMissing}.`);
    expect(termsFormProblem(true, "2010", true, "no")).toBeUndefined();
  });

  it("the API's refusal for a missing year or box turns the box on; others don't", () => {
    expect(refusalNeedsTerms(TERMS_SENTENCES.birthYearMissing)).toBe(true);
    expect(refusalNeedsTerms(TERMS_SENTENCES.notAgreed)).toBe(true);
    expect(refusalNeedsTerms(TERMS_SENTENCES.tooYoung)).toBe(false);
    expect(refusalNeedsTerms("Invalid email or password")).toBe(false);
  });

  it("the one-time box shows only when the API says termsNeeded", () => {
    const me = { id: "u", termsNeeded: true } as unknown as Me;
    expect(termsGateShown(me)).toBe(true);
    expect(termsGateShown({ ...me, termsNeeded: undefined })).toBe(false);
    expect(termsGateShown(undefined)).toBe(false);
  });
});
