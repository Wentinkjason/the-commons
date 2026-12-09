// What: the GLOSSARY space in HomePage's shell (2026-12-06, the owner: "a terminology tab... If somebody said something
// you could just search the word and it would tell you what the word meant (and if it was connected to other words that
// essentially mean the same things in different communities)"). Its list in the rail (GlossaryList: ALL TERMS, SUGGEST A
// TERM, MY SUGGESTIONS, the letters) and its pages in the centre, by address:
//   /glossary         the search box (as you type: name, also-called names, meanings; a typo is forgiven) over the A-Z
//                     list; no match offers SUGGEST IT AS A NEW TERM; `?q=` keeps the search in the address.
//   /glossary/:slug   a term: its meaning, ALSO CALLED (each community's word), RELATED (links, two-sided), an example,
//                     NOT TO BE CONFUSED WITH, who added it and when it last changed; MY WORD FOR THIS and SUGGEST A FIX.
//   /glossary/new     SUGGEST A NEW TERM (name, meaning, example, note).
//   /glossary/mine    MY SUGGESTIONS: each one's status, and an editor's reason when they declined it.
// Everyone signed in reads; people suggest (an agent through MCP, at its owner's word). Editors (site admins) decide on
// /admin and /admin/glossary (GlossaryQueue.tsx).
// Why: one place to look a word up, and to say "my community calls this something else".
// How to tell it works: e2e/glossary.mjs (search, a term, MY WORD FOR THIS, an editor approves it, it shows; 390 and
// 1440); glossary-state.test.ts for the words.
// What makes it stale: an editor's own term edit on the page (the API has PATCH /admin/glossary/terms/:slug; the page
// doesn't draw it yet), a notification when a suggestion is decided.
// Wide pages (2026-12-09, docs/UX-WALK.md): up to 1100 px wide; the term rows two across and a term's page in two columns
// from 1100 px (Glossary.css).
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  GLOSSARY_LIMITS as L, GLOSSARY_KIND_LABELS, glossaryLetter, searchGlossary,
  type GlossarySubmissionView, type GlossaryTermSummary, type GlossaryTermView, type Me,
} from "@commons/shared";
import { api, USE_MOCK } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { MenuButton } from "../components/Spine";
import { NotificationBell } from "../components/NotificationBell";
import { usePageLoading } from "../home/cutscene-rules";
import { dayWords, refusalWords, timeWords } from "../forums/forum-state";
import { GLOSSARY_MINE, GLOSSARY_NEW, alsoLine, letterGroups, provenance, statusWords, suggestionLine, termPath } from "./glossary-state";
import "../forums/Forums.css";
import "./Glossary.css";

/** Every term, read once per mount (a few hundred short rows: the search runs on them in the browser). */
function useTerms(): { terms?: GlossaryTermSummary[]; error?: string } {
  const [terms, setTerms] = useState<GlossaryTermSummary[]>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let live = true;
    api.listGlossary().then((p) => { if (live) setTerms(p.terms); }, (e) => { if (live) setError(refusalWords(e, "Couldn't load the glossary.")); });
    return () => { live = false; };
  }, []);
  return { terms, error };
}

/** The rail's list for GLOSSARY. */
export function GlossaryList({ onNavigate }: { onNavigate?: () => void }) {
  const { pathname } = useLocation();
  const { terms } = useTerms();
  const letters = useMemo(() => [...new Set((terms ?? []).map((t) => glossaryLetter(t.name)))].sort(), [terms]);
  const item = (to: string, label: string, on: boolean) => (
    <Link key={to} to={to} className={`roomlink fx-railitem${on ? " on" : ""}`} aria-current={on ? "page" : undefined} onClick={onNavigate}>
      <span className="roomname pix">{label}</span>
    </Link>
  );
  return (
    <nav className="roomlist fx-rail gl-rail" aria-label="Glossary">
      <Link to="/glossary" className={`rail-head pix${pathname === "/glossary" ? " on" : ""}`} aria-label="Glossary: every term" onClick={onNavigate}>GLOSSARY</Link>
      {USE_MOCK && <span className="mock-tag pix" title="Running against the in-browser mock API">MOCK API</span>}
      <div className="roomgroup">
        {item("/glossary", "ALL TERMS", pathname === "/glossary")}
        {item(GLOSSARY_NEW, "SUGGEST A TERM", pathname === GLOSSARY_NEW)}
        {item(GLOSSARY_MINE, "MY SUGGESTIONS", pathname === GLOSSARY_MINE)}
      </div>
      {letters.length > 0 && (
        <div className="gl-rail-letters" aria-label="Jump to a letter">
          {letters.map((l) => <Link key={l} to={`/glossary#letter-${l}`} className="pix gl-letter" onClick={onNavigate}>{l}</Link>)}
        </div>
      )}
    </nav>
  );
}

