// What: the web LiveSocket (client.ts) against test crew run 2's reconnect recheck (R1, R2, R3/bug 4, R4, R5), with a
// fake WebSocket whose close can be reported late, as a browser does.
// Why: R1, a 4001 from the socket closed when the last handler left, arriving after a new socket opened, set the
// client "ended" and forgot the live new socket. R2, a subscribe the hub couldn't run was never counted off, so the
// room never went live on that socket (the hub now always answers `subscribed`, with `retry`). R3, a person in 201
// rooms sent one frame the hub refused whole. R4, a leave and rejoin through the API left the room "live" across the
// gap (the hub now says `unsubscribed {left}` and `subscribed {auto}`). R5, a session ended while the socket was down
// gives 401 on the upgrade, which a browser reports as close 1006, so the client retried forever looking signed in.
// Review of run 2, finding 7: with R1, a server-closed socket replaced before its close event ran no longer counted
// as a drop, so the new socket's open skipped the reconnect listeners (last describe).
// How to tell it works: `npm test -w apps/web` passes. Stale when: the hub's acks or close codes change, or LiveSocket
// stops being one socket per app.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SUBSCRIBE_MAX_ROOMS, type Me } from "@commons/shared";
import { ApiRequestError, DIAL_CHECK_AFTER, LIVE_REFUSED_CLOSES, LiveSocket, REFUSED_RETRY_MAX_MS, REFUSED_RETRY_MS, SESSION_ENDED_CLOSE, SUBSCRIBE_RETRY_DELAYS, type LiveEvent } from "./client";
import { watchSessionEnd } from "./session";

class FakeWs {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static all: FakeWs[] = [];
  /** When true, close() only starts closing; the test reports the close later with drop(). */
  static lateClose = false;
  readyState = FakeWs.CONNECTING;
  sent: any[] = [];
  onopen?: () => void;
  onmessage?: (m: { data: string }) => void;
  onclose?: (e: { code: number }) => void;
  constructor(public url: string) { FakeWs.all.push(this); }
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() {
    if (FakeWs.lateClose) { this.readyState = FakeWs.CLOSING; return; }
    this.readyState = FakeWs.CLOSED;
    this.onclose?.({ code: 1000 });
  }
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop(code = 1006) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code }); }
  emit(ev: unknown) { this.onmessage?.({ data: JSON.stringify(ev) }); }
}

