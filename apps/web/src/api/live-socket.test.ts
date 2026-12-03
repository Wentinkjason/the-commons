// Unit tests for the web client's one shared websocket (LiveSocket in client.ts), with a fake WebSocket.
// WHY: two repairs (2026-12-01) live here and neither is visible without a real network blip: (1) after the socket
// drops and comes back, listeners registered with onReconnect run, so the room list and the bell re-read what
// they missed (a DM opened during the gap, a mention); (2) an event for a room no handler asked for yet (the
// server already subscribed this socket to a just-opened DM) reaches every handler instead of being dropped, so
// HomePage can reload the list and the first message's unread isn't lost. (3) A close with code 4001 (the server
// ended this socket's session: logout or expiry) stops the retries and tells onSessionEnded listeners once; the app
// re-checks /me and then resumes the socket or shows sign-in, and a later sign-in in the same tab connects fresh
// (repair 2026-12-01: it used to retry /ws forever with a dead cookie). Review round 2: only a 401 from that /me
// re-check signs out; a network error or a 5xx keeps me signed in and retries with backoff. Round 3: signing out or
// in by hand ends a re-check in flight (its late 401 used to sign out the next person), and (4) a room counts as live
// only once the hub acknowledged its subscription on the current socket (isLiveFor / onLiveChange; the open room's
// catch-up keys on it, live/room-feed.ts). Round 4: a stale ack can't confirm a room re-subscribed since (`pending`),
// and signOut (api/session.ts, what AuthProvider.logout runs) ends the /me re-check only after the server answered,
// so a sign-out that failed on the network still lets a server-ended session sign out.
// Works when: `npm test -w apps/web` passes. Stale when: LiveSocket stops being one socket per app, or the server
// stops auto-subscribing sockets on their own member.joined.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Me } from "@commons/shared";
import { ApiRequestError, LiveSocket, SESSION_ENDED_CLOSE, type LiveEvent } from "./client";
import { signIn, signOut, watchSessionEnd } from "./session";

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
  close(code?: number) {
    // As a browser: a page may close with 1000 or 3000-4999 only; anything else throws (InvalidAccessError).
    if (code !== undefined && code !== 1000 && (code < 3000 || code > 4999)) throw new Error(`InvalidAccessError: close(${code})`);
    this.readyState = FakeWs.CLOSED;
    this.onclose?.({ code: code ?? 1000 });
  }
  // test controls
  open() { this.readyState = FakeWs.OPEN; this.onopen?.(); }
  drop(code = 1006) { this.readyState = FakeWs.CLOSED; this.onclose?.({ code }); }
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

  it("a room is live only once the hub acknowledged it on the current socket; a close or an unsubscribe ends that", () => {
    const live = new LiveSocket();
    const changes = vi.fn();
    live.onLiveChange(changes);
    const offRoom = live.add(["r1"], () => undefined);
    const offList = live.add(["r1", "r2"], () => undefined);
    FakeWs.all[0].open();
    expect(live.isLiveFor("r1")).toBe(false); // open is not enough: the hub subscribes asynchronously
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["r1", "r2"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("r1")).toBe(true);
    expect(live.isLiveFor("r9")).toBe(false);
    expect(changes).toHaveBeenCalledTimes(1);

    FakeWs.all[0].drop();
    expect(live.isLiveFor("r1")).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_000);
    FakeWs.all[1].open();
    expect(live.isLiveFor("r1")).toBe(false); // a new socket starts unacknowledged
    FakeWs.all[1].emit({ op: "subscribed", roomIds: ["r1", "r2"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("r2")).toBe(true);

    offList(); // r2 no longer wanted by anyone
    expect(live.isLiveFor("r2")).toBe(false);
    expect(live.isLiveFor("r1")).toBe(true);
    offRoom();
  });

  it("a stale ack does not confirm a room that was unsubscribed and re-subscribed since (room click while the ack is on the wire)", () => {
    // HomePage's subscription for [ra, rb] is replaced on a room click: unsubscribe [ra, rb], then subscribe again.
    const live = new LiveSocket();
    const offOld = live.add(["ra", "rb"], () => undefined);
    const offOpen = live.add(["rc"], () => undefined);
    FakeWs.all[0].open(); // sends subscribe [ra, rb, rc]; its ack is still on the wire
    offOld(); // unsubscribe [ra, rb]
    const offNew = live.add(["ra", "rb"], () => undefined); // subscribe [ra, rb] again
    // The FIRST subscribe's ack arrives now. The hub has not handled the unsubscribe or the re-subscribe yet.
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["ra", "rb", "rc"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("rc")).toBe(true); // rc was never unsubscribed: one subscribe, one ack
    expect(live.isLiveFor("ra")).toBe(false); // a newer subscribe for ra is still unanswered
    FakeWs.all[0].emit({ op: "unsubscribed", roomIds: ["ra", "rb"] } as unknown as LiveEvent);
    expect(live.isLiveFor("ra")).toBe(false);
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["ra", "rb"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("ra")).toBe(true);
    offNew(); offOpen();
  });

  it("an ack for a room nobody wants any more confirms nothing, and a refused room is counted off", () => {
    const live = new LiveSocket();
    const offA = live.add(["ra"], () => undefined);
    const offKeep = live.add(["rk"], () => undefined);
    FakeWs.all[0].open(); // subscribe [ra, rk]
    offA(); // unsubscribe [ra]; nobody wants ra now
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["ra", "rk"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("ra")).toBe(false);
    expect(live.isLiveFor("rk")).toBe(true);
    // A refused subscribe must not leave the room waiting for an ack forever.
    const offR = live.add(["rr"], () => undefined);
    FakeWs.all[0].emit({ op: "subscribed", roomIds: [], refused: ["rr"] } as unknown as LiveEvent);
    expect(live.isLiveFor("rr")).toBe(false);
    offR();
    const offR2 = live.add(["rr"], () => undefined);
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["rr"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("rr")).toBe(true);
    offR2(); offKeep();
  });

  it("acks are not events: no handler hears them", () => {
    const live = new LiveSocket();
    const seen: LiveEvent[] = [];
    live.add(["r1"], (e) => seen.push(e));
    FakeWs.all[0].open();
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["r1"], refused: [] } as unknown as LiveEvent);
    expect(seen).toEqual([]);
  });

  it("a 4001 close (session ended) stops retrying /ws and tells session-ended listeners once", () => {
    expect(SESSION_ENDED_CLOSE).toBe(4001);
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    const ended = vi.fn();
    const resync = vi.fn();
    live.onSessionEnded(ended);
    live.onReconnect(resync);
    FakeWs.all[0].open();

    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    expect(ended).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeWs.all).toHaveLength(1); // no retry with the dead cookie

    // A component subscribing meanwhile (room switch) must not open a socket either.
    live.add(["r2"], () => undefined);
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeWs.all).toHaveLength(1);
    expect(ended).toHaveBeenCalledTimes(1);
    expect(resync).not.toHaveBeenCalled();
  });

  it("an ordinary drop still retries (only 4001 means the session is gone)", () => {
    const live = new LiveSocket();
    const ended = vi.fn();
    live.onSessionEnded(ended);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(1006);
    vi.advanceTimersByTime(30_000);
    expect(FakeWs.all).toHaveLength(2);
    expect(ended).not.toHaveBeenCalled();
  });

  it("resume() (the /me re-check said I'm still signed in) reconnects, re-subscribes and re-syncs", () => {
    const live = new LiveSocket();
    live.add(["r1"], () => undefined);
    const resync = vi.fn();
    live.onReconnect(resync);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);

    live.resume();
    expect(FakeWs.all).toHaveLength(2);
    FakeWs.all[1].open();
    expect(FakeWs.all[1].sent).toContainEqual({ op: "subscribe", roomIds: ["r1"] });
    expect(resync).toHaveBeenCalledTimes(1); // events during the gap are lost: re-read
    live.resume(); // not ended: no-op
    expect(FakeWs.all).toHaveLength(2);
  });

  it("after sign-out drops every handler, the next sign-in in the same tab connects fresh", () => {
    const live = new LiveSocket();
    const off = live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    off(); // signed out: HomePage, RoomView and the bell unmount

    live.add(["r9"], () => undefined); // a new sign-in mounts them again
    expect(FakeWs.all).toHaveLength(2);
    FakeWs.all[1].open();
    expect(FakeWs.all[1].sent).toContainEqual({ op: "subscribe", roomIds: ["r9"] });
  });
});