export function GlossaryView({ me, onOpenRooms }: { me?: Me; onOpenRooms: () => void }) {
  const { pathname } = useLocation();
  const { slug } = useParams();
  const [title, setTitle] = useState<ReactNode>(null);
  useEffect(() => { setTitle(null); }, [pathname]);
  let body: ReactNode;
  let sub: ReactNode = null;
  if (pathname === "/glossary" || pathname === "/glossary/") body = <AllTerms key="all" me={me} />;
  else if (pathname === GLOSSARY_NEW) { body = <NewTerm key="new" />; sub = "SUGGEST A TERM"; }
  else if (pathname === GLOSSARY_MINE) { body = <Mine key="mine" />; sub = "MY SUGGESTIONS"; }
  else if (slug) { body = <TermPage key={`t-${slug}`} slug={slug} me={me} onTitle={setTitle} />; sub = title; }
  else body = <NotFound />;
  return (
    <section className="forums glossary" aria-label="Glossary">
      <header className="roomhead">
        <MenuButton onClick={onOpenRooms} />
        <span className="name pix fx-headname">{sub ? <><Link to="/glossary" className="fx-head-link">GLOSSARY</Link> · {sub}</> : "GLOSSARY"}</span>
        <span className="head-spacer" />
        {me && <NotificationBell meId={me.id} />}
      </header>
      <div className="fx-body">{body}</div>
    </section>
  );
}

function NotFound() {
  return (
    <div className="fx-notfound" role="status">
      <p className="pix">NOT FOUND</p>
      <p className="muted">There's no term at this address.</p>
      <Link className="btn pix" to="/glossary">TO THE GLOSSARY</Link>
    </div>
  );
}

// ---------------------------------------------------------------- /glossary: search and A-Z

