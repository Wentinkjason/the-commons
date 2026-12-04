// What: the composer's pictures on screen (UPLOADS-SPEC F1f part 2). Four pieces, all reading the one app-level queue
// (attach/app-files.ts): AddPictures, the 44 px + left of the text box (accessible name "Add pictures"; a desktop's one
// input, accept="image/*" multiple; a touch screen's two-row sheet, PHOTO LIBRARY and TAKE A PHOTO, the second input
// with capture="environment"); AttachTray, above the text box: 72 px tiles (64 at 344) scrolling sideways inside
// themselves with "3 of 10", each with its preview, an X ("Remove picture 2"), its state in words (never colour alone)
// and + ALT on a READY tile; under it the lines: a refusal said once (a GIF, the eleventh), the page-closed line, the
// "from earlier" line with ADD IT / DISCARD, a tile's long sentence with RETRY, the who-sees line, the once-per-device
// shrink note and the day's line past 80%. UploadingLine is the room list's "2 pictures uploading". DropOverlay is
// "DROP TO ADD TO #room" over the room from 768 px.
// Why: part 1 built the rules and the queue with nothing on screen; this is where a person meets them.
// Decision (spec left room): a 72 px tile can't hold a whole sentence, so a tile shows its short state (RESIZING…,
// SENDING 42% · 0.3 of 0.7 MB, CHECKING…, READY · kept until 3:14 PM, WAITING…, DIDN'T GO, CLEARED) and the long
// sentence of a waiting, failed or cleared tile is a line under the tray naming the picture ("Picture 2: ...") with
// its RETRY. The tile's own accessible name carries the full words.
// How to tell it works: components/attach-tray.test.tsx (the words, the lines, + absent when off) and
// e2e/files.mjs (pick, progress, READY, X, reload, SEND, five widths).
// What makes it stale: F1g (the feed draws the pictures), F1i (GIFs taken), F3 (the agents' line changes).
import type { LiveFileView, RoomMember } from "@commons/shared";
import { FILES_SENTENCES, FILE_LIMITS } from "@commons/shared";
import { useEffect, useId, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth";
import { appFilesFor, currentAppFiles, onAppFilesChange, type AppFiles } from "../attach/app-files";
import {
  ADD_IT, ADD_PICTURES, ALT_BUTTON, ALT_HELP, ALT_TITLE, DIDNT_GO, DISCARD, EXPIRED, GIF_SENTENCE, PHOTO_LIBRARY, RETRY,
  SHRINK_NOTE, TAKE_A_PHOTO, WAITING, dayLine, dropToAdd, fromEarlierLine, pageClosedLine, percentOf,
  removeTileName, roomListLine, tileWords, trayCount, whoSeesLine, type TileState, type WhoSeesRoom,
} from "../attach/attach-rules";
import type { Tile } from "../attach/upload-queue";
import "./AttachTray.css";

// ---------------------------------------------------------------- hooks

/** This person's AppFiles (made on first use), with its config asked for; re-renders when the config answers. */
export function useAppFiles(): AppFiles | undefined {
  const { me } = useAuth();
  const files = useMemo(() => (me ? appFilesFor(me.id, api) : undefined), [me?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!files) return;
    const bump = () => setTick((x) => x + 1);
    const off = files.onConfig(bump);
    void files.loadConfig().then(bump);
    return off;
  }, [files]);
  return files;
}

/** The tiles of one room's tray, live. */
export function useTiles(files: AppFiles | undefined, roomId: string | undefined): Tile[] {
  const read = () => (files && roomId ? files.queue.tiles(roomId) : []);
  const [tiles, setTiles] = useState<Tile[]>(read);
  useEffect(() => {
    const up = () => setTiles(read());
    up();
    if (!files || !roomId) return;
    return files.queue.subscribe(up);
  }, [files, roomId]); // eslint-disable-line react-hooks/exhaustive-deps
  return tiles;
}

/** A picked or pasted file is a picture we can try (anything image/*); a GIF is said at once and never makes a tile. */
export function addFiles(files: AppFiles, roomId: string, picked: ArrayLike<File>, say: (s: string) => void): void {
  for (const f of Array.from(picked)) {
    if (f.type === "image/gif") { say(GIF_SENTENCE); continue; }
    if (f.type && !f.type.startsWith("image/")) { say(FILES_SENTENCES.onlyPictures); continue; }
    const r = files.queue.add(roomId, f);
    if (!r.ok) { say(r.sentence); break; } // the eleventh: the API's sentence, and it stays out of the tray
  }
}

// ---------------------------------------------------------------- the + button

const touchScreen = () => typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;

