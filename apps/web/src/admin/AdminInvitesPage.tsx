// What: /admin/invites (closed beta gate, docs/PHASE1-SPEC.md): a site admin mints a sign-up invite (uses, expiry, a
// note like "for the book club"), sees the code ONCE with COPY and a ready-to-send link, lists every invite (never its
// code: note, state, uses left, expiry, who made it, who used it) and revokes one. Anyone else gets the not-found page,
// as the API answers them (404).
// Why: Jason's closed beta: five to ten invited friends, each with a link.
// How to tell it works: e2e/beta-gate.mjs (mint, copy the link, a sign-up through it, a second use refused, five widths).
// Owner decision 2026-12-04 item 11: PASSWORD RESET below the invites' form: MAKE RESET CODE for a person (by email),
// the code shown once with its expiry and the words to give it to them directly (e2e/account-security.mjs).
// What makes it stale: invites gaining more than "may sign up" (a starting room), or a second admin page with its own nav.
import {
  RESET_CODE_HOURS, SITE_INVITE_MAX_USES, SITE_INVITE_NOTE_MAX, type CreatedResetCode, type CreatedSiteInvite, type SiteInviteView,
} from "@commons/shared";
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api } from "../api/client";
import { accountRefusal } from "../api/account"; // decision 11 (2026-12-04): PASSWORD RESET
import { codeExpiryWords } from "../pages/account-forms";
import { RefusalText } from "../components/RefusalText";
import type { Refusal } from "../components/refusal-help";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { InlineConfirm } from "../components/AgentModal";
import { expiryLabel, inviteLink, inviteStateLabel } from "./beta-state";
import "../components/RoomAgents.css";
import "./Admin.css";

const EXPIRY_CHOICES: [string, number | undefined][] = [["Never", undefined], ["1 day", 1], ["7 days", 7], ["30 days", 30], ["90 days", 90]];

/** COPY: the clipboard when the browser allows it; otherwise the text is selected for a manual copy. */
function CopyButton({ text, label, target }: { text: string; label: string; target?: () => HTMLInputElement | null }) {
  const [done, setDone] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setDone(true);
    } catch {
      target?.()?.select();
    }
  }
  return <button type="button" className="btn pix" onClick={() => void copy()} aria-label={label}>{done ? "COPIED" : label}</button>;
}

function Shown({ made, onDone }: { made: CreatedSiteInvite; onDone: () => void }) {
  const link = inviteLink(location.origin, made.code);
  let linkBox: HTMLInputElement | null = null;
  return (
    <div className="adm-shown" role="status" aria-label="New invite">
      <p className="pix adm-state">SHOWN ONCE: COPY IT NOW</p>
      <p className="adm-code" data-code={made.code}>{made.code}</p>
      <input className="adm-link" readOnly value={link} aria-label="Invite link" ref={(el) => { linkBox = el; }} onFocus={(e) => e.currentTarget.select()} />
      <div className="adm-actions">
        <CopyButton text={made.code} label="COPY CODE" />
        <CopyButton text={link} label="COPY LINK" target={() => linkBox} />
        <button type="button" className="btn btn-ghost pix" onClick={onDone}>DONE</button>
      </div>
      <p className="muted small">Send the link to the person it's for. Only a hash of the code is kept, so it can't be shown again.</p>
    </div>
  );
}

/**
 * Owner decision 2026-12-04 item 11: PASSWORD RESET. There is no email service, so a site admin makes a one-time code
 * for a person (by the email they sign in with), sees it ONCE with its expiry, and gives it to them directly. The person
 * uses it on /reset ("Have a reset code?" on sign-in); every session of theirs ends then.
 */
