// What: a message's pictures in the feed (UPLOADS-SPEC F1g): one picture in its own proportions (up to 320 px wide; on a
// phone the bubble's width, at most 360 px tall), its box reserved from the stored width and height so nothing jumps;
// two to four in a two-column grid of squares; five to ten as four squares, the last reading "+6". Each square opens the
// viewer (PictureViewer.tsx). A picture with no thumbnail shows its original only up to 2,000,000 pixels, four loading
// at a time, else a "Picture, 4096 x 4096" tile with SHOW PICTURE. In a DM someone else's picture is covered ("Picture
// from Sam. SHOW") until this device has sent a message there or SHOW was tapped once (a courtesy, not a boundary). A
// removed picture is its tile ("Picture removed by a mod"), with UNDO (n min) for a reader who may undo it and SOMETHING
// WRONG? while the API still takes a report. A picture that fails to load asks GET /files/:id and does not guess:
// 404 "This picture is no longer available.", a stub becomes the removed tile, 200 "Couldn't load this picture. TAP TO
// TRY AGAIN" (again by itself after 2, 8 and 30 s and on `online`), no answer "Waiting for connection.", 401 the app's
// signed-out path. Every address comes from api.fileUrl; every user string is React text.
// Why: F1f sent pictures; this is where people see them.
// How to tell it works: attach/feed-rules.test.ts (the rules), components/message-pictures.test.tsx (the markup and
// the four branches), e2e/files.mjs (thumbnails in the feed with their boxes reserved, at five widths).
// What makes it stale: F1i (GIF tag; an animated picture is never inline), F2 (named files as tiles), the feed's markup.
import { isRemovedFile, type FileView, type LiveFileView, type MessageView, type RemovedFileView } from "@commons/shared";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import {
  COULDNT_LOAD, INLINE_ORIGINALS_AT_ONCE, LOAD_RETRY_MS, NO_LONGER_AVAILABLE, SHOW, SHOW_PICTURE, TAP_TO_TRY, WAITING_CONNECTION,
  bigPictureWords, createSlots, dmCoverWords, dmCovered, dmUncover, loadFailure, moreLabel, oneBox, pictureAlt, pictureGrid,
  removedWords, reportableRemoved, tileSource, undoLabel, undoMinutes,
} from "../attach/feed-rules";
import "./Pictures.css";

/** Four inline originals load at a time, across the whole page. */
const originals = createSlots(INLINE_ORIGINALS_AT_ONCE);

// ---------------------------------------------------------------- the DM cover's flag, shared by every tile

const dmListeners = new Set<() => void>();
const storage = (): Storage | undefined => { try { return typeof localStorage === "undefined" ? undefined : localStorage; } catch { return undefined; } };
/** SHOW tapped, or I sent a message in this DM: every covered picture there opens at once. */
export function uncoverDm(meId: string, roomId: string) {
  dmUncover(storage(), meId, roomId);
  dmListeners.forEach((fn) => fn());
}
function useDmCovered(meId: string, roomId: string, dm: boolean | undefined): boolean {
  const read = () => !!dm && dmCovered(storage(), meId, roomId);
  return useSyncExternalStore((fn) => { dmListeners.add(fn); return () => { dmListeners.delete(fn); }; }, read, read);
}

// ---------------------------------------------------------------- the message's pictures

export interface PicturesContext {
  meId: string;
  roomId: string;
  dm?: boolean;
  /** A tile learned something about a file (a failed load found it removed). */
  onFile(messageId: string, f: FileView): void;
  /** Open the viewer on this picture. */
  onOpen(messageId: string, fileId: string): void;
  /** SOMETHING WRONG? on a removed tile. */
  onReport(fileId: string): void;
  /** UNDO on a removed tile answered: the picture is back. */
  onRestored(messageId: string, f: FileView): void;
  /** A failed load's check answered 401: the app's signed-out path (auth's recheckMe). */
  onSignedOut(): void;
}

