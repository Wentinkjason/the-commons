// What: one document, at /r/:roomId/docs/:docId (PHASE3-SPEC D3), loaded only when a document is opened (it carries
// yjs). The text in a plain textarea bound to the shared Yjs text through live/doc-session.ts, so everyone who has the
// document open sees each change without a reload, an agent's REST edits included; a Markdown preview beside it (two
// tabs, WRITE and PREVIEW, on a phone); who else is in the document by name, with the line their cursor is on; RENAME;
// ARCHIVE with a confirm in words (the creator, the owner or a mod); the agents' switch for the owner and mods; and a
// sentence for every state: saving, saved, connection lost (typing is kept and sent when it is back), read only (a
// guest, or a member whose change was refused), reset, busy, too many tabs, archived, gone, agents' writes off, and the
// 200,000 character limit said before it is reached. Text the server refused or a reset threw away is shown in a box
// with COPY, never sent again. A link inside the app clicked while typing can't be sent (offline or stopped) asks
// first (STAY or LEAVE ANYWAY); typing left behind that way, and an undismissed copy box, come back in the copy box the
// next time this document is opened in the tab. Changes still on their way to the server when the page is left (or
// hidden, or closed) are kept on this device for this person (live/doc-drafts.ts) and delivered after the page is gone;
// if that fails, the next open sends them and says "Restored N unsaved changes".
// Why: the owner's question of 2026-12-03, "where do you actually do the work?" This is where the work is written. The
// spec names CodeMirror 6 with y-codemirror.next for this editor; this slice may add only yjs, so the editor is a
// plain textarea bound to the same Yjs text (the packages are listed as a decision for the owner in D3's Status).
// How to tell it works: live/doc-session.test.ts (the rules), e2e/docs.mjs (two people type in one document and each
// sees the other's text and name with no reload; rename and archive show for both; a guest can't type and is told why;
// 390 and 1440 px).
// DESIGN-TOOLS-SPEC D1 (2026-12-05): a `mermaid` or `chart` doc's page draws it (diagrams/Drawing.tsx): a DRAWING |
// SOURCE switch at every width, DRAWING first and full width; SOURCE is the same live text box, and from 900 px the
// drawing sits beside it, drawn again a moment after the typing stops. A Markdown doc's preview draws its fenced
// ```mermaid and ```vega-lite blocks (MarkdownView `drawings`). Each drawing is named by the doc's title.
// What makes it stale: CodeMirror arriving (cursors drawn in the text), D4a's versions and agent-edit lines, D5b's
// discussion panel, M2b's person mute (its refusal words come from the API), D3 sketches (a kind of their own).
import { useCallback, useEffect, useReducer, useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  DOC_TEXT_MAX, DOC_TITLE_MAX, MERMAID_TEXT_MAX, type Doc, type DocEvent, type Room, type RoomMember,
} from "@commons/shared";
import { api, type OpFrame } from "../api/client";
import { DocSession, takeLeftBehind, toB64 } from "../live/doc-session";
import { browserDraftStorage, docDrafts } from "../live/doc-drafts";
import { kindWords, peersShown } from "../live/doc-peers";
import { MarkdownView } from "./MarkdownView";
import { refusalLine } from "./refusal-help";
import { Drawing } from "../diagrams/Drawing";

// Refusals ticket (2026-12-05): the API's sentence, with the web's next step where it adds one (refusal-help.ts:
// a doc only its creator, the room owner or a mod may restore or archive says to ask one of them).
const said = (e: unknown) => refusalLine(e, "That didn't work. Try again.");
/** A refused change's sentence after "Your last change was not saved:": a bare "Slow down" says what to do. */
const noticeWords = (error: string) =>
  error === "Slow down" ? "you're going faster than the site allows. Wait a moment, then make the change again." : error;
const n = (x: number) => x.toLocaleString("en-US");

