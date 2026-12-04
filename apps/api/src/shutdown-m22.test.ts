// What: outside review 2026-12-02, M22 (a stop that finishes what it started, fast, and says when it failed):
//  - a socket whose client never answers the close frame no longer holds app.close() for the ws library's 30 s: it gets
//    1001 and is cut after about a second (live/hub.ts closeAllSockets, the websocket plugin's preClose in app.ts);
//  - the audit summaries' timer flush in flight when the app closes is waited for (audit/summaries.ts);
//  - the name-key backfill's attempt in flight is waited for by its stop() (core/names.ts);
//  - closeOnSignals exits 1 when the app's close or `after` fails, closes and exits 1 on an unhandled rejection or an
//    uncaught exception, and exits 1 by itself when a close hangs past forceAfterMs (shutdown.ts).
// Why: Docker sends SIGKILL 10 s after SIGTERM (25 s now, docker-compose.prod.yml stop_grace_period), and a sleeping
// phone's socket kept the close waiting 30 s, so the final flush and the database close never ran; an in-flight flush
// lost its windows when the database closed under it; and every stop exited 0, whatever happened.
// How to tell it works: `npm test -w apps/api -- shutdown-m22`. Before M22: the socket case takes 30 s (past its 10 s
// bound), the flush and backfill cases see nothing written yet when close resolves, and the exit codes are 0.
// What makes it stale: what shutdown.ts, closeAllSockets and summaries.ts's plugin say.
import { EventEmitter } from "node:events";
import net, { type AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "./app.js";
import type { Db } from "./db/index.js";
import { testDb } from "./testing/db.js";
import { person } from "./testing/people.js";
import { InProcessBus } from "./live/bus.js";
import { AuditSummaries, auditSummaryPlugin, SUMMARY_WINDOW_MS } from "./audit/summaries.js";
import { startNameBackfill } from "./core/names.js";
import { closeOnSignals } from "./shutdown.js";

let db: Db;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ db, close } = await testDb());
}, 60_000);
afterAll(async () => {
  await close?.();
});

const quietLog = { info: () => {}, error: () => {}, fatal: () => {} };

/** A raw TCP client that upgrades to /ws with the cookie and then never reads a frame or answers a close. */
async function sleepingSocket(port: number, sid: string): Promise<{ sock: net.Socket; got: () => Buffer }> {
  const sock = net.connect(port, "127.0.0.1");
  const chunks: Buffer[] = [];
  sock.on("data", (c) => chunks.push(c));
  sock.on("error", () => {});
  await new Promise<void>((r) => sock.once("connect", () => r()));
  sock.write([
    "GET /ws HTTP/1.1", `Host: 127.0.0.1:${port}`, "Upgrade: websocket", "Connection: Upgrade",
    "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==", "Sec-WebSocket-Version: 13", `Cookie: ${SESSION_COOKIE}=${sid}`, "", "",
  ].join("\r\n"));
  const deadline = Date.now() + 10_000;
  while (!Buffer.concat(chunks).toString("latin1").includes("101 Switching Protocols")) {
    if (Date.now() > deadline) throw new Error(`no 101: ${Buffer.concat(chunks).toString("latin1").slice(0, 200)}`);
    await new Promise((r) => setTimeout(r, 20));
  }
  return { sock, got: () => Buffer.concat(chunks) };
}

describe("M22: app close doesn't wait on a client that never answers the close frame", () => {
  it("the socket gets 1001 and app.close() is done in seconds, not the ws library's 30", async () => {
    const app = buildApp({ db, bus: new InProcessBus() });
    await app.listen({ port: 0, host: "127.0.0.1" });
    const port = (app.server.address() as AddressInfo).port;
    const p = await person(app);
    const { sock, got } = await sleepingSocket(port, p.sid);
    try {
      const t0 = Date.now();
      await app.close();
      const took = Date.now() - t0;
      expect(took).toBeLessThan(10_000);
      // A close frame (0x88) carrying 1001 (0x03 0xE9) reached the client before the cut.
      const bytes = got();
      const at = bytes.indexOf(Buffer.from([0x03, 0xe9]));
      expect(at).toBeGreaterThan(1);
      expect(bytes[at - 2]).toBe(0x88);
    } finally {
      sock.destroy();
    }
  }, 60_000);
});

