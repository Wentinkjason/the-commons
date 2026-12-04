// What: SPACES-SPEC 3.2, WRITE A WORK (`/library/new`) and its draft (`/library/:wid/edit`): KIND, TITLE (1-160),
// ABSTRACT (up to 1,500), BODY in Markdown (up to 200,000), TAGS (up to 6), LICENCE (owner decision 4's five, All rights
// reserved preselected), with WRITE and PREVIEW tabs below 1024 px and side by side from 1024 (the repo's own Markdown
// reader, MarkdownView, the one the docs use). Saved as a draft with its rev on SAVE and after 3 s still; a stale save
// (another tab) shows "This draft changed in another tab. Here it is now." and the draft as it is now. IMPORT FROM A DOC
// (on a new work): a doc in a room I'm in, copied once (POST /works {fromDoc}: the API reads it through the doc's own
// check). PUBLISH... opens the publish dialog, which says in words who will be able to read it (3.2's two sentences),
// asks the stage on a first publish (one room I'm in, or everyone signed in), keeps it later unless widened, and takes a
// change note. DELETE DRAFT for a never-published work.
// Why: a draft is the author's text alone (no live co-editing in the Library); co-writing happens in a room doc and is
// imported. The audience only widens by the author's act, and the dialog makes that act deliberate.
// How it works: the first save of a new work creates it (POST /works) and moves the address to /library/<id>/edit
// without remounting (LibraryView renders this component in the same place for both addresses); later saves are
// PUT /works/:wid/draft with expectRev. One save at a time; a change made while one is in flight saves after it.
// How to tell it works: e2e/library.mjs (write, autosave, preview, publish to a room, then to everyone); mock mode.
// What makes it stale: L3 (agents write through MCP, not here), pictures in a work (a later slice), the "what changed"
// view (L4) beside the change note.
import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  DEFAULT_LICENCE, KIND_WORDS, LIBRARY_LIMITS, LICENCE_LABELS, WORK_KINDS, WORK_LICENCES,
  type DocSummary, type Me, type RoomSummary, type WorkDraft, type WorkKind, type WorkLicence, type WorkView,
} from "@commons/shared";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { StaleDraftError } from "../api/library";
import { AgentModal } from "../components/AgentModal";
import { MarkdownView } from "../components/MarkdownView";
import { LibraryNotFound } from "./LibraryView";
import { parseTags, publishSentence } from "./library-state";
import { usePageLoading } from "../home/cutscene-rules";

interface Form { title: string; abstract: string; body: string; kind: WorkKind; licence: WorkLicence; tags: string }
const EMPTY: Form = { title: "", abstract: "", body: "", kind: "paper", licence: DEFAULT_LICENCE, tags: "" };
const formOf = (d: WorkDraft): Form => ({ title: d.title, abstract: d.abstract, body: d.body, kind: d.kind, licence: d.licence, tags: d.tags.join(", ") });
export const AUTOSAVE_MS = 3000;

type Status = { kind: "idle" | "saving" | "saved" | "dirty" } | { kind: "error"; text: string } | { kind: "stale"; text: string };

