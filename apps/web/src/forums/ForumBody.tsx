// What: a forum post's body with its pictures where the writer put them (2026-12-10, the owner's spec: "insert the
// picture wherever you want inside the post ... wrap the next paragraph around the picture"). The body's parts
// (packages/shared forum-pictures.ts forumBodyParts) in order: each run of text through MarkdownView (never HTML: raw
// tags show as typed, a Markdown image is never an <img>), each picture line a <figure> with its layout's class:
// fx-pic-left (floats left, text wraps on its right), fx-pic-right, fx-pic-center (its own line), fx-pic-full (the
// post's width). On a narrow screen (Forums.css, under 600 px) left and right fall back to full width, so text never
// squeezes into a sliver. The whole body is a flow-root, so a float never runs into the post's buttons.
// A picture line is drawn only when the post carries that file (its `attachments`, which the API fills only with files
// it attached to this post and this reader may see): anything else (a file that isn't this post's, someone else's id
// typed in by hand, a picture removed or not readable) is the plain "Picture unavailable." line; a removed one says who
// removed it. A picture opens the viewer (PictureViewer.tsx) at that picture, walking the post's pictures in body order.
// `resolve` (the composer's preview) answers an address for an id the post doesn't carry yet (a picture just uploaded).
// SIZE (2026-12-10, the owner: "grab a corner and make it smaller and bigger"): a picture line's `width` (15..100, a
// whole number the shared parser already clamped) draws it at that percent of the text column: the figure gets
// fx-pic-sized and the CSS variable --fx-pic-w, nothing else from the post reaches a style. No width: the layout's own
// size, exactly as before. FULL ignores a width (it is the column's width). Under 600 px every sized picture is full
// width (Forums.css), like LEFT and RIGHT already were.
// `onResize` (only the composer's preview passes it) puts a corner handle on each LEFT / RIGHT / CENTER picture: drag it
// (mouse, pen or finger; pointer events) and the picture follows live (the height follows, the aspect ratio kept by
// height: auto), each new whole percent handed back by the picture's place among the body's pictures; arrow keys on the
// focused handle step 5, Home / End go to 15 / 100.
// Why: the post's own words decide the layout; the files stay chat's (one door, one viewer).
// How to tell it works: forums/forum-pictures.test.tsx (each layout's class, the order, the stub, no HTML from a body,
// widths drawn and junk ignored, the drag writing width).
// What makes it stale: more layouts, pictures mid-line.
import {
  FORUM_PICTURE_WIDTH_MAX, FORUM_PICTURE_WIDTH_MIN, clampPictureWidth, forumBodyParts, forumPictureIds, isRemovedFile,
  type FileView, type ForumPictureAlign, type LiveFileView,
} from "@commons/shared";
import { useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { api } from "../api/client";
import { MarkdownView } from "../components/MarkdownView";
import { pictureAlt, removedWords } from "../attach/feed-rules";
import { DEFAULT_WIDTH_PCT } from "./picture-text";

export const PICTURE_UNAVAILABLE = "Picture unavailable.";
export const pictureClass = (align: ForumPictureAlign) => `fx-pic fx-pic-${align}`;
/** The width a picture is drawn at, or undefined (its layout's default): FULL never takes one. */
export const drawnWidth = (align: ForumPictureAlign, width: number | undefined) => (align === "full" ? undefined : clampPictureWidth(width));

/** The post's pictures in the order its body shows them (what the viewer walks). */
export function orderedPictures(p: { body?: string; attachments?: FileView[] }): FileView[] {
  const byId = new Map((p.attachments ?? []).map((f) => [f.id, f]));
  return forumPictureIds(p.body ?? "").flatMap((id) => byId.get(id) ?? []);
}

export interface BodyPicture { src: string; alt?: string; width?: number; height?: number }

export function ForumBody({ body, attachments, authorName, onOpen, resolve, onResize }: {
  body: string;
  attachments?: FileView[];
  authorName: string;
  /** A picture tapped: the viewer at that file. */
  onOpen?: (fileId: string) => void;
  /** The preview's own addresses (a picture uploaded, not posted yet). */
  resolve?: (id: string) => BodyPicture | undefined;
  /** The composer's preview: a corner handle on each picture; `picture` is its place among the body's pictures (0 first). */
  onResize?: (picture: number, width: number) => void;
}) {
  const byId = new Map((attachments ?? []).map((f) => [f.id, f]));
  const parts = forumBodyParts(body);
  let n = -1;
  return (
    <div className="fx-body">
      {parts.map((p, i) => {
        if (p.kind === "text") return <MarkdownView key={i} text={p.text} className="md fx-text" />;
        const k = ++n;
        const f = byId.get(p.id);
        const own = !f ? resolve?.(p.id) : undefined;
        return (
          <Figure key={i} align={p.align} width={drawnWidth(p.align, p.width)} caption={p.caption} file={f} own={own} authorName={authorName}
            onOpen={onOpen} onResize={onResize && p.align !== "full" ? (w) => onResize(k, w) : undefined} number={k + 1} />
        );
      })}
    </div>
  );
}

const clampPct = (v: number) => Math.min(FORUM_PICTURE_WIDTH_MAX, Math.max(FORUM_PICTURE_WIDTH_MIN, Math.round(v)));

function Figure({ align, width, caption, file, own, authorName, onOpen, onResize, number }: {
  align: ForumPictureAlign; width?: number; caption: string; file?: FileView; own?: BodyPicture; authorName: string;
  onOpen?: (id: string) => void; onResize?: (width: number) => void; number: number;
}) {
  const [failed, setFailed] = useState(false);
  const fig = useRef<HTMLElement>(null);
  const drag = useRef<{ x: number; px: number; col: number; last: number } | null>(null);
  /** The picture's width now, as a percent of the text column (measured when the line has none). */
  function measured(): { px: number; col: number; pct: number } {
    const el = fig.current;
    const col = (el?.closest(".fx-body") as HTMLElement | null)?.clientWidth ?? 0;
    const px = el?.getBoundingClientRect().width ?? 0;
    return { px, col, pct: width ?? (col > 0 && px > 0 ? clampPct((px / col) * 100) : DEFAULT_WIDTH_PCT[align]) };
  }
  // Right-floated pictures grow leftward (their handle is on the bottom-left); centered ones grow both ways.
  const sign = align === "right" ? -1 : 1;
  const factor = align === "center" ? 2 : 1;
  function down(e: PointerEvent<HTMLSpanElement>) {
    if (!onResize) return;
    e.preventDefault();
    e.stopPropagation();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* a synthetic event has no live pointer */ }
    const m = measured();
    drag.current = { x: e.clientX, px: m.px, col: m.col, last: m.pct };
  }
  function move(e: PointerEvent<HTMLSpanElement>) {
    const d = drag.current;
    if (!d || !onResize || d.col <= 0) return;
    const pct = clampPct(((d.px + (e.clientX - d.x) * sign * factor) / d.col) * 100);
    if (pct !== d.last) { d.last = pct; onResize(pct); }
  }
  function up() { drag.current = null; }
  function key(e: KeyboardEvent<HTMLSpanElement>) {
    if (!onResize) return;
    const now = measured().pct;
    const next = e.key === "ArrowRight" || e.key === "ArrowUp" ? now + 5
      : e.key === "ArrowLeft" || e.key === "ArrowDown" ? now - 5
        : e.key === "Home" ? FORUM_PICTURE_WIDTH_MIN : e.key === "End" ? FORUM_PICTURE_WIDTH_MAX : undefined;
    if (next === undefined) return;
    e.preventDefault();
    onResize(clampPct(next));
  }
  if (file && isRemovedFile(file)) {
    return <p className="fx-pic-gone" role="note" data-align={align}>{removedWords(file.removed.by)}</p>;
  }
  const live = file as LiveFileView | undefined;
  const src = live ? api.fileUrl(live.id, "content") : own?.src;
  if (!src || failed) return <p className="fx-pic-gone" role="note" data-align={align}>{PICTURE_UNAVAILABLE}</p>;
  const alt = caption.trim() || pictureAlt(live?.alt ?? own?.alt, authorName);
  const w = live?.width ?? own?.width;
  const h = live?.height ?? own?.height;
  const img = <img src={src} alt={alt} loading="lazy" decoding="async" {...(w && h ? { width: w, height: h } : {})} onError={() => setFailed(true)} />;
  const style = width !== undefined ? ({ "--fx-pic-w": `${width}%` } as CSSProperties) : undefined;
  return (
    <figure ref={fig} className={`${pictureClass(align)}${width !== undefined ? " fx-pic-sized" : ""}`} style={style} data-file={live?.id}
      data-width={width}>
      {onResize ? (
        <span className="fx-pic-frame">
          {img}
          <span className={`fx-pic-handle fx-pic-handle-${align === "right" ? "bl" : "br"}`} role="slider" tabIndex={0}
            aria-label={`Size of picture ${number}: drag the corner, or arrow keys`} aria-valuemin={FORUM_PICTURE_WIDTH_MIN}
            aria-valuemax={FORUM_PICTURE_WIDTH_MAX} aria-valuenow={width ?? DEFAULT_WIDTH_PCT[align]}
            aria-valuetext={width !== undefined ? `${width}% of the column` : "Default size"}
            onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onLostPointerCapture={up} onKeyDown={key} />
        </span>
      ) : live && onOpen
        ? <button type="button" className="fx-pic-open" onClick={() => onOpen(live.id)} aria-label={`Open picture: ${alt}`}>{img}</button>
        : img}
      {caption.trim() && <figcaption className="fx-pic-cap small muted">{caption}</figcaption>}
    </figure>
  );
}