describe("watchSessionEnd (the app's answer to a 4001)", () => {
  const me = { id: "u1", email: "a@example.com", displayName: "A" } as Me;

  it("re-checks /me; a 401 signs out (the sign-in page) and the socket stays down", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn(async () => { throw new ApiRequestError(401, "Not signed in"); });
    const setMe = vi.fn();
    const { stop } = watchSessionEnd(
      { onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() },
      setMe,
    );
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.runAllTimersAsync();
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).toHaveBeenCalledWith(undefined);
    vi.advanceTimersByTime(10 * 60_000);
    expect(FakeWs.all).toHaveLength(1);
    stop();
  });

  it("a network error or a 5xx on the re-check keeps me signed in and retries /me with backoff", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) // the API is down
      .mockRejectedValueOnce(new ApiRequestError(502, "Bad Gateway"))
      .mockResolvedValueOnce(me);
    const setMe = vi.fn();
    const { stop } = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).not.toHaveBeenCalled(); // not signed out on a network error
    await vi.advanceTimersByTimeAsync(1000);
    expect(getMe).toHaveBeenCalledTimes(2);
    expect(setMe).not.toHaveBeenCalled(); // nor on a 502
    await vi.advanceTimersByTimeAsync(2000);
    expect(getMe).toHaveBeenCalledTimes(3);
    expect(setMe).toHaveBeenCalledWith(me);
    expect(FakeWs.all).toHaveLength(2); // resumed
    stop();
  });

  it("stop() (AuthProvider unmounted) cancels a pending /me retry", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn(async () => { throw new ApiRequestError(503, "Service Unavailable"); });
    const setMe = vi.fn();
    const { stop } = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0);
    stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).not.toHaveBeenCalled();
  });

  it("a manual sign-out ends a pending /me re-check: its late 401 can't sign out the next person (round 3)", async () => {
    const live = new LiveSocket();
    let answerMe: (v: Me) => void = () => undefined;
    let failMe: (e: unknown) => void = () => undefined;
    const getMe = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) // the API is restarting
      .mockImplementationOnce(() => new Promise<Me>((res, rej) => { answerMe = res; failMe = rej; }));
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0); // first /me: network error, retry pending
    watch.sessionChanged(); // what AuthProvider.logout calls
    setMe(undefined); // A signed out by hand
    await vi.advanceTimersByTimeAsync(1000); // the retry's /me goes out with the dead cookie (if still scheduled)
    const b = { id: "u2", email: "b@example.com", displayName: "B" } as Me;
    setMe(b); // B signs in
    failMe(new ApiRequestError(401, "Not signed in")); // the old /me answers
    void answerMe;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(setMe).toHaveBeenLastCalledWith(b);
    watch.stop();
  });

  it("a sign-out whose request fails on the network leaves the /me re-check running: a server-ended session still signs out (round 4)", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch")) // the first re-check: the network is flaky
      .mockRejectedValueOnce(new ApiRequestError(401, "Not signed in")); // the retry: the session is gone
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE); // the server ended the session (logout in another tab, expiry)
    await vi.advanceTimersByTimeAsync(0); // re-check 1: network error, retry in 1 s
    const logout = vi.fn(async () => { throw new TypeError("Failed to fetch"); });
    await expect(signOut({ logout }, () => watch, setMe)).rejects.toThrow("Failed to fetch"); // SIGN OUT, on the same bad network
    expect(setMe).not.toHaveBeenCalled(); // nothing changed yet...
    await vi.advanceTimersByTimeAsync(1000);
    expect(getMe).toHaveBeenCalledTimes(2); // ...the re-check kept going (ended before the logout answered, it stopped here)
    expect(setMe).toHaveBeenLastCalledWith(undefined); // and the dead session is not left shown as signed in
    watch.stop();
  });

  it("a sign-out the server answered forgets this browser's room visibility maps; one that failed keeps them (repair 2026-12-02)", async () => {
    const data = new Map([["commons.seenVisibility.u1", '{"r1":"private"}'], ["commons.seenVisibility.u0", "{}"], ["other", "x"]]);
    const store = { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, removeItem: (k: string) => { data.delete(k); } };
    const setMe = vi.fn();
    await expect(signOut({ logout: async () => { throw new TypeError("Failed to fetch"); } }, () => undefined, setMe, store)).rejects.toThrow();
    expect(data.size).toBe(3); // still signed in: nothing forgotten
    await signOut({ logout: async () => undefined }, () => undefined, setMe, store);
    expect([...data.keys()]).toEqual(["other"]);
    expect(setMe).toHaveBeenLastCalledWith(undefined);
  });

  // Merge seam (2026-12-02): run 3 keeps composer drafts in sessionStorage under "commons.draft."; the same two moments
  // that forget the room maps forget those, each from its own store.
  const fakeForget = (entries: [string, string][]) => {
    const data = new Map(entries);
    return { data, store: { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, removeItem: (k: string) => { data.delete(k); } } };
  };

  it("a sign-out the server answered forgets this tab's composer drafts; one that failed keeps them (merge seam 2026-12-02)", async () => {
    const local = fakeForget([["commons.seenVisibility.u1", '{"r1":"private"}'], ["other", "x"]]);
    const tab = fakeForget([["commons.draft.u1.r1", '{"text":"half a thought","picked":[]}'], ["commons.draft.u0.r9", '{"text":"left by someone else","picked":[]}'], ["other-tab-key", "y"]]);
    const setMe = vi.fn();
    await expect(signOut({ logout: async () => { throw new TypeError("Failed to fetch"); } }, () => undefined, setMe, local.store, tab.store)).rejects.toThrow();
    expect(tab.data.size).toBe(3); // still signed in: the draft is still mine to come back to
    await signOut({ logout: async () => undefined }, () => undefined, setMe, local.store, tab.store);
    expect([...tab.data.keys()]).toEqual(["other-tab-key"]);
    expect([...local.data.keys()]).toEqual(["other"]);
    expect(setMe).toHaveBeenLastCalledWith(undefined);
  });

  it("a session the server ended (the re-check's 401) forgets the drafts too (merge seam 2026-12-02)", async () => {
    const local = fakeForget([]);
    const tab = fakeForget([["commons.draft.u1.r1", '{"text":"half a thought","picked":[]}'], ["other-tab-key", "y"]]);
    const live = new LiveSocket();
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: vi.fn().mockRejectedValue(new ApiRequestError(401, "Not signed in")), resumeLive: () => live.resume() }, setMe, local.store, tab.store);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0);
    expect(setMe).toHaveBeenLastCalledWith(undefined);
    expect([...tab.data.keys()]).toEqual(["other-tab-key"]);
    watch.stop();
  });

  it("a session the server ended (the re-check's 401) forgets them too (repair 2026-12-02)", async () => {
    const data = new Map([["commons.seenVisibility.u1", '{"r1":"public"}']]);
    const store = { get length() { return data.size; }, key: (i: number) => [...data.keys()][i] ?? null, removeItem: (k: string) => { data.delete(k); } };
    const live = new LiveSocket();
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: vi.fn().mockRejectedValue(new ApiRequestError(401, "Not signed in")), resumeLive: () => live.resume() }, setMe, store);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0);
    expect(setMe).toHaveBeenLastCalledWith(undefined);
    expect(data.size).toBe(0);
    watch.stop();
  });

  it("after a sign-out that failed, the next sign-in in the tab is not signed out by the old re-check's late 401", async () => {
    const live = new LiveSocket();
    let failMe: (e: unknown) => void = () => undefined;
    const getMe = vi.fn()
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockImplementationOnce(() => new Promise<Me>((_res, rej) => { failMe = rej; }));
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.advanceTimersByTimeAsync(0);
    await expect(signOut({ logout: async () => { throw new TypeError("Failed to fetch"); } }, () => watch, setMe)).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(1000); // the re-check's second /me goes out with A's dead cookie
    expect(getMe).toHaveBeenCalledTimes(2);
    const b = { id: "u2", email: "b@example.com", displayName: "B" } as Me;
    await signIn(async () => b, () => watch, setMe); // B signs in on the sign-in page (what AuthProvider.login runs)
    failMe(new ApiRequestError(401, "Not signed in")); // A's /me answers late
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(setMe).toHaveBeenLastCalledWith(b);
    expect(getMe).toHaveBeenCalledTimes(2); // and nothing re-checks B
    watch.stop();
  });

  it("a sign-out that the server answered ends the re-check; a later sign-in is not touched by its late answer", async () => {
    const live = new LiveSocket();
    let failMe: (e: unknown) => void = () => undefined;
    const getMe = vi.fn().mockImplementationOnce(() => new Promise<Me>((_res, rej) => { failMe = rej; }));
    const setMe = vi.fn();
    const watch = watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE); // re-check in flight
    await signOut({ logout: async () => undefined }, () => watch, setMe);
    expect(setMe).toHaveBeenLastCalledWith(undefined);
    const b = { id: "u2", email: "b@example.com", displayName: "B" } as Me;
    await signIn(async () => b, () => watch, setMe);
    failMe(new ApiRequestError(401, "Not signed in"));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(setMe).toHaveBeenLastCalledWith(b);
    watch.stop();
  });

  it("when /me still answers (the session had only slid), keeps me signed in and resumes the socket", async () => {
    const live = new LiveSocket();
    const getMe = vi.fn(async () => me);
    const setMe = vi.fn();
    watchSessionEnd({ onSessionEnded: (fn) => live.onSessionEnded(fn), me: getMe, resumeLive: () => live.resume() }, setMe);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].drop(SESSION_ENDED_CLOSE);
    await vi.runAllTimersAsync();
    expect(getMe).toHaveBeenCalledTimes(1);
    expect(setMe).toHaveBeenCalledWith(me);
    expect(FakeWs.all).toHaveLength(2);
  });
});

