// What: a gone tab goes offline (PHASE1-SPEC "Home page", WHO'S ONLINE; repair 2026-12-02). Real ws clients: a socket
// that is dropped with no close frame (the TCP connection just ends), and one that stays connected but never answers
// the hub's ping (a phone that slept, a laptop whose network changed, a frozen tab: nothing ever arrives to say it is
// gone). Both must read offline to someone who shares a room with them, the second within two heartbeats plus the grace.
// A live client (the ws library answers pings, as every browser does) is never cut, however long it is quiet.
// Why: a verifier saw a person who sent their tab to another address stay under WHO'S ONLINE. Found (2026-12-02, a
// headless Chrome against the real API): the page went into the back/forward cache with its socket still open, and
// Chrome's network layer kept answering pings for it, so nothing reached the hub for as long as the cache kept the page.
// The web now closes its socket on pagehide (api/client.ts; e2e/home.mjs step 6b2 is that case end to end). Separately,
// the hub only ever learned that a socket was gone from its close event, and a connection whose far end vanished with
// no FIN and no close frame (a phone asleep, a changed network) never gives one; the hub now pings every socket each
// HEARTBEAT_MS and cuts one that hasn't answered the previous ping (live/hub.ts). These tests are that half.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, ephemeral port, a 200 ms heartbeat and a 300 ms grace).
// What makes it stale: the heartbeat moving into a proxy (then this tests the wrong layer), or presence counting
// something other than open sockets.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PRESENCE_GRACE_MS, SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "./presence.js";
import { HEARTBEAT_MS } from "./hub.js";

const GRACE = 300;
const BEAT = 200;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
const presence = new Presence({ graceMs: GRACE });

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), presence, heartbeatMs: BEAT });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const unique = (s: string) => `${s} ${++n}`;

interface Client { ws: WebSocket; received: any[]; closed: Promise<number>; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }
/** A real ws client. `autoPong: false` makes it a far end that is gone: it never answers a ping. */
function connect(p: Person, opts: { autoPong?: boolean } = {}): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` }, autoPong: opts.autoPong ?? true });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    const closed = new Promise<number>((done) => ws.once("close", (code) => done(code)));
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", () => undefined); // a cut connection may error on the client side; the close says what happened
    ws.once("error", reject);
    ws.on("open", () => resolve({
      ws, received, closed,
      next: (pred, ms = 3000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const about = (id: string, online: boolean) => (m: any) => m.event === "presence" && m.data?.member?.id === id && m.data.online === online;
async function listed(p: Person): Promise<string[]> {
  const res = await p.req("GET", "presence");
  expect(res.statusCode, res.body).toBe(200);
  return res.json().people.map((m: { id: string }) => m.id);
}

describe("a gone tab goes offline", () => {
  it("the heartbeat is short enough that a gone tab is offline within about 30 s at worst", () => {
    // Worst case: the far end goes just after answering a ping; the next beat pings, the one after cuts; then the grace.
    // The grace is the real constant (it was a hard-coded 5000, which would not notice the grace growing).
    expect(2 * HEARTBEAT_MS + PRESENCE_GRACE_MS).toBeLessThanOrEqual(30_000);
  });

  it("a connection dropped with no close frame (the TCP connection just ends) is offline after the grace", async () => {
    const a = await person(app, unique("Dropped"));
    const b = await person(app, unique("Watcher"));
    await roomWith(a, [b], unique("drop room"));
    const sb = await connect(b);
    const sa = await connect(a);
    await sb.next(about(a.id, true));
    expect(await listed(b)).toEqual([a.id]);
    const t0 = Date.now();
    sa.ws.terminate(); // destroys the TCP connection: no close frame is sent
    await sb.next(about(a.id, false), GRACE + 2 * BEAT + 2000);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(GRACE - 50);
    expect(await listed(b)).toEqual([]);
    sb.ws.close();
  });

  it("a socket that stays connected but never answers a ping is cut within two beats and is offline after the grace", async () => {
    const a = await person(app, unique("Vanished"));
    const b = await person(app, unique("Watcher"));
    await roomWith(a, [b], unique("vanish room"));
    const sb = await connect(b);
    const sa = await connect(a, { autoPong: false }); // nothing will ever answer the hub's ping
    await sb.next(about(a.id, true));
    const t0 = Date.now();
    // The hub cuts it (the client sees the connection end with no close frame: 1006) ...
    const code = await Promise.race([sa.closed, sleep(2 * BEAT + 1500).then(() => -1)]);
    expect(code).toBe(1006);
    // ... and once the grace has passed the watcher hears it go, and the list agrees.
    await sb.next(about(a.id, false), GRACE + 1500);
    expect(Date.now() - t0).toBeLessThan(2 * BEAT + GRACE + 1500);
    expect(await listed(b)).toEqual([]);
    sb.ws.close();
  });

  it("a live client that sends nothing for many beats is never cut and stays online", async () => {
    const a = await person(app, unique("Quiet"));
    const b = await person(app, unique("Watcher"));
    await roomWith(a, [b], unique("quiet room"));
    const sb = await connect(b);
    const sa = await connect(a);
    await sb.next(about(a.id, true));
    await sleep(6 * BEAT + GRACE);
    expect(sa.ws.readyState).toBe(WebSocket.OPEN);
    expect(sb.received.filter(about(a.id, false))).toEqual([]);
    expect(await listed(b)).toEqual([a.id]);
    sa.ws.close();
    sb.ws.close();
  });
});
