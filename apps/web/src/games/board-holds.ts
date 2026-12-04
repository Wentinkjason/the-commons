// What: what holds the 3D board still (frame-scheduler.ts Hold): the page hidden (another tab, the phone locked), the
// board scrolled off screen (IntersectionObserver), anything open over the page (the shell's drawers and their scrim,
// a dialog, the load screen or a cutscene, the phone's floating-chat drawer pulled up: OVERLAY_SELECTOR, watched with one
// MutationObserver on the page), and a press anywhere on the page outside the board's own box (a finger on ☰, on the
// move list, on a link), from the moment it lands until INPUT_LINGER_MS after it lifts.
// Why: an idle slow turn is a WebGL frame every animation frame. Over a drawer that is opening, it held the drawer's
// slide (the owner's phone, 2026-12-04: "the window darkens and does nothing"; measured in frame-scheduler.ts). The
// press hold matters as much as the overlay one: a canvas frame already on its way still has to be shown, and on a slow
// GPU each one is a long frame, so the board stops at the press, not at the click that opens the drawer a frame or two
// later; whatever the press does then has the GPU to itself. Hidden or off screen, frames nobody sees spend a battery.
// Watching the page rather than wiring each overlay to the board keeps the board from needing to know who opens what.
// How to tell it works: board-holds.test.ts (jsdom: a scrim, a dialog, a class change, a press outside and inside the
// board, visibility, an observer stub); e2e/games.mjs step 12.
// What makes it stale: a new overlay with none of these marks (add its class here), or the shell's scrim renamed.
import type { Hold } from "./frame-scheduler";

/** Anything open over the page that the board's slow turn should wait for. */
export const OVERLAY_SELECTOR = [
  ".scrim", // the shell's ☰ rooms drawer and members drawer (pages/HomePage.tsx)
  ".modal-scrim", '[aria-modal="true"]', // dialogs
  ".loadscreen", ".cutscene", // home/Curtain.tsx, until its picture has gone
  ".floatchat.is-drawer.is-up", // the phone's floating chat pulled up
].join(", ");

/** After a press elsewhere lifts, the turn waits this long more (what the press opened has its first frames). */
export const INPUT_LINGER_MS = 1000;

export function overlayOpen(doc: Pick<Document, "querySelector">): boolean {
  return !!doc.querySelector(OVERLAY_SELECTOR);
}

export interface HoldEnv {
  doc: Document;
  IntersectionObserver?: typeof IntersectionObserver;
  MutationObserver?: typeof MutationObserver;
}

const browserEnv = (): HoldEnv => ({
  doc: document,
  IntersectionObserver: typeof IntersectionObserver === "function" ? IntersectionObserver : undefined,
  MutationObserver: typeof MutationObserver === "function" ? MutationObserver : undefined,
});

export interface WatchOptions {
  /** The board's own box: a press inside it (the board, its tools) is the board's, not a reason to hold. Default: el. */
  own?: Element | null;
  env?: HoldEnv;
}

/**
 * Tell `set` each hold as it starts and ends (hidden and overlay at once, as they are now). `el` is the board's drawing
 * (watched for being on screen). Returns the stop.
 */
export function watchHolds(el: Element, set: (hold: Hold, on: boolean) => void, { own, env = browserEnv() }: WatchOptions = {}): () => void {
  const { doc } = env;
  const mine = own ?? el;
  const stops: (() => void)[] = [];

  const vis = () => set("hidden", doc.visibilityState === "hidden");
  vis();
  doc.addEventListener("visibilitychange", vis);
  stops.push(() => doc.removeEventListener("visibilitychange", vis));

  if (env.IntersectionObserver) {
    const io = new env.IntersectionObserver((entries) => {
      const last = entries[entries.length - 1];
      if (last) set("offscreen", !last.isIntersecting);
    });
    io.observe(el);
    stops.push(() => io.disconnect());
  }

  let over = overlayOpen(doc);
  set("overlay", over);
  if (env.MutationObserver && doc.body) {
    // Drawers and dialogs mount and unmount (childList); the phone's chat drawer changes class. Style and text changes
    // aren't watched, so a chat's messages or the floating chat being dragged cost one cheap query at most.
    const mo = new env.MutationObserver(() => {
      const now = overlayOpen(doc);
      if (now !== over) { over = now; set("overlay", now); }
    });
    mo.observe(doc.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["class", "aria-modal"] });
    stops.push(() => mo.disconnect());
  }

  // A press elsewhere: held from pointerdown (capture, so nothing on the page can hide it) to INPUT_LINGER_MS after the
  // last one lifts.
  let pressed = false;
  let linger: ReturnType<typeof setTimeout> | undefined;
  const onDown = (e: Event) => {
    if (e.target instanceof Node && mine.contains(e.target)) return;
    if (linger !== undefined) { clearTimeout(linger); linger = undefined; }
    if (!pressed) { pressed = true; set("input", true); }
  };
  const onUp = () => {
    if (!pressed) return;
    if (linger !== undefined) clearTimeout(linger);
    linger = setTimeout(() => { linger = undefined; pressed = false; set("input", false); }, INPUT_LINGER_MS);
  };
  const opts = { capture: true, passive: true } as const;
  doc.addEventListener("pointerdown", onDown, opts);
  doc.addEventListener("pointerup", onUp, opts);
  doc.addEventListener("pointercancel", onUp, opts);
  stops.push(() => {
    doc.removeEventListener("pointerdown", onDown, opts);
    doc.removeEventListener("pointerup", onUp, opts);
    doc.removeEventListener("pointercancel", onUp, opts);
    if (linger !== undefined) clearTimeout(linger);
  });
  return () => { for (const s of stops) s(); };
}
