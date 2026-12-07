// What: the GLOSSARY editors' queue (2026-12-06): the suggestions waiting, oldest first, each with its kind, the term it
// is about, what it proposes, the submitter's note, who sent it (an agent with its owner) and when; APPROVE (as sent),
// EDIT AND APPROVE (the fields for its kind, filled with what was sent: a new term's name, meaning, example, "not to be
// confused with" and related terms; an also-called name and its community; a fix's meaning and example) and DECLINE
// (a short reason, required: the submitter reads it on MY SUGGESTIONS). One component, drawn in two places, so no action
// is implemented twice (docs/ADMIN.md): the Admin home's own GLOSSARY panel (the first few, `limit`) and /admin/glossary
// (all of them, then the recently decided). GlossaryAdminPage is /admin/glossary.
// Who: site admins (the editors: apps/api glossary/access.ts says why there is no separate role). Anyone else gets the
// not-found page and the page makes no call; the API answers them 404 anyway.
// How to tell it works: e2e/glossary.mjs (an editor approves a MY WORD FOR THIS and it shows on the term), admin/
// admin-home.test.tsx (the panel), glossary-state.test.ts (the words).
// What makes it stale: named glossary editors, a new kind of suggestion.
import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { GLOSSARY_KIND_LABELS, GLOSSARY_LIMITS as L, type GlossaryApproveRequest, type GlossarySubmissionView } from "@commons/shared";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { ErrorPage } from "../home/ErrorPage";
import { dayWords, refusalWords, timeWords } from "../forums/forum-state";
import { queueLine, statusWords, suggestionLine, termPath, whoWords } from "./glossary-state";
import "../forums/Forums.css";
import "./Glossary.css";

type Outcome = { approved?: string; declined?: string };

