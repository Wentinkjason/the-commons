// What: moving between the home page and a room keeps the one live socket (home/keep-live.ts), on LiveSocket with a
// fake WebSocket; and the socket's "presence" events reach onPresence listeners only, never a room handler.
// Why: the room list re-subscribes on every change of the open room; with no RoomView on the home page that left no
// handler for a moment and the socket was closed and dialled again (brief, 2026-12-02).
// How to tell it works: `npm test -w apps/web`; drop the keeper and "one socket" goes red (the first test shows it).
// Stale when: LiveSocket changes how it closes, or the room list's subscription moves out of the shell.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LiveSocket, type LiveEvent } from "../api/client";
import { subscribeRoomList } from "../live/room-list-live";
import { keepLive } from "./keep-live";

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
  close() { this.readyState = FakeWs.CLOSED; this.onclose?.({ code: 1000 }); }
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }); }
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

const rooms = [{ id: "r1" }, { id: "r2" }];
/** The shell going home -> room -> home: the list's effect cleans up and subscribes again each time (activeId changes). */
function walk(live: LiveSocket) {
  const api = { subscribe: (ids: string[], fn: (e: LiveEvent) => void) => live.add(ids, fn) };
  let list = subscribeRoomList(api, rooms, () => undefined)!;
  FakeWs.all[0]?.open();
  for (let i = 0; i < 4; i++) {
    list();
    list = subscribeRoomList(api, rooms, () => undefined)!;
  }
  return list;
}

describe("home <-> room keeps one socket", () => {
  it("without the keeper the socket is torn down and dialled again on each move (why the keeper exists)", () => {
    const live = new LiveSocket();
    walk(live);
    expect(FakeWs.all.length).toBeGreaterThan(1);
  });

  it("with the keeper there is one socket the whole time, and it closes when the shell goes (sign-out)", () => {
    const live = new LiveSocket();
    const keeper = keepLive({ subscribe: (ids, fn) => live.add(ids, fn) });
    const list = walk(live);
    expect(FakeWs.all).toHaveLength(1);
    expect(FakeWs.all[0].readyState).toBe(FakeWs.OPEN);
    list();
    keeper();
    expect(FakeWs.all[0].readyState).toBe(FakeWs.CLOSED);
  });

  it("presence events go to onPresence listeners and to no room handler", () => {
    const live = new LiveSocket();
    const heard: unknown[] = [];
    const roomEvents: LiveEvent[] = [];
    live.add(["r1"], (e) => roomEvents.push(e));
    const off = live.onPresence((ev) => heard.push(ev));
    FakeWs.all[0].open();
    const data = { member: { type: "user", id: "u2", name: "Ben", isAgent: false }, online: true };
    FakeWs.all[0].emit({ event: "presence", roomId: "", data, at: "2026-12-02T00:00:00Z" });
    expect(heard).toEqual([data]);
    expect(roomEvents).toEqual([]);
    off();
    FakeWs.all[0].emit({ event: "presence", roomId: "", data, at: "2026-12-02T00:00:01Z" });
    expect(heard).toHaveLength(1);
  });
});
