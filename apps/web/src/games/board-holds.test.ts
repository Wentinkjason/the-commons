// @vitest-environment jsdom
// What: what holds the 3D board still (games/board-holds.ts), in jsdom: the shell's scrim (the ☰ drawer), a dialog, the
// load screen, the phone's floating chat pulled up (a class change) start and end the overlay hold; the page going
// hidden; the board scrolled off screen (an IntersectionObserver stub); a press outside the board's box holds until
// INPUT_LINGER_MS after it lifts, a press inside it (the board, its tools) doesn't; the stop function lets go of
// everything.
// Why: the drawer that wouldn't open over a turning 3D board (2026-12-04). How to tell it works: `npm test -w apps/web`.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Hold } from "./frame-scheduler";
import { INPUT_LINGER_MS, OVERLAY_SELECTOR, overlayOpen, watchHolds } from "./board-holds";

const flush = () => new Promise((r) => setTimeout(r, 0)); // MutationObserver records arrive in a microtask

function recorder() {
  const now: Partial<Record<Hold, boolean>> = {};
  const calls: [Hold, boolean][] = [];
  return { now, calls, set: (h: Hold, on: boolean) => { now[h] = on; calls.push([h, on]); } };
}

/** An IntersectionObserver stand-in the test can fire. */
function ioStub() {
  const made: { cb: IntersectionObserverCallback; observed: Element[]; gone: boolean }[] = [];
  class IO {
    rec: (typeof made)[number];
    constructor(cb: IntersectionObserverCallback) { this.rec = { cb, observed: [], gone: false }; made.push(this.rec); }
    observe(el: Element) { this.rec.observed.push(el); }
    disconnect() { this.rec.gone = true; }
  }
  const fire = (isIntersecting: boolean) => {
    for (const m of made) if (!m.gone) m.cb([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
  };
  return { IO: IO as unknown as typeof IntersectionObserver, made, fire };
}

afterEach(() => { document.body.innerHTML = ""; });

describe("what holds the 3D board", () => {
  it("knows the overlays: the shell's scrim, a dialog's, an aria-modal, the load screen, a cutscene, the chat drawer up", () => {
    expect(overlayOpen(document)).toBe(false);
    for (const html of [
      '<div class="scrim"></div>', '<div class="modal-scrim"></div>', '<div role="dialog" aria-modal="true"></div>',
      '<div class="loadscreen"></div>', '<div class="cutscene leaving"></div>', '<section class="floatchat is-drawer is-up"></section>',
    ]) {
      document.body.innerHTML = html;
      expect(overlayOpen(document), html).toBe(true);
    }
    // The floating chat as a desktop window, or the phone's bar pulled down, is not over the board.
    document.body.innerHTML = '<section class="floatchat"></section><section class="floatchat is-drawer"></section>';
    expect(overlayOpen(document)).toBe(false);
    expect(OVERLAY_SELECTOR).toContain(".scrim");
  });

  it("the ☰ drawer's scrim mounting and unmounting starts and ends the overlay hold", async () => {
    const board = document.createElement("div");
    document.body.append(board);
    const r = recorder();
    const stop = watchHolds(board, r.set, { env: { doc: document, MutationObserver } });
    expect(r.now).toEqual({ hidden: false, overlay: false });
    const app = document.createElement("div");
    app.className = "app drawer-rooms";
    const scrim = document.createElement("div");
    scrim.className = "scrim";
    document.body.append(app, scrim);
    await flush();
    expect(r.now.overlay).toBe(true);
    scrim.remove();
    await flush();
    expect(r.now.overlay).toBe(false);
    // Unrelated changes (a chat message, a class elsewhere) say nothing.
    const n = r.calls.length;
    board.append(document.createElement("p"));
    board.className = "board3d x";
    await flush();
    expect(r.calls.length).toBe(n);
    stop();
    document.body.append(scrim);
    await flush();
    expect(r.now.overlay).toBe(false); // stopped: no longer watching
  });

  it("the phone's floating chat pulled up (a class change) holds; pulled down lets go", async () => {
    document.body.innerHTML = '<section class="floatchat is-drawer"></section><div id="b"></div>';
    const r = recorder();
    const stop = watchHolds(document.getElementById("b")!, r.set, { env: { doc: document, MutationObserver } });
    const chat = document.querySelector("section")!;
    chat.className = "floatchat is-drawer is-up";
    await flush();
    expect(r.now.overlay).toBe(true);
    chat.className = "floatchat is-drawer";
    await flush();
    expect(r.now.overlay).toBe(false);
    stop();
  });

  it("an overlay already open when the board starts holds at once", () => {
    document.body.innerHTML = '<div class="loadscreen"></div><div id="b"></div>';
    const r = recorder();
    watchHolds(document.getElementById("b")!, r.set, { env: { doc: document, MutationObserver } })();
    expect(r.now.overlay).toBe(true);
  });

  it("the page hidden holds, visible again lets go", () => {
    const board = document.createElement("div");
    let state: DocumentVisibilityState = "visible";
    Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
    const r = recorder();
    const stop = watchHolds(board, r.set, { env: { doc: document } });
    expect(r.now.hidden).toBe(false);
    state = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(r.now.hidden).toBe(true);
    state = "visible";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(r.now.hidden).toBe(false);
    stop();
    state = "hidden";
    document.dispatchEvent(new Event("visibilitychange"));
    expect(r.now.hidden).toBe(false);
    delete (document as { visibilityState?: unknown }).visibilityState;
  });

  it("a press elsewhere on the page holds from pointerdown to INPUT_LINGER_MS after it lifts; one on the board's box doesn't", () => {
    vi.useFakeTimers();
    try {
      document.body.innerHTML = '<div class="chess-board"><div class="board3d"><canvas></canvas></div><button id="tool">SLOW TURN</button></div><button id="menu">☰</button>';
      const board = document.querySelector(".board3d")!;
      const r = recorder();
      const stop = watchHolds(board, r.set, { own: document.querySelector(".chess-board"), env: { doc: document } });
      const press = (sel: string, type: string) => document.querySelector(sel)!.dispatchEvent(new Event(type, { bubbles: true }));
      // On the board, or its own tools: the board's business (a drag turns it; SLOW TURN starts it at once).
      press("canvas", "pointerdown");
      press("#tool", "pointerdown");
      press("#tool", "pointerup");
      expect(r.now.input).toBeUndefined();
      // ☰: held at once, still held while the finger is down and for INPUT_LINGER_MS after it lifts.
      press("#menu", "pointerdown");
      expect(r.now.input).toBe(true);
      vi.advanceTimersByTime(5000);
      expect(r.now.input).toBe(true);
      press("#menu", "pointerup");
      vi.advanceTimersByTime(INPUT_LINGER_MS - 1);
      expect(r.now.input).toBe(true);
      // A second press before it lets go starts the wait again.
      press("#menu", "pointerdown");
      press("#menu", "pointercancel");
      vi.advanceTimersByTime(INPUT_LINGER_MS - 1);
      expect(r.now.input).toBe(true);
      vi.advanceTimersByTime(1);
      expect(r.now.input).toBe(false);
      expect(r.calls.filter(([h]) => h === "input")).toEqual([["input", true], ["input", false]]);
      // Stopped: presses say nothing, and a pending wait is dropped.
      press("#menu", "pointerdown");
      press("#menu", "pointerup");
      stop();
      vi.advanceTimersByTime(INPUT_LINGER_MS * 2);
      expect(r.calls.filter(([h]) => h === "input")).toEqual([["input", true], ["input", false], ["input", true]]);
      press("#menu", "pointerdown");
      expect(r.calls.filter(([h]) => h === "input")).toHaveLength(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it("off screen (IntersectionObserver) holds, back on screen lets go; stop disconnects it", () => {
    const board = document.createElement("div");
    const io = ioStub();
    const r = recorder();
    const stop = watchHolds(board, r.set, { env: { doc: document, IntersectionObserver: io.IO } });
    expect(io.made[0].observed).toEqual([board]);
    io.fire(false);
    expect(r.now.offscreen).toBe(true);
    io.fire(true);
    expect(r.now.offscreen).toBe(false);
    stop();
    expect(io.made[0].gone).toBe(true);
  });
});