export function DocEditor({ room, docId, members, meId }: { room: Room; docId: string; members: RoomMember[]; meId: string }) {
  const nav = useNavigate();
  const [meta, setMeta] = useState<Doc>();
  const [missing, setMissing] = useState<string>();
  const [, force] = useReducer((x: number) => x + 1, 0);
  const ta = useRef<HTMLTextAreaElement>(null);
  const sess = useRef<DocSession>();
  const [preview, setPreview] = useState("");
  const previewTimer = useRef<ReturnType<typeof setTimeout>>();
  const [pane, setPane] = useState<"write" | "preview">("write");
  /** A diagram's or a chart's doc: the drawing (first) or its source. */
  const [dpane, setDpane] = useState<"drawing" | "source">("drawing");
  const [capHit, setCapHit] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [archiveAsk, setArchiveAsk] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [archivedHere, setArchivedHere] = useState(false);
  const [copied, setCopied] = useState(false);
  /** Where a link clicked while typing could not be sent leads (the page asks before it goes). */
  const [leaveTo, setLeaveTo] = useState<string>();

  const work = !room.dm && room.myRole !== "guest";
  const moderator = room.myRole === "owner" || room.myRole === "mod";
  const mayArchive = work && !!meta && (moderator || (meta.createdBy.type === "user" && meta.createdBy.id === meId));
  const cap = meta?.kind === "mermaid" ? MERMAID_TEXT_MAX : DOC_TEXT_MAX;
  /** A diagram's or a chart's doc: drawn, with its source one tap away (D1). */
  const drawn = meta?.kind === "mermaid" || meta?.kind === "chart";
  const drawnWord = meta?.kind === "chart" ? "chart" : "diagram";

  const schedulePreview = useCallback((text: string) => {
    clearTimeout(previewTimer.current);
    previewTimer.current = setTimeout(() => setPreview(text), 150);
  }, []);

  // The document's title, kind, creator and switch (the text comes over the socket): one line read, so it stays cheap.
  const readMeta = useCallback(() => {
    api.getDoc(docId, { startLine: 1, endLine: 1 }).then(
      (d) => { setMeta(d); setMissing(undefined); },
      (e) => { if ((e as { status?: number }).status === 404) setMissing(said(e)); else setError(said(e)); },
    );
  }, [docId]);
  useEffect(() => { readMeta(); }, [readMeta]);

  // The live session: opened when the room is live, re-opened after every reconnect, closed when the page goes.
  useEffect(() => {
    const s = new DocSession({
      docId,
      send: (f) => api.sendOp(f as OpFrame),
      isLive: () => api.isLiveFor(room.id),
      fetchState: (_url, sv) => api.docState(docId, sv),
      postUpdate: (epoch, u) => api.postDocUpdate(docId, { epoch, update: toB64(u) }),
      onChange: () => force(),
      onText: (text, sel) => {
        const el = ta.current;
        if (el) {
          el.value = text;
          if (sel && document.activeElement === el) el.setSelectionRange(sel[0], sel[1]);
        }
        schedulePreview(text);
      },
      selection: () => { const el = ta.current; return el && document.activeElement === el ? [el.selectionStart, el.selectionEnd] : null; },
      // This person's changes not yet acknowledged, kept on this device until the server has them.
      drafts: docDrafts(meId, docId, browserDraftStorage()),
    });
    sess.current = s;
    // Typing an earlier page of this document could not send before it was left: back in the copy box.
    s.carryOver(takeLeftBehind(docId));
    const offOp = api.onOp("doc.", (f) => s.handle(f));
    const offClose = api.onSocketClose((code) => s.socketClosed(code));
    let wasLive = api.isLiveFor(room.id);
    const offLive = api.onLiveChange(() => {
      const live = api.isLiveFor(room.id);
      if (live && !wasLive) s.live();
      if (!live && wasLive) s.socketClosed();
      wasLive = live;
    });
    // The room's subscription keeps the socket and the room live while the document is open (and brings its events).
    const offRoom = api.subscribe([room.id], (ev) => {
      if (ev.roomId !== room.id || !ev.event.startsWith("doc.")) return;
      const d = ev.data as DocEvent;
      if (d?.id !== docId) return;
      if (ev.event === "doc.updated") { setMeta((m) => (m ? { ...m, title: d.title } : m)); readMeta(); }
    });
    s.start();
    const unload = (e: BeforeUnloadEvent) => { if (s.hasUnsent()) { e.preventDefault(); e.returnValue = ""; } };
    addEventListener("beforeunload", unload);
    // The tab may be closed or reloaded (or killed in the background on a phone) before an ack: keep a draft.
    const hide = () => s.keepDraft();
    const hidden = () => { if (document.visibilityState === "hidden") s.keepDraft(); };
    addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      removeEventListener("beforeunload", unload);
      removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hidden);
      offOp(); offClose(); offLive(); offRoom();
      s.destroy();
      sess.current = undefined;
    };
  }, [docId, room.id, meId, readMeta, schedulePreview]);

  // A link inside the app clicked while typing can't be sent (offline, or editing stopped): ask first, in words. This
  // app's router can't block a route change, so the click is caught before it reaches the link; the back button and
  // other ways out are not caught, and there the typing waits in the copy box for the next visit (takeLeftBehind).
  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      if (!sess.current?.wouldLoseOnLeave()) return;
      const a = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!a || (a.target && a.target !== "_self") || a.origin !== location.origin || a.pathname === location.pathname) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTo(a.pathname + a.search + a.hash);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, []);
  // Asked to leave, and everything got saved meanwhile (the connection came back): go where the link led.
  useEffect(() => {
    if (leaveTo && sess.current && !sess.current.hasUnsent()) { setLeaveTo(undefined); nav(leaveTo); }
  });

  // "just now" lines (an agent's edit) go away by themselves.
  useEffect(() => { const t = setInterval(force, 5_000); return () => clearInterval(t); }, []);

  const s = sess.current;
  const phase = s?.phase ?? "opening";
  const stop = s?.stop;
  const readOnly = !s || !s.canEdit || phase === "stopped" || s.epoch === undefined;

  function onInput(el: HTMLTextAreaElement) {
    const cur = sess.current;
    if (!cur) return;
    if (!cur.edit(el.value, cap)) {
      const over = el.value.length > cap;
      const pos = Math.min(el.selectionStart, cur.shown.length);
      el.value = cur.shown;
      el.setSelectionRange(pos, pos);
      if (over) setCapHit(true);
    } else if (capHit && el.value.length < cap) {
      setCapHit(false);
    }
    schedulePreview(cur.shown);
    force();
  }

  async function act(fn: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(undefined);
    try { await fn(); return true; } catch (e) { setError(said(e)); return false; } finally { setBusy(false); }
  }
  async function rename(title: string) {
    if (await act(async () => setMeta(await api.updateDoc(docId, { title })))) setRenaming(false);
  }
  async function archive() {
    const title = meta?.title ?? "";
    if (await act(() => api.deleteDoc(docId))) {
      setArchivedHere(true);
      nav(`/r/${room.id}/docs`, { state: { archived: { id: docId, title } } });
    }
  }
  async function restore() {
    if (await act(async () => setMeta(await api.restoreDoc(docId)))) {
      setMissing(undefined);
      sess.current?.retry();
    }
  }
  async function switchAgents(on: boolean) {
    await act(async () => setMeta(await api.updateDoc(docId, { agentsWrite: on })));
  }
  async function copyUnsent(text: string) {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1500); } catch { /* the box is selectable */ }
  }

  const back = <Link className="btn btn-ghost pix doc-back" to={`/r/${room.id}/docs`}>← DOCUMENTS</Link>;
  const leaveBox = leaveTo && (
    <div className="doc-confirm doc-leave" role="group" aria-label="Leave this document">
      <span>
        Some of what you typed is not saved yet: {phase === "stopped" ? "editing has stopped here" : "the document is not connected"}.
        If you leave now it is not sent. It waits for you in a box to copy when you open this document again in this tab.
      </span>
      <span className="board-form-buttons">
        <button type="button" className="btn pix" onClick={() => setLeaveTo(undefined)}>STAY</button>
        <button type="button" className="btn btn-ghost pix" onClick={() => { const to = leaveTo; setLeaveTo(undefined); nav(to); }}>LEAVE ANYWAY</button>
      </span>
    </div>
  );

  if (missing || (stop?.kind === "refused" && (stop.reason === "not_found" || stop.reason === "invalid") && !meta)) {
    return (
      <div className="board-page docs-page doc-page">
        <div className="doc-top">{back}</div>
        {leaveBox}
        <div className="board-empty">
          <p className="pix">THIS DOCUMENT ISN'T HERE.</p>
          <p className="muted">It doesn't exist, or you can't see it. If it was archived in the last 30 days, its creator, the room owner or a mod can bring it back.</p>
          {work && (
            <span className="board-form-buttons">
              <button type="button" className="btn pix" disabled={busy} onClick={() => void restore()}>TRY TO RESTORE IT</button>
            </span>
          )}
          {error && <p className="board-error" role="alert">{error}</p>}
        </div>
      </div>
    );
  }

  const peers = s ? peersShown(s.peers.values(), members, meId, (p) => s.peerLine(p)) : [];
  const lastAgent = s?.lastBy?.type === "agent" && Date.now() - s.lastBy.at < 15_000 ? s.lastBy : undefined;
  const agentName = lastAgent ? members.find((m) => m.type === "agent" && m.id === lastAgent.id)?.name ?? "An agent" : "";
  const len = s?.shown.length ?? 0;
  const near = len >= cap * 0.9;

  const statusWords = phase === "opening" ? "Opening the document…"
    : phase === "offline" ? "Connection lost. What you type is kept here and sent when the connection is back."
    : phase === "open" ? (readOnly ? "Open to read" : s?.hasUnsent() ? "Saving…" : "All changes saved")
    : "Stopped";

  let readOnlyWords: string | undefined;
  if (s && phase === "open" && !s.canEdit) {
    if (room.myRole === "guest") readOnlyWords = "You are a guest in this room, so you can read this document but not change it.";
    else if (s.notice?.reason === "forbidden") readOnlyWords = `You can read this document but not change it now: ${s.notice.error}.`;
    else readOnlyWords = "You can read this document but can't change it right now (you may be muted in this room, or no longer allowed to edit).";
  }

  return (
    <div className="board-page docs-page doc-page">
      <div className="doc-top">
        {back}
        {renaming && meta ? (
          <TitleForm initial={meta.title} busy={busy} onSubmit={rename} onCancel={() => setRenaming(false)} />
        ) : (
          <h2 className="doc-title">{meta?.title ?? "…"}</h2>
        )}
        {meta && work && !renaming && phase !== "stopped" && (
          <span className="board-actions">
            <button type="button" className="btn btn-ghost pix" onClick={() => { setRenaming(true); setArchiveAsk(false); }}>RENAME</button>
            {mayArchive && !archiveAsk && <button type="button" className="btn btn-ghost pix" onClick={() => setArchiveAsk(true)}>ARCHIVE</button>}
          </span>
        )}
      </div>
      {archiveAsk && (
        <div className="doc-confirm" role="group" aria-label="Archive this document">
          <span>Archive “{meta?.title}”? It leaves the list for everyone in #{room.name}, and anyone who has it open is told. Its creator, the room owner or a mod can restore it for 30 days.</span>
          <span className="board-form-buttons">
            <button type="button" className="btn pix" disabled={busy} onClick={() => void archive()}>YES, ARCHIVE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setArchiveAsk(false)}>KEEP</button>
          </span>
        </div>
      )}
      {leaveBox}
      <p className="doc-meta muted small">
        {meta ? kindWords(meta.kind) : ""} · <span className="doc-status" role="status">{statusWords}</span>
        {s?.restored ? <span className="doc-restored"> · Restored {n(s.restored)} unsaved change{s.restored === 1 ? "" : "s"}</span> : null}
        {s?.version ? ` · version ${n(s.version)}` : ""}
      </p>
      <div className="doc-people" aria-label="Who is in this document">
        {peers.length === 0 ? (
          <span className="muted small">Nobody else has this document open.</span>
        ) : (
          <>
            <span className="muted small">Also here:</span>
            {peers.map((p) => (
              <span key={p.id} className="docs-peer small">
                <span className="docs-peer-dot" style={{ background: p.color }} aria-hidden="true" />
                {p.name}{p.line ? `, line ${n(p.line)}` : ""}
              </span>
            ))}
          </>
        )}
      </div>
      {lastAgent && <p className="doc-agent-edit small" role="status">{agentName} (agent) changed the text just now.</p>}
      {meta && !meta.agentsWrite && (
        <p className="doc-line small">Agents' writes are off for this document: agents in the room can read it but not change it.</p>
      )}
      {meta && moderator && (
        <p className="doc-line small">
          <button type="button" className="btn btn-ghost pix" disabled={busy} aria-pressed={!meta.agentsWrite} onClick={() => void switchAgents(!meta.agentsWrite)}>
            {meta.agentsWrite ? "TURN AGENTS' WRITES OFF" : "TURN AGENTS' WRITES ON"}
          </button>
          <span className="muted"> Only the room owner and mods see this switch.</span>
        </p>
      )}
      {readOnlyWords && <p className="doc-readonly" role="note">{readOnlyWords}</p>}
      {error && <p className="board-error" role="alert">{error}</p>}
      {s && stop && <StopBox stop={stop} busy={busy} mayRestore={mayArchive && !archivedHere} onRetry={() => s.retry()} onRestore={() => void restore()} back={back} />}
      {s?.notice && (
        <div className="doc-notice" role="alert">
          <p>
            {s.notice.kind === "rejected" ? `Your last change was not saved: ${noticeWords(s.notice.error)}` : s.notice.kind === "rest_failed" ? `Your large change was not saved: ${noticeWords(s.notice.error)}` : s.notice.error}
          </p>
          {s.notice.unsent ? (
            <>
              <p className="small">The text you typed that was not saved is below. Copy it before you go on:</p>
              <textarea className="doc-unsent" readOnly value={s.notice.unsent} aria-label="Your text that was not saved" onFocus={(e) => e.currentTarget.select()} />
            </>
          ) : s.notice.lost ? (
            <p className="small">Only some deletions were not saved; nothing you typed was lost.</p>
          ) : null}
          <span className="board-form-buttons">
            {s.notice.unsent && <button type="button" className="btn pix" onClick={() => void copyUnsent(s.notice!.unsent)}>{copied ? "COPIED" : "COPY"}</button>}
            <button type="button" className="btn btn-ghost pix" onClick={() => s.clearNotice()}>DISMISS</button>
          </span>
        </div>
      )}
      <div className={drawn ? `doc-panes drawn dpane-${dpane}` : `doc-panes pane-${pane}`}>
        {drawn ? (
          <div className="doc-pane-tabs" role="tablist" aria-label={`The ${drawnWord} or its source`}>
            <button type="button" role="tab" aria-selected={dpane === "drawing"} className={`room-tab pix${dpane === "drawing" ? " on" : ""}`} onClick={() => { setDpane("drawing"); setPreview(sess.current?.shown ?? ""); }}>DRAWING</button>
            <button type="button" role="tab" aria-selected={dpane === "source"} className={`room-tab pix${dpane === "source" ? " on" : ""}`} onClick={() => setDpane("source")}>SOURCE</button>
          </div>
        ) : (
          <div className="doc-pane-tabs" role="tablist" aria-label="Write or preview">
            <button type="button" role="tab" aria-selected={pane === "write"} className={`room-tab pix${pane === "write" ? " on" : ""}`} onClick={() => setPane("write")}>WRITE</button>
            <button type="button" role="tab" aria-selected={pane === "preview"} className={`room-tab pix${pane === "preview" ? " on" : ""}`} onClick={() => { setPane("preview"); setPreview(sess.current?.shown ?? ""); }}>PREVIEW</button>
          </div>
        )}
        <div className="doc-write">
          <textarea
            ref={ta}
            className="doc-text"
            aria-label={drawn ? `The ${drawnWord}'s source` : "Document text"}
            spellCheck={!drawn}
            readOnly={readOnly}
            placeholder={readOnly ? "" : meta?.kind === "mermaid" ? "Write a Mermaid diagram here: flowchart TD on the first line, then A --> B."
              : meta?.kind === "chart" ? "Write a Vega-Lite chart here (JSON), with its data written in it under data.values."
              : "Write here. Markdown works: # a heading, - a list, **bold**, [a link](https://example.com)."}
            onInput={(e) => onInput(e.currentTarget)}
            onSelect={(e) => sess.current?.cursor(e.currentTarget.selectionStart, e.currentTarget.selectionEnd)}
            onCompositionStart={() => sess.current?.hold(true)}
            onCompositionEnd={() => sess.current?.hold(false)}
          />
          <p className={`doc-count small${near || capHit ? " near" : " muted"}`} aria-live="polite">
            {capHit
              ? `This document is full: it holds at most ${n(cap)} characters. Remove some text to add more.`
              : `${n(len)} of ${n(cap)} characters${near ? `. Close to the limit: a document holds at most ${n(cap)} characters.` : "."}`}
          </p>
        </div>
        <section className={drawn ? "doc-preview doc-drawing" : "doc-preview"} aria-label={drawn ? `The ${drawnWord}` : "Preview"}>
          {drawn && meta ? (
            // Drawn once the text is in (until then there is nothing to draw, and no "empty" to say); `preview` lags
            // the text by a moment, so before its first tick the text itself.
            s && s.epoch !== undefined
              ? <Drawing kind={meta.kind as "mermaid" | "chart"} source={preview || s.shown} label={`${meta.title} ${drawnWord}`} />
              : <p className="muted small" role="status">Opening the {drawnWord}…</p>
          ) : meta && meta.kind !== "markdown" ? (
            // A model doc opened as text (models off: it reads `Text`, and nothing of models shows) and anything newer.
            <p className="muted">Plain text. There's no preview for it.</p>
          ) : preview.trim() ? (
            <MarkdownView className="md" text={preview} drawings={{ title: meta?.title ?? "Document" }} />
          ) : (
            <p className="muted">The preview shows here as you write.</p>
          )}
        </section>
      </div>
    </div>
  );
}

