// What: the load screen's leave rules (home/load-gate.ts) with an injected timer: data ready, the 4 s cap, a failed load,
// nobody signed in, a page that waits for no data, and prefers-reduced-motion (no fade).
// Why: Jason's load screen must never trap anyone (2026-12-02 brief: "leaves as soon as data is ready or after 4 seconds
// at most even if a request hangs").
// How to tell it works: `npm test -w apps/web`. Stale when: the gate waits for more than the room list.
import { describe, expect, it } from "vitest";
import { FADE_MS, LOAD_CAP_MS, LOAD_MIN_MS, coldLoadShows, createLoadGate, isShellPath } from "./load-gate";

/** A clock the test moves by hand. */
function clock() {
  let now = 0;
  const due: { at: number; fn: () => void; live: boolean }[] = [];
  return {
    setTimer: (fn: () => void, ms: number) => {
      const t = { at: now + ms, fn, live: true };
      due.push(t);
      return () => { t.live = false; };
    },
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const next = due.filter((t) => t.live && t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!next) break;
        now = next.at;
        next.live = false;
        next.fn();
      }
      now = end;
    },
  };
}

describe("the load gate", () => {
  it("is off until started; ordinary navigation (no start) never shows it", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    expect(g.state().phase).toBe("off");
    g.dataReady();
    g.authSettled(true);
    expect(g.state().phase).toBe("off");
  });

  it("leaves when the first data is in: a fade, then gone", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.authSettled(true); // signed in, but the room list isn't in yet: stay
    c.advance(LOAD_MIN_MS); // past the one-loop hold (its own test is below)
    expect(g.state().phase).toBe("showing");
    g.dataReady();
    expect(g.state().phase).toBe("leaving");
    c.advance(FADE_MS);
    expect(g.state()).toEqual({ phase: "gone", failed: false });
  });

  it("leaves after LOAD_CAP_MS even if the request hangs", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.authSettled(true);
    c.advance(LOAD_CAP_MS - 1);
    expect(g.state().phase).toBe("showing");
    c.advance(1);
    expect(g.state().phase).toBe("leaving");
    c.advance(FADE_MS);
    expect(g.state().phase).toBe("gone");
  });

  it("a failed load leaves at once with no fade, marked failed (the error page shows, not a frozen picture)", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.failed();
    expect(g.state()).toEqual({ phase: "gone", failed: true });
    c.advance(LOAD_CAP_MS * 2); // the cap's timer was cleared: nothing comes back
    expect(g.state()).toEqual({ phase: "gone", failed: true });
  });

  // Agent review (2026-12-04, "splash over sign-in"): it used to fade ("leaving", 450 ms) over the sign-in form that a
  // signed-out visit lands on; now it is gone at once.
  it("nobody signed in: gone at once, no fade (the sign-in page has its own picture); a page with no first data leaves once the session is known", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.authSettled(false);
    expect(g.state()).toEqual({ phase: "gone", failed: false });
    c.advance(LOAD_CAP_MS * 2); // its timers were cleared: nothing comes back
    expect(g.state().phase).toBe("gone");
    const h = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    h.start(false); // a cold load of /profile
    h.authSettled(true);
    expect(h.state().phase).toBe("showing"); // signed in: the one-loop hold applies
    c.advance(LOAD_MIN_MS);
    expect(h.state().phase).toBe("leaving");
  });

  // Jason, 2026-12-02: "time it to the gif one loop?" The picture stays for one loop of the animation before a
  // signed-in page, however fast the data came.
  it("holds for one loop (LOAD_MIN_MS) before a signed-in page; data that arrives early leaves when the hold ends", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    g.start(true);
    g.authSettled(true);
    g.dataReady(); // in at once, on a fast connection
    c.advance(LOAD_MIN_MS - 1);
    expect(g.state().phase).toBe("showing");
    c.advance(1);
    expect(g.state().phase).toBe("leaving");
    c.advance(FADE_MS);
    expect(g.state()).toEqual({ phase: "gone", failed: false });
  });
  it("the hold never applies to a signed-out visitor, a failed load, or reduced motion, and never outlasts the cap", () => {
    const c = clock();
    const out = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    out.start(true);
    out.authSettled(false);
    expect(out.state().phase).toBe("gone");
    const bad = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    bad.start(true);
    bad.failed();
    expect(bad.state()).toEqual({ phase: "gone", failed: true });
    const still = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => true });
    still.start(true);
    still.dataReady();
    expect(still.state().phase).toBe("gone");
    const long = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false, minMs: LOAD_CAP_MS * 2 });
    long.start(true);
    c.advance(LOAD_CAP_MS);
    expect(long.state().phase).toBe("leaving");
  });

  it("prefers-reduced-motion: no fade, straight to gone", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => true });
    g.start(true);
    g.dataReady();
    expect(g.state().phase).toBe("gone");
  });

  it("a second start (signing in again) shows it again and re-arms the cap", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => true });
    g.start(true);
    g.dataReady();
    g.start(true);
    expect(g.state().phase).toBe("showing");
    c.advance(LOAD_CAP_MS);
    expect(g.state().phase).toBe("gone");
  });

  it("waits for data only on the room shell's paths", () => {
    for (const p of ["/", "/browse", "/r/0a1b2c3d-0000-4000-8000-000000000000"]) expect(isShellPath(p), p).toBe(true);
    for (const p of ["/profile", "/agents", "/invite/abc", "/signin", "/r/", "/r/x/y", "/nope"]) expect(isShellPath(p), p).toBe(false);
  });

  // Agent review (2026-12-04, "splash over sign-in"): the pages people open signed out show no picture on a cold load.
  it("a cold load shows it everywhere but sign-in, sign-up and how an agent joins", () => {
    // Decision 11 (2026-12-04): /reset, reset with a code, too.
    for (const p of ["/signin", "/signup", "/signup/", "/agents/connect", "/reset"]) expect(coldLoadShows(p), p).toBe(false);
    for (const p of ["/", "/browse", "/agents", "/profile", "/invite/abc", "/r/x", "/signin/x", "/agents/connected", "/nope", "/resets"]) {
      expect(coldLoadShows(p), p).toBe(true);
    }
  });

  it("tells subscribers every change", () => {
    const c = clock();
    const g = createLoadGate({ setTimer: c.setTimer, reducedMotion: () => false });
    const seen: string[] = [];
    g.subscribe(() => seen.push(g.state().phase));
    g.start(true);
    g.dataReady();
    c.advance(LOAD_MIN_MS);
    c.advance(FADE_MS);
    expect(seen).toEqual(["showing", "leaving", "gone"]);
  });
});