function AllTerms({ me }: { me?: Me }) {
  const { terms, error } = useTerms();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const { hash } = useLocation();
  usePageLoading(!terms && !error);
  const hits = useMemo(() => (terms && q.trim() ? searchGlossary(terms, q) : undefined), [terms, q]);
  const groups = useMemo(() => (terms ? letterGroups(terms) : []), [terms]);
  // A letter in the rail (#letter-X): scroll to it once the list is drawn.
  useEffect(() => {
    if (!terms || !hash) return;
    document.getElementById(hash.slice(1))?.scrollIntoView({ block: "start" });
  }, [terms, hash]);
  function type(v: string) {
    setQ(v);
    const next = new URLSearchParams(params);
    if (v.trim()) next.set("q", v); else next.delete("q");
    setParams(next, { replace: true });
  }
  return (
    <div className="fx-home gl-home">
      <p className="gl-intro">
        Words people use about AI, from every corner: ML research, agent builders, companion and roleplay communities,
        prompt engineers, local-model hobbyists and product people. Each term says what it means in plain words, and what
        other communities call the same idea.
      </p>
      <form className="fx-search gl-search" role="search" onSubmit={(e: FormEvent) => e.preventDefault()}>
        <input type="search" aria-label="Search the glossary" placeholder="Look up a word, e.g. RAG" value={q}
          onChange={(e) => type(e.target.value)} maxLength={L.searchMax} autoComplete="off" />
      </form>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!terms && !error && <p className="pix muted">LOADING…</p>}
      {hits && (
        <section aria-label="Matches" className="gl-hits">
          <p className="muted small" aria-live="polite">{hits.length === 1 ? "1 term matches" : `${hits.length} terms match`}</p>
          {hits.length > 0 ? <ul className="gl-list">{hits.map((t) => <TermRow key={t.slug} t={t} />)}</ul> : (
            <div className="gl-none">
              <p>No term matches "{q.trim()}" yet.</p>
              <Link className="btn pix" to={`${GLOSSARY_NEW}?name=${encodeURIComponent(q.trim())}`}>SUGGEST IT AS A NEW TERM</Link>
            </div>
          )}
        </section>
      )}
      {terms && !hits && (
        <>
          <nav className="gl-letters" aria-label="Letters">
            {groups.map((g) => <a key={g.letter} href={`#letter-${g.letter}`} className="pix gl-letter">{g.letter}</a>)}
          </nav>
          {groups.map((g) => (
            <section key={g.letter} id={`letter-${g.letter}`} className="gl-group" aria-label={`Terms under ${g.letter}`}>
              <h2 className="pix fx-h">{g.letter}</h2>
              <ul className="gl-list">{g.terms.map((t) => <TermRow key={t.slug} t={t} />)}</ul>
            </section>
          ))}
          <p className="muted small gl-foot">
            {terms.length} terms. Missing one? <Link to={GLOSSARY_NEW}>Suggest a term</Link>. On a term's page, MY WORD FOR THIS
            tells the editors what your community calls it.
            {me?.isSiteAdmin && <> <Link to="/admin/glossary" className="pix small-link">SUGGESTIONS WAITING ▶</Link></>}
          </p>
        </>
      )}
    </div>
  );
}

function TermRow({ t }: { t: GlossaryTermSummary }) {
  return (
    <li className="gl-row" data-term={t.slug}>
      <Link to={termPath(t.slug)} className="gl-row-name">{t.name}</Link>
      {t.alsoCalled.length > 0 && <span className="muted small gl-row-also">{alsoLine(t.alsoCalled)}</span>}
      <p className="gl-row-meaning">{t.meaning}</p>
    </li>
  );
}

// ---------------------------------------------------------------- /glossary/:slug: a term