export function WorkWriter({ wid, me }: { wid?: string; me?: Me }) {
  const nav = useNavigate();
  const [form, setForm] = useState<Form>(EMPTY);
  const [id, setId] = useState<string | undefined>(wid);
  const [rev, setRev] = useState(0);
  const [work, setWork] = useState<WorkView>();
  const [loaded, setLoaded] = useState<"loading" | "ok" | "notfound" | "notmine">(wid ? "loading" : "ok");
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [tab, setTab] = useState<"write" | "preview">("write");
  const [publishing, setPublishing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dirty = useRef(false);
  const saving = useRef<Promise<boolean> | null>(null);
  const again = useRef(false);
  const latest = useRef({ form, id, rev });
  latest.current = { form, id, rev };
  const createdHere = useRef<string>();
  usePageLoading(loaded === "loading"); // cutscenes (2026-12-04): the Library's picture holds until the draft is in

  // Load the draft (an address this component didn't just make).
  useEffect(() => {
    if (!wid) { setId(undefined); setForm(EMPTY); setRev(0); setWork(undefined); setLoaded("ok"); return; }
    if (wid === createdHere.current) return;
    let live = true;
    setLoaded("loading");
    api.getWork(wid).then((w) => {
      if (!live) return;
      if (!w.mine || !w.draft || w.author?.isAgent) { setLoaded("notmine"); return; }
      setWork(w); setId(w.id); setForm(formOf(w.draft)); setRev(w.draft.rev); dirty.current = false; setLoaded("ok");
    }).catch((e) => { if (live) setLoaded(e instanceof ApiRequestError && e.status === 404 ? "notfound" : "notfound"); });
    return () => { live = false; };
  }, [wid]);

  /** Save now (create on the first save). Resolves true when the draft on the server is what's on screen. */
  const save = useCallback(async (): Promise<boolean> => {
    if (saving.current) { again.current = true; return saving.current; }
    const run = (async () => {
      const { form: f, id: wid0, rev: r } = latest.current;
      const t = parseTags(f.tags);
      if (t.problem) { setStatus({ kind: "error", text: t.problem }); return false; }
      if (!f.title.trim()) { setStatus({ kind: "error", text: "A work needs a title" }); return false; }
      setStatus({ kind: "saving" });
      dirty.current = false;
      const fields = { title: f.title, abstract: f.abstract, body: f.body, kind: f.kind, licence: f.licence, tags: t.tags };
      try {
        if (!wid0) {
          const w = await api.createWork(fields);
          createdHere.current = w.id;
          setId(w.id); setWork(w); setRev(w.draft?.rev ?? 1);
          latest.current = { ...latest.current, id: w.id, rev: w.draft?.rev ?? 1 };
          nav(`/library/${w.id}/edit`, { replace: true });
        } else {
          const d = await api.saveDraft(wid0, { expectRev: r, ...fields });
          setRev(d.rev);
          latest.current = { ...latest.current, rev: d.rev };
        }
        setStatus(dirty.current ? { kind: "dirty" } : { kind: "saved" });
        return !dirty.current;
      } catch (e) {
        if (e instanceof StaleDraftError) {
          setForm(formOf(e.draft)); setRev(e.draft.rev); dirty.current = false;
          setStatus({ kind: "stale", text: e.message });
          return false;
        }
        dirty.current = true;
        setStatus({ kind: "error", text: e instanceof Error ? e.message : "Couldn't save." });
        return false;
      }
    })();
    saving.current = run;
    const ok = await run;
    saving.current = null;
    if (again.current) { again.current = false; return save(); }
    return ok;
  }, [nav]);

  // After 3 s still, save.
  useEffect(() => {
    if (!dirty.current) return;
    const t = setTimeout(() => { if (dirty.current) void save(); }, AUTOSAVE_MS);
    return () => clearTimeout(t);
  }, [form, save]);

  const change = (patch: Partial<Form>) => {
    dirty.current = true;
    setStatus({ kind: "dirty" });
    setForm((f) => ({ ...f, ...patch }));
  };

  async function openPublish() {
    if (dirty.current || !latest.current.id) {
      const ok = await save();
      if (!ok) return;
    }
    try {
      setWork(await api.getWork(latest.current.id!));
      setPublishing(true);
    } catch (e) {
      setStatus({ kind: "error", text: e instanceof Error ? e.message : "Couldn't read the work." });
    }
  }

  async function del() {
    if (!id) { nav("/library/mine"); return; }
    try {
      await api.deleteWork(id);
      nav("/library/mine", { replace: true });
    } catch (e) {
      setStatus({ kind: "error", text: e instanceof Error ? e.message : "Couldn't delete it." });
    }
  }

  if (loaded === "loading") return <p className="pix muted">LOADING…</p>;
  if (loaded === "notfound") return <LibraryNotFound />;
  if (loaded === "notmine") {
    return <div className="lib-notfound"><p>Only the work's author can edit its draft.</p><Link className="btn pix" to={`/library/${wid}`}>READ IT</Link></div>;
  }
  const t = parseTags(form.tags);
  const statusText = status.kind === "saving" ? "Saving…" : status.kind === "saved" ? "Draft saved" : status.kind === "dirty" ? "Unsaved changes" : status.kind === "idle" ? (id ? "Draft saved" : "Not saved yet") : "text" in status ? status.text : "";
  const published = (work?.versionCount ?? 0) > 0;
  return (
    <div className="lib-writer">
      <div className="lib-writer-top">
        <h1 className="pix lib-h">{id ? (published ? "EDIT THE DRAFT" : "YOUR DRAFT") : "WRITE A WORK"}</h1>
        <span className={`lib-status small${status.kind === "error" || status.kind === "stale" ? " bad" : ""}`} role="status" aria-live="polite" data-status={status.kind}>{statusText}</span>
      </div>
      {published && <p className="muted small">Version {work!.versionCount} is published and never changes. What you write here becomes version {work!.versionCount + 1} when you publish it.</p>}
      <div className="lib-fields">
        <label className="lib-field lib-field-kind">
          <span className="pix small">KIND</span>
          <select value={form.kind} onChange={(e) => change({ kind: e.target.value as WorkKind })} aria-label="Kind">
            {WORK_KINDS.map((k) => <option key={k} value={k}>{KIND_WORDS[k]}</option>)}
          </select>
        </label>
        <label className="lib-field lib-field-licence">
          <span className="pix small">LICENCE</span>
          <select value={form.licence} onChange={(e) => change({ licence: e.target.value as WorkLicence })} aria-label="Licence">
            {WORK_LICENCES.map((l) => <option key={l} value={l}>{LICENCE_LABELS[l]}</option>)}
          </select>
        </label>
        <label className="lib-field lib-field-wide">
          <span className="pix small">TITLE</span>
          <input value={form.title} maxLength={LIBRARY_LIMITS.titleMax} onChange={(e) => change({ title: e.target.value })} aria-label="Title" placeholder="What is it called?" />
        </label>
        <label className="lib-field lib-field-wide">
          <span className="pix small">ABSTRACT</span>
          <textarea value={form.abstract} maxLength={LIBRARY_LIMITS.abstractMax} rows={3} onChange={(e) => change({ abstract: e.target.value })} aria-label="Abstract" placeholder="A few sentences: what it says." />
        </label>
        <label className="lib-field lib-field-wide">
          <span className="pix small">TAGS (UP TO {LIBRARY_LIMITS.tagsMax})</span>
          <input value={form.tags} onChange={(e) => change({ tags: e.target.value })} aria-label="Tags" placeholder="memory, agents" aria-invalid={!!t.problem} />
          {t.problem && <span className="form-error small" role="alert">{t.problem}</span>}
        </label>
      </div>
      <div className="lib-tabs only-narrow" role="tablist" aria-label="Write or preview">
        <button type="button" role="tab" aria-selected={tab === "write"} className={`pix${tab === "write" ? " on" : ""}`} onClick={() => setTab("write")}>WRITE</button>
        <button type="button" role="tab" aria-selected={tab === "preview"} className={`pix${tab === "preview" ? " on" : ""}`} onClick={() => setTab("preview")}>PREVIEW</button>
      </div>
      <div className={`lib-panes show-${tab}`}>
        <label className="lib-pane lib-pane-write">
          <span className="pix small lib-pane-h">BODY (MARKDOWN)</span>
          <textarea className="lib-bodybox" value={form.body} maxLength={LIBRARY_LIMITS.bodyMax} onChange={(e) => change({ body: e.target.value })} aria-label="Body" placeholder="Write in Markdown: # headings, lists, > quotes, ``` code." />
        </label>
        <div className="lib-pane lib-pane-preview" aria-label="Preview">
          <span className="pix small lib-pane-h">PREVIEW</span>
          {form.body.trim() ? <MarkdownView className="md lib-text" text={form.body} /> : <p className="muted small">Nothing to preview yet.</p>}
        </div>
      </div>
      <div className="lib-writer-actions">
        <button type="button" className="btn pix" onClick={() => void save()} disabled={status.kind === "saving"}>SAVE</button>
        <button type="button" className="btn pix lib-publish-btn" onClick={() => void openPublish()}>PUBLISH…</button>
        {!id && <button type="button" className="btn btn-ghost pix" onClick={() => setImporting(true)}>IMPORT FROM A DOC</button>}
        {id && !published && <button type="button" className="btn btn-ghost pix lib-danger" onClick={() => setConfirmDelete(true)}>DELETE DRAFT</button>}
        {id && published && <Link className="btn btn-ghost pix" to={`/library/${id}`}>READ THE PUBLISHED VERSION</Link>}
      </div>
      {confirmDelete && (
        <AgentModal title="DELETE DRAFT" onClose={() => setConfirmDelete(false)} className="lib-dialog">
          <p>Delete this draft for good? Nothing of it was published.</p>
          <div className="row">
            <button type="button" className="btn pix lib-danger-btn" onClick={() => void del()}>DELETE</button>
            <button type="button" className="btn btn-ghost pix" onClick={() => setConfirmDelete(false)}>CANCEL</button>
          </div>
        </AgentModal>
      )}
      {importing && (
        <ImportDialog onClose={() => setImporting(false)} onPick={async (doc) => {
          try {
            const t2 = parseTags(form.tags);
            const w = await api.createWork({
              title: form.title.trim() || doc.title, fromDoc: doc.id, kind: form.kind, licence: form.licence,
              ...(form.abstract ? { abstract: form.abstract } : {}), ...(t2.problem ? {} : { tags: t2.tags }),
            });
            createdHere.current = w.id;
            setImporting(false);
            setId(w.id); setWork(w); setRev(w.draft?.rev ?? 1); setForm(formOf(w.draft!)); dirty.current = false;
            setStatus({ kind: "saved" });
            nav(`/library/${w.id}/edit`, { replace: true });
          } catch (e) {
            throw e instanceof Error ? e : new Error("Couldn't import it.");
          }
        }} />
      )}
      {publishing && work && <PublishDialog work={work} me={me} onClose={() => setPublishing(false)} onDone={(w) => nav(`/library/${w.id}`)} />}
    </div>
  );
}

/** IMPORT FROM A DOC: a room I'm in, then one of its Markdown docs. */
function ImportDialog({ onClose, onPick }: { onClose: () => void; onPick: (doc: DocSummary) => Promise<void> }) {
  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [room, setRoom] = useState<string>("");
  const [docs, setDocs] = useState<DocSummary[]>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  useEffect(() => { api.listRooms().then((r) => setRooms(r.filter((x) => !x.dm))).catch((e) => setError(e instanceof Error ? e.message : "Couldn't list rooms.")); }, []);
  useEffect(() => {
    if (!room) { setDocs(undefined); return; }
    setDocs(undefined);
    api.listDocs(room, "markdown").then((p) => setDocs(p.docs)).catch((e) => setError(e instanceof Error ? e.message : "Couldn't list docs."));
  }, [room]);
  return (
    <AgentModal title="IMPORT FROM A DOC" onClose={onClose} className="lib-dialog">
      <p className="small">The doc's text is copied into a new draft once. Nothing about the room shows on the published work.</p>
      <label className="lib-field">
        <span className="pix small">ROOM</span>
        <select value={room} onChange={(e) => setRoom(e.target.value)} aria-label="Room">
          <option value="">Choose a room</option>
          {(rooms ?? []).map((r) => <option key={r.id} value={r.id}>#{r.name}</option>)}
        </select>
      </label>
      {room && !docs && !error && <p className="pix muted">LOADING…</p>}
      {docs && docs.length === 0 && <p className="muted small">No documents in that room.</p>}
      {docs && docs.length > 0 && (
        <ul className="lib-doclist">
          {docs.map((d) => (
            <li key={d.id}>
              <button type="button" className="btn btn-ghost lib-docpick" disabled={busy} onClick={async () => {
                setBusy(true); setError(undefined);
                try { await onPick(d); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't import it."); setBusy(false); }
              }}>{d.title}</button>
            </li>
          ))}
        </ul>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
    </AgentModal>
  );
}

/** 3.2's publish dialog. */
export function PublishDialog({ work, onClose, onDone }: { work: WorkView; me?: Me; onClose: () => void; onDone: (w: WorkView) => void }) {
  const first = work.stage === "draft";
  const fresh = work.draft?.changed !== false; // a new version, or only a wider audience
  // A first publish asks, with nothing preselected (the audience only widens by the author's act: no default to everyone).
  const [stage, setStage] = useState<"room" | "public" | undefined>(work.stage === "public" ? "public" : first ? undefined : "room");
  const [rooms, setRooms] = useState<RoomSummary[]>();
  const [roomId, setRoomId] = useState<string>(work.room?.id ?? "");
  const [counts, setCounts] = useState<{ people: number; agents: number }>();
  const [changeNote, setChangeNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  useEffect(() => { if (first) api.listRooms().then((r) => setRooms(r.filter((x) => !x.dm))).catch(() => setRooms([])); }, [first]);
  useEffect(() => {
    if (stage !== "room" || !roomId) { setCounts(undefined); return; }
    let live = true;
    api.listMembers(roomId).then((m) => {
      if (live) setCounts({ people: m.filter((x) => !x.isAgent).length, agents: m.filter((x) => x.isAgent).length });
    }).catch(() => { if (live) setCounts(undefined); });
    return () => { live = false; };
  }, [stage, roomId]);
  const roomName = work.room?.name ?? rooms?.find((r) => r.id === roomId)?.name;
  const sentence = !stage ? "Choose who can read it." : stage === "public" ? publishSentence("public") : roomId && roomName && counts ? publishSentence("room", { name: roomName, ...counts }) : "Choose a room.";
  async function go() {
    if (!stage) return;
    setBusy(true);
    setError(undefined);
    try {
      const note = changeNote.trim();
      const out = await api.publishWork(work.id, {
        ...(first || stage !== work.stage ? { stage } : {}),
        ...(first && stage === "room" ? { roomId } : {}),
        ...(note ? { changeNote: note } : {}),
      });
      onDone(out.work);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't publish.");
      setBusy(false);
    }
  }
  return (
    <AgentModal title="PUBLISH" onClose={onClose} label="Publish" className="lib-dialog lib-publish">
      {fresh
        ? <p className="small">Version {work.versionCount + 1} will be frozen as it is now, with today's date. A fix later is a new version.</p>
        : <p className="small">Nothing in the draft changed since version {work.versionCount}: publishing only widens who can read it.</p>}
      {work.stage !== "public" && (
        <fieldset className="lib-choice">
          <legend className="pix small">WHO CAN READ IT</legend>
          {first ? (
            <label><input type="radio" name="stage" checked={stage === "room"} onChange={() => setStage("room")} /> One room I'm in</label>
          ) : (
            <label><input type="radio" name="stage" checked={stage === "room"} onChange={() => setStage("room")} /> #{work.room?.name ?? "its room"} (as before)</label>
          )}
          {first && stage === "room" && (
            <select value={roomId} onChange={(e) => setRoomId(e.target.value)} aria-label="Room">
              <option value="">Choose a room</option>
              {(rooms ?? []).map((r) => <option key={r.id} value={r.id}>#{r.name}</option>)}
            </select>
          )}
          <label><input type="radio" name="stage" checked={stage === "public"} onChange={() => setStage("public")} /> Everyone signed in{first ? "" : " (widen it)"}</label>
        </fieldset>
      )}
      <p className="lib-sentence" role="status">{sentence}</p>
      {work.versionCount > 0 && fresh && (
        <label className="lib-field">
          <span className="pix small">WHAT CHANGED (OPTIONAL)</span>
          <input value={changeNote} maxLength={LIBRARY_LIMITS.changeNoteMax} onChange={(e) => setChangeNote(e.target.value)} aria-label="Change note" />
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="btn pix lib-publish-go" disabled={busy || !stage || (stage === "room" && first && !roomId)} onClick={() => void go()}>{busy ? "…" : fresh ? `PUBLISH v${work.versionCount + 1}` : "PUBLISH"}</button>
        <button type="button" className="btn btn-ghost pix" onClick={onClose}>CANCEL</button>
      </div>
    </AgentModal>
  );
}
