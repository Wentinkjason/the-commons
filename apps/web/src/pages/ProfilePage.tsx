// /profile — name, bio, my picture (PATCH /me).
// MY PICTURE (Beta card #35, 2026-12-10): right under the head, the pixel sprite editor agents use (components/MyPicture.tsx),
// saved at once; it replaced the AVATAR placeholder ("Photo upload and the pixel sprite editor land here").
// Test crew run 2 (bug 12): the name limit is the API's (packages/shared), counted the same way; the API's refusals
// (worded since run 2, bug 10) show in the note under the form.
// Room delete (2026-12-02): a "Deleted rooms" section with RESTORE and each room's purge date (live/room-delete.ts).
// Closed beta gate (2026-12-02): a site admin also gets SITE ADMIN links to /admin/invites and /admin/reports.
// Profiles (2026-12-02): who may open my page (one switch), my outside links (add, remove, move with buttons, each
// showing the host it really goes to) and my signature; a save sends only what changed, checked first with the API's own
// sentences (profile-edit.ts, the shared validator). VIEW MY PAGE opens /u/:id.
// Repair 2026-12-02 (review "person-on-a-phone"): moving, removing or adding a link keeps focus on that row (or the
// next one, or + ADD LINK) and says what happened in one polite status line; each row has visible captions (LABEL,
// KIND, ADDRESS), the host hint is described by the address field instead of being a live region, a new address starts
// empty and a pasted second "https://" collapses; Enter in a link field no longer submits the form; a refused "Link N:"
// focuses that field (aria-invalid, the sentence under it) and any answer scrolls into view; leaving with unsaved
// changes (VIEW MY PAGE, ROOMS) asks first.
// Reactions (2026-12-03): ON THIS DEVICE holds "Little celebrations" (the thumbs-up robot on/off), saved at once in this
// browser, not with SAVE (no API, no schema).
// Owner decision 2026-12-04 item 7: BLOCKED PEOPLE (each with UNBLOCK, or "You haven't blocked anyone.") and the way to
// MESSAGE REQUESTS (item 8), saved at once, not with SAVE.
// Owner decision 2026-12-04 item 11: PASSWORD AND SIGN-IN (CHANGE PASSWORD, SIGN OUT EVERYWHERE), right under SAVE.
// The first-time tour (2026-12-05): TOURS, with SHOW ME AROUND AGAIN (Tours below), after PASSWORD AND SIGN-IN.
// Wide pages (2026-12-09, docs/UX-WALK.md: a 420 px box on a bare screen at 1440): from 1100 px the box is up to 1160 px
// in two columns, the card's fields and SAVE | PASSWORD AND SIGN-IN and the sections after it (Profiles.css).
// UX walk cards #34 and #41 (2026-12-17): drawn in HomePage's shell (components/ShellPage.tsx): the spine with ME lit,
// the bell and the phone's ☰ round it, so the "◀ ROOMS" crumb is gone, and the shell's links ask before unsaved changes
// are left as the page's own do. SIGN OUT left the form's SAVE row (an easy misclick beside SAVE): it is in the ME menu.
import { BIO_MAX, DISPLAY_NAME_MAX, LINKS_MAX, LINK_KINDS, LINK_KIND_LABELS, LINK_LABEL_MAX, PASSWORD_MIN, SIGNATURE_MAX, linkHost, type BlockedPerson, type DeletedRoom, type LinkKind, type Me } from "@commons/shared";
import { accountRefusal } from "../api/account"; // decision 11 (2026-12-04)
import { PASSWORD_CHANGED, passwordFormProblem } from "./account-forms";
import { InlineConfirm } from "../components/AgentModal";
import { RefusalText } from "../components/RefusalText";
import { refusalOf, type Refusal } from "../components/refusal-help";
import "../components/RoomAgents.css"; // InlineConfirm's look
import { NOBODY_BLOCKED, blockRefusal } from "../components/block-words"; // decision 7 (2026-12-04)
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ShellPage, useLinkGuard } from "../components/ShellPage"; // UX walk card #34: the page inside the app's shell
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { useAuth } from "../auth";
import { Avatar } from "../components/Avatar";
import { MyPicture } from "../components/MyPicture";
import { memberCountLabel, purgeLabel, withoutDeleted } from "../live/room-delete";
import {
  addLink, collapseScheme, draftOf, editLink, finalPatch, linkErrorTarget, linkListStatus, moveLink, patchOf, problemOf, removeLink,
  type Draft,
} from "./profile-edit";
import { celebrationsOn, prefersReducedMotion, prefStore, setCelebrations } from "../art/reaction-rules";
import "../components/RoomDelete.css";
import "../admin/Admin.css";
import "../components/Profiles.css";
import { useFilesOn } from "../components/RoomFiles"; // UPLOADS-SPEC F1g: FILES among the admin links while files are on
import { tourStore } from "../tour/tour-store"; // the first-time tour (2026-12-05): SHOW ME AROUND AGAIN
import { FriendRequestsSetting } from "../friends/FriendRequestsSetting"; // FRIENDS (2026-12-06)
import { DeleteAccount } from "../legal/DeleteAccount"; // DELETE MY ACCOUNT (2026-12-06)
import { DownloadMyData } from "../legal/DownloadMyData"; // DOWNLOAD MY DATA (2026-12-22)

