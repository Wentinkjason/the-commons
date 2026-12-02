// What: a leave delivered while a subscribe's membership query is still in flight keeps the leaver out of that room
// (live/hub.ts). The rest of test crew run 1's bugs 1 and 12, which the frame queue alone did not close.
// Why: the hub awaits the membership query, then adds the rooms it returned. A member.left delivered during that await
// found the room not yet in the socket's set and was skipped, so the late answer subscribed an ex-member, who then got
// the room's messages and could type there until the socket closed. PGlite answers one query at a time, so the real
// race never shows in tests; server.ts runs on a postgres-js pool, where one slow connection opens the window.
// Works when: these tests pass. They model the slow answer with a db wrapper whose selects read at once but hand the
// rows back late, the review's own repro (no ports; a fake socket like session-end.test.ts).
// Stale when: subscribe stops reading membership (e.g. a cached member set), member.left changes shape, or the hub
// moves behind a multi-process bus (then the leave can arrive from another process and the window needs re-checking).
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ServerEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";
import { InProcessBus } from "./bus.js";
import { LiveHub } from "./hub.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The same db, but every select's rows come back `ms` late (the query itself runs at once, as on a busy pool). */
function lateSelects(real: Db, ms: number): Db {
  const wrap = (b: object): object =>
    new Proxy(b, {
      get(t, p) {
        const v = Reflect.get(t, p, t);
        if (p === "then") {
          return (ok: (x: unknown) => unknown, bad: (e: unknown) => unknown) =>
            (v as (a: (x: unknown) => unknown) => Promise<unknown>).call(t, async (rows) => { await sleep(ms); return rows; }).then(ok, bad);
        }
        if (typeof v !== "function") return v;
        return (...args: unknown[]) => {
          const out = (v as (...a: unknown[]) => unknown).apply(t, args);
          return out && typeof out === "object" ? wrap(out) : out;
        };
      },
    });
  return new Proxy(real as object, {
    get(t, p) {
      const v = Reflect.get(t, p, t);
      return p === "select" ? (...a: unknown[]) => wrap((v as (...x: unknown[]) => object).apply(t, a)) : v;
    },
  }) as Db;
}

class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  sent: any[] = [];
  send(s: string) { this.sent.push(JSON.parse(s)); }
  close() { this.readyState = 3; this.emit("close"); }
  terminate() { this.close(); }
}

describe("a leave during a subscribe's membership query wins", () => {
  async function setup() {
    const owner = await person(app);
    const cy = await person(app);
    const roomId = await roomWith(owner, [cy]);
    const bus = new InProcessBus();
    const published: ServerEvent[] = [];
    bus.subscribe((e) => published.push(e));
    const hub = new LiveHub({ db: lateSelects(db, 300), bus }, () => 0);
    const sock = new FakeSocket();
    const me = { type: "user" as const, id: cy.id };
    hub.attach(sock as never, me);
    const ev = (event: ServerEvent["event"], data: unknown): ServerEvent => ({ event, roomId, data, at: new Date().toISOString() });
    return { owner, cy, roomId, bus, hub, sock, me, ev, published };
  }

  it("subscribe, then the leave lands 50 ms later: refused, no later message, typing refused", async () => {
    const { cy, roomId, bus, hub, sock, me, ev, published } = await setup();
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(50); // the membership query has read Cy's row; its answer is still on the way
    expect((await cy.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    bus.publish(ev("member.left", { ...me, name: cy.name })); // what rooms/service publishes on this hub's bus
    await sleep(400);
    expect(sock.sent.find((m) => m.op === "subscribed")).toEqual({ op: "subscribed", roomIds: [], refused: [roomId] });

    bus.publish(ev("message.created", { body: "secret after Cy left" }));
    sock.emit("message", Buffer.from(JSON.stringify({ op: "typing", roomId })));
    await sleep(50);
    expect(JSON.stringify(sock.sent)).not.toContain("secret after Cy left");
    expect(sock.sent.at(-1)).toEqual({ op: "error", error: "Subscribe to a room before typing in it" });
    expect(published.filter((e) => e.event === "typing")).toEqual([]);
    hub.close();
  });

  it("a leave and then a rejoin during the query: the rejoin wins and the room streams", async () => {
    const { roomId, bus, hub, sock, me, ev } = await setup();
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(50);
    bus.publish(ev("member.left", { ...me }));
    bus.publish(ev("member.joined", { ...me })); // own member.joined subscribes the socket (S4)
    await sleep(400);
    expect(sock.sent.find((m) => m.op === "subscribed")?.roomIds).toEqual([roomId]);
    bus.publish(ev("message.created", { body: "welcome back" }));
    expect(JSON.stringify(sock.sent)).toContain("welcome back");
    hub.close();
  });

  it("someone else's leave during the query changes nothing for this socket", async () => {
    const { owner, roomId, bus, hub, sock, ev } = await setup();
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(50);
    bus.publish(ev("member.left", { type: "user", id: owner.id }));
    await sleep(400);
    expect(sock.sent.find((m) => m.op === "subscribed")?.roomIds).toEqual([roomId]);
    hub.close();
  });
});
