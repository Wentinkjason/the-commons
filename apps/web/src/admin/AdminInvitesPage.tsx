// What: /admin/invites (closed beta gate, docs/PHASE1-SPEC.md): a site admin mints a sign-up invite (uses, expiry, a
// note like "for the book club"), sees the code ONCE with COPY and a ready-to-send link, lists every invite (never its
// code: note, state, uses left, expiry, who made it, who used it) and revokes one. Anyone else gets the not-found page,
// as the API answers them (404).
// Why: Jason's closed beta: five to ten invited friends, each with a link.
// How to tell it works: e2e/beta-gate.mjs (mint, copy the link, a sign-up through it, a second use refused, five widths).
// Owner decision 2026-12-04 item 11: PASSWORD RESET below the invites' form: MAKE RESET CODE for a person (by email),
// the code shown once with its expiry and the words to give it to them directly (e2e/account-security.mjs).
// The Admin home (2026-12-05, ticket d-20261205-233802; docs/ADMIN.md): the two panels are exported, SiteInvites (the
// form, the code shown once, the list with REVOKE) and ResetCodes (MAKE RESET CODE, the code shown once, and now the
// codes that still work, from GET /admin/password-resets: whose, who made it, until when; never a code). Card #20
// (2026-12-06): each has REVOKE, asked first like an invite's, and one revoked here stays in view as REVOKED. /admin (AdminHomePage.tsx) draws the SAME two under ACCESS CODES: one implementation of each
// action. This page is as it was, plus ◀ ADMIN and the reset codes' list.
// What makes it stale: invites gaining more than "may sign up" (a starting room).
import {
  ACCESS_CODE_KINDS, RESET_CODE_HOURS, SITE_INVITE_MAX_USES, SITE_INVITE_NOTE_MAX, type CreatedResetCode, type CreatedSiteInvite,
  type ResetCodeList, type ResetCodeView, type SiteInviteView,
} from "@commons/shared";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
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
import { invitesShown, othersLine, resetCodeLine } from "./admin-home-state";
import "../components/RoomAgents.css";
import "./Admin.css";

const EXPIRY_CHOICES: [string, number | undefined][] = [["Never", undefined], ["1 day", 1], ["7 days", 7], ["30 days", 30], ["90 days", 90]];
/** How a reset code ends, in the contract's words (packages/shared admin-home.ts). */
const RESET_ENDS = ACCESS_CODE_KINDS.find((k) => k.key === "password-reset")?.endsOnItsOwn ?? "";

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
 * The Admin home (2026-12-05): below the form, the codes that still work (read again after each new one). `heading`
 * false: the Admin home's panel carries the title.
 */