/** A link field a refusal points at: that row's key and field (aria-invalid, the sentence under it). */
type Invalid = { key: string; field: "label" | "kind" | "url"; text: string };

export function ProfilePage() {
  const { me, updateMe, recheckMe } = useAuth();
  const filesOn = useFilesOn();
  const [draft, setDraft] = useState<Draft | undefined>(() => (me ? draftOf(me) : undefined));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean }>();
  const [invalid, setInvalid] = useState<Invalid>();
  const noteRef = useRef<HTMLDivElement>(null);
  // After a save, the form starts again from what the API stored (normalized links, the trimmed signature).
  useSyncDraft(me, busy, setDraft);
  // Any answer (saved, nothing changed, a refusal) is brought on screen: it sits by SAVE, below a long form.
  useEffect(() => {
    if (note) noteRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [note]);
  // UX walk card #34: the shell's links (the spine, the rail, the bell's list) ask before leaving unsaved changes too.
  const formRef = useRef<HTMLFormElement>(null);
  useLinkGuard(formRef, (_to, stop) => {
    if (me && draft && Object.keys(patchOf(me, draft)).length > 0 && !window.confirm("Leave without saving your changes?")) stop();
  });
  if (!me || !draft) return null;
  const set = (change: Partial<Draft>) => setDraft({ ...draft, ...change });
  const dirty = Object.keys(patchOf(me, draft)).length > 0;
  /** Leaving with unsaved changes asks first (the draft lives only in this page). */
  const guardLeave = (e: MouseEvent) => {
    if (dirty && !window.confirm("Leave without saving your changes?")) e.preventDefault();
  };

  /** A refusal: "Link N: ..." focuses that field and marks it; anything else is the note alone. */
  function refuse(text: string, d: Draft) {
    setNote({ text, error: true });
    const t = linkErrorTarget(text);
    const row = t ? d.links[t.index] : undefined;
    if (t && row) {
      setInvalid({ key: row.key, field: t.field, text });
      document.getElementById(`pe-${row.key}-${t.field}`)?.focus();
    } else {
      setInvalid(undefined);
    }
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!me || !draft) return;
    setNote(undefined);
    setInvalid(undefined);
    const patch = patchOf(me, draft);
    const problem = problemOf(patch); // the API's own sentence, before any request
    if (problem) { refuse(problem, draft); return; }
    const send = finalPatch(me, patch);
    if (!Object.keys(send).length) { setNote({ text: "Nothing changed." }); return; }
    setBusy(true);
    try {
      await updateMe(send);
      setNote({ text: "Saved." });
    } catch (err) {
      // Decision 11: this page has no live socket to hear its session end (SIGN OUT EVERYWHERE elsewhere, a password
      // change or reset): a 401 asks once, and a session that is gone signs out here (RequireAuth goes to sign-in).
      if (err instanceof ApiRequestError && err.status === 401) void recheckMe();
      // Refusals ticket (2026-12-05): with the web's next step where it adds one ("That name is taken. Pick another...").
      const r = refusalOf(err, "Couldn't save.");
      refuse(r.next ? `${r.text} ${r.next}` : r.text, draft);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ShellPage title={<h1 className="pix">PROFILE</h1>} className="center-page">
      <form className="box profile" onSubmit={save} ref={formRef}>
        {/* Wide pages (2026-12-09): two columns from 1100 px (Profiles.css .profile-cols), what's on my card on the left
            with SAVE, the account's own sections (saved at once) on the right; one column in the same order below. */}
        <div className="profile-cols">
        <div className="profile-col">
        <div className="profile-head">
          <Avatar name={draft.displayName || me.displayName} isAgent={false} avatar={me.avatar ?? undefined} size={72} />
          <div>
            <div className="who">{draft.displayName || me.displayName}</div>
            <div className="muted">{me.email}</div>
            <Link to={`/u/${encodeURIComponent(me.id)}`} className="pix small-link pe-view" onClick={guardLeave}>VIEW MY PAGE ▶</Link>
          </div>
        </div>
        <MyPicture avatar={me.avatar} updateMe={updateMe} />{/* Beta card #35 (2026-12-10): draw, change, remove my picture */}
        <label className="field">
          <span className="pix">NAME</span>
          <input value={draft.displayName} onChange={(e) => set({ displayName: e.target.value })} required maxLength={DISPLAY_NAME_MAX} />
        </label>
        <label className="field">
          <span className="pix">BIO</span>
          <textarea value={draft.bio} onChange={(e) => set({ bio: e.target.value })} rows={3} maxLength={BIO_MAX} />
        </label>
        <label className="field">
          <span className="pix">SIGNATURE</span>
          <textarea className="pe-signature" value={draft.signature} onChange={(e) => set({ signature: e.target.value })} rows={2}
            maxLength={SIGNATURE_MAX + 20} aria-describedby="pe-sig-help" />
          <span id="pe-sig-help" className="pe-count">Up to 2 lines and {SIGNATURE_MAX} characters, shown on your card. {draft.signature.trim().length}/{SIGNATURE_MAX}</span>
        </label>
        <fieldset className="pe-visibility profile-edit-section">
          <legend className="pix">WHO CAN OPEN MY PAGE</legend>
          <label>
            <input type="radio" name="pe-vis" checked={draft.profileVisibility === "rooms"} onChange={() => set({ profileVisibility: "rooms" })} />
            People I share a room with
          </label>
          <label>
            <input type="radio" name="pe-vis" checked={draft.profileVisibility === "everyone"} onChange={() => set({ profileVisibility: "everyone" })} />
            Everyone signed in here
          </label>
        </fieldset>
        <FriendRequestsSetting />
        <LinksEditor draft={draft} setDraft={setDraft} invalid={invalid} clearInvalid={() => setInvalid(undefined)} />
        {note && <div ref={noteRef} id="pe-note" className={note.error ? "form-error" : "muted"} role={note.error ? "alert" : "status"}>{note.text}</div>}
        <div className="row">
          <button className="btn pix" type="submit" disabled={busy}>{busy ? "…" : "SAVE"}</button>
        </div>
        </div>
        <div className="profile-col profile-col-side">
        <PasswordAndSignIn />
        <Tours dirty={dirty} />
        <Celebrations userId={me.id} />
        <BlockedPeople />
        <DeletedRooms />
        <DownloadMyData />{/* DOWNLOAD MY DATA (2026-12-22): beside DELETE MY ACCOUNT, so a copy comes first */}
        <DeleteAccount />{/* DELETE MY ACCOUNT (2026-12-06, docs/TERMS-AND-DELETE-SPEC.md section 2) */}
        {me.isSiteAdmin && (
          // Closed beta gate (2026-12-02): shown only to a site admin (the routes are 404 to everyone else anyway).
          <section className="profile-admin" aria-label="Site admin">
            <h2 className="pix box-title">▶ SITE ADMIN</h2>
            <div className="row">
              {/* The Admin home (2026-12-05, d-20261205-233802): every code issued and every admin page, in one place. */}
              <Link to="/admin" className="btn pix" onClick={guardLeave}>ADMIN</Link>
              <Link to="/admin/invites" className="btn pix" onClick={guardLeave}>INVITES</Link>
              <Link to="/admin/reports" className="btn pix" onClick={guardLeave}>REPORTS</Link>
              <Link to="/admin/numbers" className="btn pix" onClick={guardLeave}>OPERATIONS</Link>{/* d-20261205-082529: was NUMBERS */}
              <Link to="/admin/agents" className="btn pix" onClick={guardLeave}>AGENTS</Link>{/* d-20261203-052254 item 1 */}
              {filesOn && <Link to="/admin/files" className="btn pix" onClick={guardLeave}>FILES</Link>}
              <Link to="/admin/forums" className="btn pix" onClick={guardLeave}>FORUMS</Link>{/* SPACES-SPEC F2 */}
            </div>
          </section>
        )}
        {!me.isSiteAdmin && me.isSiteOperator && (
          // Operations (2026-12-05): an operator's one page; nothing else of the admin's (the routes say 404 anyway).
          <section className="profile-admin" aria-label="Site operations">
            <h2 className="pix box-title">▶ SITE OPERATIONS</h2>
            <div className="row">
              <Link to="/admin/numbers" className="btn pix" onClick={guardLeave}>OPERATIONS</Link>
            </div>
          </section>
        )}
        </div>
        </div>
      </form>
    </ShellPage>
  );
}