export function MessagePictures({ m, authorName, ctx }: { m: MessageView; authorName: string; ctx: PicturesContext }) {
  const all = m.attachments ?? [];
  const covered = useDmCovered(ctx.meId, ctx.roomId, ctx.dm);
  if (!all.length || m.deleted) return null;
  const grid = pictureGrid(all.length);
  const theirs = (f: FileView) => !isRemovedFile(f) && !(f.uploader.type === "user" && f.uploader.id === ctx.meId);
  const hide = covered && all.some(theirs);
  if (hide) {
    return (
      <div className="pics pics-covered" role="group" aria-label={`Pictures from ${authorName}`}>
        <span>{dmCoverWords(authorName)}</span>
        <button type="button" className="pic-btn pix" onClick={() => uncoverDm(ctx.meId, ctx.roomId)} aria-label={`Show the picture from ${authorName}`}>{SHOW}</button>
      </div>
    );
  }
  const shown = all.slice(0, grid.shown);
  return (
    <div className={`pics pics-${grid.layout}`} role="group" aria-label={all.length === 1 ? "Picture" : `${all.length} pictures`}>
      {shown.map((f, i) => (
        <Tile key={f.id} f={f} index={i} count={all.length} single={grid.layout === "one"} authorName={authorName}
          more={i === shown.length - 1 ? grid.more : 0} messageId={m.id} ctx={ctx} />
      ))}
    </div>
  );
}

function Tile({ f, index, count, single, authorName, more, messageId, ctx }: {
  f: FileView; index: number; count: number; single: boolean; authorName: string; more: number; messageId: string; ctx: PicturesContext;
}) {
  if (isRemovedFile(f)) return <RemovedTile f={f} messageId={messageId} ctx={ctx} />;
  const box = single ? oneBox(f.width, f.height) : undefined;
  const style = box ? ({ "--ar": box.aspect, "--phone-w": `${box.phoneMaxWidth}px` } as React.CSSProperties) : undefined;
  const alt = pictureAlt(f.alt, authorName);
  const open = () => ctx.onOpen(messageId, f.id);
  const source = tileSource(f);
  if (source === "button") {
    return (
      <div className={`pic-tile pic-big${single ? " is-one" : ""}`} style={style} data-file={f.id}>
        <span className="pic-words">{bigPictureWords(f.width, f.height)}</span>
        <button type="button" className="pic-btn pix" onClick={open} aria-label={`Show picture ${index + 1} of ${count}: ${alt}`}>{SHOW_PICTURE}</button>
      </div>
    );
  }
  return (
    <div className={`pic-tile${single ? " is-one" : ""}`} style={style} data-file={f.id}>
      <LoadingImage f={f} which={source === "thumb" ? "thumb" : "content"} alt={alt} slot={source === "original"} messageId={messageId} ctx={ctx}
        cover={!single} onOpen={open} label={more ? `Open picture ${index + 1} of ${count} and ${more} more` : `Open picture ${index + 1} of ${count}: ${alt}`} />
      {more > 0 && <span className="pic-more pix" aria-hidden="true">{moreLabel(more)}</span>}
    </div>
  );
}

type Load = { kind: "loading" } | { kind: "ok" } | { kind: "gone" } | { kind: "retry" } | { kind: "offline" };

/**
 * The image itself, with the failed-load rule: on error ask GET /files/:id, then say what the answer says. `slot`: an
 * original shown inline waits for one of four slots before it starts loading.
 */
