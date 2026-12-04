// What: SPACES-SPEC 3.7, what COPY puts on the clipboard: `navigator.clipboard.write` with a ClipboardItem holding
// text/plain (the block as shown) and text/html (the same with APA's title in <i> and the address as a link), so a word
// processor gets a formatted reference and a plain field gets clean text; where ClipboardItem is missing (or write is
// refused), `writeText` with the plain text; where the clipboard is refused altogether, the caller selects the block for
// the person's own copy (the INVITE pattern). Also selectText, that selection.
// Why: phones and older browsers differ (ClipboardItem with text/html is UNVERIFIED on every phone browser, spec 8); each
// step down still leaves the person with the exact reference.
// How to tell it works: library/clipboard.test.ts (each step with a fake navigator); e2e/library.mjs reads the real
// clipboard after each COPY.
// What makes it stale: the Async Clipboard API changing, or a paste target the site wants to serve differently.

export type Copied = "rich" | "plain";

interface ClipboardLike {
  write?: (items: ClipboardItem[]) => Promise<void>;
  writeText?: (text: string) => Promise<void>;
}

/** Copy `text` (and `html` beside it where the browser can). Resolves how it went; rejects when nothing could be copied. */
export async function copyReference(
  text: string, html: string,
  clip: ClipboardLike | undefined = typeof navigator === "undefined" ? undefined : navigator.clipboard,
  Item: typeof ClipboardItem | undefined = typeof ClipboardItem === "undefined" ? undefined : ClipboardItem,
): Promise<Copied> {
  if (clip?.write && Item) {
    try {
      await clip.write([new Item({ "text/plain": new Blob([text], { type: "text/plain" }), "text/html": new Blob([html], { type: "text/html" }) })]);
      return "rich";
    } catch { /* refused or unsupported for html: plain text next */ }
  }
  if (!clip?.writeText) throw new Error("No clipboard");
  await clip.writeText(text);
  return "plain";
}

/** Select an element's text, so the person can copy it themselves. */
export function selectText(el: Element | null): void {
  if (!el || typeof window === "undefined") return;
  const sel = window.getSelection();
  if (!sel) return;
  const range = document.createRange();
  range.selectNodeContents(el);
  sel.removeAllRanges();
  sel.addRange(range);
}