/** When a save lands (busy goes false and `me` changed), start the form from what was stored. */
function useSyncDraft(me: Me | undefined, busy: boolean, setDraft: (d: Draft) => void) {
  const [seen, setSeen] = useState(me);
  useEffect(() => {
    if (me && !busy && me !== seen) { setSeen(me); setDraft(draftOf(me)); }
  }, [me, busy, seen, setDraft]);
}

/** Enter in a link field must not submit the whole form (on a phone the answer landed off-screen). */
const noEnterSubmit = (e: KeyboardEvent) => { if (e.key === "Enter") e.preventDefault(); };

/**
 * My outside links: label, kind, address; add, remove and move with buttons (no drag). Each shows its real host.
 * Focus stays with the row a button acted on (or the next row, or + ADD LINK), and one polite line says what happened.
 */
function LinksEditor({ draft, setDraft, invalid, clearInvalid }: {
  draft: Draft; setDraft: (d: Draft) => void; invalid?: Invalid; clearInvalid: () => void;
}) {
  const n = draft.links.length;
  const [status, setStatus] = useState("");
  const focusNext = useRef<string>();
  useEffect(() => {
    if (focusNext.current) {
      document.getElementById(focusNext.current)?.focus();
      focusNext.current = undefined;
    }
  }, [draft.links]);
  const edit = (key: string, change: Parameters<typeof editLink>[2]) => {
    if (invalid?.key === key) clearInvalid();
    setDraft(editLink(draft, key, change));
  };
  const move = (key: string, i: number, by: -1 | 1) => {
    const j = i + by;
    // The pressed button stays focused, unless the row reached an end and it went disabled: then the row's other one.
    focusNext.current = j === 0 ? `pe-${key}-down` : j === n - 1 ? `pe-${key}-up` : `pe-${key}-${by < 0 ? "up" : "down"}`;
    setDraft(moveLink(draft, key, by));
    setStatus(linkListStatus("moved", j, n));
  };
  const remove = (key: string, i: number) => {
    const next = draft.links[i + 1] ?? draft.links[i - 1];
    focusNext.current = next ? `pe-${next.key}-label` : "pe-add-link";
    if (invalid?.key === key) clearInvalid();
    setDraft(removeLink(draft, key));
    setStatus(linkListStatus("removed", i, n - 1));
  };
  const add = () => {
    const d = addLink(draft);
    const fresh = d.links[d.links.length - 1];
    if (fresh && d !== draft) focusNext.current = `pe-${fresh.key}-label`;
    setDraft(d);
    setStatus(linkListStatus("added", n, n + 1));
  };
  const bad = (key: string, field: Invalid["field"]) => (invalid?.key === key && invalid.field === field ? invalid : undefined);
  const describedBy = (key: string, field: Invalid["field"], extra?: string) =>
    [extra, bad(key, field) ? `pe-${key}-error` : undefined].filter(Boolean).join(" ") || undefined;
  return (
    <section className="profile-edit-section" aria-labelledby="pe-links-h">
      <span id="pe-links-h" className="pix">LINKS ({n}/{LINKS_MAX})</span>
      <p className="muted small">Your other places: social, live streams, a site. https only; people see each link's real host beside it.</p>
      {n > 0 && (
        <ol className="pe-links">
          {draft.links.map((l, i) => {
            const host = linkHost(l.url.trim());
            const rowError = invalid?.key === l.key ? invalid.text : undefined;
            return (
              <li key={l.key} className="pe-link" aria-label={`Link ${i + 1}`}>
                <div className="pe-link-row">
                  <label className="pe-field">
                    <span className="pix pe-cap">LABEL</span>
                    <input id={`pe-${l.key}-label`} aria-label={`Link ${i + 1} label`} placeholder="Label" value={l.label} maxLength={LINK_LABEL_MAX + 10}
                      aria-invalid={bad(l.key, "label") ? true : undefined} aria-describedby={describedBy(l.key, "label")}
                      onKeyDown={noEnterSubmit} onChange={(e) => edit(l.key, { label: e.target.value })} />
                  </label>
                  <label className="pe-field">
                    <span className="pix pe-cap">KIND</span>
                    <select id={`pe-${l.key}-kind`} aria-label={`Link ${i + 1} kind`} value={l.kind}
                      aria-invalid={bad(l.key, "kind") ? true : undefined} aria-describedby={describedBy(l.key, "kind")}
                      onChange={(e) => edit(l.key, { kind: e.target.value as LinkKind })}>
                      {LINK_KINDS.map((k) => <option key={k} value={k}>{LINK_KIND_LABELS[k]}</option>)}
                    </select>
                  </label>
                </div>
                <label className="pe-field">
                  <span className="pix pe-cap">ADDRESS</span>
                  <input id={`pe-${l.key}-url`} aria-label={`Link ${i + 1} address`} placeholder="https://" value={l.url} inputMode="url"
                    autoCapitalize="off" autoCorrect="off" autoComplete="off" spellCheck={false}
                    aria-invalid={bad(l.key, "url") ? true : undefined} aria-describedby={describedBy(l.key, "url", `pe-${l.key}-host`)}
                    onKeyDown={noEnterSubmit} onChange={(e) => edit(l.key, { url: collapseScheme(e.target.value) })} />
                </label>
                <span id={`pe-${l.key}-host`} className="pe-link-host">{host ? `Goes to ${host}` : ""}</span>
                {rowError && <span id={`pe-${l.key}-error`} className="form-error pe-row-error">{rowError}</span>}
                <div className="pe-link-actions">
                  <button type="button" id={`pe-${l.key}-up`} className="pe-mini pix" disabled={i === 0} onClick={() => move(l.key, i, -1)} aria-label={`Move link ${i + 1} up`}>▲ UP</button>
                  <button type="button" id={`pe-${l.key}-down`} className="pe-mini pix" disabled={i === n - 1} onClick={() => move(l.key, i, 1)} aria-label={`Move link ${i + 1} down`}>▼ DOWN</button>
                  <button type="button" className="pe-mini danger pix" onClick={() => remove(l.key, i)} aria-label={`Remove link ${i + 1}`}>REMOVE</button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <p className="pe-status" role="status" aria-live="polite">{status}</p>
      <div className="row">
        <button type="button" id="pe-add-link" className="pe-mini pix" disabled={n >= LINKS_MAX} onClick={add}>+ ADD LINK</button>
      </div>
    </section>
  );
}

/**
 * Owner decision 2026-12-04 item 11: PASSWORD AND SIGN-IN. CHANGE PASSWORD asks the current password and the new one
 * twice; it signs every other device out and keeps this one (the API's rule), and says so. SIGN OUT EVERYWHERE asks
 * first, then ends every session of mine, this one too, and goes to sign-in. Every refusal says what to do next
 * (api/account.ts accountRefusal). This sits inside the profile's form, so it is no form of its own: Enter in its fields
 * changes the password instead of saving the profile.
 */
function PasswordAndSignIn() {
  const { logoutEverywhere, recheckMe } = useAuth();
  const nav = useNavigate();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal>();
  const [done, setDone] = useState<string>();
  const [asking, setAsking] = useState(false);
  const [outError, setOutError] = useState<Refusal>();

  async function change() {
    setError(undefined);
    setDone(undefined);
    const local = passwordFormProblem({ current, next, again });
    if (local) { setError(local); return; }
    setBusy(true);
    try {
      await api.changePassword({ currentPassword: current, newPassword: next });
      setCurrent(""); setNext(""); setAgain("");
      setDone(PASSWORD_CHANGED);
    } catch (err) {
      if (err instanceof ApiRequestError && err.status === 401) void recheckMe(); // signed out elsewhere: as save()
      setError(accountRefusal(err, "Couldn't change your password."));
    } finally {
      setBusy(false);
    }
  }

  async function everywhere() {
    setBusy(true);
    setOutError(undefined);
    try {
      await logoutEverywhere();
      nav("/signin?out=everywhere", { replace: true });
    } catch (err) {
      setOutError(accountRefusal(err, "Couldn't sign you out everywhere. Try again."));
      setBusy(false);
    }
  }

  const enterChanges = (e: KeyboardEvent) => { if (e.key === "Enter") { e.preventDefault(); if (!busy) void change(); } };
  return (
    <section className="acct-security" aria-labelledby="pe-acct-h">
      <h2 id="pe-acct-h" className="pix box-title">▶ PASSWORD AND SIGN-IN</h2>
      <p className="muted small">Changing your password signs you out on every other device. You stay signed in here.</p>
      <label className="field">
        <span className="pix">CURRENT PASSWORD</span>
        <input type="password" name="currentPassword" autoComplete="current-password" value={current} disabled={busy}
          onChange={(e) => setCurrent(e.target.value)} onKeyDown={enterChanges} />
      </label>
      <label className="field">
        <span className="pix">NEW PASSWORD</span>
        <input type="password" name="newPassword" autoComplete="new-password" value={next} disabled={busy}
          onChange={(e) => setNext(e.target.value)} onKeyDown={enterChanges} aria-describedby="pe-new-help" />
        <small id="pe-new-help" className="muted">At least {PASSWORD_MIN} characters.</small>
      </label>
      <label className="field">
        <span className="pix">NEW PASSWORD AGAIN</span>
        <input type="password" name="newPasswordAgain" autoComplete="new-password" value={again} disabled={busy}
          onChange={(e) => setAgain(e.target.value)} onKeyDown={enterChanges} />
      </label>
      {error && <div className="form-error" role="alert"><RefusalText r={error} /></div>}
      {done && <p className="acct-done" role="status">{done}</p>}
      <div className="row">
        <button type="button" className="btn pix" disabled={busy} onClick={() => void change()}>{busy && !asking ? "…" : "CHANGE PASSWORD"}</button>
      </div>
      <p className="muted small">Lost a phone, or signed in on a computer that isn't yours? Sign out everywhere ends every session of yours, this one too.</p>
      {asking ? (
        <InlineConfirm ask="Sign out on every device, this one included? You'll sign in again with your password." go="SIGN OUT EVERYWHERE"
          busy={busy} onGo={() => void everywhere()} onCancel={() => setAsking(false)} />
      ) : (
        <div className="row">
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => setAsking(true)}>SIGN OUT EVERYWHERE</button>
        </div>
      )}
      {outError && <div className="form-error" role="alert"><RefusalText r={outError} /></div>}
    </section>
  );
}

/**
 * The first-time tour (2026-12-05, ticket d-20261202-103904): SHOW ME AROUND AGAIN forgets every tour's ending on the
 * server (DELETE /me/tours: every device, so it is its own section, not ON THIS DEVICE), then goes home, where the home
 * tour starts from its first step; the room and My agents tours come back the next time those pages open. A refusal
 * shows the API's sentence under the button. Unsaved profile changes ask first, as every way off this page does.
 */
export function Tours({ dirty }: { dirty: boolean }) {
  const { me, setTours } = useAuth();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function again() {
    if (busy || !me) return;
    if (dirty && !window.confirm("Leave without saving your changes?")) return;
    setBusy(true);
    setError(undefined);
    try {
      const tours = await api.resetTours();
      setTours(me.id, tours);
      tourStore.clearEnded();
      nav("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't do that. Try again.");
      setBusy(false);
    }
  }
  return (
    <section className="profile-tours" aria-labelledby="pe-tours-h">
      <h2 id="pe-tours-h" className="pix box-title">▶ TOURS</h2>
      <p className="muted small" id="pe-tours-help">The tour of the home page, a room and YOUR AGENTS.</p>
      <div className="row">
        <button type="button" className="btn btn-ghost pix" onClick={() => void again()} disabled={busy} aria-describedby="pe-tours-help">
          {busy ? "…" : "SHOW ME AROUND AGAIN"}
        </button>
      </div>
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

/**
 * Reactions (2026-12-03): "Little celebrations", the switch for the reaction layer (art/reactions.ts). It works at once
 * (no SAVE), is kept in this browser only (art/reaction-rules.ts: localStorage, one key per person) and is on unless
 * turned off. A device that asks for less motion gets no reactions whatever this says, and the line says so.
 */
function Celebrations({ userId }: { userId: string }) {
  const [on, setOn] = useState(() => celebrationsOn(prefStore(), userId));
  const reduced = prefersReducedMotion();
  return (
    <section className="profile-device" aria-labelledby="pe-device-h">
      <h2 id="pe-device-h" className="pix box-title">▶ ON THIS DEVICE</h2>
      <label className="pe-check">
        <input type="checkbox" checked={on} aria-describedby="pe-celebrate-help" onChange={(e) => {
          setCelebrations(prefStore(), userId, e.target.checked);
          setOn(celebrationsOn(prefStore(), userId));
        }} />
        Little celebrations
      </label>
      <p id="pe-celebrate-help" className="muted small">
        A small robot gives a thumbs-up in the corner when you move a card to Done. Kept in this browser only.
        {reduced && " Your device asks for less motion, so they stay off here either way."}
      </p>
    </section>
  );
}

/**
 * Owner decision 2026-12-04 item 7: BLOCKED PEOPLE, the people I blocked (newest first), each with UNBLOCK, or "You
 * haven't blocked anyone."; and the way to the DM request inbox (MESSAGE REQUESTS ▶ /requests). An unblock takes the row
 * off at once; a refusal shows its words under the list.
 */
function BlockedPeople() {
  const [list, setList] = useState<BlockedPerson[]>();
  const [busyId, setBusyId] = useState<string>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<string>();

  useEffect(() => {
    let live = true;
    api.listBlocks().then((l) => { if (live) setList(l.blocks); }).catch(() => { if (live) setError("Couldn't load the people you blocked."); });
    return () => { live = false; };
  }, []);

  async function unblock(b: BlockedPerson) {
    setBusyId(b.user.id);
    setError(undefined);
    setDone(undefined);
    try {
      await api.unblockPerson(b.user.id);
      setList((prev) => (prev ?? []).filter((x) => x.user.id !== b.user.id));
      setDone(`You unblocked ${b.user.name}.`);
    } catch (err) {
      setError(blockRefusal(err));
    } finally {
      setBusyId(undefined);
    }
  }

  return (
    <section className="blocked-people" aria-labelledby="pe-blocked-h">
      <h2 id="pe-blocked-h" className="pix box-title">▶ BLOCKED PEOPLE</h2>
      <p className="muted small">
        People you block can't message you, mention you or ask to message you. <Link to="/requests" className="pix small-link">MESSAGE REQUESTS ▶</Link>
      </p>
      {list && !list.length && <p className="muted blocked-none">{NOBODY_BLOCKED}</p>}
      {!!list?.length && (
        <ul className="blocked-list">
          {list.map((b) => (
            <li key={b.user.id} className="blocked-row" aria-label={b.user.name}>
              <Avatar name={b.user.name} isAgent={false} avatar={b.user.avatar} size={28} />
              <span className="blocked-name">{b.user.name}</span>
              <button type="button" className="btn btn-ghost pix" disabled={!!busyId} onClick={() => void unblock(b)}>
                {busyId === b.user.id ? "…" : "UNBLOCK"}
              </button>
            </li>
          ))}
        </ul>
      )}
      {done && <p className="muted" role="status">{done}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  );
}

/**
 * Room delete (2026-12-02): the rooms I deleted in the last ROOM_RESTORE_DAYS days, each with its purge date and
 * RESTORE. A restore brings the room back for everyone, as it was; OPEN goes there.
 */
function DeletedRooms() {
  const [list, setList] = useState<DeletedRoom[]>();
  const [busyId, setBusyId] = useState<string>();
  const [restored, setRestored] = useState<{ id: string; name: string }>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let live = true;
    api.listDeletedRooms().then((l) => { if (live) setList(l); }).catch(() => { if (live) setError("Couldn't load your deleted rooms."); });
    return () => { live = false; };
  }, []);

  async function restore(r: DeletedRoom) {
    setBusyId(r.id);
    setError(undefined);
    try {
      const room = await api.restoreRoom(r.id);
      setList((prev) => withoutDeleted(prev ?? [], r.id));
      setRestored({ id: room.id, name: room.name });
    } catch (err) {
      // A 404: past the window, or restored elsewhere meanwhile. Either way it no longer belongs on this list.
      if (err instanceof ApiRequestError && err.status === 404) setList((prev) => withoutDeleted(prev ?? [], r.id));
      setError(err instanceof Error ? `${r.name}: ${err.message}` : "Couldn't restore that room.");
    } finally {
      setBusyId(undefined);
    }
  }

  if (!list?.length && !restored && !error) return null; // nothing deleted: no section at all
  return (
    <section className="deleted-rooms" aria-label="Deleted rooms">
      <h2 className="pix box-title">▶ DELETED ROOMS</h2>
      {restored && (
        <p className="muted" role="status">#{restored.name} is back for everyone. <Link to={`/r/${restored.id}`}>OPEN</Link></p>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      {!!list?.length && (
        <>
          <p className="muted small">Rooms you deleted come back with everything they had until their date.</p>
          <ul>
            {list.map((r) => (
              <li key={r.id} className="deleted-room" aria-label={`#${r.name}`}>
                <div className="deleted-room-text">
                  <span className="deleted-room-name">#{r.name}</span>
                  <span className="muted small">{memberCountLabel(r.memberCount)}</span>
                  <span className="pix deleted-room-when">{purgeLabel(r.purgeAt)}</span>
                </div>
                <button type="button" className="btn pix" disabled={!!busyId} onClick={() => void restore(r)}>
                  {busyId === r.id ? "…" : "RESTORE"}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
