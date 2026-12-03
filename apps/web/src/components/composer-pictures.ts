// What: uploads spec F0 (2026-12-03), before there is any upload path. Two things:
//  1. installDropGuard(window): one window-level listener that cancels the browser's own handling of `dragover` and
//     `drop` anywhere in the app, so a file dropped on the page is never opened in the tab (desktop Chrome replaced the
//     app with the file). Installed once by main.tsx and avatar-main.tsx.
//  2. pictureHandlers(show): the composer's paste and drop handlers. A pasted or dropped PICTURE is not inserted and the
//     composer says PICTURES_SOON (packages/shared) under the box; pasted text is never touched.
// Why: the spec found no paste, drop or dragover handler anywhere in apps/web/src, so a dropped file got the browser's
// default. Pictures arrive in F1; until then a person is told why nothing happened.
// One exception to "everywhere", on purpose: a drag that carries no files, over a text box (textarea, input,
// contenteditable), is left to the browser, so dragging selected text into the message box or a card's comment box
// still works. Every drag carrying files, and every drag over anything else, is cancelled.
// How to tell it works: composer-pictures.test.ts; e2e/f0-pictures.mjs (paste and drop at five widths, real API and mock).
// What makes it stale: F1 (pictures upload for real: the composer handler then uploads instead of saying the sentence),
// or a second place in the app that should accept a dropped file (it must call preventDefault itself; the guard
// already has).

/** The parts of a DataTransfer (clipboardData or a drag's dataTransfer) these rules read. */
export interface TransferLike {
  types?: ArrayLike<string> | null;
  files?: ArrayLike<{ type: string }> | null;
  items?: ArrayLike<{ kind: string; type: string }> | null;
  getData?: (format: string) => string;
}

/** The parts of a paste, drop or drag event these rules read. */
export interface TransferEventLike {
  target?: unknown;
  preventDefault: () => void;
}

const isImage = (type: string | undefined) => typeof type === "string" && type.toLowerCase().startsWith("image/");
const list = <T,>(a: ArrayLike<T> | null | undefined): T[] => (a ? Array.from(a) : []);

/** The transfer carries at least one picture file (a screenshot, a copied image, an image file dragged in). */
export function hasPicture(dt: TransferLike | null | undefined): boolean {
  if (!dt) return false;
  return list(dt.files).some((f) => isImage(f.type)) || list(dt.items).some((i) => i.kind === "file" && isImage(i.type));
}

/** The transfer carries files (during dragover only `types` is readable: it lists "Files"). */
export function carriesFiles(dt: TransferLike | null | undefined): boolean {
  if (!dt) return false;
  return list(dt.types).includes("Files") || list(dt.files).length > 0 || list(dt.items).some((i) => i.kind === "file");
}

/**
 * A paste is a picture only when it has a picture and no plain text. A copy from a spreadsheet or a word processor
 * carries both (text plus a picture of it); that is text, and the browser pastes the text as always.
 */
export function pastedPicture(dt: TransferLike | null | undefined): boolean {
  if (!hasPicture(dt)) return false;
  const text = dt?.getData ? dt.getData("text/plain") : "";
  return !text;
}

/** A text box: dropping dragged text into it stays the browser's job. */
function isTextBox(target: unknown): boolean {
  const el = target as { closest?: (sel: string) => unknown } | null;
  if (!el || typeof el.closest !== "function") return false;
  return !!el.closest('textarea, input, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]');
}

/** The window-level rule for one dragover or drop: cancel it, unless it is text (no files) over a text box. */
export function guardDrag(e: TransferEventLike & { dataTransfer?: TransferLike | null }): void {
  if (!carriesFiles(e.dataTransfer) && isTextBox(e.target)) return;
  e.preventDefault();
}

/** Install the guard on `win` (the app's window) for dragover and drop. Returns the undo (tests use it). */
export function installDropGuard(win: Pick<EventTarget, "addEventListener" | "removeEventListener">): () => void {
  const onDrag = (e: Event) => guardDrag(e as Event & { dataTransfer?: TransferLike | null });
  win.addEventListener("dragover", onDrag);
  win.addEventListener("drop", onDrag);
  return () => {
    win.removeEventListener("dragover", onDrag);
    win.removeEventListener("drop", onDrag);
  };
}

/**
 * The composer's handlers. `show()` is called (and the event cancelled) for a pasted or dropped picture; anything else
 * is left alone: pasted text goes in as always, and a non-picture file dropped on the box is cancelled by the window
 * guard with nothing said (F0 only promises a sentence for pictures).
 */
export function pictureHandlers(show: () => void) {
  return {
    onPaste(e: TransferEventLike & { clipboardData?: TransferLike | null }) {
      if (!pastedPicture(e.clipboardData)) return;
      e.preventDefault();
      show();
    },
    onDrop(e: TransferEventLike & { dataTransfer?: TransferLike | null }) {
      if (!hasPicture(e.dataTransfer)) return;
      e.preventDefault();
      show();
    },
  };
}
