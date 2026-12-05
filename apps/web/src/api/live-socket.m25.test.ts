// What: LiveSocket's timers and backoff (outside review 2026-12-02, M25), on a fake WebSocket and fake timers: one
// pending redial at a time (a dial while one waits replaces it), every wait spread by LIVE_JITTER_SHARE and never
// shortened, the browser's `online` sending a waiting redial at once, any pageshow and the tab shown again bringing a
// hidden page's socket back, and a send the browser refuses answering false instead of throwing.
// Why: the redial timer was a bare setTimeout (each failed dial and each room click while offline started another
// chain), no wait had jitter (every tab an API restart dropped dialled back in the same millisecond), a pagehide with no
// later "persisted" pageshow left the socket down for good, and a throwing ws.send reached the caller.
// How to tell it works: `npm test -w apps/web`; on the code before, the chain test counts 2 timers, the jitter tests
// redial at exactly 500 ms and 1 s, and watchPage, networkBack and the send guard are missing or throw.
// What makes it stale: LiveSocket's backoff steps (500 ms doubling to 30 s; SUBSCRIBE_RETRY_DELAYS) or watchPage's
// events changing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LIVE_JITTER_SHARE, LiveSocket, SUBSCRIBE_RETRY_DELAYS, watchPage } from "./client";

class FakeWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWs[] = [];
  static sendThrows = false;
  readyState = FakeWs.CONNECTING;
  sent: unknown[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) {
    if (FakeWs.sendThrows) throw new Error("InvalidStateError: the socket is closing");
    this.sent.push(JSON.parse(s));
  }
  close(code?: number) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code: code ?? 1000 }); }
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop(code = 1006) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code }); }
}

