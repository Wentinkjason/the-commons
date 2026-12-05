// What: /reset, "reset with a code" (owner decision 2026-12-04 item 11; there is no email service): the person types the
// email they sign in with, the code a site admin gave them, and a new password twice. On success every device that was
// signed in to that account is signed out (the API's rule), and the page says so with a way to sign in. Reached from the
// sign-in page ("Have a reset code?"); public, like /signin. ?code= fills the code field.
// Why: a forgotten password used to need someone with the database.
// How to tell it works: e2e/account-security.mjs (a code an admin made, used once, refused twice, the refusals' words,
// five widths); pages/account-forms.test.ts (the checks before the request).
// What makes it stale: an email service (the code then comes by mail), or a reset that signs the person in.
import { PASSWORD_MIN, SITE_INVITE_CODE_INPUT_MAX } from "@commons/shared";
import { useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "../api/client";
import { accountRefusal } from "../api/account";
import { useAuth } from "../auth";
import { RefusalText } from "../components/RefusalText";
import type { Refusal } from "../components/refusal-help";
import { RESET_CODE_HELP, RESET_DONE, resetFormProblem } from "./account-forms";
import { usePageLoadCount } from "../admin/page-loads"; // d-20261205-082529: a signed-out load, counted (no who)
import "../admin/Admin.css";

export function ResetPage() {
  const { me, recheckMe } = useAuth();
  usePageLoadCount("reset");
  const [params] = useSearchParams();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState(() => params.get("code") ?? "");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [done, setDone] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    const local = resetFormProblem({ email, code, next, again });
    if (local) { setError(local); return; }
    setBusy(true);
    try {
      await api.resetWithCode({ email, code, newPassword: next });
      setDone(true);
      setNext(""); setAgain(""); setCode("");
      // Signed in here as that person? That session just ended too: ask, so the page shows signed out.
      if (me) await recheckMe();
    } catch (err) {
      setError(accountRefusal(err, "Couldn't set your password. Try again."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-page auth-page reset-page">
      <form className="box" onSubmit={submit} aria-label="Reset with a code">
        <div className="row">
          <Link to="/signin" className="pix small-link">◀ SIGN IN</Link>
        </div>
        <h1 className="pix box-title">▶ RESET WITH A CODE</h1>
        {done ? (
          <>
            <p className="acct-done" role="status">{RESET_DONE}</p>
            <Link to="/signin" className="btn pix reset-signin">SIGN IN ▶</Link>
          </>
        ) : (
          <>
            <p className="muted">Forgot your password? {RESET_CODE_HELP} Ask one, then set a new password here.</p>
            <label className="field">
              <span className="pix">EMAIL</span>
              <input type="email" name="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="email" required />
            </label>
            <label className="field">
              <span className="pix">RESET CODE</span>
              <input name="resetCode" value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" spellCheck={false}
                autoCapitalize="characters" maxLength={SITE_INVITE_CODE_INPUT_MAX} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" required />
              <small className="muted">Dashes and spaces don't matter.</small>
            </label>
            <label className="field">
              <span className="pix">NEW PASSWORD</span>
              <input type="password" name="newPassword" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required />
              <small className="muted">At least {PASSWORD_MIN} characters.</small>
            </label>
            <label className="field">
              <span className="pix">NEW PASSWORD AGAIN</span>
              <input type="password" name="newPasswordAgain" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" required />
            </label>
            {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
            <button className="btn pix" type="submit" disabled={busy}>{busy ? "…" : "SET NEW PASSWORD"}</button>
            <p className="muted small">Setting it signs you out on every device that was signed in to this account.</p>
          </>
        )}
      </form>
    </main>
  );
}
