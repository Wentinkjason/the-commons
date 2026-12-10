// What: the picture viewer (UPLOADS-SPEC F1g): a full-screen dialog over the room with focus kept inside; Esc, CLOSE and
// the phone's back button close it; "2 / 4"; swipe and the arrow keys (and ‹ › buttons) move between that message's
// pictures; pinch, and a double tap for 2x; the description; "from Sam · today 3:14 PM"; "Everyone in #room can see
// this." The menu: DOWNLOAD (saves picture-<first 8 hex of the id>; the extension is the answer's, never the view's),
// DESCRIBE (mine, inside its 15 minutes), REMOVE (mine, or a mod's on someone else's), SOMETHING WRONG? (the report box
// with this picture). Also here: the remove dialog, the same words for everyone whether or not a report exists ("Remove
// this picture? ... unless the site's admin has been asked to look at it." REMOVE / REMOVE NOW (NO UNDO) / CANCEL; a
// mod's adds "Why? ..." and REMOVE AND REPORT TO THE SITE'S ADMIN), and the describe sheet.
// Why: F1g "The viewer" and "Removing". It shows the stored picture (the content address), never only the thumbnail.
// How to tell it works: e2e/files.mjs (opens, "2 / 3", the arrows move, Esc closes, DOWNLOAD saves a file, REMOVE and its
// undo; every button on screen at 344 to 1440); attach/feed-rules.test.ts for the words; picture-viewer-history.test.tsx
// for the history entry (taken back on every close, never by a back() that would leave a page the app moved to).
// What makes it stale: F1i (an animated GIF plays only here), F2 (files that aren't pictures open elsewhere).
import { isRemovedFile, type FileView, type LiveFileView, type RemoveFileRequest } from "@commons/shared";
import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { api } from "../api/client";
import {
  CANCEL, REMOVE, REMOVE_AND_REPORT, REMOVE_NOW, REMOVE_QUESTION, REMOVE_WHY, canDescribe, downloadName, pictureAlt, reasonProblem,
  removeRights, viewerCount, viewerFrom, viewerWhoSees,
} from "../attach/feed-rules";
import { ALT_HELP, ALT_TITLE } from "../attach/attach-rules";
import { FILE_LIMITS } from "@commons/shared";
import "./Pictures.css";

export interface ViewerProps {
  /** The message's pictures, removed ones included (the viewer walks the live ones). */
  attachments: FileView[];
  fileId: string;
  authorName: string;
  postedAt: string;
  room: { name: string; dm?: boolean; dmWithName?: string; myRole?: string };
  meId: string;
  onClose(): void;
  onShow(fileId: string): void;
  /** An answer about one picture (a description saved). */
  onFile(f: FileView): void;
  /** REMOVE went through (the viewer closes; the room shows the undo). */
  onRemoved(fileId: string, req: RemoveFileRequest): void;
  onReport(fileId: string): void;
  /**
   * 2026-12-10, a forum post's pictures: the who-sees line in place of the room's, and no DESCRIBE or REMOVE (a post's
   * picture changes through an edit of the post; SOMETHING WRONG? reports the post).
   */
  forum?: { whoSees: string };
}

/**
 * Viewers mounted now, and our history entry's token while it is ours to take back (one entry however many mounts).
 * The emoji picker's sheet's way (card #18): closing takes the entry back with history.back() only while it is still
 * on top. If the app moved to another page meanwhile, back() would take the person off that page, so the spent entry
 * is left and passed over instead (one Back from the new page lands on it and goes straight on).
 */
