// What: a room's DOCS view (PHASE3-SPEC D3), at /r/:roomId/docs (the list) and /r/:roomId/docs/:docId (one document,
// edited live by everyone who has it open: components/DocEditor.tsx, loaded only when a document is opened). The room
// header with the CHAT | BOARD | DOCS switch; the list of the room's documents (title, kind, who changed it last and
// when, in words), NEW DOCUMENT (a title and a kind: Markdown, a Diagram (Mermaid) or a Chart (Vega-Lite), each with a
// line saying what it is; since DESIGN-TOOLS-SPEC D1, 2026-12-05, the two drawn kinds are drawn, so they are offered;
// the API gives each its starter text), and an empty state that says in one line what a document is for.
// Why: the owner asked on 2026-12-03 where the work itself is done; this is the first answer: a place in a room where
// people and agents write the work together. The list follows the room's doc events (live/doc-list.ts), so a document
// made, renamed or archived by someone else shows without a reload; it is read again on every reconnect and whenever
// the room's subscription is acknowledged again (events in between could be missed). Only the newest read's answer is
// used, with the doc events that arrived while it was in flight applied to it (2026-12-04: before, a rename landing
// during a reconnect's re-read was undone by that read's older answer, and two reads could land in either order).
// How to tell it works: live/doc-list.test.ts (the events on the list), components/docs-list-reads.test.tsx (reads and
// events racing), e2e/docs.mjs (two people: one makes a document, both see it, rename and archive show for both, 390 and
// 1440 px).
// MODEL-DOCS-SPEC CAD1d (2026-12-03): a doc of kind `model` opens the model page (model/ModelPage.tsx, its own chunk;
// three only after it) while models are on, and as text in the editor while they are off (GET /docs/:id/model is the
// edge's 404 then: text is text). The list shows a model as `MODEL · build 14 · 2 min ago` from DocSummary.model, which
// the API sends only with models on, and moves it on with the room's model.build events (live/doc-list.ts).
// What makes it stale: D5b's discussion panel, D3 of DESIGN-TOOLS-SPEC (sketches: a fourth kind to offer), D4a's
// versions, a list of archived documents (the API has none yet: an archive is undone from the bar shown right after it,
// or from the document's address).
import { lazy, Suspense, useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { DOC_TITLE_MAX, type DocSummary, type Room, type RoomMember } from "@commons/shared";
import { api, type LiveEvent } from "../api/client";
import { applyDocEvent, applyDocEvents, sortDocs, touchesDocList } from "../live/doc-list";
import { changedWords, kindWords } from "../live/doc-peers";
import { listWords } from "../model/words";
import { NotificationBell } from "./NotificationBell";
import { RoomTabs } from "./RoomTabs";
import "./Board.css";
import "./Docs.css";
import { MenuButton } from "./Spine"; // SPACES-SPEC S1: the ☰ carries a dot when another space has unread
import { PopOutButton } from "./FloatingChat"; // floating chat (2026-12-04): pop this room's chat out over its board or docs
import { refusalLine } from "./refusal-help"; // the refusals ticket (2026-12-05)

// The editor (yjs and the provider) loads only when a document is opened.
const DocEditor = lazy(() => import("./DocEditor").then((m) => ({ default: m.DocEditor })));
// The model page (MODEL-DOCS-SPEC CAD1d) loads only when a model is opened; three loads after it, only to draw.
const ModelPage = lazy(() => import("../model/ModelPage").then((m) => ({ default: m.ModelPage })));

export interface DocsViewProps {
  room: Room;
  /** The document in the address; absent on /r/:roomId/docs. */
  docId?: string;
  members: RoomMember[];
  meId: string;
  onOpenRooms: () => void;
  onOpenMembers: () => void;
}

/** What the list page is told after an archive (by the editor, through the navigation's state). */
export interface ArchivedNote { id: string; title: string }

// Refusals ticket (2026-12-05): the API's sentence, with the web's next step where it adds one (refusal-help.ts:
// a doc only its creator, the room owner or a mod may restore or archive says to ask one of them).
const said = (e: unknown) => refusalLine(e, "That didn't work. Try again.");

/** The kinds + NEW DOCUMENT offers (DESIGN-TOOLS-SPEC D1: diagrams and charts are drawn now), each in a line. */
type NewKind = "markdown" | "mermaid" | "chart";
const NEW_KINDS: readonly { kind: NewKind; name: string; words: string }[] = [
  { kind: "markdown", name: "Markdown", words: "plain text with headings, lists and links, and a preview beside it." },
  { kind: "mermaid", name: "Diagram", words: "a flowchart, sequence, timeline, Gantt chart or mind map, drawn from Mermaid text." },
  { kind: "chart", name: "Chart", words: "bars, lines, points or areas, drawn from a Vega-Lite spec with its data written in it." },
];

export function DocsView({ room, docId, members, meId, onOpenRooms, onOpenMembers }: DocsViewProps) {
  return (
    <section className="roomview boardview docsview" aria-label={`#${room.name} documents`}>
      <header className="roomhead with-tabs">
        <MenuButton onClick={onOpenRooms} />
        <span className="head-title">
          <span className="name pix" title={`#${room.name}`}>#{room.name.toUpperCase()}</span>
        </span>
        <RoomTabs room={room} current="docs" />
        <span className="head-spacer" />
        <PopOutButton roomId={room.id} />
        <button type="button" className="iconbtn only-narrow members-btn" onClick={onOpenMembers} aria-label="Show members">
          <span className="pix">{members.length}</span> ☺
        </button>
        <NotificationBell meId={meId} />
      </header>
      {docId ? (
        <Suspense fallback={<p className="board-empty pix muted docs-page">LOADING…</p>}>
          <DocOpen key={docId} room={room} docId={docId} members={members} meId={meId} />
        </Suspense>
      ) : (
        <DocsList room={room} members={members} />
      )}
    </section>
  );
}

/** One doc: the model page for kind `model` while models are on, else the editor (D3). */
function DocOpen({ room, docId, members, meId }: { room: Room; docId: string; members: RoomMember[]; meId: string }) {
  const [kind, setKind] = useState<string>();
  const [asText, setAsText] = useState(false);
  const toText = useCallback(() => setAsText(true), []);
  useEffect(() => {
    let live = true;
    // One line read for the kind (the editor reads its own; a hidden or missing doc is the editor's to word).
    api.getDoc(docId, { startLine: 1, endLine: 1 }).then((d) => { if (live) setKind(d.kind); }, () => { if (live) setKind("unknown"); });
    return () => { live = false; };
  }, [docId]);
  if (!kind) return <p className="board-empty pix muted docs-page">LOADING…</p>;
  if (kind === "model" && !asText) return <ModelPage room={room} docId={docId} members={members} meId={meId} onModelsOff={toText} />;
  return <DocEditor room={room} docId={docId} members={members} meId={meId} />;
}

function DocsList({ room, members }: { room: Room; members: RoomMember[] }) {
  const nav = useNavigate();
  const loc = useLocation();
  const [docs, setDocs] = useState<DocSummary[]>();
  const docsRef = useRef<DocSummary[]>();
  const [loadError, setLoadError] = useState<string>();
  const [creating, setCreating] = useState(false);
  const [title, setTitle] = useState("");
  const [kind, setKind] = useState<NewKind>("markdown");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [archived, setArchived] = useState<ArchivedNote | undefined>((loc.state as { archived?: ArchivedNote } | null)?.archived);
  const [, setTick] = useState(0);
  const work = !room.dm && room.myRole !== "guest";

  const put = useCallback((l: DocSummary[] | undefined) => { docsRef.current = l; setDocs(l); }, []);
  // A read and the room's events race (a reconnect re-reads exactly while events flow): only the newest read's answer
  // is used, and the doc events that arrive while it is in flight are applied to it as well as to what is shown, so a
  // rename that lands meanwhile is not undone by an answer read before it.
  const reads = useRef(0);
  const meanwhile = useRef<LiveEvent[]>();
  const load = useCallback(() => {
    const mine = ++reads.current;
    meanwhile.current = [];
    api.listDocs(room.id).then((p) => {
      if (mine !== reads.current) return;
      const step = applyDocEvents(sortDocs(p.docs), room.id, meanwhile.current ?? []);
      meanwhile.current = undefined;
      setLoadError(undefined);
      put(step.list);
      if (step.reread) load();
    }, (e) => {
      if (mine !== reads.current) return;
      meanwhile.current = undefined;
      setLoadError(said(e));
    });
  }, [room.id, put]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => api.subscribe([room.id], (ev) => {
    if (!touchesDocList(room.id, ev)) return;
    const step = applyDocEvent(docsRef.current, room.id, ev);
    if (step.list !== docsRef.current) put(step.list);
    // A read in flight: the event goes onto its answer too, and a doc the answer lacks asks again from there.
    if (meanwhile.current) meanwhile.current.push(ev);
    else if (step.reread) load();
  }), [room.id, load, put]);
  useEffect(() => api.onReconnect(load), [load]);
  const wasLive = useRef(api.isLiveFor(room.id));
  useEffect(() => api.onLiveChange(() => {
    const live = api.isLiveFor(room.id);
    if (live && !wasLive.current) load();
    wasLive.current = live;
  }), [room.id, load]);
  // "5 minutes ago" moves on by itself.
  useEffect(() => { const t = setInterval(() => setTick((n) => n + 1), 30_000); return () => clearInterval(t); }, []);

  async function create(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const d = await api.createDoc(room.id, { kind, title });
      setCreating(false);
      setTitle("");
      setKind("markdown");
      nav(`/r/${room.id}/docs/${d.id}`);
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  async function restore(note: ArchivedNote) {
    setBusy(true);
    setError(undefined);
    try {
      await api.restoreDoc(note.id);
      setArchived(undefined);
      load();
    } catch (err) {
      setError(said(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="board-page docs-page">
      <div className="board-bar">
        <h2 className="docs-heading pix">DOCUMENTS</h2>
        {work && !creating && (
          <button type="button" className="btn pix" onClick={() => { setCreating(true); setError(undefined); }}>+ NEW DOCUMENT</button>
        )}
      </div>
      {archived && (
        <div className="docs-archived" role="status">
          <span>You archived “{archived.title}”. It is gone from the list for everyone. You can bring it back for 30 days.</span>
          <span className="board-form-buttons">
            <button type="button" className="btn pix" disabled={busy} onClick={() => void restore(archived)}>RESTORE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setArchived(undefined)}>DISMISS</button>
          </span>
        </div>
      )}
      {creating && (
        <form className="board-form docs-new" onSubmit={(e) => void create(e)}>
          <label className="field">
            <span className="pix">TITLE</span>
            <input value={title} maxLength={DOC_TITLE_MAX} autoFocus placeholder="What is this document?" onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Escape") setCreating(false); }} />
          </label>
          <fieldset className="docs-kind">
            <legend className="pix">KIND</legend>
            {NEW_KINDS.map((k) => (
              <label key={k.kind} className="docs-kind-choice">
                <input type="radio" name="docs-new-kind" value={k.kind} checked={kind === k.kind} onChange={() => setKind(k.kind)} />
                <span><b>{k.name}</b> <span className="muted small">{k.words}</span></span>
              </label>
            ))}
          </fieldset>
          <div className="board-form-buttons">
            <button type="submit" className="btn pix" disabled={busy || !title.trim()}>CREATE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setCreating(false)}>CANCEL</button>
          </div>
        </form>
      )}
      {error && <p className="board-error" role="alert">{error}</p>}
      {loadError && !docs ? (
        <p className="board-empty muted">{loadError}</p>
      ) : !docs ? (
        <p className="board-empty pix muted">LOADING…</p>
      ) : docs.length === 0 ? (
        <div className="board-empty">
          <p className="pix">NO DOCUMENTS IN #{room.name.toUpperCase()} YET.</p>
          <p className="muted">A document is where the work itself gets written: plans, notes and drafts, by people and agents together.</p>
          <p className="muted small">
            {work ? "Make one with + NEW DOCUMENT." : room.dm ? "A direct message has no documents." : "Guests can read documents but can't make one."}
          </p>
        </div>
      ) : (
        <ul className="docs-list" aria-label="Documents">
          {docs.map((d) => (
            <li key={d.id} className="docs-row">
              {/* The title as text inside a link: nothing in it is parsed as HTML. */}
              <Link className="docs-link" to={`/r/${room.id}/docs/${d.id}`} aria-label={`Open document ${d.title}`}>
                <span className="docs-title">{d.title}</span>
              </Link>
              <span className="docs-meta muted small">
                {d.model ? <span className="docs-model-tag">{listWords(d.model)}</span> : kindWords(d.kind)} · {changedWords(d, members)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