export function AddPictures({ onFiles, disabled }: { onFiles: (files: FileList) => void; disabled?: boolean }) {
  const library = useRef<HTMLInputElement>(null);
  const camera = useRef<HTMLInputElement>(null);
  const [sheet, setSheet] = useState(false);
  const titleId = useId();
  useEffect(() => {
    if (!sheet) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setSheet(false); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [sheet]);
  const take = (e: ChangeEvent<HTMLInputElement>) => {
    const list = e.currentTarget.files;
    if (list?.length) onFiles(list);
    e.currentTarget.value = ""; // the same picture can be picked again
    setSheet(false);
  };
  return (
    <>
      <button type="button" className="attach-plus pix" aria-label={ADD_PICTURES} title={ADD_PICTURES} disabled={disabled}
        aria-haspopup={touchScreen() ? "dialog" : undefined}
        onClick={() => (touchScreen() ? setSheet(true) : library.current?.click())}>+</button>
      <input ref={library} className="attach-input" type="file" accept="image/*" multiple tabIndex={-1} aria-hidden="true" data-attach="library" onChange={take} />
      <input ref={camera} className="attach-input" type="file" accept="image/*" capture="environment" tabIndex={-1} aria-hidden="true" data-attach="camera" onChange={take} />
      {sheet && (
        <div className="attach-sheet-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) setSheet(false); }}>
          <div className="attach-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId}>
            <h2 className="pix attach-sheet-title" id={titleId}>{ADD_PICTURES.toUpperCase()}</h2>
            <button type="button" className="attach-sheet-row pix" onClick={() => library.current?.click()}>{PHOTO_LIBRARY}</button>
            <button type="button" className="attach-sheet-row pix" onClick={() => camera.current?.click()}>{TAKE_A_PHOTO}</button>
            <button type="button" className="btn btn-ghost pix attach-sheet-cancel" onClick={() => setSheet(false)}>CANCEL</button>
          </div>
        </div>
      )}
    </>
  );
}

// ---------------------------------------------------------------- the tray

/** A tile's caption: its short state (the long sentence of a waiting, failed or cleared tile is a line under the tray). */
export function tileCaption(s: TileState): string {
  switch (s.kind) {
    case "waiting": return "WAITING…";
    case "failed": return DIDNT_GO;
    case "expired": return "CLEARED";
    default: return tileWords(s);
  }
}
/** The line under the tray for a tile whose sentence doesn't fit in it, or null. */
export function tileLine(s: TileState, n: number): string | null {
  if (s.kind === "waiting") return `Picture ${n}: ${WAITING}`;
  if (s.kind === "failed") return `Picture ${n}: ${DIDNT_GO}. ${s.sentence}`;
  if (s.kind === "expired") return `Picture ${n}: ${EXPIRED}`;
  return null;
}

const SHRINK_SEEN = "commons.files.shrinkNoteSeen";
const shrinkSeen = () => { try { return localStorage.getItem(SHRINK_SEEN) === "1"; } catch { return false; } };

/** What restore() found for a room, kept for as long as this app lives (restore runs once per room). */
const earlier = new WeakMap<AppFiles, Map<string, { fromEarlier: LiveFileView[]; closed: number }>>();
function earlierOf(files: AppFiles, roomId: string) {
  let m = earlier.get(files);
  if (!m) { m = new Map(); earlier.set(files, m); }
  return { get: () => m!.get(roomId), set: (v: { fromEarlier: LiveFileView[]; closed: number }) => m!.set(roomId, v) };
}

/** The local preview; a tile rebuilt after a reload has none, so its thumbnail comes from the API (the mock: a blob:). */
function preview(t: Tile): string | undefined {
  if (t.preview) return t.preview;
  if (!t.uploadId) return undefined;
  try { return api.fileUrl(t.uploadId, "thumb"); } catch { return undefined; }
}

export interface AttachTrayProps {
  files: AppFiles;
  roomId: string;
  tiles: Tile[];
  room: WhoSeesRoom;
  /** Everyone in the room, me included. */
  everyone: Pick<RoomMember, "isAgent">[];
  /** A sentence said once (a GIF, the eleventh, a paste that wasn't a picture); cleared by the next pick. */
  notice?: string;
  onNotice(s: string | undefined): void;
}

export function AttachTray({ files, roomId, tiles, room, everyone, notice, onNotice }: AttachTrayProps) {
  const store = earlierOf(files, roomId);
  const [found, setFound] = useState(store.get());
  const [alts, setAlts] = useState<Record<string, string>>({});
  const [altFor, setAltFor] = useState<{ id: string; n: number }>();
  const [shrinkNote, setShrinkNote] = useState(() => !shrinkSeen());
  const [day, setDay] = useState<string | null>(null);

  // On opening the room after a load: READY tiles from this draft's own ids; this draft's closed uploads cancelled.
  useEffect(() => {
    let live = true;
    files.queue.restore(roomId).then((r) => {
      if (!live || (!r.fromEarlier.length && !r.closed)) return;
      store.set(r); setFound(r);
    }).catch(() => undefined);
    return () => { live = false; };
  }, [files, roomId]); // eslint-disable-line react-hooks/exhaustive-deps

  // A refusal the queue said for this room (a GIF that slipped past the pick, a picture this browser can't open).
  useEffect(() => {
    const take = () => { const n = files.queue.takeNotice(roomId); if (n) onNotice(n); };
    take();
    return files.queue.subscribe(take);
  }, [files, roomId]); // eslint-disable-line react-hooks/exhaustive-deps

  // The day's line, read again whenever a picture becomes READY.
  const readyCount = tiles.filter((t) => t.state.kind === "ready").length;
  useEffect(() => {
    if (!tiles.length) return;
    let live = true;
    files.api.roomFileUsage(roomId).then((u) => { if (live) setDay(dayLine(u.day)); }).catch(() => undefined);
    return () => { live = false; };
  }, [files, roomId, readyCount, tiles.length > 0]); // eslint-disable-line react-hooks/exhaustive-deps

  const lines = tiles.map((t, i) => ({ t, n: i + 1, line: tileLine(t.state, i + 1) })).filter((x) => x.line);
  const showEarlier = found && found.fromEarlier.length > 0;
  const showClosed = found && found.closed > 0;
  if (!tiles.length && !notice && !showEarlier && !showClosed) return null;

  return (
    <div className="attach">
      {tiles.length > 0 && (
        <div className="attach-tray" role="list" aria-label={`Pictures for this message, ${trayCount(tiles.length)}`}>
          {tiles.map((t, i) => {
            const n = i + 1;
            const src = preview(t);
            const words = tileWords(t.state);
            const ready = t.state.kind === "ready";
            const id = t.uploadId;
            return (
              <div key={t.localId} role="listitem" className={`attach-tile is-${t.state.kind}`} aria-label={`Picture ${n}: ${words}`} data-words={words}>
                <div className="attach-thumb">
                  {src ? <img src={src} alt="" /> : <span className="attach-thumb-empty" aria-hidden="true" />}
                  {t.state.kind === "sending" && (
                    <span className="attach-bar" aria-hidden="true"><span style={{ width: `${percentOf(t.state.sent, t.state.total)}%` }} /></span>
                  )}
                  <button type="button" className="attach-x" aria-label={removeTileName(n)} onClick={() => files.queue.remove(roomId, t.localId)}>✕</button>
                </div>
                <span className="attach-words" aria-hidden="true">{tileCaption(t.state)}</span>
                {ready && id && (
                  <button type="button" className="attach-alt pix" aria-label={`${alts[id] ? "Change the description of" : "Describe"} picture ${n}`}
                    onClick={() => setAltFor({ id, n })}>{alts[id] ? "ALT ✓" : ALT_BUTTON}</button>
                )}
              </div>
            );
          })}
        </div>
      )}
      {tiles.length > 0 && <div className="attach-count pix muted" aria-hidden="true">{trayCount(tiles.length)}</div>}
      <div className="attach-lines">
        {notice && <div className="attach-line attach-notice" role="status">{notice}</div>}
        {showClosed && <div className="attach-line" role="status">{pageClosedLine(found!.closed)}</div>}
        {showEarlier && (
          <div className="attach-line attach-earlier" role="status">
            <span>{fromEarlierLine(found!.fromEarlier.length)}</span>
            <button type="button" className="attach-link pix" onClick={() => { files.queue.addEarlier(roomId, found!.fromEarlier); const v = { ...found!, fromEarlier: [] }; store.set(v); setFound(v); }}>{ADD_IT}</button>
            <button type="button" className="attach-link pix" onClick={() => { files.queue.discardEarlier(roomId, found!.fromEarlier); const v = { ...found!, fromEarlier: [] }; store.set(v); setFound(v); }}>{DISCARD}</button>
          </div>
        )}
        {lines.map(({ t, line }) => (
          <div key={t.localId} className={`attach-line${t.state.kind === "failed" ? " attach-failed" : ""}`} role={t.state.kind === "failed" ? "alert" : "status"}>
            <span>{line}</span>
            {t.state.kind === "failed" && t.state.retry && <button type="button" className="attach-link pix" onClick={() => files.queue.retry(t.localId)}>{RETRY}</button>}
          </div>
        ))}
        {tiles.length > 0 && <div className="attach-line attach-who muted">{whoSeesLine(room, everyone)}</div>}
        {tiles.length > 0 && shrinkNote && (
          <div className="attach-line attach-shrink muted">
            <span>{SHRINK_NOTE}</span>
            <button type="button" className="attach-dismiss" aria-label="Dismiss this note" onClick={() => { try { localStorage.setItem(SHRINK_SEEN, "1"); } catch { /* */ } setShrinkNote(false); }}>✕</button>
          </div>
        )}
        {tiles.length > 0 && day && <div className="attach-line attach-day">{day}</div>}
      </div>
      {altFor && (
        <AltSheet
          initial={alts[altFor.id] ?? ""}
          onClose={() => setAltFor(undefined)}
          onSave={async (alt) => {
            await api.describeFile(altFor.id, alt);
            setAlts((a) => ({ ...a, [altFor.id]: alt }));
            setAltFor(undefined);
          }}
        />
      )}
    </div>
  );
}

function AltSheet({ initial, onClose, onSave }: { initial: string; onClose(): void; onSave(alt: string): Promise<void> }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const titleId = useId();
  const helpId = useId();
  useEffect(() => {
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape" && !busy) onClose(); };
    document.addEventListener("keydown", esc);
    return () => document.removeEventListener("keydown", esc);
  }, [busy, onClose]);
  async function save() {
    setBusy(true); setError(undefined);
    try { await onSave(text.trim()); } catch (e) { setError(e instanceof Error ? e.message : "Couldn't save it."); setBusy(false); }
  }
  return (
    <div className="modal-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="modal attach-alt-sheet" role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={helpId}>
        <h2 className="pix modal-title attach-alt-title" id={titleId}>{ALT_TITLE}</h2>
        <p className="muted small" id={helpId}>{ALT_HELP}</p>
        <textarea className="attach-alt-text" value={text} maxLength={FILE_LIMITS.altMax} autoFocus rows={4}
          aria-labelledby={titleId} onChange={(e) => setText(e.target.value)} />
        <div className="muted small attach-alt-count" aria-hidden="true">{text.length} / {FILE_LIMITS.altMax}</div>
        {error && <div className="compose-error" role="alert">{error}</div>}
        <div className="row modal-actions">
          <button type="button" className="btn btn-ghost pix" onClick={onClose} disabled={busy}>CANCEL</button>
          <button type="button" className="btn pix" onClick={() => void save()} disabled={busy}>{busy ? "…" : "SAVE"}</button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- the room list's line

/** "2 pictures uploading" under a room in the room list, from the one queue (nothing when none). */
export function UploadingLine({ roomId }: { roomId: string }) {
  const [files, setFiles] = useState(currentAppFiles);
  useEffect(() => onAppFilesChange(() => setFiles(currentAppFiles())), []);
  const [n, setN] = useState(0);
  useEffect(() => {
    const up = () => setN(files ? files.queue.uploadingCount(roomId) : 0);
    up();
    return files?.queue.subscribe(up);
  }, [files, roomId]);
  const line = roomListLine(n);
  return line ? <span className="uploading-line">{line}</span> : null;
}

// ---------------------------------------------------------------- dropping on the room (768 px and up)

export const DROP_FROM_PX = 768;
const wideEnough = () => typeof matchMedia === "function" && matchMedia(`(min-width: ${DROP_FROM_PX}px)`).matches;
const carriesFiles = (dt: DataTransfer | null) => !!dt && Array.from(dt.types ?? []).includes("Files");

/**
 * The room's drag handlers and whether the overlay shows. Only when files are on, the screen is 768 px or wider and the
 * drag carries files; a drop adds the pictures (the window guard of F0 already stops the browser opening the file).
 */
export function useRoomDrop(onFiles: ((files: FileList) => void) | undefined) {
  const [over, setOver] = useState(false);
  const depth = useRef(0);
  const on = !!onFiles;
  return {
    over: on && over,
    handlers: on ? {
      onDragEnter: (e: DragEvent) => { if (!carriesFiles(e.dataTransfer) || !wideEnough()) return; depth.current++; setOver(true); },
      onDragLeave: (e: DragEvent) => { if (!carriesFiles(e.dataTransfer)) return; depth.current = Math.max(0, depth.current - 1); if (!depth.current) setOver(false); },
      onDragOver: (e: DragEvent) => { if (carriesFiles(e.dataTransfer) && wideEnough()) e.preventDefault(); },
      onDrop: (e: DragEvent) => {
        depth.current = 0; setOver(false);
        if (!wideEnough() || !e.dataTransfer?.files?.length) return;
        e.preventDefault();
        onFiles!(e.dataTransfer.files);
      },
    } : {},
  };
}

export function DropOverlay({ roomName }: { roomName: string }) {
  return <div className="drop-overlay" aria-hidden="true"><span className="pix">{dropToAdd(roomName)}</span></div>;
}