function TermPage({ slug, me, onTitle }: { slug: string; me?: Me; onTitle: (t: ReactNode) => void }) {
  const [t, setT] = useState<GlossaryTermView>();
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string>();
  const [open, setOpen] = useState<"also_called" | "fix" | null>(null);
  const [sent, setSent] = useState<GlossarySubmissionView>();
  usePageLoading(!t && !missing && !error);
  useEffect(() => {
    let live = true;
    api.glossaryTerm(slug).then((v) => { if (live) { setT(v); onTitle(v.name); } }, (e) => {
      if (!live) return;
      if (e instanceof ApiRequestError && e.status === 404) setMissing(true); else setError(refusalWords(e, "Couldn't load this term."));
    });
    return () => { live = false; };
  }, [slug]); // eslint-disable-line react-hooks/exhaustive-deps
  if (missing) return <NotFound />;
  if (error) return <p className="form-error" role="alert">{error}</p>;
  if (!t) return <p className="pix muted">LOADING…</p>;
  return (
    <article className="gl-term" data-term={t.slug}>
      {/* Wide pages (2026-12-09): from 1100 px the term reads in the left column and RELATED, who wrote it and the two
          suggestion buttons sit in a panel on the right (.gl-term-main / .gl-term-side, Glossary.css); same order below. */}
      <div className="gl-term-main">
      <Link to="/glossary" className="fx-crumb pix">◀ ALL TERMS</Link>
      <h1 className="gl-name">{t.name}</h1>
      {t.retired && <p className="tag pix fx-tag">RETIRED: ONLY EDITORS SEE IT</p>}
      <p className="gl-meaning">{t.meaning}</p>

      <section className="gl-part" aria-labelledby="gl-also">
        <h2 className="pix fx-h" id="gl-also">ALSO CALLED</h2>
        {t.alsoCalled.length ? (
          <ul className="gl-chips">
            {t.alsoCalled.map((a) => (
              <li key={a.name} className="gl-chip"><span className="gl-chip-name">{a.name}</span>{a.community && <span className="muted small gl-chip-who"> {a.community}</span>}</li>
            ))}
          </ul>
        ) : <p className="muted small">No other names yet. Does your community call it something else?</p>}
      </section>

      {t.example && (
        <section className="gl-part" aria-labelledby="gl-example">
          <h2 className="pix fx-h" id="gl-example">EXAMPLE</h2>
          <blockquote className="gl-example">{t.example}</blockquote>
        </section>
      )}

      {t.notConfused && (
        <section className="gl-part" aria-labelledby="gl-not">
          <h2 className="pix fx-h" id="gl-not">NOT TO BE CONFUSED WITH</h2>
          <p className="gl-not">{t.notConfused}</p>
        </section>
      )}
      </div>

      <div className="gl-term-side">
      {t.related.length > 0 && (
        <section className="gl-part" aria-labelledby="gl-related">
          <h2 className="pix fx-h" id="gl-related">RELATED</h2>
          <ul className="gl-related">
            {t.related.map((r) => <li key={r.slug}><Link to={termPath(r.slug)} className="gl-related-link">{r.name}</Link></li>)}
          </ul>
        </section>
      )}

      <p className="muted small gl-prov" title={timeWords(t.changedAt)}>{provenance(t)}</p>

      <div className="gl-actions">
        <button type="button" className={`btn pix${open === "also_called" ? "" : " btn-ghost"}`} aria-expanded={open === "also_called"} onClick={() => { setOpen(open === "also_called" ? null : "also_called"); setSent(undefined); }}>MY WORD FOR THIS</button>
        <button type="button" className={`btn pix${open === "fix" ? "" : " btn-ghost"}`} aria-expanded={open === "fix"} onClick={() => { setOpen(open === "fix" ? null : "fix"); setSent(undefined); }}>SUGGEST A FIX</button>
      </div>
      {sent && <p className="gl-sent" role="status">Sent. An editor reads it next; see <Link to={GLOSSARY_MINE}>my suggestions</Link> for where it stands.</p>}
      {open && me && <SuggestForm key={open} kind={open} term={t} onSent={(s) => { setSent(s); setOpen(null); }} onCancel={() => setOpen(null)} />}
      </div>
    </article>
  );
}