describe("M22: what was in flight at app close is waited for", () => {
  it("the summaries' timer flush still writing when the app closes is finished before close resolves", async () => {
    let now = 5 * SUMMARY_WINDOW_MS + 1000;
    const summaries = new AuditSummaries({ now: () => now });
    summaries.record("agent.read", crypto.randomUUID(), { ip: "127.0.0.1" });
    now += SUMMARY_WINDOW_MS; // that window has ended: the timer's flush takes it
    const written: unknown[] = [];
    let started = false;
    const slowDb = {
      transaction: async (fn: (tx: unknown) => Promise<void>) => {
        started = true;
        await new Promise((r) => setTimeout(r, 400));
        await fn({ insert: () => ({ values: async (rows: unknown[]) => { written.push(...rows); } }) });
      },
    } as unknown as Db;
    const app = Fastify();
    app.register(auditSummaryPlugin, { db: slowDb, summaries, flushEveryMs: 20 } as never);
    await app.ready();
    while (!started) await new Promise((r) => setTimeout(r, 5));
    await app.close();
    expect(written).toHaveLength(1);
  });

  it("the name backfill's stop() resolves only after the attempt it interrupted has finished", async () => {
    const gate = { ready: false };
    const backfill = startNameBackfill(db, gate, { warn: () => {}, error: () => {} } as never);
    await backfill.stop();
    expect(gate.ready).toBe(true);
    await backfill.first;
  });
});

describe("M22: closeOnSignals says how the stop went", () => {
  const harness = (app: { close: () => Promise<unknown> }, opts: { after?: () => unknown; forceAfterMs?: number } = {}) => {
    const proc = new EventEmitter();
    let exited!: (code: number) => void;
    const done = new Promise<number>((r) => { exited = r; });
    const codes: number[] = [];
    closeOnSignals({ ...app, log: quietLog }, {
      proc: proc as unknown as Pick<NodeJS.Process, "on">, ...opts, exit: (code) => { codes.push(code); exited(code); },
    });
    return { proc, done, codes };
  };

  it("a clean stop exits 0", async () => {
    const h = harness({ close: async () => {} });
    h.proc.emit("SIGTERM");
    expect(await h.done).toBe(0);
  });

  it("a failed app close exits 1, and `after` still runs", async () => {
    let afterRan = false;
    const h = harness({ close: async () => { throw new Error("close failed"); } }, { after: () => { afterRan = true; } });
    h.proc.emit("SIGTERM");
    expect(await h.done).toBe(1);
    expect(afterRan).toBe(true);
  });

  it("a failed database close (`after`) exits 1", async () => {
    const h = harness({ close: async () => {} }, { after: async () => { throw new Error("end failed"); } });
    h.proc.emit("SIGINT");
    expect(await h.done).toBe(1);
  });

  it("an unhandled rejection and an uncaught exception close the app and exit 1, once", async () => {
    for (const kind of ["unhandledRejection", "uncaughtException"]) {
      let closed = 0;
      const h = harness({ close: async () => { closed++; } });
      h.proc.emit(kind, new Error("boom"));
      h.proc.emit("SIGTERM");
      expect(await h.done, kind).toBe(1);
      expect(closed, kind).toBe(1);
      expect(h.codes, kind).toEqual([1]);
    }
  });

  it("a close that hangs is abandoned at forceAfterMs with exit 1", async () => {
    const h = harness({ close: () => new Promise(() => {}) }, { forceAfterMs: 50 });
    h.proc.emit("SIGTERM");
    expect(await h.done).toBe(1);
  });
});
