// Unit tests for the web client's one shared websocket (LiveSocket in client.ts), with a fake WebSocket.
// WHY: two repairs (2026-12-01) live here and neither is visible without a real network blip: (1) after the socket
// drops and comes back, listeners registered with onReconnect run, so the room list and the bell re-read what
// they missed (a DM opened during the gap, a mention); (2) an event for a room no handler asked for yet (the
// server already subscribed this socket to a just-opened DM) reaches every handler instead of being dropped, so
// HomePage can reload the list and the first message's unread isn't lost.
// Works when: `npm test -w apps/web` passes. Stale when: LiveSocket stops being one socket per app, or the server
// stops auto-subscribing sockets on their own member.joined.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSocket, type LiveEvent } from "./client";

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
  onclose?: () => void;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = FakeWs.CLOSED; this.onclose?.(); }
  // test controls
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop() { this.readyState = FakeWs.CLOSED; this.onclose?.(); }
  emit(ev: LiveEvent) { this.onmessage?.({ data: JSON.stringify(ev) }); }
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

const ev = (event: string, roomId: string, data: unknown = {}): LiveEvent => ({ event, roomId, data, at: "2026-12-01T00:00:00Z" }) as LiveEvent;

describe("LiveSocket", () => {
  it("runs onReconnect listeners after a dropped socket comes back (not on the first connect), and re-subscribes", () => {
    const live = new LiveSocket();
    const seen: LiveEvent[] = [];
    live.add(["r1"], (e) => seen.push(e));
    const resync = vi.fn();
    live.onReconnect(resync);
    FakeWs.all[0].open();
    expect(resync).not.toHaveBeenCalled();

    FakeWs.all[0].drop();
    vi.advanceTimersByTime(30_000);
    expect(FakeWs.all).toHaveLength(2);
    FakeWs.all[1].open();
    expect(FakeWs.all[1].sent).toContainEqual({ op: "subscribe", roomIds: ["r1"] });
    expect(resync).toHaveBeenCalledTimes(1);
  });

  it("an event for a room no handler asked for yet reaches every handler (not only member.joined)", () => {
    const live = new LiveSocket();
    const home: LiveEvent[] = [];
    const roomView: LiveEvent[] = [];
    live.add(["r1", "r2"], (e) => home.push(e));
    live.add(["r1"], (e) => roomView.push(e));
    FakeWs.all[0].open();

    FakeWs.all[0].emit(ev("message.created", "dm-new", { body: "hi" }));
    expect(home.map((e) => e.roomId)).toEqual(["dm-new"]);
    expect(roomView.map((e) => e.roomId)).toEqual(["dm-new"]); // RoomView ignores other rooms itself (roomId check)

    // Known rooms still go only to the handlers that want them.
    FakeWs.all[0].emit(ev("message.created", "r2"));
    expect(home.map((e) => e.roomId)).toEqual(["dm-new", "r2"]);
    expect(roomView.map((e) => e.roomId)).toEqual(["dm-new"]);
  });
});