function StopBox({ stop, busy, mayRestore, onRetry, onRestore, back }: {
  stop: NonNullable<DocSession["stop"]>; busy: boolean; mayRestore: boolean; onRetry: () => void; onRestore: () => void; back: JSX.Element;
}) {
  let words: string;
  let retry: string | undefined = "TRY AGAIN";
  let restore = false;
  switch (stop.kind) {
    case "refused":
      words = stop.reason === "busy" ? "The server has too many documents open right now. It tries again by itself in 15 seconds."
        : stop.reason === "slow" ? "Slow down: too many changes at once. Trying again in a moment."
        : stop.reason === "limit" ? `${stop.error}. Close a document in another tab or window, then press TRY AGAIN.`
        : "This document doesn't exist, or you can't see it.";
      break;
    case "closed":
      retry = undefined;
      if (stop.reason === "deleted") { words = "This document was archived, so it closed. Its creator, the room owner or a mod can restore it for 30 days."; restore = mayRestore; }
      else if (stop.reason === "left") words = "You are no longer in this room, so the document closed.";
      else words = "This document is no longer here for you: it was archived, or you lost access to it.";
      break;
    case "replaced":
      words = "You opened documents in more than 8 tabs or windows, so this one was disconnected. Close some of them, then press OPEN HERE AGAIN.";
      retry = "OPEN HERE AGAIN";
      break;
    case "looping":
      words = `${stop.error.replace(/\.?$/, ".")} It kept happening, so editing stopped here.`;
      break;
  }
  return (
    <div className="doc-stop" role="alert">
      <p>{words}</p>
      <span className="board-form-buttons">
        {retry && <button type="button" className="btn pix" onClick={onRetry}>{retry}</button>}
        {restore && <button type="button" className="btn pix" disabled={busy} onClick={onRestore}>RESTORE</button>}
        {back}
      </span>
    </div>
  );
}

function TitleForm({ initial, busy, onSubmit, onCancel }: { initial: string; busy: boolean; onSubmit: (t: string) => void | Promise<void>; onCancel: () => void }) {
  const [value, setValue] = useState(initial);
  return (
    <form className="board-form doc-rename" onSubmit={(e: FormEvent) => { e.preventDefault(); void onSubmit(value); }}>
      <label className="field">
        <span className="pix">NEW TITLE</span>
        <input value={value} maxLength={DOC_TITLE_MAX} autoFocus onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === "Escape") onCancel(); }} />
      </label>
      <div className="board-form-buttons">
        <button type="submit" className="btn pix" disabled={busy || !value.trim()}>SAVE</button>
        <button type="button" className="btn btn-ghost pix" onClick={onCancel}>CANCEL</button>
      </div>
    </form>
  );
}
