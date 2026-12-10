// What: pictures in a forum composer (a new thread, a reply, an edit), 2026-12-10, the owner's spec: insert a picture
// AT THE CURSOR, mid-post, as often as wanted, on a desktop and a phone, then choose how it sits: LEFT (text wraps on its
// right), RIGHT, CENTER (default, its own line) or FULL width.
//   - The + PICTURE button is chat's AddPictures (a desktop's file chooser; a phone's sheet: PHOTO LIBRARY or TAKE A
//     PHOTO). Each picked picture goes through chat's one upload queue (attach/app-files.ts) into my forum picture room
//     (POST /forums/pictures/room), and a line naming it goes into the text at the caret (forums/picture-text.ts).
//   - Under the box, one row per picture line in the text, top to bottom: its thumbnail, its upload state in words, the
//     four layouts (aria-pressed), a caption, ▲ / ▼ (past the next paragraph) and REMOVE (its line out; an upload not
//     posted yet is cancelled). PREVIEW draws the post as it will read (ForumBody).
//   - POST waits while a picture is still on its way (`waitWords`); after the 201 the queue lets those pictures go
//     (queue.sent); chat's attach 400 clears that one picture with chat's expiry sentence.
//   - SIZE (2026-12-10, the owner: "grab a corner and make it smaller and bigger"): in PREVIEW each LEFT / RIGHT / CENTER
//     picture has a corner handle (ForumBody's onResize): dragging it resizes the picture live and writes
//     `width=<percent>` into its line. The row has the tap and keyboard path, SIZE − / the percent (AUTO: the layout's
//     default) / + in 10% steps and AUTO to go back, with the one-line hint that a phone shows every picture full width.
// Why: one queue and one set of upload rules for chat and the forums; the layout lives in the post's own text.
// How to tell it works: forums/forum-pictures.test.tsx (the rows, the layouts' buttons, insert at the caret, − / +, the
// corner drag writing width); e2e/forum-pictures.mjs (pick, insert mid-post, LEFT, a corner drag, POST, 1440 and 390).
// What makes it stale: drag-and-drop placement.
import {
  FILES_SENTENCES, FORUM_PICTURE_ALIGNS, FORUM_PICTURE_WIDTH_MAX, FORUM_PICTURE_WIDTH_MIN, forumPictureIds, type FileView, type ForumPictureAlign,
} from "@commons/shared";
import { useEffect, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import { ApiRequestError } from "../api/errors";
import { AddPictures, useAppFiles, useTiles } from "../components/AttachTray";
import { EXPIRED, GIF_SENTENCE, attachRefusal, tileWords } from "../attach/attach-rules";
import type { AppFiles } from "../attach/app-files";
import type { Tile } from "../attach/upload-queue";
import { ForumBody, type BodyPicture } from "./ForumBody";
import {
  DEFAULT_WIDTH_PCT, hasUploadLines, insertPictureLine, moveLine, pictureLines, removeLine, resolveUpload, setAlign, setCaption, setWidth,
  stepWidth, uploadLine, type PictureLine,
} from "./picture-text";
import "../components/AttachTray.css";

export const ALIGN_WORDS: Record<ForumPictureAlign, string> = { left: "LEFT", right: "RIGHT", center: "CENTER", full: "FULL" };
export const ALIGN_HELP: Record<ForumPictureAlign, string> = {
  left: "Left: the text wraps on its right",
  right: "Right: the text wraps on its left",
  center: "Center: on its own line",
  full: "Full width",
};
export const PICTURES_GOING = "POST waits until the pictures finish uploading.";

/** The room my forum pictures go into, asked once per app (undefined until the API answers, or while files are off). */
let roomAsk: Promise<string | undefined> | undefined;
function pictureRoom(): Promise<string | undefined> {
  roomAsk ??= api.forumPicturesRoom().then((r) => r.roomId, () => { roomAsk = undefined; return undefined; });
  return roomAsk;
}

export interface ForumPictures {
  on: boolean;
  /** Picked files: each uploads, and its line goes in at the caret. */
  add(list: ArrayLike<File>): void;
  /** Why POST must wait, or undefined. */
  wait?: string;
  /** After the 201: the queue lets the posted pictures go. */
  posted(body: string): void;
  /** A refusal: chat's attach 400 clears that picture; the words to show (undefined: not a picture's). */
  refused(e: unknown, body: string): string | undefined;
  files?: AppFiles;
  roomId?: string;
  tiles: Tile[];
  notice?: string;
}

/** The composer's pictures for one text box (`text` and `setText` are the composer's own state). */
export function useForumPictures(text: string, setText: (t: string) => void, box: RefObject<HTMLTextAreaElement>): ForumPictures {
  const files = useAppFiles();
  const on = !!files?.enabled();
  const [roomId, setRoomId] = useState<string>();
  const [notice, setNotice] = useState<string>();
  useEffect(() => {
    if (!on || roomId) return;
    let live = true;
    void pictureRoom().then((id) => { if (live) setRoomId(id); });
    return () => { live = false; };
  }, [on, roomId]);
  const tiles = useTiles(on && roomId ? files : undefined, roomId);
  const latest = useRef(text);
  latest.current = text;

  // An upload the API has given an id: its line now names the file (caption and layout kept).
  useEffect(() => {
    let next = latest.current;
    for (const t of tiles) if (t.uploadId && next.includes(`(upload:${t.localId})`)) next = resolveUpload(next, t.localId, t.uploadId);
    if (next !== latest.current) setText(next);
  }, [tiles]); // eslint-disable-line react-hooks/exhaustive-deps

  const mine = new Set(pictureLines(text).flatMap((p) => (p.kind === "file" ? [p.id] : [])));
  const going = tiles.some((t) => (t.uploadId ? mine.has(t.uploadId) : text.includes(`(upload:${t.localId})`)) && t.state.kind !== "ready");

  function add(list: ArrayLike<File>) {
    if (!on || !files || !roomId) return;
    setNotice(undefined);
    const el = box.current;
    let next = latest.current;
    let caret = el ? el.selectionStart ?? next.length : next.length;
    for (const f of Array.from(list)) {
      if (f.type === "image/gif") { setNotice(GIF_SENTENCE); continue; }
      if (f.type && !f.type.startsWith("image/")) { setNotice(FILES_SENTENCES.onlyPictures); continue; }
      const r = files.queue.add(roomId, f);
      if (!r.ok) { setNotice(r.sentence); break; }
      ({ text: next, caret } = insertPictureLine(next, caret, uploadLine(r.localId)));
    }
    if (next === latest.current) return;
    latest.current = next;
    setText(next);
    requestAnimationFrame(() => { const b = box.current; if (b) { b.focus(); b.setSelectionRange(caret, caret); } });
  }

  return {
    on: on && !!roomId,
    add,
    wait: hasUploadLines(text) || going ? PICTURES_GOING : undefined,
    posted(body) {
      if (!files || !roomId) return;
      const ids = forumPictureIds(body).filter((id) => tiles.some((t) => t.uploadId === id));
      if (ids.length) files.queue.sent(roomId, ids);
    },
    refused(e, body) {
      if (!(e instanceof ApiRequestError) || e.status !== 400) return undefined;
      const r = attachRefusal(e.message);
      if (!r) return undefined;
      const id = forumPictureIds(body)[r.index];
      if (id && files && roomId) files.queue.attachRefused(roomId, id);
      return `Picture ${r.index + 1}: ${EXPIRED}`;
    },
    files, roomId, tiles, notice,
  };
}

/** The + PICTURE button (chat's: a phone's sheet offers the camera). */
export function AddForumPictures({ pics, disabled }: { pics: ForumPictures; disabled?: boolean }) {
  if (!pics.on) return null;
  return (
    <span className="fx-addpic">
      <AddPictures onFiles={(l) => pics.add(l)} disabled={disabled} />
      <span className="pix small fx-addpic-words" aria-hidden="true">PICTURE</span>
    </span>
  );
}

/**
 * One row per picture line in the text: thumbnail, state, the four layouts, caption, move and remove; then PREVIEW.
 * `posted`: the post's own pictures (an edit), so their thumbnails come from the API.
 */
export function PictureRows({ text, setText, pics, posted, authorName }: {
  text: string; setText: (t: string) => void; pics: ForumPictures; posted?: FileView[]; authorName: string;
}) {
  const [preview, setPreview] = useState(false);
  const lines = pictureLines(text);
  if (!lines.length && !pics.notice) return null;
  const tileOf = (p: PictureLine) => pics.tiles.find((t) => (p.kind === "upload" ? t.localId === p.localId : t.uploadId === p.id));
  const resolve = (id: string): BodyPicture | undefined => {
    const t = pics.tiles.find((x) => x.uploadId === id);
    if (t?.preview) return { src: t.preview };
    if (t?.uploadId) { try { return { src: api.fileUrl(t.uploadId, "thumb") }; } catch { return undefined; } }
    return undefined;
  };
  return (
    <div className="fx-pics">
      {pics.notice && <p className="fx-pics-notice small" role="status">{pics.notice}</p>}
      {lines.length > 0 && (
        <ol className="fx-pic-rows" aria-label="Pictures in this post">
          {lines.map((p, i) => {
            const t = tileOf(p);
            const n = i + 1;
            const src = t?.preview ?? (p.kind === "file" ? safeThumb(p.id) : undefined);
            const state = t ? tileWords(t.state) : p.kind === "file" && posted?.some((f) => f.id === p.id) ? "POSTED" : p.kind === "upload" ? "STARTING…" : "";
            return (
              <li key={`${p.line}:${p.kind === "file" ? p.id : p.localId}`} className="fx-pic-row" data-align={p.align}>
                <span className="fx-pic-thumb">{src ? <img src={src} alt="" /> : <span aria-hidden="true">▦</span>}</span>
                <span className="fx-pic-main">
                  <span className="pix small fx-pic-state">PICTURE {n}{state ? ` · ${state}` : ""}</span>
                  <span className="fx-pic-aligns" role="group" aria-label={`Layout of picture ${n}`}>
                    {FORUM_PICTURE_ALIGNS.map((a) => (
                      <button key={a} type="button" className="btn btn-ghost pix fx-align" aria-pressed={p.align === a} title={ALIGN_HELP[a]}
                        aria-label={`${ALIGN_HELP[a]} (picture ${n})`} onClick={() => setText(setAlign(text, p.line, a))}>{ALIGN_WORDS[a]}</button>
                    ))}
                  </span>
                  {p.align !== "full" && <SizeControl n={n} width={p.width} align={p.align} set={(w) => setText(setWidth(text, p.line, w))} />}
                  <input className="fx-pic-caption" value={p.caption} maxLength={200} placeholder="Caption (optional)" aria-label={`Caption of picture ${n}`}
                    onChange={(e) => setText(setCaption(text, p.line, e.target.value))} />
                  {t?.state.kind === "failed" && t.state.retry && (
                    <button type="button" className="btn btn-ghost pix" onClick={() => pics.files?.queue.retry(t.localId)}>RETRY</button>
                  )}
                </span>
                <span className="fx-pic-moves">
                  <button type="button" className="btn btn-ghost pix" aria-label={`Move picture ${n} up`} disabled={i === 0 && !text.split("\n").slice(0, p.line).some((l) => l.trim())}
                    onClick={() => setText(moveLine(text, p.line, -1).text)}>▲</button>
                  <button type="button" className="btn btn-ghost pix" aria-label={`Move picture ${n} down`}
                    onClick={() => setText(moveLine(text, p.line, 1).text)}>▼</button>
                  <button type="button" className="btn btn-ghost pix fx-danger" aria-label={`Remove picture ${n}`}
                    onClick={() => {
                      setText(removeLine(text, p.line));
                      if (t && pics.roomId) pics.files?.queue.remove(pics.roomId, t.localId); // not posted yet: cancelled
                    }}>✕</button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
      {lines.length > 0 && (
        <button type="button" className="btn btn-ghost pix fx-preview-btn" aria-expanded={preview} onClick={() => setPreview((x) => !x)}>
          {preview ? "HIDE PREVIEW" : "PREVIEW"}
        </button>
      )}
      {preview && (
        <div className="fx-preview" aria-label="Preview">
          <p className="fx-preview-hint small">{PREVIEW_HINT}</p>
          <ForumBody body={text.split("\n").filter((l) => !l.trim().includes("](upload:")).join("\n")} attachments={posted} authorName={authorName}
            resolve={resolve} onResize={(k, w) => {
              // The preview leaves uploading lines out, so its k-th picture is the k-th posted-file line.
              const line = lines.filter((x) => x.kind === "file")[k]?.line;
              if (line !== undefined) setText(setWidth(text, line, w));
            }} />
        </div>
      )}
    </div>
  );
}

export const SIZE_HINT = "On a phone (under 600 px wide) every picture shows full width.";
export const PREVIEW_HINT = "Drag a picture's corner to make it smaller or bigger.";

/** - / the size now / + (10% steps), and DEFAULT back to the layout's own size. FULL has none (it is the column). */
function SizeControl({ n, width, align, set }: { n: number; width?: number; align: ForumPictureAlign; set: (w: number | undefined) => void }) {
  const now = width ?? DEFAULT_WIDTH_PCT[align];
  return (
    <span className="fx-pic-sizing">
      <span className="fx-pic-size" role="group" aria-label={`Size of picture ${n}`}>
        <span className="pix small muted">SIZE</span>
        <button type="button" className="btn btn-ghost pix fx-size-btn" aria-label={`Smaller (picture ${n})`}
          disabled={width !== undefined && width <= FORUM_PICTURE_WIDTH_MIN} onClick={() => set(stepWidth(now, -1))}>−</button>
        <output className="pix small fx-size-now" aria-live="polite">{width !== undefined ? `${width}%` : "AUTO"}</output>
        <button type="button" className="btn btn-ghost pix fx-size-btn" aria-label={`Bigger (picture ${n})`}
          disabled={width !== undefined && width >= FORUM_PICTURE_WIDTH_MAX} onClick={() => set(stepWidth(now, 1))}>+</button>
        {width !== undefined && (
          <button type="button" className="btn btn-ghost pix fx-size-btn" aria-label={`Default size (picture ${n})`} onClick={() => set(undefined)}>AUTO</button>
        )}
      </span>
      <span className="fx-pic-size-hint small">{SIZE_HINT}</span>
    </span>
  );
}

function safeThumb(id: string): string | undefined {
  try { return api.fileUrl(id, "thumb"); } catch { return undefined; }
}
