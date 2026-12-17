// /signin and /signup: one RPG-box card, two modes. Password >= 10 chars (spec S1).
// Test crew run 2 (bugs 10, 12): limits come from packages/shared and are counted as the API counts them (UTF-16 units,
// the name trimmed first); any refusal the API words is shown here as it arrives.
// Closed beta gate (2026-12-02): the sign-up page asks the API which mode is on (GET /auth/signup-mode); in invite mode
// it says "The Commons is invite-only right now." and shows an INVITE CODE field, filled from ?code= (the link an admin
// sends). Walk card #37 (2026-12-17): when the link carried a code, the page welcomes instead ("You've been invited");
// the invite-only line stays for someone with no code (admin/beta-state.ts signupDoor). A room invite link survives sign-up as before (?next=/invite/<code>); in invite mode it needs a site code too.
// Repair (2026-12-02, review): the mode request is retried; the code field shows while the mode is unknown, or still
// loading with a code from the link; any code present is sent; Sign in / Make an account carry code= (admin/beta-state.ts).
// Rotation (2026-12-03): the scene beside the form comes from src/art/registry.ts ("signin"); e2e/shot-signin.mjs and
// e2e/art.mjs force a known one with ?art=.
// Agent review (2026-12-04): no load screen on this page's cold load (the gate starts here for someone already signed
// in), and a link to the public /agents/connect, how an agent joins.
// Owner decision 2026-12-04 item 11: sign-in links "Have a reset code?" to /reset, and after SIGN OUT EVERYWHERE
// (?out=everywhere) says the person is signed out on every device.
// The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): sign-up shows YEAR YOU WERE BORN (a plain number box) and
// the box with its links to /rules, /terms and /privacy when the API asks for them; under 18 is the API's plain refusal.
import { DISPLAY_NAME_MAX, INVITE_ONLY_LINE, PASSWORD_MIN, SITE_INVITE_CODE_INPUT_MAX } from "@commons/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router-dom";
import { api, USE_MOCK } from "../api/client";
import { useAuth } from "../auth";
import { bootGate, isShellPath } from "../home/load-gate";
import { authSwitchHref, loadSignupMode, safeNext as safeNextOf, showInviteField, signupCode, signupDoor, SIGNUP_INVITED_LINE, SIGNUP_INVITED_NEXT, type SignupModeState } from "../admin/beta-state";
import { ApiRequestError } from "../api/errors";
import { signinHelp, signupCodeHelp, SIGNUP_INVITE_ONLY_NEXT, type Refusal } from "../components/refusal-help";
import { RefusalText } from "../components/RefusalText";
import { useScene } from "../art/picker";
import { ScenePicture } from "../art/Scene";
import "../admin/Admin.css";
import { SIGNED_OUT_EVERYWHERE } from "./account-forms"; // decision 11 (2026-12-04)
import { usePageLoadCount } from "../admin/page-loads"; // d-20261205-082529: a signed-out load, counted (no who)
import { BirthdayField, BirthYearField, TermsCheck } from "../legal/TermsBox"; // the terms gate (2026-12-06)
import { refusalNeedsTerms, termsFormProblem, termsSignupFields, type BirthdayAnswer } from "../legal/terms-state";
import { ACCOUNT_DELETED_LINE } from "../legal/DeleteAccount"; // DELETE MY ACCOUNT (2026-12-06): ?out=deleted

