// What: web addresses in a message's plain text, found so the feed can draw them as links (test crew run 3, UX 7,
// 2026-12-02). Only http:// and https:// addresses count; trailing punctuation that ends a sentence (. , ; : ! ? and an
// unmatched closing bracket or quote) stays text. An address on this site becomes an in-app path (the invite link the
// INVITE popover tells you to send opens the invite page without a reload).
// Why: addresses were dead text, the invite link included: a reader had to select and paste it, fiddly on a phone.
// How to tell it works: linkify.test.ts; e2e/room-page.mjs step 7 clicks a posted invite link.
// What makes it stale: messages gaining rich text, or another scheme (mailto:) wanted.
export interface Piece { text: string; href?: string; inApp?: string }

const URL_RE = /\bhttps?:\/\/[^\s<>"'`]+/giu;
const ENDS = ".,;:!?'\"’”";
const OPENER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };
const count = (s: string, ch: string) => s.split(ch).length - 1;

/** Cut a matched address's trailing punctuation off, keeping a closing bracket that closes one inside it. */
function trim(url: string): string {
  let u = url;
  while (u.length) {
    const last = u[u.length - 1];
    const open = OPENER[last];
    if (ENDS.includes(last) || (open && count(u, open) < count(u, last))) u = u.slice(0, -1);
    else break;
  }
  return u;
}

export function linkPieces(text: string, origin?: string): Piece[] {
  const out: Piece[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = trim(m[0]);
    if (url.length < 9) continue; // "https://" alone
    const start = m.index ?? 0;
    if (start > at) out.push({ text: text.slice(at, start) });
    let inApp: string | undefined;
    try {
      const u = new URL(url);
      // Review M-11 (2026-12-06): a path starting // or /\ (or their escapes) would be read by the router as another
      // host, so such an address stays an outside link.
      const path = `${u.pathname}${u.search}${u.hash}`;
      if (origin && u.origin === origin && /^\/(?![/\\]|%2f|%5c)/i.test(path)) inApp = path;
    } catch { /* not a URL after all: still a link to what was written */ }
    out.push({ text: url, href: url, ...(inApp ? { inApp } : {}) });
    at = start + url.length;
  }
  if (at < text.length) out.push({ text: text.slice(at) });
  return out.length ? out : [{ text }];
}