beforeEach(() => {
  FakeWs.all = [];
  FakeWs.lateClose = false;
  vi.useFakeTimers();
  vi.stubGlobal("WebSocket", FakeWs);
  vi.stubGlobal("location", { protocol: "http:", host: "example.test" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const subscribes = (ws: FakeWs) => ws.sent.filter((f) => f.op === "subscribe");

describe("R1: a late close from a socket we already left behind", () => {
  it("a 4001 on the old socket, reported after a new socket opened, neither ends the session nor forgets the new socket", () => {
    FakeWs.lateClose = true; // a browser reports our own close later
    const live = new LiveSocket();
    const ended = vi.fn();
    live.onSessionEnded(ended);
    const off = live.add(["r1"], () => undefined);
    const old = FakeWs.all[0];
    old.open();
    off(); // no handlers left (a room click before the next view mounted): LiveSocket closes this socket
    const seen: LiveEvent[] = [];
    live.add(["r2"], (e) => seen.push(e)); // the next view mounts: a new socket
    const now = FakeWs.all[1];
    expect(now).toBeDefined();
    now.open();
    now.emit({ op: "subscribed", roomIds: ["r2"], refused: [] });
    expect(live.isLiveFor("r2")).toBe(true);

    old.drop(SESSION_ENDED_CLOSE); // the hub had ended that socket's session (or answered our close with 4001)
    expect(ended).not.toHaveBeenCalled();
    expect(live.isLiveFor("r2")).toBe(true);
    now.emit({ event: "message.created", roomId: "r2", data: {}, at: "" });
    expect(seen.map((e) => e.event)).toEqual(["message.created"]);
    vi.advanceTimersByTime(60_000);
    expect(FakeWs.all).toHaveLength(2); // nothing re-dialled: the new socket is still the one

    // A real 4001 on the CURRENT socket still ends the session.
    now.drop(SESSION_ENDED_CLOSE);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  it("an event still arriving on the old socket reaches no handler", () => {
    FakeWs.lateClose = true;
    const live = new LiveSocket();
    const off = live.add(["r1"], () => undefined);
    const old = FakeWs.all[0];
    old.open();
    off();
    const seen: LiveEvent[] = [];
    live.add(["r1"], (e) => seen.push(e));
    old.emit({ event: "message.created", roomId: "r1", data: {}, at: "" });
    expect(seen).toEqual([]);
  });
});

describe("R2: refused rooms are counted off and asked for again with backoff", () => {
  it("a `retry` answer: not live, asked again after 1 s, live once the hub takes it; a plain refusal is not retried", () => {
    const live = new LiveSocket({ random: () => 0 }); // M25: no jitter, so the steps are exact
    live.add(["r1", "r2"], () => undefined);
    const ws = FakeWs.all[0];
    ws.open();
    expect(subscribes(ws)).toEqual([{ op: "subscribe", roomIds: ["r1", "r2"] }]);
    ws.emit({ op: "subscribed", roomIds: [], refused: ["r1", "r2"], retry: ["r1"], error: "Couldn't check membership just now, try again" });
    expect(live.isLiveFor("r1")).toBe(false);
    vi.advanceTimersByTime(SUBSCRIBE_RETRY_DELAYS[0] - 1);
    expect(subscribes(ws)).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(subscribes(ws)).toEqual([{ op: "subscribe", roomIds: ["r1", "r2"] }, { op: "subscribe", roomIds: ["r1"] }]);
    ws.emit({ op: "subscribed", roomIds: [], refused: ["r1"], retry: ["r1"], error: "busy" }); // again: 2 s this time
    vi.advanceTimersByTime(SUBSCRIBE_RETRY_DELAYS[1] - 1);
    expect(subscribes(ws)).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(subscribes(ws)).toHaveLength(3);
    ws.emit({ op: "subscribed", roomIds: ["r1"], refused: [] });
    expect(live.isLiveFor("r1")).toBe(true);
    expect(live.isLiveFor("r2")).toBe(false); // not a member: never asked again
    vi.advanceTimersByTime(10 * 60_000);
    expect(subscribes(ws)).toHaveLength(3);
  });

  it("a retry is dropped when nobody wants the room any more, and with the socket", () => {
    const live = new LiveSocket();
    const off = live.add(["r1"], () => undefined);
    live.add(["r9"], () => undefined);
    const ws = FakeWs.all[0];
    ws.open();
    ws.emit({ op: "subscribed", roomIds: ["r9"], refused: ["r1"], retry: ["r1"], error: "busy" });
    off();
    vi.advanceTimersByTime(60_000);
    expect(subscribes(ws).flatMap((f) => f.roomIds)).toEqual(["r1", "r9"]); // the first subscribe only
  });
});

describe("R3 (bug 4): more than SUBSCRIBE_MAX_ROOMS rooms", () => {
  it("subscribes in chunks of at most 200 ids; each chunk's answer counts its own rooms off; unsubscribes chunk too", () => {
    const live = new LiveSocket();
    const ids = Array.from({ length: 2 * SUBSCRIBE_MAX_ROOMS + 1 }, (_, i) => `r${i}`);
    const off = live.add(ids, () => undefined);
    live.add(["keep"], () => undefined);
    const ws = FakeWs.all[0];
    ws.open();
    const frames = subscribes(ws);
    expect(frames.map((f) => f.roomIds.length)).toEqual([200, 200, 2]);
    expect(frames.flatMap((f) => f.roomIds)).toEqual([...ids, "keep"]);
    for (const f of frames) ws.emit({ op: "subscribed", roomIds: f.roomIds, refused: [] });
    expect(ids.every((id) => live.isLiveFor(id))).toBe(true);
    off();
    expect(ws.sent.filter((f) => f.op === "unsubscribe").map((f) => f.roomIds.length)).toEqual([200, 200, 1]);
    expect(live.isLiveFor("keep")).toBe(true);
  });
});

describe("R4: the hub's unasked acks when I leave and rejoin", () => {
  it("unsubscribed {left} ends live for that room only; subscribed {auto} makes it live again", () => {
    const live = new LiveSocket();
    const changes = vi.fn();
    live.onLiveChange(changes);
    live.add(["r1", "r2"], () => undefined);
    const ws = FakeWs.all[0];
    ws.open();
    ws.emit({ op: "subscribed", roomIds: ["r1", "r2"], refused: [] });
    expect(changes).toHaveBeenCalledTimes(1);
    ws.emit({ event: "member.left", roomId: "r1", data: { type: "user", id: "me" }, at: "" });
    ws.emit({ op: "unsubscribed", roomIds: ["r1"], left: true });
    expect(live.isLiveFor("r1")).toBe(false);
    expect(live.isLiveFor("r2")).toBe(true);
    expect(changes).toHaveBeenCalledTimes(2);
    ws.emit({ op: "subscribed", roomIds: ["r1"], refused: [], auto: true });
    expect(live.isLiveFor("r1")).toBe(true);
    expect(changes).toHaveBeenCalledTimes(3);
    // An answer to our own unsubscribe (no `left`) is not a leave.
    ws.emit({ op: "unsubscribed", roomIds: ["r2"] });
    expect(live.isLiveFor("r2")).toBe(true);
  });

  it("an auto ack never counts off a subscribe of ours, and confirms nothing nobody wants", () => {
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    const ws = FakeWs.all[0];
    ws.open(); // subscribe [r1] unanswered
    ws.emit({ op: "subscribed", roomIds: ["r1"], refused: [], auto: true });
    expect(live.isLiveFor("r1")).toBe(false); // our subscribe's answer decides
    ws.emit({ op: "subscribed", roomIds: ["r1"], refused: [] });
    expect(live.isLiveFor("r1")).toBe(true);
    ws.emit({ op: "subscribed", roomIds: ["dm-new"], refused: [], auto: true });
    expect(live.isLiveFor("dm-new")).toBe(false); // HomePage reloads the list and subscribes it
  });

  it("left while the socket was down (refused on reconnect), then rejoined: the auto ack makes the room live", () => {
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop();
    vi.advanceTimersByTime(30_000);
    const ws = FakeWs.all[1];
    ws.open();
    ws.emit({ op: "subscribed", roomIds: [], refused: ["r1"] }); // not a member any more
    expect(live.isLiveFor("r1")).toBe(false);
    ws.emit({ op: "subscribed", roomIds: ["r1"], refused: [], auto: true }); // I accepted an invite again
    expect(live.isLiveFor("r1")).toBe(true);
  });
});

describe("R5: dials that keep failing re-check the session", () => {
  const me = { id: "u1", email: "a@example.com", displayName: "A" } as Me;

  it(`after ${DIAL_CHECK_AFTER} failed dials in a row, GET /me; a 401 signs out as a 4001 would`, async () => {
    const live = new LiveSocket();
    const getMe = vi.fn(async () => { throw new ApiRequestError(401, "Not signed in"); });
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(); // the API restarts; meanwhile the session is ended elsewhere
    for (let i = 1; i < DIAL_CHECK_AFTER; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      FakeWs.all[i].drop(1006); // the upgrade got a 401: a browser sees only 1006, no open
    }
    expect(getMe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(30_000);
    FakeWs.all[DIAL_CHECK_AFTER].drop(1006);
    await vi.advanceTimersByTimeAsync(0);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).toHaveBeenCalledWith(undefined);
    watch.stop();
  });

  it("when /me still answers, nothing changes and the socket keeps retrying; a dial that opens resets the count", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn(async () => me);
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop();
    for (let i = 1; i <= DIAL_CHECK_AFTER; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      FakeWs.all[i].drop(1006);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).toHaveBeenLastCalledWith(me);
    await vi.advanceTimersByTimeAsync(30_000);
    const next = FakeWs.all[DIAL_CHECK_AFTER + 1];
    expect(next).toBeDefined(); // still dialling
    next.open(); // the API is back
    next.drop(); // one more blip: an opened socket's drop is no failed dial
    for (let i = 1; i < DIAL_CHECK_AFTER; i++) {
      await vi.advanceTimersByTimeAsync(30_000);
      FakeWs.all.at(-1)!.drop(1006);
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(getMe).toHaveBeenCalledTimes(1); // the count started again after the open
    watch.stop();
  });
});

describe("review of run 2, finding 7: a server-closed socket replaced before its close event still counts as a drop", () => {
  it("the new socket's open runs the reconnect listeners; the old socket's late close changes nothing", () => {
    const live = new LiveSocket();
    const reconnected = vi.fn();
    live.onReconnect(reconnected);
    live.add(["r1"], () => undefined);
    const old = FakeWs.all[0];
    old.open();
    old.emit({ op: "subscribed", roomIds: ["r1"], refused: [] });
    old.readyState = FakeWs.CLOSING; // the hub (1008) or a proxy closed it; the browser is finishing the handshake
    live.add(["r2"], () => undefined); // a room click: a new subscriber dials before the close event runs
    const now = FakeWs.all[1];
    expect(now).toBeDefined();
    old.drop(1000); // the late close: ignored (R1)
    now.open();
    expect(reconnected).toHaveBeenCalledTimes(1);
    expect(subscribes(now)).toEqual([{ op: "subscribe", roomIds: ["r1", "r2"] }]);
  });

  it("a socket we closed ourselves (the last handler left) is not a drop", () => {
    FakeWs.lateClose = true;
    const live = new LiveSocket();
    const reconnected = vi.fn();
    live.onReconnect(reconnected);
    const off = live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    off();
    live.add(["r2"], () => undefined);
    FakeWs.all[1].open();
    expect(reconnected).not.toHaveBeenCalled();
  });
});

// Outside review 2026-12-02, H3 follow-up: the hub refuses a socket over a cap by letting it open and closing it
// 4429 or 1013. An open resets the ordinary backoff, so before this the client redialled every 500 ms for as long as
// the cap held.
describe("a socket the hub refuses over a cap (4429 / 1013) is redialled slowly", () => {
  it("each refusal waits longer (5 s, 10 s, ... up to 60 s) even though every dial opened; an ordinary drop clears it", () => {
    const live = new LiveSocket({ random: () => 0 }); // M25: no jitter, so the steps are exact
    live.add(["r1"], () => undefined);
    const refuse = (code: number) => { const ws = FakeWs.all[FakeWs.all.length - 1]; ws.open(); ws.drop(code); };
    refuse(LIVE_REFUSED_CLOSES[0]);
    vi.advanceTimersByTime(REFUSED_RETRY_MS - 1);
    expect(FakeWs.all).toHaveLength(1); // no redial at 500 ms, 1 s, 2 s, 4 s
    vi.advanceTimersByTime(1);
    expect(FakeWs.all).toHaveLength(2);
    refuse(LIVE_REFUSED_CLOSES[1]);
    vi.advanceTimersByTime(2 * REFUSED_RETRY_MS - 1);
    expect(FakeWs.all).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(FakeWs.all).toHaveLength(3);
    for (let i = 0; i < 6; i++) { refuse(4429); vi.advanceTimersByTime(REFUSED_RETRY_MAX_MS); } // never past the ceiling
    expect(FakeWs.all).toHaveLength(9);
    refuse(1006); // an ordinary drop: the usual quick redial, and the refusal count starts over
    vi.advanceTimersByTime(500);
    expect(FakeWs.all).toHaveLength(10);
    refuse(4429);
    vi.advanceTimersByTime(REFUSED_RETRY_MS);
    expect(FakeWs.all).toHaveLength(11);
  });
});