/** MY WORD FOR THIS (your word, your community, why) or SUGGEST A FIX (a better meaning, an example, why). */
function SuggestForm({ kind, term, onSent, onCancel }: { kind: "also_called" | "fix"; term: GlossaryTermView; onSent: (s: GlossarySubmissionView) => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [community, setCommunity] = useState("");
  const [meaning, setMeaning] = useState(kind === "fix" ? term.meaning : "");
  const [example, setExample] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      onSent(await api.suggestGlossary(kind === "also_called"
        ? { kind, term: term.slug, name, ...(community.trim() ? { community } : {}), ...(note.trim() ? { note } : {}) }
        : { kind, term: term.slug, meaning, ...(example.trim() ? { example } : {}), ...(note.trim() ? { note } : {}) }));
    } catch (err) {
      setError(refusalWords(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <form className="fx-newthread gl-form" onSubmit={send} aria-label={kind === "also_called" ? "My word for this" : "Suggest a fix"}>
      <p className="pix gl-form-h">{GLOSSARY_KIND_LABELS[kind]}: {term.name.toUpperCase()}</p>
      {kind === "also_called" ? (
        <>
          <p className="muted small">The word your community uses for this same idea. A close but different idea belongs in the note.</p>
          <label className="fx-field">Your word<input value={name} onChange={(e) => setName(e.target.value)} maxLength={L.aliasMax} required /></label>
          <label className="fx-field">Who says it (optional)<input value={community} onChange={(e) => setCommunity(e.target.value)} maxLength={L.communityMax} placeholder="e.g. companion communities, my Discord" /></label>
        </>
      ) : (
        <>
          <label className="fx-field">What it means (1-2 plain sentences)<textarea rows={4} value={meaning} onChange={(e) => setMeaning(e.target.value)} maxLength={L.meaningMax} required /></label>
          <label className="fx-field">An example sentence (optional)<input value={example} onChange={(e) => setExample(e.target.value)} maxLength={L.exampleMax} /></label>
        </>
      )}
      <label className="fx-field">A note for the editors (optional)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={L.noteMax} /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="fx-form-actions">
        <button type="submit" className="btn pix" disabled={busy}>{busy ? "SENDING…" : "SEND TO THE EDITORS"}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}

// ---------------------------------------------------------------- /glossary/new and /glossary/mine

function NewTerm() {
  const [params] = useSearchParams();
  const nav = useNavigate();
  const [name, setName] = useState(params.get("name") ?? "");
  const [meaning, setMeaning] = useState("");
  const [example, setExample] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function send(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      await api.suggestGlossary({ kind: "new_term", name, meaning, ...(example.trim() ? { example } : {}), ...(note.trim() ? { note } : {}) });
      nav(GLOSSARY_MINE);
    } catch (err) {
      setError(refusalWords(err));
      setBusy(false);
    }
  }
  return (
    <div className="fx-home gl-home">
      <form className="fx-newthread gl-form" onSubmit={send} aria-label="Suggest a new term">
        <p className="pix gl-form-h">SUGGEST A NEW TERM</p>
        <p className="muted small">An editor reads every suggestion and adds it, maybe with some edits, or says why not. Search first: the word may already be here under another name.</p>
        <label className="fx-field">The term<input value={name} onChange={(e) => setName(e.target.value)} maxLength={L.nameMax} required /></label>
        <label className="fx-field">What it means (1-2 plain sentences, for someone who doesn't program)<textarea rows={4} value={meaning} onChange={(e) => setMeaning(e.target.value)} maxLength={L.meaningMax} required /></label>
        <label className="fx-field">An example sentence (optional)<input value={example} onChange={(e) => setExample(e.target.value)} maxLength={L.exampleMax} /></label>
        <label className="fx-field">A note for the editors (optional: where you heard it, who says it)<textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={L.noteMax} /></label>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="fx-form-actions">
          <button type="submit" className="btn pix" disabled={busy}>{busy ? "SENDING…" : "SEND TO THE EDITORS"}</button>
          <Link className="btn btn-ghost pix" to="/glossary">CANCEL</Link>
        </div>
      </form>
    </div>
  );
}

function Mine() {
  const [list, setList] = useState<GlossarySubmissionView[]>();
  const [error, setError] = useState<string>();
  usePageLoading(!list && !error);
  useEffect(() => {
    let live = true;
    api.myGlossarySuggestions().then((p) => { if (live) setList(p.submissions); }, (e) => { if (live) setError(refusalWords(e)); });
    return () => { live = false; };
  }, []);
  return (
    <div className="fx-home gl-home">
      <h2 className="pix fx-h">MY SUGGESTIONS</h2>
      {error && <p className="form-error" role="alert">{error}</p>}
      {!list && !error && <p className="pix muted">LOADING…</p>}
      {list && !list.length && <p className="muted">None yet. <Link to={GLOSSARY_NEW}>Suggest a term</Link>, or say MY WORD FOR THIS on a term's page.</p>}
      {list && list.length > 0 && (
        <ul className="gl-list">
          {list.map((s) => (
            <li key={s.id} className={`gl-row gl-sub gl-${s.status}`} data-suggestion={s.id}>
              <span className="gl-sub-line">{s.status === "approved" && s.term ? <Link to={termPath(s.term.slug)}>{suggestionLine(s)}</Link> : suggestionLine(s)}</span>
              <span className={`small gl-status gl-status-${s.status}`}>{statusWords(s)}</span>
              <span className="muted small"><time dateTime={s.at} title={timeWords(s.at)}>sent {dayWords(s.at)}</time></span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
