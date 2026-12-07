// What: the terms gate's contract (src/terms.ts): the age rule, the birth year field's check, the box's words.
// Why: the API, the web and the mock all read these; the owner's decisions (16, US only) live here once.
// How to tell it works: `npm test -w packages/shared`.
// What makes it stale: the owner changing the age or the region, or a new TERMS_VERSION.
import { describe, expect, it } from "vitest";
import {
  MIN_AGE, TERMS_BOX_TEXT, TERMS_REGION_LINE, TERMS_SENTENCES, TERMS_VERSION, ageFromBirthYear, checkBirthYear, checkHadBirthday, oldEnough,
} from "../src/index.js";

describe("the terms gate's contract", () => {
  it("16 (TG 37491; under 18 with a parent or guardian's say-so), United States, one box", () => {
    expect(MIN_AGE).toBe(16);
    expect(TERMS_BOX_TEXT).toBe("I agree to the House Rules, Terms and Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees.");
    expect(TERMS_REGION_LINE).toContain("United States");
    expect(TERMS_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });

  it("age counts the birthday (card #25 point 2): born 2010 is 16 after this year's birthday, 15 before it", () => {
    expect(ageFromBirthYear(2010, true, 2026)).toBe(16);
    expect(ageFromBirthYear(2010, false, 2026)).toBe(15);
    expect(oldEnough(2010, true, 2026)).toBe(true);
    expect(oldEnough(2010, false, 2026)).toBe(false); // a 15-year-old who turns 16 later this year: refused
    expect(oldEnough(2009, false, 2026)).toBe(true);
    expect(oldEnough(2011, true, 2026)).toBe(false);
    expect(checkHadBirthday(undefined)).toEqual({ ok: false, error: TERMS_SENTENCES.birthdayMissing });
    expect(checkHadBirthday("yes")).toEqual({ ok: false, error: TERMS_SENTENCES.birthdayMissing });
    expect(checkHadBirthday(true)).toEqual({ ok: true, value: true });
    expect(checkHadBirthday(false)).toEqual({ ok: true, value: false });
    expect(oldEnough(1950, false, 2026)).toBe(true);
  });

  it("the birth year field: missing, not a year, a year", () => {
    expect(checkBirthYear(undefined, 2026)).toEqual({ ok: false, error: TERMS_SENTENCES.birthYearMissing });
    expect(checkBirthYear("", 2026)).toEqual({ ok: false, error: TERMS_SENTENCES.birthYearMissing });
    for (const bad of [1899, 2027, 1990.5, "19x0", "abcd", -5, Number.NaN, {}]) {
      expect(checkBirthYear(bad, 2026), String(bad)).toEqual({ ok: false, error: TERMS_SENTENCES.birthYearBad });
    }
    expect(checkBirthYear(1990, 2026)).toEqual({ ok: true, value: 1990 });
    expect(checkBirthYear(" 1990 ", 2026)).toEqual({ ok: true, value: 1990 });
    expect(checkBirthYear(2026, 2026)).toEqual({ ok: true, value: 2026 }); // a year; the age rule refuses it, not the field
  });
});