export function ResetCodes({ heading = true }: { heading?: boolean }) {
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [made, setMade] = useState<CreatedResetCode>();
  const [live, setLive] = useState<ResetCodeList>();
  const [listError, setListError] = useState<string>();
  // Card #20: REVOKE, asked first (as the invites'); a code revoked here stays in view as REVOKED until the page is left.
  const [asking, setAsking] = useState<string>();
  const [revoking, setRevoking] = useState(false);
  const [revokeError, setRevokeError] = useState<string>();
  const [revokedHere, setRevokedHere] = useState<ReadonlyMap<string, ResetCodeView>>(new Map());

  const load = useCallback(async () => {
    try {
      setLive(await api.listResetCodes());
      setListError(undefined);
    } catch (e) {
      setListError(e instanceof Error ? e.message : "Couldn't load the reset codes.");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function revoke(id: string) {
    setRevoking(true);
    setRevokeError(undefined);
    try {
      const v = await api.revokeResetCode(id);
      setRevokedHere((prev) => new Map([...prev, [id, v]]));
      setAsking(undefined);
    } catch (err) {
      setRevokeError(err instanceof Error ? err.message : "Couldn't revoke it.");
    } finally {
      setRevoking(false);
    }
  }
  // The list the API gives, with the ones revoked here kept in their place (the API's list has left them out).
  const shownCodes = live ? [...live.codes, ...[...revokedHere.values()].filter((r) => !live.codes.some((c) => c.id === r.id))] : undefined;

  async function make(e: FormEvent) {
    e.preventDefault();
    setError(undefined);
    if (!email.trim()) { setError({ text: "Type the email address the person signs in with." }); return; }
    setBusy(true);
    try {
      setMade(await api.makeResetCode({ email }));
      setEmail("");
      void load(); // the new code joins the list (and replaces that person's older one), never with its code
    } catch (err) {
      setError(accountRefusal(err, "Couldn't make a reset code."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form className="adm-section adm-reset" onSubmit={make} aria-label="Make a reset code">
        {heading && <h2 className="pix">PASSWORD RESET</h2>}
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
      <section className="adm-reset-live" aria-label="Reset codes that still work">
        {heading ? <h3 className="pix">STILL WORKING</h3> : <h4 className="pix">STILL WORKING</h4>}
        <p className="muted small">REVOKE stops one now. {RESET_ENDS} The code itself is never kept, so it can't be shown again.</p>
        {listError && <p className="form-error" role="alert">{listError}</p>}
        {revokeError && <p className="form-error" role="alert">{revokeError}</p>}
        {!live && !listError && <p className="pix muted">LOADING…</p>}
        {shownCodes && !shownCodes.length && <p className="muted small adm-rnone">No reset code is waiting to be used.</p>}
        {!!shownCodes?.length && (
          <ul className="adm-rlist">
            {shownCodes.map((c) => {
              const revoked = revokedHere.has(c.id);
              return (
                <li key={c.id} className="adm-ritem" data-id={c.id} aria-label={`Reset code for ${c.user.name}`}>
                  <span><strong>{c.user.name}</strong> <span className="muted small">({c.user.email})</span></span>
                  <span className="muted small">{resetCodeLine(revokedHere.get(c.id) ?? c)}</span>
                  {revoked && <span className="pix adm-state off">REVOKED</span>}
                  {asking === c.id && !revoked && (
                    <InlineConfirm ask={`Revoke ${c.user.name}'s reset code? It stops working now; you can make them a new one.`} go="REVOKE"
                      busy={revoking} onGo={() => void revoke(c.id)} onCancel={() => setAsking(undefined)} />
                  )}
                  {!revoked && asking !== c.id && (
                    <button type="button" className="btn btn-ghost pix" onClick={() => { setRevokeError(undefined); setAsking(c.id); }}>REVOKE</button>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        {live?.more && <p className="muted small">Older codes that still work aren't shown (the newest 100 are).</p>}
      </section>
    </>
  );
}

/**
 * The sign-up invites: MAKE INVITE (uses, expiry, a note), the code shown once with its link, and the list with REVOKE
 * (asked first). `children` sit between the code shown and the list (this page's PASSWORD RESET, as it always has).
 * `active` (the Admin home): the list keeps only the invites still usable, plus any revoked from this screen, with a line
 * about the rest.
 */
export function SiteInvites({ active, children }: { active?: boolean; children?: ReactNode }) {
  const [list, setList] = useState<SiteInviteView[]>();
  const [error, setError] = useState<string>();
  const [uses, setUses] = useState("1");
  const [days, setDays] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<CreatedSiteInvite>();
  const [asking, setAsking] = useState<string>();
  const [revokedHere, setRevokedHere] = useState<ReadonlySet<string>>(new Set());

  useEffect(() => {
    let live = true;
    api.listSiteInvites().then((l) => { if (live) setList(l); }).catch((e) => { if (live) setError(e instanceof Error ? e.message : "Couldn't load the invites."); });
    return () => { live = false; };
  }, []);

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
      setRevokedHere((prev) => new Set([...prev, id]));
      setAsking(undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't revoke it.");
    } finally {
      setBusy(false);
    }
  }

  const { shown, others } = list ? (active ? invitesShown(list, revokedHere) : { shown: list, others: 0 }) : { shown: undefined, others: 0 };
  return (
    <>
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
      {children}
      <section className="adm-section" aria-label="Invites">
        {active ? <h4 className="pix">USABLE INVITES</h4> : <h2 className="pix">INVITES</h2>}
        {!shown && !error && <p className="pix muted">LOADING…</p>}
        {shown && !shown.length && <p className="muted">{active ? "No invite can be used right now." : "No invites yet."}</p>}
        {!!shown?.length && (
          <ul className="adm-list">
            {shown.map((v) => (
              <li key={v.id} className="adm-item" data-id={v.id} aria-label={v.note ?? "invite"}>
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
        {active && others > 0 && <p className="muted small adm-others">{othersLine(others)}</p>}
      </section>
    </>
  );
}

export function AdminInvitesPage() {
  const { me } = useAuth();
  if (!me?.isSiteAdmin) return <ErrorPage kind="notfound" />;
  return (
    <main className="center-page adm-page">
      <div className="box adm-box">
        <div className="row">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>{/* the Admin home (2026-12-05) */}
          <Link to="/profile" className="pix small-link">PROFILE</Link>
          <Link to="/admin/reports" className="pix small-link">REPORTS ▶</Link>
        </div>
        <h1 className="pix box-title">▶ SIGN-UP INVITES</h1>
        <p className="muted small">Sign-up is invite-only while the API runs with SIGNUP_MODE=invite. Each code works for the number of sign-ups you choose.</p>
        <SiteInvites><ResetCodes /></SiteInvites>
      </div>
    </main>
  );
}
