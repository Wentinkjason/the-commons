// What: PHASE3-SPEC C0b's web seam: LiveSocket.onOp(prefix, fn). Frames with an `op` other than the hub's subscribe acks
// (D2's doc.state, doc.ack, doc.update...; K1a's canvas.*; an {op:"error"}) reach the listeners registered for a prefix
// they start with, in arrival order; the acks keep their own path (isLiveFor still works); an unsubscribed listener
// hears nothing more; a throwing listener doesn't stop the others; a frame from a socket left behind is ignored (R1).
// Why: D3's doc provider and K2's canvas speak their ops over the one shared socket; before this the socket routed only
// `subscribed`/`unsubscribed` and dropped every other op frame.
// How to tell it works: `npm test -w apps/web` (a fake WebSocket, fake timers).
// What makes it stale: a second socket per app, or the hub's acks changing shape.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSocket } from "./client";

class FakeWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWs[] = [];
  readyState = FakeWs.CONNECTING;
  sent: any[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code?: number) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code: code ?? 1000 }); }
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop(code = 1006) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code }); }
  frame(o: unknown) { this.onmessage?.({ data: JSON.stringify(o) }); }
}

beforeEach(() => {
  FakeWs.all = [];
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWs);
  vi.stubGlobal("location", { protocol: "http:", host: "example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("LiveSocket.onOp (PHASE3-SPEC C0b)", () => {
  it("routes op frames by prefix, in order; acks keep their own path; off stops it; a throwing listener stops nobody", () => {
    const live = new LiveSocket();
    const events: unknown[] = [];
    live.add(["r1"], (e) => events.push(e));
    const docs: unknown[] = [];
    const errors: unknown[] = [];
    const offDocs = live.onOp("doc.", (f) => docs.push(f));
    live.onOp("doc.", () => { throw new Error("one bad listener"); });
    live.onOp("error", (f) => errors.push(f));
    const ws = FakeWs.all[0];
    ws.open();
    ws.frame({ op: "subscribed", roomIds: ["r1"], refused: [] });
    expect(live.isLiveFor("r1")).toBe(true);
    ws.frame({ op: "doc.state", docId: "d1", version: 3 });
    ws.frame({ op: "doc.ack", version: 4 });
    ws.frame({ op: "canvas.ack", accepted: [] });
    ws.frame({ op: "error", error: "Agents edit docs over REST or MCP" });
    ws.frame({ event: "message.created", roomId: "r1", data: {}, at: "x" });
    expect(docs).toEqual([{ op: "doc.state", docId: "d1", version: 3 }, { op: "doc.ack", version: 4 }]);
    expect(errors).toEqual([{ op: "error", error: "Agents edit docs over REST or MCP" }]);
    expect(events).toHaveLength(1); // ops never reach room handlers, events never reach op listeners
    offDocs();
    ws.frame({ op: "doc.update", version: 5 });
    expect(docs).toHaveLength(2);
  });

  it("ignores op frames from a socket it already left behind (R1)", () => {
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    const got: unknown[] = [];
    live.onOp("doc.", (f) => got.push(f));
    const first = FakeWs.all[0];
    first.open();
    first.drop();
    vi.advanceTimersByTime(30_000);
    const second = FakeWs.all[1];
    second.open();
    first.frame({ op: "doc.state", from: "old" });
    second.frame({ op: "doc.state", from: "new" });
    expect(got).toEqual([{ op: "doc.state", from: "new" }]);
  });

  it("D3: send says whether the frame went out; onSocketClose hears the code of a close we didn't ask for, before the room stops being live", () => {
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    const ws = FakeWs.all[0];
    expect(live.send({ op: "doc.open", docId: "d1" })).toBe(false); // not open yet: dropped, not queued
    ws.open();
    ws.frame({ op: "subscribed", roomIds: ["r1"] });
    expect(live.send({ op: "doc.open", docId: "d1" })).toBe(true);
    expect(ws.sent.some((f) => f.op === "doc.open")).toBe(true);
    const heard: string[] = [];
    live.onSocketClose((code) => heard.push(`close ${code}`));
    live.onLiveChange(() => heard.push(`live=${live.isLiveFor("r1")}`));
    ws.drop(4008);
    expect(heard).toEqual(["close 4008", "live=false"]);
  });
});
