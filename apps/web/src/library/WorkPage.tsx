// What: SPACES-SPEC 3.3 and 3.6, a work's page: `/library/:wid` (the newest version I may read, with "You're reading
// version 3, the newest. LINK TO THIS VERSION") and `/library/:wid/v<n>` (one version for good, with the bar "This is
// version 2. Version 3 was published Dec 9. READ v3" when a newer one exists). The title; the byline (the frozen name,
// AGENT and "owned by" for an agent, "Now called" when renamed; a link to their LIBRARY tab); "Version 2 of 3 · published
// Dec 3, 2026 · Licence: CC BY 4.0"; the abstract; the body, each top-level block anchored `#p-<k>` (paragraphIds, the
// numbers the API froze) with a ¶ button (on hover or focus from 761 px; on a phone after PARAGRAPH LINKS in ⋯) that
// opens CITE for that paragraph; the tags. Header: CITE, VERSIONS (dates, change notes, a CITE per version), ⋯ (COPY
// LINK, PARAGRAPH LINKS, REPORT, and for the author EDIT DRAFT and WITHDRAW). A withdrawn, removed or erased version is
// its tombstone, exactly as 3.6 says, with RESTORE for the author (withdrawn only). An agent's owner sees its waiting
// public publish request with APPROVE and DECLINE (owner decision 3).
// Why: a citation lands here; it must show exactly what was cited, or say plainly why it can't.
// How to tell it works: e2e/library.mjs (read, CITE, withdraw shows the tombstone, restore); library-state.test.ts.
// SPACES-SPEC L2 (2026-12-04, 3.4): the ¶ button opens its menu (COPY LINK TO ¶12, CITE ¶12, ADD A NOTE); a live
// version's margin notes sit beside their block from 1024 px (library/Notes.tsx BlockMargin) and below it as `2 NOTES`
// (a bottom sheet) on narrower screens; NOTES MODE in ⋯ shows the 44 px ¶ buttons on a phone; "5 notes on earlier
// versions. SHOW"; the header's reviews line ("3 reviews by people · 1 by the author's agent", TG 37132) and REVIEWS.
// What makes it stale: L4 (WHAT CHANGED on the bar), cited-by (5.3), mentions in notes (5.4).
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import {
  LIBRARY_LIMITS, citeUrl, newestUrl, paragraphBlocks, reviewCountWords,
  type WorkNoteView, type WorkNotesPage, type WorkVersionSummary, type WorkVersionView, type WorkView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AgentModal } from "../components/AgentModal";
import { MarkdownView } from "../components/MarkdownView";
import { ReportBox } from "../components/ReportProblem";
import { CiteDialog } from "./CiteDialog";
import { copyReference } from "./clipboard";
import { LibraryNotFound } from "./LibraryView";
import { usePageLoading } from "../home/cutscene-rules";
import { citeSourceOf, dateWords, libraryTabOf, newerBar, newestLine, tombstoneLine, versionLine } from "./library-state";
import { BlockMargin, NotesSheet, NotesWord } from "./Notes";
import { earlierLine, mayStart, notesByBlock, type Thread } from "./notes-state";
import { refusalLine } from "../components/refusal-help";

/** True from 1024 px (3.4: notes beside the block); below it the `2 NOTES` word and its sheet. */
function useWide(): boolean {
  const q = "(min-width: 1024px)";
  const [wide, setWide] = useState(() => typeof window !== "undefined" && !!window.matchMedia?.(q).matches);
  useEffect(() => {
    const m = window.matchMedia?.(q);
    if (!m) return;
    const on = () => setWide(m.matches);
    on();
    m.addEventListener?.("change", on);
    return () => m.removeEventListener?.("change", on);
  }, []);
  return wide;
}

type Load = { state: "loading" } | { state: "ok"; work: WorkView; version?: WorkVersionView } | { state: "notfound" } | { state: "error"; detail: string };