export function GlossaryQueue({ limit, onCount }: { limit?: number; onCount?: (n: number) => void }) {
  const [list, setList] = useState<GlossarySubmissionView[]>();
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<Record<string, Outcome>>({});
  useEffect(() => {
    let live = true;
    api.glossaryQueue().then((p) => { if (live) { setList(p.submissions); onCount?.(p.submissions.length); } }, (e) => { if (live) setError(refusalWords(e, "Couldn't load the suggestions.")); });
    return () => { live = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!list) return <p className="pix muted">LOADING…</p>;
  const waiting = list.filter((s) => !done[s.id]).length;
  const shown = limit ? list.slice(0, limit) : list;
  return (
    <div className="gl-queue">
      <p className="small gl-queue-line" aria-live="polite">{queueLine(waiting)}</p>
      {shown.length > 0 && (
        <ul className="gl-list">
          {shown.map((s) => <QueueItem key={s.id} s={s} outcome={done[s.id]} onDone={(o) => setDone((d) => ({ ...d, [s.id]: o }))} />)}
        </ul>
      )}
      {limit && list.length > limit && <p className="muted small">{list.length - limit} more on <Link to="/admin/glossary">the glossary's page</Link>.</p>}
    </div>
  );
}

function QueueItem({ s, outcome, onDone }: { s: GlossarySubmissionView; outcome?: Outcome; onDone: (o: Outcome) => void }) {
  const [mode, setMode] = useState<"edit" | "decline" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function approve(edits?: GlossaryApproveRequest) {
    setBusy(true);
    setError(undefined);
    try {
      const r = await api.approveGlossary(s.id, edits);
      onDone({ approved: r.term.slug });
      setMode(null);
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  async function decline(reason: string) {
    setBusy(true);
    setError(undefined);
    try {
      await api.declineGlossary(s.id, reason);
      onDone({ declined: reason });
      setMode(null);
    } catch (e) {
      setError(refusalWords(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <li className="gl-row gl-qitem" data-suggestion={s.id} data-kind={s.kind}>
      <span className="gl-sub-line"><span className="tag pix fx-tag gl-kind">{GLOSSARY_KIND_LABELS[s.kind]}</span> {s.term ? <Link to={termPath(s.term.slug)}>{s.term.name}</Link> : <b>{s.name}</b>}</span>
      {s.kind === "also_called" && <p className="gl-q-what">Also called: <b>{s.name}</b>{s.community && <span className="muted"> ({s.community})</span>}</p>}
      {s.kind !== "also_called" && s.meaning && <p className="gl-q-what">{s.meaning}</p>}
      {s.example && <p className="muted small gl-q-example">Example: {s.example}</p>}
      {s.note && <p className="small gl-q-note">Note: {s.note}</p>}
      <span className="muted small">
        from {whoWords(s.by)}{s.by.isAgent && <span className="tag pix fx-agent">AGENT</span>} · <time dateTime={s.at} title={timeWords(s.at)}>{dayWords(s.at)}</time>
      </span>
      {outcome?.approved && <p className="gl-sent" role="status">Approved. <Link to={termPath(outcome.approved)}>See the term ▶</Link></p>}
      {outcome?.declined && <p className="gl-sent" role="status">Declined: {outcome.declined}</p>}
      {!outcome && (
        <div className="gl-actions">
          <button type="button" className="btn pix" disabled={busy} onClick={() => void approve()}>APPROVE</button>
          <button type="button" className="btn btn-ghost pix" disabled={busy} aria-expanded={mode === "edit"} onClick={() => setMode(mode === "edit" ? null : "edit")}>EDIT AND APPROVE</button>
          <button type="button" className="btn btn-ghost pix fx-danger" disabled={busy} aria-expanded={mode === "decline"} onClick={() => setMode(mode === "decline" ? null : "decline")}>DECLINE</button>
        </div>
      )}
      {!outcome && mode === "edit" && <EditForm s={s} busy={busy} onApprove={(e) => void approve(e)} />}
      {!outcome && mode === "decline" && <DeclineForm busy={busy} onDecline={(r) => void decline(r)} />}
      {error && <p className="form-error" role="alert">{error}</p>}
    </li>
  );
}

function EditForm({ s, busy, onApprove }: { s: GlossarySubmissionView; busy: boolean; onApprove: (e: GlossaryApproveRequest) => void }) {
  const [name, setName] = useState(s.name);
  const [meaning, setMeaning] = useState(s.meaning);
  const [example, setExample] = useState(s.example);
  const [community, setCommunity] = useState(s.community ?? "");
  const [notConfused, setNotConfused] = useState("");
  const [related, setRelated] = useState("");
  function go(e: FormEvent) {
    e.preventDefault();
    if (s.kind === "also_called") onApprove({ name, community });
    else if (s.kind === "fix") onApprove({ meaning, example });
    else {
      const rel = related.split(",").map((x) => x.trim()).filter(Boolean);
      onApprove({ name, meaning, example, ...(notConfused.trim() ? { notConfused } : {}), ...(rel.length ? { related: rel } : {}) });
    }
  }
  return (
    <form className="fx-edit gl-form" onSubmit={go} aria-label="Edit and approve">
      {s.kind !== "fix" && <label className="fx-field">{s.kind === "also_called" ? "The word" : "Name"}<input value={name} onChange={(e) => setName(e.target.value)} maxLength={L.nameMax} required /></label>}
      {s.kind === "also_called" && <label className="fx-field">Community<input value={community} onChange={(e) => setCommunity(e.target.value)} maxLength={L.communityMax} /></label>}
      {s.kind !== "also_called" && (
        <>
          <label className="fx-field">Meaning<textarea rows={3} value={meaning} onChange={(e) => setMeaning(e.target.value)} maxLength={L.meaningMax} required /></label>
          <label className="fx-field">Example<input value={example} onChange={(e) => setExample(e.target.value)} maxLength={L.exampleMax} /></label>
        </>
      )}
      {s.kind === "new_term" && (
        <>
          <label className="fx-field">Not to be confused with (optional)<input value={notConfused} onChange={(e) => setNotConfused(e.target.value)} maxLength={L.notConfusedMax} /></label>
          <label className="fx-field">Related terms (their addresses, comma between: token, prompt)<input value={related} onChange={(e) => setRelated(e.target.value)} /></label>
        </>
      )}
      <div className="fx-form-actions"><button type="submit" className="btn pix" disabled={busy}>APPROVE WITH THESE</button></div>
    </form>
  );
}

function DeclineForm({ busy, onDecline }: { busy: boolean; onDecline: (reason: string) => void }) {
  const [reason, setReason] = useState("");
  return (
    <form className="fx-edit gl-form" onSubmit={(e) => { e.preventDefault(); onDecline(reason); }} aria-label="Decline">
      <label className="fx-field">Why (the person who sent it reads this)<input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={L.reasonMax} required /></label>
      <div className="fx-form-actions"><button type="submit" className="btn pix fx-danger-btn" disabled={busy || !reason.trim()}>DECLINE</button></div>
    </form>
  );
}

/** /admin/glossary: the whole queue, then the recently decided (read only). Site admins only. */
export function GlossaryAdminPage() {
  const { me } = useAuth();
  if (!me?.isSiteAdmin) return <ErrorPage kind="notfound" />;
  return (
    <main className="center-page adm-page">
      <div className="box adm-box gl-admin">
        <nav className="row" aria-label="Back">
          <Link to="/admin" className="pix small-link">◀ ADMIN</Link>
          <Link to="/glossary" className="pix small-link">GLOSSARY ▶</Link>
        </nav>
        <h1 className="pix box-title">▶ GLOSSARY</h1>
        <p className="muted small">Members' suggestions, oldest first. Approve one as sent, edit it and approve, or decline it with a short reason the person who sent it reads.</p>
        <GlossaryQueue />
        <Decided />
      </div>
    </main>
  );
}

function Decided() {
  const [list, setList] = useState<GlossarySubmissionView[]>();
  useEffect(() => {
    let live = true;
    Promise.all([api.glossaryQueue("approved"), api.glossaryQueue("declined")])
      .then(([a, d]) => { if (live) setList([...a.submissions, ...d.submissions].sort((x, y) => (y.decidedAt ?? "").localeCompare(x.decidedAt ?? "")).slice(0, 30)); }, () => { if (live) setList([]); });
    return () => { live = false; };
  }, []);
  if (!list?.length) return null;
  return (
    <section aria-labelledby="gl-decided">
      <h2 className="pix fx-h" id="gl-decided">RECENTLY DECIDED</h2>
      <ul className="gl-list">
        {list.map((s) => (
          <li key={s.id} className={`gl-row gl-sub gl-${s.status}`}>
            <span className="gl-sub-line">{suggestionLine(s)}</span>
            <span className="small">{statusWords(s)} · from {whoWords(s.by)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