function LoadingImage({ f, which, alt, slot, messageId, ctx, cover, onOpen, label }: {
  f: LiveFileView; which: "thumb" | "content"; alt: string; slot: boolean; messageId: string; ctx: PicturesContext;
  cover: boolean; onOpen: () => void; label: string;
}) {
  const [state, setState] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [mayLoad, setMayLoad] = useState(!slot);
  const release = useRef<(() => void) | undefined>();
  const tries = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const alive = useRef(true);

  useEffect(() => () => { alive.current = false; clearTimeout(timer.current); release.current?.(); }, []);
  useEffect(() => {
    if (!slot || mayLoad) return;
    let live = true;
    void originals.take().then((free) => { if (live) { release.current = free; setMayLoad(true); } else free(); });
    return () => { live = false; };
  }, [slot, mayLoad, attempt]);
  // While waiting (bytes failed, or no connection): the browser coming back online tries at once.
  useEffect(() => {
    if (state.kind !== "retry" && state.kind !== "offline") return;
    const on = () => again();
    addEventListener("online", on);
    return () => removeEventListener("online", on);
  }, [state.kind]); // eslint-disable-line react-hooks/exhaustive-deps

  function free() { release.current?.(); release.current = undefined; }
  function again() {
    clearTimeout(timer.current);
    setState({ kind: "loading" });
    if (slot) setMayLoad(false);
    setAttempt((a) => a + 1);
  }
  async function failed() {
    free();
    let answer: { file: FileView } | { status?: number };
    try { answer = { file: await api.getFile(f.id) }; } catch (e) { answer = { status: e instanceof ApiRequestError ? e.status : undefined }; }
    if (!alive.current) return;
    const r = loadFailure(answer);
    if (r.kind === "removed") { ctx.onFile(messageId, r.file); return; }
    if (r.kind === "signedOut") { ctx.onSignedOut(); return; }
    if (r.kind === "gone") { setState({ kind: "gone" }); return; }
    setState({ kind: r.kind });
    if (r.kind === "retry" && tries.current < LOAD_RETRY_MS.length) {
      timer.current = setTimeout(again, LOAD_RETRY_MS[tries.current++]);
    }
  }

  if (state.kind === "gone") return <span className="pic-words pic-fail" role="status">{NO_LONGER_AVAILABLE}</span>;
  if (state.kind === "retry") {
    return (
      <button type="button" className="pic-fail-btn" onClick={() => { tries.current = 0; again(); }} aria-label={`${COULDNT_LOAD} ${TAP_TO_TRY}`}>
        <span className="pic-words pic-fail">{COULDNT_LOAD}</span> <span className="pix pic-try">{TAP_TO_TRY}</span>
      </button>
    );
  }
  if (state.kind === "offline") return <span className="pic-words pic-fail" role="status">{WAITING_CONNECTION}</span>;
  return (
    <button type="button" className={`pic-open${state.kind === "loading" ? " is-loading" : ""}`} onClick={onOpen} aria-label={label}>
      {mayLoad && (
        <img key={attempt} src={api.fileUrl(f.id, which)} alt={alt} loading="lazy" decoding="async" className={cover ? "is-cover" : undefined}
          onLoad={() => { free(); setState({ kind: "ok" }); tries.current = 0; }} onError={() => void failed()} />
      )}
    </button>
  );
}

function RemovedTile({ f, messageId, ctx }: { f: RemovedFileView; messageId: string; ctx: PicturesContext }) {
  const [, tick] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const minutes = f.removed.canRestore ? undoMinutes(f.removed.restoreUntil) : 0;
  useEffect(() => {
    if (!minutes) return;
    const t = setInterval(() => tick((x) => x + 1), 30_000);
    return () => clearInterval(t);
  }, [minutes > 0]); // eslint-disable-line react-hooks/exhaustive-deps
  async function undo() {
    setBusy(true);
    setError(undefined);
    try {
      ctx.onRestored(messageId, await api.restoreFile(f.id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Couldn't put it back.");
      setBusy(false);
    }
  }
  const reportable = f.removed.by !== "admin" && reportableRemoved(f.removed.at);
  return (
    <div className="pic-tile pic-removed" data-file={f.id} role="note">
      <span className="pic-words">{removedWords(f.removed.by)}</span>
      {f.removed.reason && <span className="pic-reason muted">{f.removed.reason}</span>}
      <span className="pic-row">
        {minutes > 0 && <button type="button" className="pic-btn pix" onClick={() => void undo()} disabled={busy}>{busy ? "…" : undoLabel(minutes)}</button>}
        {reportable && <button type="button" className="pic-link" onClick={() => ctx.onReport(f.id)}>Something wrong?</button>}
      </span>
      {error && <span className="form-error" role="alert">{error}</span>}
    </div>
  );
}