function ResetCodes() {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [made, setMade] = useState<CreatedResetCode>();

  async function make(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (!email.trim()) { setError({ text: "Type the email address the person signs in with." }); return; }
    setBusy(true);
    try {
      setMade(await api.makeResetCode({ email }));
      setEmail("");
    } catch (err) {
      setError(accountRefusal(err, "Couldn't make a reset code."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="adm-section adm-reset" onSubmit={make} aria-label="Make a reset code">
      <h2 className="pix">PASSWORD RESET</h2>
      <p className="muted small">
        For someone who can't sign in. Make a code for the email they sign in with and give it to them yourself: in person,
        by phone, or in a message you trust. It works once, for {RESET_CODE_HOURS} hours, and signs them out everywhere when used.
      </p>
      <div className="adm-reset-row">
        <label className="field">
          <span className="pix">THEIR EMAIL</span>
          <input type="email" name="resetEmail" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" placeholder="name@example.com" />
        </label>
        <div className="adm-actions">
          <button type="submit" className="btn pix" disabled={busy}>{busy ? "…" : "MAKE RESET CODE"}</button>
        </div>
      </div>
      {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
      {made && (
        <div className="adm-shown adm-reset-shown" role="status" aria-label="New reset code">
          <p className="pix adm-state">SHOWN ONCE: GIVE IT TO {made.user.name.toUpperCase()} YOURSELF</p>
          <p className="adm-code reset-code" data-code={made.code}>{made.code}</p>
          <p className="small">
            For <strong>{made.user.name}</strong> ({made.user.email}). Works once, {codeExpiryWords(made.expiresAt)}.
          </p>
          <p className="muted small">
            They open the sign-in page, choose "Have a reset code?", and type their email, this code and a new password.
            Only a hash of the code is kept, so it can't be shown again; making another replaces this one.
          </p>
          <div className="adm-actions">
            <CopyButton text={made.code} label="COPY CODE" />
            <button type="button" className="btn btn-ghost pix" onClick={() => setMade(undefined)}>DONE</button>
          </div>
        </div>
      )}
    </form>
  );
}

export function AdminInvitesPage() {
  const { me } = useAuth();
  const [list, setList] = useState<SiteInviteView[]>();
  const [error, setError] = useState<string>();
  const [uses, setUses] = useState("1");
  const [days, setDays] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<CreatedSiteInvite>();
  const [asking, setAsking] = useState<string>();
  const admin = !!me?.isSiteAdmin;

  useEffect(() => {
    if (!admin) return;
    let live = true;
    api.listSiteInvites().then((l) => { if (live) setList(l); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load the invites."); });
    return () => { live = false; };
  }, [admin]);

  if (!admin) return <ErrorPage kind="notfound" />;

  async function mint(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const n = Number(uses);
      const res = await api.createSiteInvite({ uses: Number.isFinite(n) ? n : 0, ...(days ? { expiresInDays: Number(days) } : {}), ...(note.trim() ? { note } : {}) });
      setMade(res);
      setList((prev) => [res.invite, ...(prev ?? [])]);
      setNote("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't make the invite.");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(id: string) {
    setBusy(true);
    setError(undefined);
    try {
      const v = await api.revokeSiteInvite(id);
      setList((prev) => prev?.map((x) => (x.id === id ? v : x)));
      setAsking(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't revoke it.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="center-page adm-page">
      <div className="box adm-box">
        <div className="row">
          <Link to="/profile" className="pix small-link">◀ PROFILE</Link>
          <Link to="/admin/reports" className="pix small-link">REPORTS ▶</Link>
        </div>
        <h1 className="pix box-title">▶ SIGN-UP INVITES</h1>
        <p className="muted small">Sign-up is invite-only while the API runs with SIGNUP_MODE=invite. Each code works for the number of sign-ups you choose.</p>
        <form className="adm-section" onSubmit={mint} aria-label="Make an invite">
          <div className="adm-form">
          <label className="field">
            <span className="pix">USES</span>
            <input type="number" inputMode="numeric" min={1} max={SITE_INVITE_MAX_USES} value={uses} onChange={(e) => setUses(e.target.value)} required />
          </label>
          <label className="field">
            <span className="pix">EXPIRES</span>
            <select value={days} onChange={(e) => setDays(e.target.value)} aria-label="Expires after">
              {EXPIRY_CHOICES.map(([label, d]) => <option key={label} value={d ?? ""}>{label}</option>)}
            </select>
          </label>
          <label className="field adm-note">
            <span className="pix">NOTE</span>
            <input value={note} maxLength={SITE_INVITE_NOTE_MAX} onChange={(e) => setNote(e.target.value)} placeholder="who it's for" />
          </label>
          </div>
          <div className="adm-actions">
            <button type="submit" className="btn pix" disabled={busy}>{busy ? "…" : "MAKE INVITE"}</button>
          </div>
        </form>
        {error && <p className="form-error" role="alert">{error}</p>}
        {made && <Shown made={made} onDone={() => setMade(undefined)} />}
        <ResetCodes />
        <section className="adm-section" aria-label="Invites">
          <h2 className="pix">INVITES</h2>
          {!list && !error && <p className="pix muted">LOADING…</p>}
          {list && !list.length && <p className="muted">No invites yet.</p>}
          {!!list?.length && (
            <ul className="adm-list">
              {list.map((v) => (
                <li key={v.id} className="adm-item" aria-label={v.note ?? "invite"}>
                  <div className="adm-item-text">
                    <span>{v.note ?? <span className="muted">(no note)</span>}</span>
                    <span className={`pix adm-state${v.state === "active" ? "" : " off"}`}>{inviteStateLabel(v)}</span>
                    <span className="muted small">
                      {expiryLabel(v.expiresAt)} · made by {v.createdBy?.name ?? "the server's shell"} {v.createdAt.slice(0, 10)}
                    </span>
                    <span className="small">{v.usedBy.length ? `Used by ${v.usedBy.map((u) => u.name).join(", ")}` : <span className="muted">Not used yet</span>}</span>
                    {asking === v.id && (
                      <InlineConfirm ask="Revoke this invite? Nobody can sign up with it after this; accounts already made stay." go="REVOKE"
                        busy={busy} onGo={() => void revoke(v.id)} onCancel={() => setAsking(undefined)} />
                    )}
                  </div>
                  {v.state === "active" && asking !== v.id && (
                    <button type="button" className="btn btn-ghost pix" onClick={() => setAsking(v.id)}>REVOKE</button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </main>
  );
}