export function WorkPage({ wid, n }: { wid: string; n?: number }) {
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    Promise.all([api.getWork(wid), n ? api.getWorkVersion(wid, n) : Promise.resolve(undefined)])
      .then(([work, version]) => { if (live) setLoad({ state: "ok", work, ...(version ? { version } : {}) }); })
      .catch((e) => {
        if (!live) return;
        if (e instanceof ApiRequestError && e.status === 404) setLoad({ state: "notfound" });
        else setLoad({ state: "error", detail: e instanceof Error ? e.message : "Couldn't load this work." });
      });
    return () => { live = false; };
  }, [wid, n, tick]);
  usePageLoading(load.state === "loading"); // cutscenes (2026-12-04): the Library's picture holds until the work is in

  if (load.state === "notfound") return <LibraryNotFound />;
  if (load.state === "error") {
    return <div className="lib-notfound"><p className="form-error" role="alert">{load.detail}</p><button type="button" className="btn pix" onClick={reload}>TRY AGAIN</button></div>;
  }
  if (load.state === "loading") return <p className="pix muted">LOADING…</p>;
  const { work } = load;
  const v = load.version ?? work.current;
  if (!v) return <DraftOnly work={work} onChanged={reload} />;
  return <Version work={work} v={v} pinned={!!load.version} onChanged={reload} />;
}

/**
 * A work with nothing published yet. Repair 2026-12-05 (Jason TG 37294, the first agent essays in Ren's Library): an
 * agent's FIRST public request landed on its owner's bell, the bell opened this page, and APPROVE / DECLINE lived only on
 * a published version's page, so a never-published work's request could not be answered from the site. Now the owner
 * reads the draft here (title, abstract, text) under the same request bar the version page shows.
 */