describe("LiveSocket: onRefused (room delete repair, 2026-12-02)", () => {
  // Why: a tab whose socket was down when its open room was deleted (or that re-subscribed just after) never hears
  // room.deleted; the hub only refuses the room on the next subscribe. HomePage re-reads the list on that refusal.
  it("tells listeners the rooms a subscribe ack refused for good (not under retry), only ones still wanted", () => {
    const live = new LiveSocket();
    const refused = vi.fn();
    const off = live.onRefused(refused);
    live.add(["r1", "r2", "r3"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["r3"], refused: ["r1", "r2", "r9"], retry: ["r2"] } as unknown as LiveEvent);
    expect(refused).toHaveBeenCalledTimes(1);
    expect(refused).toHaveBeenCalledWith(["r1"]); // r2 is asked again later; r9 nobody wants
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["r1", "r2", "r3"], refused: [] } as unknown as LiveEvent);
    expect(refused).toHaveBeenCalledTimes(1); // nothing refused: no call
    off();
    FakeWs.all[0].emit({ op: "subscribed", roomIds: [], refused: ["r1"] } as unknown as LiveEvent);
    expect(refused).toHaveBeenCalledTimes(1);
  });
});

describe("LiveSocket: a page that goes away closes its socket (WHO'S ONLINE repair, 2026-12-02)", () => {
  // Why: a person who sent their tab to another address stayed under WHO'S ONLINE. The hub now pings and cuts a socket
  // that stops answering (apps/api live/heartbeat.test.ts); the page also says goodbye itself on pagehide (1000; a page may not send 1001), so the
  // hub hears it at once, and a page the back/forward cache brings back dials again and re-reads what it missed.
  it("pageHidden closes the socket (with a code a page may use) and dials nothing while hidden; pageShown dials again as a reconnect", () => {
    const live = new LiveSocket();
    const resync = vi.fn();
    live.onReconnect(resync);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    FakeWs.all[0].emit({ op: "subscribed", roomIds: ["r1"], refused: [] } as unknown as LiveEvent);
    expect(live.isLiveFor("r1")).toBe(true);
    const close = vi.spyOn(FakeWs.all[0], "close");
    live.pageHidden();
    expect(close).toHaveBeenCalledWith(1000, "Page hidden");
    expect(FakeWs.all[0].readyState).toBe(FakeWs.CLOSED); // really closed: a 1001 would have thrown and left it open
    expect(live.isLiveFor("r1")).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(FakeWs.all).toHaveLength(1); // no re-dial from a hidden page
    live.add(["r2"], () => undefined); // nor from a subscriber added meanwhile
    expect(FakeWs.all).toHaveLength(1);
    live.pageShown();
    expect(FakeWs.all).toHaveLength(2);
    FakeWs.all[1].open();
    expect(FakeWs.all[1].sent).toContainEqual({ op: "subscribe", roomIds: ["r1", "r2"] });
    expect(resync).toHaveBeenCalledTimes(1); // a gap: the lists re-read what they missed
  });

  it("pageShown on a page that never hid, or with nobody subscribed, dials nothing", () => {
    const live = new LiveSocket();
    live.pageShown();
    expect(FakeWs.all).toHaveLength(0);
    live.add(["r1"], () => undefined);
    FakeWs.all[0].open();
    live.pageShown();
    expect(FakeWs.all).toHaveLength(1);
  });
});
