// What: a person's socket reads its session again once it is in the hub's set (LiveHub.attach), as an agent's socket
// reads its key. A socket whose session ended before that read is closed SESSION_ENDED_CLOSE and gets nothing; one
// whose session ends after it is closed by the logout's session.ended, as before.
// Why: the upgrade reads the session in the auth hook, then the socket is attached. A logout that committed and
// published session.ended in between found no socket to close (dropSession only closes sockets already in the set),
// and alive() checks only the session's expiry, 30 days away and sliding. So a socket opened just as its person signed
// out stayed open and kept getting room events and the member channel (mention excerpts, room names).
// How the race is placed: the auth hook's answer is the `session` handed to attach (valid when read); the logout then
// commits and publishes through the app before attach runs, which is where an upgrade whose hook ran first lands.
// How to tell it works: `npm test -w apps/api`. With attach's person re-check taken out all four fail: the first
// because the socket stays open and gets the room event and the notification, the control because the socket counts
// online before its session was read again, the last two because nothing closes the socket.
// What makes it stale: sessions stop being rows read by accounts/sessions.ts liveSessionUser, or attach's re-check
// changes shape (then live/close-race.test.ts and live/access-races.test.ts move with it).
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { sessionKey } from "../accounts/sessions.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { InProcessBus } from "./bus.js";
import { LiveHub, RECHECK_FAILED_CLOSE, SESSION_ENDED_CLOSE } from "./hub.js";
import { Presence } from "./presence.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  closedWith?: { code?: number; reason?: string };
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close(code?: number, reason?: string) { this.closedWith = { code, reason }; this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
  ping() { /* the heartbeat is off in these hubs */ }
  frame(f: unknown) { this.emit("message", Buffer.from(JSON.stringify(f))); }
}

/** What the upgrade's auth hook hands the hub for this person: their session's stored key, valid a day from now. */
const sessionOf = (p: Person) => ({ id: sessionKey(p.sid), expiresAt: new Date(Date.now() + 86_400_000) });

/** A hub on the app's bus and database, with Presence watching, no heartbeat. */
function hub() {
  const presence = new Presence({ graceMs: 0 });
  const h = new LiveHub({ db, bus, names: { ready: true }, limits: new AgentLimits() } as never, undefined, presence, 0);
  return { h, presence };
}

/** One room event and one member-channel event for `p`, published after everything above has settled. */
function publishFor(p: Person, roomId: string, tag: string) {
  bus.publish({ event: "message.created", roomId, data: { body: tag }, at: new Date().toISOString() });
  bus.publishToUser(p.id, { event: "notification.created", roomId: "", data: { excerpt: tag }, at: new Date().toISOString() });
}

describe("a person's socket and a logout around its attach", () => {
  it("the logout landed before the attach: closed 4001 once the session is read again, never subscribed, sent nothing, never online", async () => {
    const p = await person(app, unique("Leaving"));
    const roomId = await roomWith(p, [], unique("room"));
    const session = sessionOf(p); // the auth hook read the session: valid then
    const out = await p.req("POST", "auth/logout"); // committed and published before the socket is in the set
    expect(out.statusCode, out.body).toBe(204);
    const { h, presence } = hub();
    try {
      const sock = new FakeSocket();
      const trusted = h.attach(sock as never, { type: "user", id: p.id }, session);
      sock.frame({ op: "subscribe", roomIds: [roomId] }); // sent at once, as the web client does on open
      await trusted;
      await sleep(20);
      publishFor(p, roomId, "after the logout");
      expect(sock.closedWith?.code).toBe(SESSION_ENDED_CLOSE);
      expect(sock.sent).toEqual([]); // no `subscribed`, no room event, no notification
      expect(presence.isOnline(`user:${p.id}`)).toBe(false);
      expect(h.connectionCount).toBe(0);
    } finally {
      h.close();
    }
  });

  it("control: a live session passes the re-check; the socket subscribes, gets events, counts online; a logout after it still closes it", async () => {
    const p = await person(app, unique("Staying"));
    const roomId = await roomWith(p, [], unique("room"));
    const { h, presence } = hub();
    try {
      const sock = new FakeSocket();
      const trusted = h.attach(sock as never, { type: "user", id: p.id }, sessionOf(p));
      expect(presence.isOnline(`user:${p.id}`)).toBe(false); // not before its session was read again
      sock.frame({ op: "subscribe", roomIds: [roomId] }); // waits for the re-check, then runs
      await trusted;
      await sleep(20);
      expect(sock.sent).toEqual([{ op: "subscribed", roomIds: [roomId], refused: [] }]);
      expect(presence.isOnline(`user:${p.id}`)).toBe(true);
      publishFor(p, roomId, "while signed in");
      expect(sock.sent.map((m) => m.event ?? m.op)).toEqual(["subscribed", "message.created", "notification.created"]);

      // The other half of the race: a logout committed after the re-check read the session publishes after the attach,
      // and session.ended closes the socket.
      expect((await p.req("POST", "auth/logout")).statusCode).toBe(204);
      expect(sock.closedWith?.code).toBe(SESSION_ENDED_CLOSE);
      publishFor(p, roomId, "after the logout");
      expect(sock.sent).toHaveLength(3);
    } finally {
      h.close();
    }
  });

  it("a session that is someone else's is not this socket's: closed 4001", async () => {
    const p = await person(app, unique("Holder"));
    const q = await person(app, unique("Other"));
    const { h } = hub();
    try {
      const sock = new FakeSocket();
      await h.attach(sock as never, { type: "user", id: q.id }, sessionOf(p));
      expect(sock.closedWith?.code).toBe(SESSION_ENDED_CLOSE);
    } finally {
      h.close();
    }
  });

  it("the re-read itself fails (the database is down): closed 1011 to reconnect, nothing sent", async () => {
    const p = await person(app, unique("Unlucky"));
    const down = { select: () => { throw new Error("database down"); } };
    const h = new LiveHub({ db: down, bus: new InProcessBus() } as never, undefined, undefined, 0);
    try {
      const sock = new FakeSocket();
      await h.attach(sock as never, { type: "user", id: p.id }, sessionOf(p));
      expect(sock.closedWith).toEqual({ code: RECHECK_FAILED_CLOSE, reason: "Couldn't check the session, reconnect" });
      expect(sock.sent).toEqual([]);
    } finally {
      h.close();
    }
  });
});
