// What: when the load screen (home/LoadScreen.tsx) shows and when it leaves (PHASE1-SPEC "Home page", 2026-12-02).
// It starts on a cold load of the app and after a sign-in or sign-up; nothing else starts it, so ordinary navigation
// inside the app never shows it. It leaves (cross-fading, or at once under prefers-reduced-motion) as soon as the
// first data is in (the room shell's GET /rooms answered and, on a room's address, that room is drawn or said to be
// out of reach: pages/HomePage.tsx firstDataIn, since 2026-12-04), at once when that load failed (the error page shows instead
// of a frozen picture), when the session check finds nobody signed in (the sign-in page has its own art), or when it
// isn't waiting for data (a cold load of /profile or /agents) once the session is known; and after LOAD_CAP_MS whatever
// is still pending, so a request that hangs never traps anyone behind it.
// Why: Jason (2026-12-02): "It'd be cool if there was a transitionary load screen between when you sign in and when
// you get to the home page."
// How to tell it works: home/load-gate.test.ts drives every rule with an injected timer; e2e/home.mjs in a browser.
// What makes it stale: a second "first data" the home must wait for (add it to dataReady's caller), or the cap.
// Agent review (2026-12-04, "splash over sign-in"): a cold load of a page for signed-out people (coldLoadShows) doesn't
// start it, and finding nobody signed in takes it away at once with no fade.

export type GatePhase = "off" | "showing" | "leaving" | "gone";
export interface GateState { phase: GatePhase; failed: boolean }
/** The longest the picture may stay up, whatever is still loading. */
export const LOAD_CAP_MS = 4000;
/** The cross-fade to the page underneath (none under prefers-reduced-motion). */
export const FADE_MS = 450;
/**
 * The shortest the picture stays up before a signed-in page: one loop of the chess animation (public/art/chess-night,
 * 9 frames of 240 ms, measured 2026-12-02). Jason, 2026-12-02, in the room: "when I refresh the page a image hows but it
 * onlt a like 2 sec ... time it to the gif one loop?". Since the rotation (2026-12-03, src/art/registry.ts) the load
 * screen may show another scene; the chess game's loop is the longest of them (the others are 9 frames of 220 ms, 1.98
 * s), so every one plays at least once. Not applied under prefers-reduced-motion (a still frame shows there), to a
 * visitor who turns out to be signed out, or to a failed load. Stale when a longer load-screen scene joins the
 * registry: src/art/picker.test.ts reads every load scene's frames and fails then, saying to raise this.
 * Since 2026-12-04 the load screen is Cozy Office alone (9 frames of 150 ms, a 1.35 s loop) and the chess game is the
 * GAMES cutscene; the stay is kept at 2.16 s, the length the owner has seen and approved, so Cozy Office plays once
 * and most of a second time. One whole loop would be 1350, two 2700: the owner's call.
 * 2026-12-05: the owner's call, Jason TG 37306 "The load pause need extended a bit more": 2700, Cozy Office twice whole
 * (still under LOAD_CAP_MS, so a hung request still lets go at 4 s).
 */
export const LOAD_MIN_MS = 2700;

export type GateTimer = (fn: () => void, ms: number) => () => void;
const realTimer: GateTimer = (fn, ms) => {
  const t = setTimeout(fn, ms);
  return () => clearTimeout(t);
};
const prefersReducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export interface LoadGate {
  state(): GateState;
  subscribe(fn: () => void): () => void;
  /** Show it. `expectData`: the page coming is the room shell, which says dataReady or failed; else the session is enough. */
  start(expectData: boolean): void;
  /** The session check answered (`signedIn` or not). */
  authSettled(signedIn: boolean): void;
  /** The first data is in: leave. */
  dataReady(): void;
  /** The first load failed: leave at once (no fade) so the error page is seen. */
  failed(): void;
  /** Leave now (a fade, unless reduced motion), the hold and the data aside: the page it was for is no longer the one going. */
  cut(): void;
}

export function createLoadGate(opts: {
  setTimer?: GateTimer; capMs?: number; minMs?: number; fadeMs?: number; reducedMotion?: () => boolean;
  /** Keep the shortest stay under prefers-reduced-motion too (the cutscenes, home/cutscene-rules.ts: a still that holds a
   *  moment and then cuts, instead of one that flashes for a frame when the page is already there). */
  holdReduced?: boolean;
} = {}): LoadGate {
  const setTimer = opts.setTimer ?? realTimer;
  const capMs = opts.capMs ?? LOAD_CAP_MS;
  const fadeMs = opts.fadeMs ?? FADE_MS;
  const reduced = opts.reducedMotion ?? prefersReducedMotion;
  const holdReduced = opts.holdReduced ?? false;
  let st: GateState = { phase: "off", failed: false };
  const minMs = opts.minMs ?? LOAD_MIN_MS;
  let expectData = false;
  let held = false; // inside the first minMs of a showing
  let waiting = false; // a leave arrived while held: go when the hold ends
  const listeners = new Set<() => void>();
  const timers: (() => void)[] = [];
  const clear = () => { while (timers.length) timers.pop()!(); };
  const set = (next: GateState) => {
    st = next;
    listeners.forEach((fn) => fn());
  };
  const leave = (now = false) => {
    if (st.phase !== "showing") return;
    if (held && !now && (holdReduced || !reduced())) { waiting = true; return; }
    clear();
    if (reduced()) { set({ ...st, phase: "gone" }); return; }
    set({ ...st, phase: "leaving" });
    timers.push(setTimer(() => set({ ...st, phase: "gone" }), fadeMs));
  };
  return {
    state: () => st,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    start(want) {
      clear();
      expectData = want;
      set({ phase: "showing", failed: false });
      held = minMs > 0;
      waiting = false;
      if (held) timers.push(setTimer(() => { held = false; if (waiting) leave(); }, minMs));
      timers.push(setTimer(() => leave(true), capMs));
    },
    authSettled(signedIn) {
      // Nothing to wait for: the sign-in page shows at once. Agent review (2026-12-04, "splash over sign-in"): with no
      // fade either, which used to draw the picture fading over the sign-in form a signed-out visit to "/" lands on.
      if (!signedIn) {
        if (st.phase !== "showing" && st.phase !== "leaving") return;
        clear();
        set({ ...st, phase: "gone" });
      } else if (!expectData) leave();
    },
    dataReady: () => leave(),
    failed() {
      if (st.phase !== "showing" && st.phase !== "leaving") return;
      clear();
      set({ phase: "gone", failed: true });
    },
    cut: () => leave(true),
  };
}

/** The app's one gate. */
export const bootGate = createLoadGate();

/**
 * The paths the room shell (pages/HomePage.tsx) serves: "/", "/browse", "/r/:roomId". Only they say dataReady or failed,
 * so only a load of one of them waits for data.
 */
export function isShellPath(pathname: string): boolean {
  return pathname === "/" || pathname === "/browse" || /^\/r\/[^/]+\/?$/.test(pathname);
}

/**
 * Whether a cold load of this address shows the load screen. Not for the pages anyone opens signed out, which carry
 * their own art and need no data: /signin, /signup and the public /agents/connect. Agent review (2026-12-04, "splash
 * over sign-in"): their cold load showed the picture until the session check answered, then faded it out over the
 * form. Someone already signed in who lands on /signin gets the picture from AuthPage, on the way to the page.
 * Decision 11 (2026-12-04): /reset (reset with a code) is one of them.
 */
export function coldLoadShows(pathname: string): boolean {
  return !/^\/(signin|signup|reset|agents\/connect)\/?$/.test(pathname);
}
