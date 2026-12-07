// What: the terms gate's box (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md; owner's decisions TG 37436/37438): the
// checkbox "I agree to the House Rules, Terms and Privacy, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees." with a link to each page (a new tab, so
// a half-filled form stays), and the line "The Commons is for people in the United States." Used by the sign-up form
// (with the birth year field, BirthYearField) and by the existing member's one-time box (TermsGate).
// Why: one box, so sign-up and the one-time box can't say different things.
// How to tell it works: legal/terms-state.test.ts; e2e/terms-and-delete.mjs (shots terms-signup-*.png, terms-gate-*.png).
// What makes it stale: the owner changing the age or the region (packages/shared terms.ts), or a fourth page to agree to.
import { BIRTHDAY_QUESTION, TERMS_REGION_LINE } from "@commons/shared";
import type { BirthdayAnswer } from "./terms-state";
import { Link } from "react-router-dom";
import "./Legal.css";

/** The three pages, linked by name inside the box's sentence. */
function PageLink({ to, children }: { to: string; children: string }) {
  return <Link to={to} target="_blank" rel="noopener">{children}</Link>;
}

export function TermsCheck({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="terms-box">
      <label className="terms-check">
        <input type="checkbox" name="acceptTerms" checked={checked} onChange={(e) => onChange(e.target.checked)} />
        <span>
          I agree to the <PageLink to="/rules">House Rules</PageLink>, <PageLink to="/terms">Terms</PageLink> and{" "}
          <PageLink to="/privacy">Privacy</PageLink>, and I'm 16 or older; if I'm under 18, a parent or guardian knows and agrees.
        </span>
      </label>
      <p className="muted small terms-region">{TERMS_REGION_LINE}</p>
    </div>
  );
}

/** Card #25 point 2: "Have you had your birthday yet this year?", Yes or No, so the age counts right. Never kept. */
export function BirthdayField({ value, onChange }: { value: BirthdayAnswer; onChange: (v: BirthdayAnswer) => void }) {
  return (
    <fieldset className="field birthday-field">
      <legend className="pix">{BIRTHDAY_QUESTION.toUpperCase()}</legend>
      <div className="birthday-choices">
        {(["yes", "no"] as const).map((v) => (
          <label key={v} className="birthday-choice">
            <input type="radio" name="hadBirthday" value={v} checked={value === v} onChange={() => onChange(v)} />
            <span>{v === "yes" ? "Yes" : "No"}</span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** The sign-up form's plain number box: no hint at the cutoff (the owner's brief). */
export function BirthYearField({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  return (
    <label className="field">
      <span className="pix">YEAR YOU WERE BORN</span>
      <input name="birthYear" inputMode="numeric" pattern="[0-9]*" maxLength={4} autoComplete="bday-year" value={value}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 4))} placeholder="YYYY" />
    </label>
  );
}