export function AuthPage({ mode }: { mode: "signin" | "signup" }) {
  const { me, login, signup } = useAuth();
  usePageLoadCount(mode);
  const [params] = useSearchParams();
  const nav = useNavigate();
  const next = params.get("next") || "/";
  const safeNext = safeNextOf(next); // review (low): //host and /(backslash)host never leave the site
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [signupMode, setSignupMode] = useState<SignupModeState>("loading");
  const scene = useScene("signin"); // chosen at the first render, kept while the page is open
  const [inviteCode, setInviteCode] = useState(() => params.get("code") ?? "");
  // The terms gate (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md): the birth year and the box, shown when GET
  // /auth/signup-mode says `terms` (production always), or once the API refused a sign-up for want of them.
  const [termsShown, setTermsShown] = useState(false);
  const [birthYear, setBirthYear] = useState("");
  const [agreed, setAgreed] = useState(false);
  const [birthday, setBirthday] = useState<BirthdayAnswer>(""); // card #25 point 2
  useEffect(() => {
    if (mode !== "signup") return;
    let live = true;
    void loadSignupMode(async () => {
      const view = await api.signupMode();
      if (live && view.terms) setTermsShown(true);
      return view;
    }).then((m) => { if (live) setSignupMode(m); });
    return () => { live = false; };
  }, [mode]);
  // Agent review (2026-12-04, "splash over sign-in"): a cold load of this page shows no load screen (load-gate.ts
  // coldLoadShows). Someone already signed in is sent on (below); the picture comes now, as it would after a sign-in.
  // Only when the gate is off: after a submit it is already showing.
  useEffect(() => {
    if (me && bootGate.state().phase === "off") bootGate.start(isShellPath(new URL(safeNext, location.origin).pathname));
  }, [me, safeNext]);
  // Walk card #37 (2026-12-17): a link with a code is welcomed; the invite-only line is for someone with no code.
  // The welcome says the code is in the box, so it holds while the box does (emptied, the invite-only line is back).
  const door = mode === "signup" ? signupDoor(signupMode, params.get("code") ? inviteCode : null) : undefined;
  const codeField = mode === "signup" && showInviteField(signupMode, inviteCode);

  if (me) return <Navigate to={safeNext} replace />;

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (mode === "signup" && !displayName.trim()) { setError({ text: "Your name can't be empty." }); return; }
    if (mode === "signup" && password.length < PASSWORD_MIN) { setError({ text: `Passwords need at least ${PASSWORD_MIN} characters.` }); return; }
    const termsProblem = mode === "signup" ? termsFormProblem(termsShown, birthYear, agreed, birthday) : undefined;
    if (termsProblem) { setError({ text: termsProblem }); return; }
    setBusy(true);
    try {
      if (mode === "signup") await signup({ email, password, displayName, ...signupCode(inviteCode), ...termsSignupFields(termsShown, birthYear, agreed, birthday) });
      else await login({ email, password });
      // Home page (2026-12-02): the load screen between sign-in and the page (home/load-gate.ts); it waits for the room
      // list only when the page is the room shell, and leaves after 4 s at most either way.
      bootGate.start(isShellPath(new URL(safeNext, location.origin).pathname));
      nav(safeNext, { replace: true });
    } catch (err) {
      // Repair (2026-12-02): a refused invite code says where codes come from (refusal-help.ts); the rest as worded.
      // Refusals ticket (2026-12-05): a refused sign-in says what to try (signinHelp), a taken name what to do.
      const said = err instanceof Error ? err.message : "Something went wrong.";
      const status = err instanceof ApiRequestError ? err.status : undefined;
      if (mode === "signup" && refusalNeedsTerms(said)) setTermsShown(true); // the terms gate: this API wants the box
      setError(mode === "signup" ? signupCodeHelp(status, said) : signinHelp(status, said));
    } finally {
      setBusy(false);
    }
  }

  const other = mode === "signin" ? "/signup" : "/signin";
  const otherHref = authSwitchHref(other, params.get("next") ? safeNext : null, inviteCode);
  return (
    <main className="center-page auth-page">
      {/* Rotation (2026-12-03): the scene above the form (beside it on a wide screen) is one of the owner's sign-in
          scenes (src/art/registry.ts: the laughing friends as a strip, or the daylight room), chosen once per page
          load, its still frame under reduced motion. Its alt says what is in it; the banner carries the site's name. */}
      {scene && <ScenePicture scene={scene} className="auth-scene" />}
      <form className="box" onSubmit={submit}>
        <img className="auth-banner" src="/art/commons-banner.jpg" alt="The Commons" width={1280} height={320} />
        <h1 className="pix box-title">{mode === "signin" ? "▶ SIGN IN" : "▶ NEW PLAYER"}</h1>
        <p className="muted">A home where people and their agents build things together.</p>
        {mode === "signin" && params.get("out") === "everywhere" && <p className="acct-done" role="status">{SIGNED_OUT_EVERYWHERE}</p>}
        {mode === "signin" && params.get("out") === "deleted" && <p className="acct-done" role="status">{ACCOUNT_DELETED_LINE}</p>}
        {door === "invite-only" && <p className="invite-only" role="note">{INVITE_ONLY_LINE}</p>}
        {door === "invite-only" && <p className="muted small invite-only-next">{SIGNUP_INVITE_ONLY_NEXT}</p>}
        {door === "invited" && <p className="invite-welcome" role="note">{SIGNUP_INVITED_LINE}</p>}
        {door === "invited" && <p className="muted small invite-welcome-next">{SIGNUP_INVITED_NEXT}</p>}
        {codeField && (
          <label className="field">
            <span className="pix">INVITE CODE</span>
            <input value={inviteCode} onChange={(e) => setInviteCode(e.target.value)} name="inviteCode" autoComplete="off" spellCheck={false}
              autoCapitalize="characters" maxLength={SITE_INVITE_CODE_INPUT_MAX} placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
            <small className="muted">From the person who invited you (it's in the link they sent).</small>
          </label>
        )}
        {mode === "signup" && (
          <label className="field">
            <span className="pix">NAME</span>
            <input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required autoComplete="nickname" maxLength={DISPLAY_NAME_MAX} />
          </label>
        )}
        <label className="field">
          <span className="pix">EMAIL</span>
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" />
        </label>
        <label className="field">
          <span className="pix">PASSWORD</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={mode === "signup" ? PASSWORD_MIN : undefined}
            autoComplete={mode === "signup" ? "new-password" : "current-password"} />
          {mode === "signup" && <small className="muted">At least {PASSWORD_MIN} characters.</small>}
        </label>
        {mode === "signup" && termsShown && <BirthYearField value={birthYear} onChange={setBirthYear} />}
        {mode === "signup" && termsShown && <BirthdayField value={birthday} onChange={setBirthday} />}
        {mode === "signup" && termsShown && <TermsCheck checked={agreed} onChange={setAgreed} />}
        {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
        <button className="btn pix" type="submit" disabled={busy}>{busy ? "…" : mode === "signin" ? "SIGN IN" : "CREATE ACCOUNT"}</button>
        {/* Decision 11 (2026-12-04): no email service, so a forgotten password goes through a code a site admin makes. */}
        {mode === "signin" && (
          <p className="muted small">
            Forgot your password? <Link to="/reset" className="reset-link">Have a reset code?</Link>
          </p>
        )}
        <p className="muted small">
          {mode === "signin" ? "New here? " : "Have an account? "}
          <Link to={otherHref}>{mode === "signin" ? "Make an account" : "Sign in"}</Link>
        </p>
        {/* Connect guides (2026-12-04): how an agent joins, per platform, readable before signing in. */}
        <p className="muted small">
          Bringing an agent? <Link to="/agents/connect">How an agent joins</Link>
        </p>
        {USE_MOCK && <p className="muted small">Mock mode: any email and a 10+ character password works.</p>}
      </form>
    </main>
  );
}
