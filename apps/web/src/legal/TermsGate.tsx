// What: the existing member's one-time box (2026-12-06, the terms gate; docs/TERMS-AND-DELETE-SPEC.md). While GET /me
// says termsNeeded, RequireAuth shows this instead of any signed-in page: the same box as sign-up (TermsBox.tsx), AGREE
// AND GO ON (POST /me/terms), or SIGN OUT. The three pages it links to are public routes, so they open (in a new tab).
// Why: members who joined before the gate never agreed; they are asked once, at their next visit, and it is recorded
// the same way as at sign-up (version, time, 16 or older).
// How to tell it works: e2e/terms-and-delete.mjs (an existing member meets it, ticks, goes on; shots terms-gate-*.png).
// What makes it stale: a new TERMS_VERSION (every member meets it again, which is the point).
import { TERMS_VERSION } from "@commons/shared";
import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "../auth";
import { bootGate } from "../home/load-gate";
import { TermsCheck } from "./TermsBox";
import { termsFormProblem } from "./terms-state";
import "./Legal.css";

export function TermsGate() {
  const { acceptTerms, logout } = useAuth();
  const [agreed, setAgreed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // The load screen after a sign-in waits for the room shell's first data, which never comes while this box stands in
  // for the shell: this page is the data (home/load-gate.ts).
  useEffect(() => { bootGate.dataReady(); }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    const problem = termsFormProblem(true, "-", agreed);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(undefined);
    try {
      await acceptTerms(TERMS_VERSION);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="center-page">
      <form className="box terms-gate" onSubmit={submit} aria-labelledby="terms-gate-title">
        <h1 id="terms-gate-title" className="pix box-title">▶ ONE THING FIRST</h1>
        <p>The Commons now has House Rules, Terms and a Privacy page. Read them, then tick the box to carry on. We ask once.</p>
        <TermsCheck checked={agreed} onChange={setAgreed} />
        {error && <div className="form-error" role="alert">{error}</div>}
        <button className="btn pix" type="submit" disabled={busy}>{busy ? "…" : "AGREE AND GO ON"}</button>
        <p className="muted small">
          Not for you? <button type="button" className="link-btn" onClick={() => void logout()}>Sign out</button>
        </p>
      </form>
    </main>
  );
}