beforeEach(() => {
  FakeWs.all = [];
  FakeWs.sendThrows = false;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWs);
  vi.stubGlobal("location", { protocol: "http:", host: "example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const last = () => FakeWs.all[FakeWs.all.length - 1];

describe("M25: one pending redial at a time", () => {
  it("a dial while a redial waits (a room click while offline) replaces it: one timer, not one chain per failed dial", () => {
    const live = new LiveSocket({ random: () => 0 });
    live.add(["r1"], () => undefined);
    last().drop(); // offline: a redial waits 500 ms
    expect(vi.getTimerCount()).toBe(1);
    live.add(["r2"], () => undefined); // a click: dials at once
    expect(FakeWs.all).toHaveLength(2);
    last().drop(); // and fails too
    expect(vi.getTimerCount()).toBe(1);
    live.add(["r3"], () => undefined);
    last().drop();
    expect(vi.getTimerCount()).toBe(1);
    // Ten minutes offline: one dial per backoff step, never two at once.
    for (let i = 0; i < 40; i++) {
      vi.advanceTimersToNextTimer();
      expect(vi.getTimerCount()).toBe(0);
      last().drop();
      expect(vi.getTimerCount()).toBe(1);
    }
  });

  it("the last handler leaving cancels a waiting redial (nothing dials after sign-out)", () => {
    const live = new LiveSocket({ random: () => 0 });
    const off = live.add(["r1"], () => undefined);
    last().drop();
    expect(vi.getTimerCount()).toBe(1);
    off();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(60_000);
    expect(FakeWs.all).toHaveLength(1);
  });
});

describe("M25: every wait is spread, never shortened", () => {
  it("the redial after a drop: 500 ms plus up to LIVE_JITTER_SHARE of it, from Math.random by default", () => {
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    last().open();
    last().drop();
    const at = 500 + Math.floor(500 * LIVE_JITTER_SHARE * 0.5); // 575
    vi.advanceTimersByTime(at - 1);
    expect(FakeWs.all).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(FakeWs.all).toHaveLength(2);
  });

  it("two tabs dropped together dial back at different times", () => {
    const a = new LiveSocket({ random: () => 0.1 });
    const b = new LiveSocket({ random: () => 0.9 });
    a.add(["r1"], () => undefined);
    const wsA = last();
    b.add(["r1"], () => undefined);
    const wsB = last();
    wsA.open(); wsB.open();
    wsA.drop(); wsB.drop();
    vi.advanceTimersByTime(500 + Math.floor(500 * LIVE_JITTER_SHARE * 0.1));
    expect(FakeWs.all).toHaveLength(3); // a's redial only
    vi.advanceTimersByTime(Math.floor(500 * LIVE_JITTER_SHARE * 0.9));
    expect(FakeWs.all).toHaveLength(4);
  });

  it("a room the hub asked to retry is asked again after its step plus the spread", () => {
    const live = new LiveSocket({ random: () => 0.5 });
    live.add(["r1"], () => undefined);
    const ws = last();
    ws.open();
    ws.onmessage?.({ data: JSON.stringify({ op: "subscribed", roomIds: [], refused: ["r1"], retry: ["r1"], error: "busy" }) });
    const subscribes = () => ws.sent.filter((f) => (f as { op: string }).op === "subscribe").length;
    const at = SUBSCRIBE_RETRY_DELAYS[0] + Math.floor(SUBSCRIBE_RETRY_DELAYS[0] * LIVE_JITTER_SHARE * 0.5);
    vi.advanceTimersByTime(at - 1);
    expect(subscribes()).toBe(1);
    vi.advanceTimersByTime(1);
    expect(subscribes()).toBe(2);
  });
});

describe("M25: the page and the network coming back", () => {
  function fakePage() {
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: "visible" as DocumentVisibilityState });
    return { win, doc };
  }

  it("a pagehide with no persisted pageshow after it: the next pageshow, or the tab shown again, dials again", () => {
    const live = new LiveSocket({ random: () => 0 });
    const { win, doc } = fakePage();
    watchPage(live, win as unknown as Window, doc as unknown as Document);
    live.add(["r1"], () => undefined);
    last().open();
    win.dispatchEvent(new Event("pagehide"));
    expect(FakeWs.all[0].readyState).toBe(FakeWs.CLOSED);
    vi.advanceTimersByTime(60_000);
    expect(FakeWs.all).toHaveLength(1); // hidden: nothing dials
    win.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: false }));
    expect(FakeWs.all).toHaveLength(2);

    last().open();
    win.dispatchEvent(new Event("pagehide"));
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(FakeWs.all).toHaveLength(3);
  });

  it("`online` sends a redial waiting out a long backoff at once; with the socket up it does nothing", () => {
    const live = new LiveSocket({ random: () => 0 });
    const { win, doc } = fakePage();
    watchPage(live, win as unknown as Window, doc as unknown as Document);
    live.add(["r1"], () => undefined);
    for (let i = 0; i < 7; i++) { last().drop(); vi.advanceTimersToNextTimer(); } // the backoff is at 30 s now
    last().drop();
    const before = FakeWs.all.length;
    vi.advanceTimersByTime(10_000);
    expect(FakeWs.all).toHaveLength(before); // still waiting
    win.dispatchEvent(new Event("online"));
    expect(FakeWs.all).toHaveLength(before + 1);
    expect(vi.getTimerCount()).toBe(0);
    last().open();
    win.dispatchEvent(new Event("online"));
    expect(FakeWs.all).toHaveLength(before + 1);
  });
});

describe("M25: a send the browser refuses", () => {
  it("send answers false and throws nothing; a subscribe that couldn't go out isn't waited on", () => {
    const live = new LiveSocket({ random: () => 0 });
    live.add(["r1"], () => undefined);
    last().open();
    FakeWs.sendThrows = true;
    expect(() => live.send({ op: "typing", roomId: "r1" })).not.toThrow();
    expect(live.send({ op: "typing", roomId: "r1" })).toBe(false);
    expect(() => live.add(["r2"], () => undefined)).not.toThrow();
  });
});