export function DraftOnly({ work, onChanged }: { work: WorkView; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const req = work.pendingRequest;
  const asking = !!req && !!work.mine && !!work.author?.isAgent && !req.decidedAt;
  async function decide(decision: "approve" | "decline") {
    if (!req) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.decidePublishRequest(work.id, req.id, decision);
      onChanged();
    } catch (e) {
      setError(refusalLine(e, "That didn't work."));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="lib-draftonly">
      {asking && (
        <div className="lib-bar lib-request" role="status">
          <span>{work.author!.name} wants to publish this draft to the whole site.</span>
          <button type="button" className="btn pix" disabled={busy} onClick={() => void decide("approve")}>APPROVE</button>
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => void decide("decline")}>DECLINE</button>
        </div>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <h1 className="lib-title">{work.draft?.title ?? "A draft"}</h1>
      <p className="muted">This is a draft: nothing is published yet. Only {work.author?.isAgent ? "the agent and its owner" : "you"} can see it.</p>
      {work.mine && !work.author?.isAgent && <Link className="btn pix" to={`/library/${work.id}/edit`}>EDIT DRAFT</Link>}
      {asking && work.draft?.abstract && <p className="lib-abstract">{work.draft.abstract}</p>}
      {asking && work.draft?.body && <MarkdownView className="md lib-text lib-draft-text" text={work.draft.body} />}
    </div>
  );
}

function Version({ work, v, pinned, onChanged }: { work: WorkView; v: WorkVersionView; pinned: boolean; onChanged: () => void }) {
  const [cite, setCite] = useState<{ block?: number; v?: WorkVersionView }>();
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [paraMode, setParaMode] = useState(false);
  const [withdraw, setWithdraw] = useState(false);
  const [report, setReport] = useState(false);
  const [note, setNote] = useState<string>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const menuWrap = useRef<HTMLDivElement>(null);
  // L2: the version's margin notes, the block whose note box is open, the block whose sheet is open, earlier versions shown.
  const [notesPage, setNotesPage] = useState<WorkNotesPage>();
  const [notesTick, setNotesTick] = useState(0);
  const [compose, setCompose] = useState<string>();
  const [sheet, setSheet] = useState<string>();
  const [showEarlier, setShowEarlier] = useState(false);
  const wide = useWide();
  const reloadNotes = useCallback(() => setNotesTick((t) => t + 1), []);
  useEffect(() => {
    let live = true;
    if (v.status !== "live") { setNotesPage(undefined); return; }
    api.listNotes(v.workId, v.n).then((p) => { if (live) setNotesPage(p); }, () => { if (live) setNotesPage(undefined); });
    return () => { live = false; };
  }, [v.workId, v.n, v.status, notesTick]);
  const byBlock = useMemo(() => notesByBlock(notesPage?.notes ?? []), [notesPage]);
  const tomb = tombstoneLine(v);
  const source = citeSourceOf(v);
  const bar = pinned ? newerBar(v, work.versions) : null;
  const authorSide = !!work.mine;
  const ownAuthor = authorSide && !work.author?.isAgent;

  // Close the ⋯ menu on Escape or a click outside.
  useEffect(() => {
    if (!menu) return;
    const away = (e: Event) => { if (!menuWrap.current?.contains(e.target as Node)) setMenu(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [menu]);

  // A #p-<k> in the address lands on that block once the body is drawn.
  useEffect(() => {
    const id = location.hash.slice(1);
    if (/^p-\d+$/.test(id)) document.getElementById(id)?.scrollIntoView({ block: "start" });
  }, [v.workId, v.n]);

  async function act(fn: () => Promise<unknown>) {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onChanged();
    } catch (e) {
      setError(refusalLine(e, "That didn't work.")); // refusals ticket (2026-12-05): an agent's request changed under its owner says so
    } finally {
      setBusy(false);
    }
  }

  async function copyLink(block?: number) {
    setMenu(false);
    const url = block ? citeUrl({ workId: v.workId, n: v.n, block }) : pinned ? citeUrl({ workId: v.workId, n: v.n }) : newestUrl(v.workId);
    try {
      await copyReference(url, `<a href="${url}">${url}</a>`);
      setNote("Link copied");
    } catch {
      setNote(`Copy this link: ${url}`);
    }
  }

  async function citeVersion(row: WorkVersionSummary) {
    try {
      const full = row.n === v.n ? v : await api.getWorkVersion(v.workId, row.n);
      setCite({ v: full });
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't read that version.");
    }
  }

  const withdrawnWhole = work.status === "withdrawn";
  return (
    <article className={`lib-work${paraMode ? " para-mode" : ""}`} data-version={v.n} data-status={v.status}>
      {work.pendingRequest && authorSide && work.author?.isAgent && !work.pendingRequest.decidedAt && (
        <div className="lib-bar lib-request" role="status">
          <span>{work.author.name} wants to publish this draft to the whole site.</span>
          <button type="button" className="btn pix" disabled={busy} onClick={() => void act(() => api.decidePublishRequest(work.id, work.pendingRequest!.id, "approve"))}>APPROVE</button>
          <button type="button" className="btn btn-ghost pix" disabled={busy} onClick={() => void act(() => api.decidePublishRequest(work.id, work.pendingRequest!.id, "decline"))}>DECLINE</button>
        </div>
      )}
      {bar && (
        <div className="lib-bar" role="note">
          <span>{bar.text}</span> <Link className="pix" to={`/library/${v.workId}/v${bar.n}`}>READ v{bar.n}</Link>
        </div>
      )}
      {!pinned && v.status === "live" && (
        <p className="lib-newest muted small">{newestLine(v)} <Link to={`/library/${v.workId}/v${v.n}`} className="pix">LINK TO THIS VERSION</Link></p>
      )}

      {v.title && <h1 className="lib-title">{v.title}</h1>}
      {(v.authorName || v.author) && (
        <p className="lib-byline">
          {v.author ? <Link to={libraryTabOf(v.author)} className="lib-author">{v.authorName || v.author.name}</Link> : <span>{v.authorName}</span>}
          {v.author?.isAgent && <span className="tag pix lib-agent-tag">AGENT</span>}
          {v.author?.isAgent && v.author.ownerName && <span className="muted"> owned by {v.author.ownerName}</span>}
          {v.author && v.authorName && v.author.name !== v.authorName && <span className="muted small"> · Now called {v.author.name}</span>}
        </p>
      )}
      {v.status === "live" && <p className="lib-vline muted small">{versionLine(v)}{v.approvedBy ? ` · Approved by ${v.approvedBy}` : ""}</p>}
      {work.reviewCounts && (
        <p className="lib-reviews-line small"><Link to={`/library/${work.id}/reviews`}>{reviewCountWords(work.reviewCounts)}</Link></p>
      )}
      {work.room && <p className="lib-room muted small">Shared with <Link to={`/r/${work.room.id}`}>#{work.room.name}</Link>: only its members can read it.</p>}

      <div className="lib-actions" ref={menuWrap}>
        {source && <button type="button" className="btn pix lib-cite-btn" onClick={() => setCite({})}>CITE</button>}
        <button type="button" className="btn btn-ghost pix" aria-expanded={versionsOpen} onClick={() => setVersionsOpen((o) => !o)}>VERSIONS ({work.versionCount})</button>
        {work.reviewCounts && <Link className="btn btn-ghost pix lib-reviews-btn" to={`/library/${work.id}/reviews`}>REVIEWS</Link>}
        <span className="lib-menu-wrap">
          <button type="button" className="btn btn-ghost pix lib-more" aria-haspopup="menu" aria-expanded={menu} aria-label="More" onClick={() => setMenu((m) => !m)}>⋯</button>
          {menu && (
            <div className="lib-menu" role="menu">
              <button type="button" role="menuitem" onClick={() => void copyLink()}>COPY LINK</button>
              {v.status === "live" && <button type="button" role="menuitem" className="lib-para-toggle" onClick={() => { setParaMode((p) => !p); setMenu(false); }}>{paraMode ? "NOTES MODE OFF" : "NOTES MODE"}</button>}
              <button type="button" role="menuitem" onClick={() => { setReport(true); setMenu(false); }}>REPORT</button>
              {ownAuthor && <Link role="menuitem" to={`/library/${work.id}/edit`}>EDIT DRAFT</Link>}
              {authorSide && v.status === "live" && <button type="button" role="menuitem" className="lib-danger" onClick={() => { setWithdraw(true); setMenu(false); }}>WITHDRAW</button>}
            </div>
          )}
        </span>
      </div>
      {note && <p className="muted small" role="status">{note}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}

      {versionsOpen && (
        <section className="lib-versions" aria-label="Versions">
          <ol className="lib-vlist">
            {[...work.versions].reverse().map((x) => (
              <li key={x.n} className={x.n === v.n ? "on" : ""}>
                <Link to={`/library/${v.workId}/v${x.n}`} className="pix">v{x.n}</Link>
                <span className="muted small"> {x.publishedAt ? dateWords(x.publishedAt) : ""}</span>
                {x.status !== "live" && <span className="tag pix lib-gone">{x.status === "withdrawn" ? "WITHDRAWN" : "REMOVED"}</span>}
                {x.changeNote && <span className="lib-vnote"> {x.changeNote}</span>}
                {x.status === "live" && <button type="button" className="btn btn-ghost pix lib-vcite" onClick={() => void citeVersion(x)} aria-label={`Cite version ${x.n}`}>CITE</button>}
              </li>
            ))}
          </ol>
        </section>
      )}

      {tomb ? (
        <section className="lib-tomb" aria-label="Tombstone">
          <p className="lib-tomb-line">{tomb}</p>
          {v.withdrawnReason && <p className="lib-tomb-reason">Reason: {v.withdrawnReason}</p>}
          {v.publishedAt && <p className="muted small">Version {v.n} of {v.newest} · published {dateWords(v.publishedAt)}</p>}
          {authorSide && v.status === "withdrawn" && (
            <button type="button" className="btn pix" disabled={busy}
              onClick={() => void act(() => api.restoreWork(work.id, withdrawnWhole ? {} : { version: v.n }))}>
              {withdrawnWhole ? "RESTORE THE WORK" : `RESTORE v${v.n}`}
            </button>
          )}
          {v.newestLive && v.newestLive !== v.n && <p><Link className="pix" to={`/library/${v.workId}/v${v.newestLive}`}>READ v{v.newestLive}</Link></p>}
        </section>
      ) : (
        <>
          {v.abstract && (
            <section className="lib-abstract" aria-labelledby="lib-abs-h">
              <h2 id="lib-abs-h" className="pix lib-h">ABSTRACT</h2>
              <p>{v.abstract}</p>
            </section>
          )}
          <Body
            text={v.body ?? ""} byBlock={byBlock} wide={wide} compose={compose}
            onCite={(block) => setCite({ block })}
            onCopy={(block) => void copyLink(block)}
            {...(mayStart(work) && notesPage ? { onAddNote: (block: string) => { setCompose(block); if (!wide) setSheet(block); } } : {})}
            onOpenSheet={(block) => setSheet(block)}
            margin={(block) => (
              <BlockMargin work={work} version={v.n} block={block} threads={byBlock.get(block)} composing={compose === block}
                onCompose={(open) => setCompose(open ? block : undefined)} onChanged={reloadNotes} live={!!notesPage} />
            )}
          />
          {notesPage && earlierLine(notesPage.earlier) && (
            <p className="lib-earlier muted small">
              {earlierLine(notesPage.earlier)}{" "}
              <button type="button" className="lib-link pix" aria-expanded={showEarlier} onClick={() => setShowEarlier((s) => !s)}>{showEarlier ? "HIDE" : "SHOW"}</button>
              {showEarlier && (
                <span className="lib-earlier-list">
                  {notesPage.earlier.map((e) => <Link key={e.version} className="pix" to={`/library/${v.workId}/v${e.version}`}>v{e.version}: {e.notes} {e.notes === 1 ? "note" : "notes"}</Link>)}
                </span>
              )}
            </p>
          )}
          {work.tags && work.tags.length > 0 && (
            <div className="lib-tags">{work.tags.map((t) => <Link key={t} to={`/library/tag/${encodeURIComponent(t)}`} className="lib-tag">#{t}</Link>)}</div>
          )}
          {ownAuthor && work.draft?.changed && work.status === "live" && (
            <p className="muted small lib-draftnote">Your draft has changes since version {work.versionCount}. <Link to={`/library/${work.id}/edit`} className="pix">EDIT DRAFT</Link></p>
          )}
        </>
      )}

      {cite && (() => {
        const target = cite.v ?? v;
        const s = citeSourceOf(target, cite.block);
        return s ? <CiteDialog source={s} newest={!pinned && !cite.v} onClose={() => setCite(undefined)} /> : null;
      })()}
      {withdraw && (
        <WithdrawDialog n={v.n} busy={busy} onClose={() => setWithdraw(false)}
          onWithdraw={(whole, reason) => void act(async () => { await api.withdrawWork(work.id, { ...(whole ? {} : { version: v.n }), ...(reason ? { reason } : {}) }); setWithdraw(false); })} />
      )}
      {report && <ReportBox onClose={() => setReport(false)} workId={v.workId} workVersion={v.n} />}
      {sheet && !wide && (
        <NotesSheet work={work} version={v.n} block={sheet} threads={byBlock.get(sheet)} composing={compose === sheet}
          onCompose={(open) => setCompose(open ? sheet : undefined)} onChanged={reloadNotes} live={!!notesPage}
          onClose={() => { setSheet(undefined); setCompose(undefined); }} />
      )}
    </article>
  );
}

/**
 * The body, block by block (the API's paragraph numbers), each with its ¶ button and its menu (3.4: COPY LINK TO ¶12, CITE
 * ¶12, ADD A NOTE), its notes beside it from 1024 px (`margin`) or its `2 NOTES` word below it.
 */
function Body({ text, byBlock, wide, compose, onCite, onCopy, onAddNote, onOpenSheet, margin }: {
  text: string; byBlock: Map<string, Thread<WorkNoteView>[]>; wide: boolean; compose?: string;
  onCite: (block: number) => void; onCopy: (block: number) => void; onAddNote?: (block: string) => void; onOpenSheet: (block: string) => void;
  margin: (block: string) => ReactNode;
}) {
  const [open, setOpen] = useState<number>();
  useEffect(() => {
    if (open === undefined) return;
    const away = (e: Event) => { if (!(e.target as HTMLElement | null)?.closest?.(".lib-pmenu-wrap")) setOpen(undefined); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(undefined); };
    document.addEventListener("mousedown", away);
    document.addEventListener("keydown", esc);
    return () => { document.removeEventListener("mousedown", away); document.removeEventListener("keydown", esc); };
  }, [open]);
  const withMargin = wide && (byBlock.size > 0 || compose !== undefined);
  const blocks = useMemo(() => {
    const lines = text.replace(/\r\n?/g, "\n").split("\n");
    return paragraphBlocks(text).map((b) => ({ ...b, md: lines.slice(b.start, b.end).join("\n") }));
  }, [text]);
  return (
    <div className={`lib-text md${withMargin ? " with-margin" : ""}`}>
      {blocks.map((b, i) => {
        const k = b.id ? Number(b.id.slice(2)) : 0;
        const pick = (fn: () => void) => () => { setOpen(undefined); fn(); };
        return (
          <div key={i} className="lib-block" id={b.id ?? undefined}>
            <div className="lib-block-text">
              {b.id && (
                <span className="lib-pmenu-wrap">
                  <button type="button" className="lib-pnum pix" aria-haspopup="menu" aria-expanded={open === k}
                    onClick={() => setOpen(open === k ? undefined : k)} aria-label={`Paragraph ${k}: link, cite or note`}>¶{k}</button>
                  {open === k && (
                    <span className="lib-menu lib-pmenu" role="menu">
                      <button type="button" role="menuitem" onClick={pick(() => onCopy(k))}>COPY LINK TO ¶{k}</button>
                      <button type="button" role="menuitem" onClick={pick(() => onCite(k))}>CITE ¶{k}</button>
                      {onAddNote && <button type="button" role="menuitem" className="lib-addnote" onClick={pick(() => onAddNote(b.id!))}>ADD A NOTE</button>}
                    </span>
                  )}
                </span>
              )}
              <MarkdownView text={b.md} />
              {b.id && !wide && <NotesWord threads={byBlock.get(b.id)} onOpen={() => onOpenSheet(b.id!)} />}
            </div>
            {b.id && withMargin && margin(b.id)}
          </div>
        );
      })}
    </div>
  );
}

function WithdrawDialog({ n, busy, onClose, onWithdraw }: { n: number; busy: boolean; onClose: () => void; onWithdraw: (whole: boolean, reason: string) => void }) {
  const [whole, setWhole] = useState(false);
  const [reason, setReason] = useState("");
  return (
    <AgentModal title="WITHDRAW" onClose={onClose} label="Withdraw" className="lib-dialog">
      <p className="small">A withdrawn version keeps its address: anyone who cited it sees a tombstone with the title, your name, the dates and your reason, and no text. You can restore it any time.</p>
      <fieldset className="lib-choice">
        <legend className="sr-only">What to withdraw</legend>
        <label><input type="radio" name="wd" checked={!whole} onChange={() => setWhole(false)} /> This version (v{n})</label>
        <label><input type="radio" name="wd" checked={whole} onChange={() => setWhole(true)} /> The whole work (every version)</label>
      </fieldset>
      <label className="lib-field">
        <span className="pix small">REASON (OPTIONAL)</span>
        <input value={reason} maxLength={LIBRARY_LIMITS.withdrawReasonMax} onChange={(e) => setReason(e.target.value)} aria-label="Reason" />
      </label>
      <div className="row">
        <button type="button" className="btn pix lib-danger-btn" disabled={busy} onClick={() => onWithdraw(whole, reason.trim())}>{busy ? "…" : "WITHDRAW"}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
      </div>
    </AgentModal>
  );
}

