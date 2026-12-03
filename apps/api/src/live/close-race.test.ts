// What: outside review 2026-12-02, H6 (and H3's raw close): a socket that closes on its own (the peer's close frame, a
// network error) must stop counting and stop working exactly as one the hub ended itself does.
// Why: the close and error handlers removed the socket from the set and uncounted it, but left conn.ended false and
// conn.rooms full. An agent socket that closed while its key re-check (attach's `recheck`) was in flight was counted
// in Presence when the re-check resolved, after its close had already run, so the agent showed online until the
// process restarted (even after its key was revoked or it was suspended or deleted). And up to MAX_QUEUED_FRAMES
// frames queued on a closing socket still ran their database work, since alive() checked only `ended` and the expiry.
// H3: a flood past MAX_REFUSED_FRAMES called the raw socket.close(1008) instead of end(), so no close-grace timer cut a
// client that ignored the close frame.
// How to tell it works: every test here passes (fake sockets, no database: membership is a held promise). All but the
// control failed on deb4e9d, before the repair.
// Stale when: attach's recheck, the frame queue or end()'s grace change shape, or Presence stops counting sockets.
import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import { LiveHub, CLOSE_GRACE_MS, MAX_QUEUED_FRAMES, MAX_REFUSED_FRAMES, TOO_MANY_FRAMES } from "./hub.js";
import { InProcessBus } from "./bus.js";
import { Presence } from "./presence.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Like the ws library: close() only starts the handshake (CLOSING); the close event comes when the peer answers. */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  closedWith?: { code?: number; reason?: string };
  terminated = false;
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code?: number, reason?: string) { this.closedWith = { code, reason }; this.readyState = 2; }
  terminate() { this.terminated = true; this.peerClosed(); }
  ping() { /* the heartbeat is off in these hubs */ }
  /** The close handshake finished (or the peer closed first): readyState CLOSED and the close event. */
  peerClosed() { this.readyState = 3; this.emit("close"); }
}

/** A hub whose membership query is held until the test lets it go; counts the queries that started. */
function heldHub(presence?: Presence) {
  let release!: () => void;
  const gate = new Promise<void>((r) => { release = r; });
  let started = 0;
  class HeldHub extends LiveHub {
    protected override membership() {
      started++;
      return gate.then(() => []);
    }
  }
  const hub = new HeldHub({ db: {} as never, bus: new InProcessBus() } as never, Date.now, presence, 0);
  return { hub, release, started: () => started };
}

const ALICE = { type: "user" as const, id: "11111111-1111-4111-8111-111111111111" };
const ROOM = "22222222-2222-4222-8222-222222222222";
const BOT = { type: "agent" as const, id: "33333333-3333-4333-8333-333333333333" };
const subscribe = (sock: FakeSocket) => sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [ROOM] })));

describe("H6: an agent socket that closes while its key re-check is in flight", () => {
  it("is never counted in Presence when the re-check resolves after the close", async () => {
    const presence = new Presence({ graceMs: 0 });
    const { hub } = heldHub(presence);
    const sock = new FakeSocket();
    let pass!: () => void;
    hub.attach(sock as never, BOT, undefined, () => new Promise<void>((r) => { pass = r; }));
    expect(presence.isOnline(`agent:${BOT.id}`)).toBe(false); // not trusted yet
    sock.peerClosed(); // the agent hangs up mid-check
    pass(); // the key read comes back fine
    await sleep(20);
    expect(presence.isOnline(`agent:${BOT.id}`)).toBe(false);
    expect(hub.connectionCount).toBe(0);
    hub.close();
  });

  it("control: a re-check that passes while the socket is open counts it, and its close uncounts it", async () => {
    const presence = new Presence({ graceMs: 0 });
    const { hub } = heldHub(presence);
    const sock = new FakeSocket();
    hub.attach(sock as never, BOT, undefined, () => Promise.resolve());
    await sleep(5);
    expect(presence.isOnline(`agent:${BOT.id}`)).toBe(true);
    sock.peerClosed();
    await sleep(5);
    expect(presence.isOnline(`agent:${BOT.id}`)).toBe(false);
    hub.close();
  });
});

describe("H6: frames queued on a socket that is closing never run", () => {
  it("closed (the close event ran): only the subscribe already in flight touched the database", async () => {
    const { hub, release, started } = heldHub();
    const sock = new FakeSocket();
    hub.attach(sock as never, ALICE);
    for (let i = 0; i < 5; i++) subscribe(sock);
    await sleep(5);
    expect(started()).toBe(1); // one at a time per socket: the other four wait their turn
    sock.peerClosed();
    release();
    await sleep(20);
    expect(started()).toBe(1);
    hub.close();
  });

  it("closing (the peer's close frame is in, the close event not yet): the queued frames don't run either", async () => {
    const { hub, release, started } = heldHub();
    const sock = new FakeSocket();
    hub.attach(sock as never, ALICE);
    for (let i = 0; i < 5; i++) subscribe(sock);
    await sleep(5);
    sock.readyState = sock.CLOSING;
    release();
    await sleep(20);
    expect(started()).toBe(1);
    hub.close();
  });
});

describe("H3: a flood past MAX_REFUSED_FRAMES ends the socket through end()", () => {
  it("closed 1008, nothing queued runs after, and a client that ignores the close is cut after CLOSE_GRACE_MS", async () => {
    const { hub, release, started } = heldHub();
    const sock = new FakeSocket();
    hub.attach(sock as never, ALICE);
    for (let i = 0; i < MAX_QUEUED_FRAMES + MAX_REFUSED_FRAMES + 1; i++) subscribe(sock);
    expect(sock.closedWith).toEqual({ code: 1008, reason: TOO_MANY_FRAMES });
    release();
    await sleep(20);
    expect(started()).toBe(0); // the whole flood arrived before the first frame's turn: none of the 64 ran (64 before)
    expect(sock.terminated).toBe(false); // still inside the grace
    await sleep(CLOSE_GRACE_MS + 200);
    expect(sock.terminated).toBe(true); // the fake never answers the close frame: cut, as end() does for every ending
    hub.close();
  });
});