let viewers = 0;
let entry: string | undefined;
const stateToken = () => (history.state as { commonsViewer?: unknown } | null)?.commonsViewer;
function passOver(token: string) {
  const onPop = () => {
    if (stateToken() !== token) return;
    removeEventListener("popstate", onPop);
    history.back();
  };
  addEventListener("popstate", onPop);
}
function pushEntry() {
  if (entry !== undefined && stateToken() === entry) return;
  entry = `v${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  history.pushState({ ...(history.state ?? {}), commonsViewer: entry }, "");
}
/** After the last viewer closes: take the entry back if it is on top, or pass over it later. */
function dropEntry() {
  if (viewers || entry === undefined) return;
  const token = entry;
  entry = undefined;
  if (stateToken() === token) history.back();
  else passOver(token);
}

const focusables = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("button:not([disabled]), a[href], textarea, input, [tabindex]:not([tabindex='-1'])")].filter((e) => e.offsetParent !== null || e === document.activeElement);

export function PictureViewer(p: ViewerProps) {
  const live = p.attachments.filter((f): f is LiveFileView => !isRemovedFile(f));
  const index = Math.max(0, live.findIndex((f) => f.id === p.fileId));
  const f = live[index];
  const box = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [sheet, setSheet] = useState<"remove" | "describe" | undefined>();
  const sheetOpen = useRef(false);
  sheetOpen.current = !!sheet;
  const props = useRef(p);
  props.current = p;
  const titleId = useId();

  // The phone's back button: an entry of our own while open; going back off it closes. CLOSE and Esc take that entry
  // back while it is on top (a moment later, so React's dev double mount reuses the entry instead of going back and
  // closing itself).
  useEffect(() => {
    const back = document.activeElement as HTMLElement | null;
    closeBtn.current?.focus();
    viewers++;
    pushEntry();
    const onPop = () => { if (entry === undefined || stateToken() === entry) return; entry = undefined; props.current.onClose(); };
    addEventListener("popstate", onPop);
    return () => {
      viewers--;
      removeEventListener("popstate", onPop);
      setTimeout(dropEntry, 0);
      back?.focus?.();
    };
  }, []);

  const go = (d: number) => {
    const n = live.length;
    if (n < 2) return;
    p.onShow(live[(index + d + n) % n].id);
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (sheetOpen.current) return; // the sheet on top answers its own keys
      if (e.key === "Escape") { e.preventDefault(); props.current.onClose(); }
      else if (e.key === "ArrowRight") go(1);
      else if (e.key === "ArrowLeft") go(-1);
      else if (e.key === "Tab" && box.current) {
        const list = focusables(box.current);
        if (!list.length) return;
        const first = list[0]; const last = list[list.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
        else if (!box.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }); // every render: `go` reads the current index

  if (!f) return null;
  const mine = f.uploader.type === "user" && f.uploader.id === p.meId;
  const rights = p.forum ? { canRemove: false, mod: false } : removeRights(f, p.meId, p.room.myRole, p.room.dm);
  const describable = !p.forum && canDescribe(mine, p.postedAt);
  const alt = pictureAlt(f.alt, p.authorName);

  return createPortal(
    <div className="viewer-scrim">
      <div className="viewer" role="dialog" aria-modal="true" aria-labelledby={titleId} ref={box} tabIndex={-1}>
        <div className="viewer-top">
          <span className="viewer-count pix" id={titleId} aria-label={`Picture ${index + 1} of ${live.length}`}>{viewerCount(index, live.length)}</span>
          <span className="head-spacer" />
          <button type="button" className="btn pix viewer-close" ref={closeBtn} onClick={p.onClose}>CLOSE</button>
        </div>
        <Stage key={f.id} f={f} alt={alt} onSwipe={go} />
        {live.length > 1 && (
          <>
            <button type="button" className="viewer-nav prev" onClick={() => go(-1)} aria-label="Previous picture">‹</button>
            <button type="button" className="viewer-nav next" onClick={() => go(1)} aria-label="Next picture">›</button>
          </>
        )}
        <div className="viewer-foot">
          {f.alt && <p className="viewer-alt">{f.alt}</p>}
          <p className="viewer-meta muted">{viewerFrom(p.authorName, p.postedAt)}</p>
          <p className="viewer-meta muted">{p.forum ? p.forum.whoSees : viewerWhoSees(p.room)}</p>
          <div className="viewer-actions" role="group" aria-label="Picture actions">
            <a className="btn pix" href={api.fileUrl(f.id, "content", { download: true })} download={downloadName(f.id)}>DOWNLOAD</a>
            {describable && <button type="button" className="btn pix" onClick={() => setSheet("describe")}>DESCRIBE</button>}
            {rights.canRemove && <button type="button" className="btn pix pic-danger" onClick={() => setSheet("remove")}>REMOVE</button>}
            <button type="button" className="btn btn-ghost pix" onClick={() => p.onReport(f.id)}>SOMETHING WRONG?</button>
          </div>
        </div>
      </div>
      {sheet === "remove" && (
        <RemovePictureDialog fileId={f.id} mod={rights.mod} onClose={() => setSheet(undefined)}
          onRemoved={(req) => { setSheet(undefined); p.onRemoved(f.id, req); }} />
      )}
      {sheet === "describe" && (
        <DescribeSheet f={f} onClose={() => setSheet(undefined)} onSaved={(v) => { setSheet(undefined); p.onFile(v); }} />
      )}
    </div>,
    document.body,
  );
}

/** The picture: pinch and a double tap zoom (1x to 4x), a drag pans a zoomed picture, a swipe moves to the next. */
function Stage({ f, alt, onSwipe }: { f: LiveFileView; alt: string; onSwipe: (d: number) => void }) {
  const [zoom, setZoom] = useState({ s: 1, x: 0, y: 0 });
  const pts = useRef(new Map<number, { x: number; y: number }>());
  const start = useRef<{ dist: number; s: number; x: number; y: number; px: number; py: number } | null>(null);
  const lastTap = useRef<{ at: number; x: number; y: number } | null>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  const down = (e: ReactPointerEvent) => {
    (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const list = [...pts.current.values()];
    const z = zoomRef.current;
    start.current = list.length >= 2
      ? { dist: Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y) || 1, s: z.s, x: z.x, y: z.y, px: 0, py: 0 }
      : { dist: 0, s: z.s, x: z.x, y: z.y, px: e.clientX, py: e.clientY };
  };
  const move = (e: ReactPointerEvent) => {
    if (!pts.current.has(e.pointerId) || !start.current) return;
    pts.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const list = [...pts.current.values()];
    const st = start.current;
    if (list.length >= 2 && st.dist) {
      const d = Math.hypot(list[0].x - list[1].x, list[0].y - list[1].y);
      const s = Math.min(4, Math.max(1, (st.s * d) / st.dist));
      setZoom({ s, x: s === 1 ? 0 : st.x, y: s === 1 ? 0 : st.y });
    } else if (zoomRef.current.s > 1) {
      setZoom({ s: zoomRef.current.s, x: st.x + (e.clientX - st.px), y: st.y + (e.clientY - st.py) });
    }
  };
  const up = (e: ReactPointerEvent) => {
    const st = start.current;
    const was = pts.current.size;
    pts.current.delete(e.pointerId);
    if (was > 1) { start.current = null; return; }
    start.current = null;
    if (!st) return;
    const dx = e.clientX - st.px; const dy = e.clientY - st.py;
    const moved = Math.hypot(dx, dy);
    if (zoomRef.current.s === 1 && Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) { onSwipe(dx < 0 ? 1 : -1); return; }
    if (moved < 12) {
      const t = Date.now();
      const l = lastTap.current;
      if (l && t - l.at < 320 && Math.hypot(e.clientX - l.x, e.clientY - l.y) < 30) {
        lastTap.current = null;
        setZoom((z) => (z.s > 1 ? { s: 1, x: 0, y: 0 } : { s: 2, x: 0, y: 0 }));
      } else lastTap.current = { at: t, x: e.clientX, y: e.clientY };
    }
  };
  return (
    <div className={`viewer-stage${zoom.s > 1 ? " is-zoomed" : ""}`} onPointerDown={down} onPointerMove={move} onPointerUp={up}
      onPointerCancel={(e) => { pts.current.delete(e.pointerId); start.current = null; }}>
      <img src={api.fileUrl(f.id, "content")} alt={alt} draggable={false} decoding="async"
        style={{ transform: `translate(${zoom.x}px, ${zoom.y}px) scale(${zoom.s})` }} />
    </div>
  );
}

/**
 * REMOVE: the same words for everyone, reported or not. A mod's (someone else's picture) adds the reason and REMOVE AND
 * REPORT TO THE SITE'S ADMIN. Calls the API itself; `onRemoved` hears what was asked (so the room knows about the undo).
 */
export function RemovePictureDialog({ fileId, mod, onClose, onRemoved }: {
  fileId: string; mod: boolean; onClose: () => void; onRemoved: (req: RemoveFileRequest) => void;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const cancel = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const textId = useId();
  useEffect(() => { cancel.current?.focus(); }, []);
  async function remove(how: "undo" | "now" | "report") {
    if (mod) { const bad = reasonProblem(reason); if (bad) { setError(bad); return; } }
    const req: RemoveFileRequest = { ...(mod ? { reason: reason.trim() } : {}), ...(how === "now" ? { now: true } : {}), ...(how === "report" ? { report: true } : {}) };
    setBusy(true);
    setError(undefined);
    try {
      await api.removeFile(fileId, req);
      onRemoved(req);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't remove it.");
      setBusy(false);
    }
  }
  return (
    <div className="pic-dialog-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}>
      <div className="pic-dialog" role="alertdialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={textId}>
        <h2 className="pix modal-title" id={titleId}>▶ REMOVE THIS PICTURE?</h2>
        <p id={textId}>{REMOVE_QUESTION}</p>
        {mod && (
          <label className="field">
            <span>{REMOVE_WHY}</span>
            <textarea value={reason} onChange={(e) => setReason(e.target.value)} rows={3} maxLength={FILE_LIMITS.removeReasonMax} disabled={busy} />
          </label>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="pic-dialog-actions">
          <button type="button" className="btn pix pic-danger" onClick={() => void remove("undo")} disabled={busy}>{REMOVE}</button>
          <button type="button" className="btn pix pic-danger" onClick={() => void remove("now")} disabled={busy}>{REMOVE_NOW}</button>
          {mod && <button type="button" className="btn pix pic-danger" onClick={() => void remove("report")} disabled={busy}>{REMOVE_AND_REPORT}</button>}
          <button type="button" ref={cancel} className="btn btn-ghost pix" onClick={onClose} disabled={busy}>{CANCEL}</button>
        </div>
      </div>
    </div>
  );
}

/** DESCRIBE: the description sheet (mine, inside the 15 minutes after posting): 500 characters, SAVE and CANCEL. */
function DescribeSheet({ f, onClose, onSaved }: { f: LiveFileView; onClose: () => void; onSaved: (v: FileView) => void }) {
  const [text, setText] = useState(f.alt ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  async function save() {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(await api.describeFile(f.id, text.trim()));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't save it.");
      setBusy(false);
    }
  }
  return (
    <div className="pic-dialog-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !busy) { e.stopPropagation(); onClose(); } }}>
      <div className="pic-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <h2 className="pix modal-title" id={titleId}>{ALT_TITLE}</h2>
        <p className="muted">{ALT_HELP}</p>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} maxLength={FILE_LIMITS.altMax} autoFocus disabled={busy} aria-label={ALT_TITLE} />
        <small className="muted">{text.length} / {FILE_LIMITS.altMax}</small>
        {error && <p className="form-error" role="alert">{error}</p>}
        <div className="row modal-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onClose} disabled={busy}>CANCEL</button>
          <button type="button" className="btn pix" onClick={() => void save()} disabled={busy}>{busy ? "…" : "SAVE"}</button>
        </div>
      </div>
    </div>
  );
}
