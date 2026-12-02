// Cross-slice tests for S4 DMs + S5 notifications + S7 live profile updates, on one real server and real sockets.
// WHY: the three slices were built in parallel on separate branches; each proved itself alone. These pin the
// places where they meet: a mention inside a real DM (POST /dms, not a hand-flagged room) notifies live with
// dm: true; a rename reaches the DM room as member.updated, the DM's name, the notification's `by`, and the
// renamed person's typing events (the hub caches each socket's author, and now follows member.updated).
// Works when: `npm test` is green (in-memory PGlite, ephemeral port, no Docker).
// Stale when: DMs get more than two people, notifications gain kinds beyond mention, or typing stops carrying a name.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type NotificationsPage, type Room, type RoomSummary } from "@commons/shared";
import { buildApp } from "../app.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";

let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  const t = await testDb();
  close = t.close;
  app = buildApp({ db: t.db });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

interface Client {
  send: (obj: unknown) => void;
  next: (pred: (m: any) => boolean, timeoutMs?: number) => Promise<any>;
  close: () => void;
}

function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("unexpected-response", (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
    ws.on("error", reject);
    ws.on("open", () =>
      resolve({
        send: (obj) => ws.send(JSON.stringify(obj)),
        next: (pred, timeoutMs = 1000) => {
          const hit = received.find(pred);
          if (hit) return Promise.resolve(hit);
          return new Promise((res, rej) => {
            const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
            const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, timeoutMs);
            waiters.push(w);
          });
        },
        close: () => ws.close(),
      }),
    );
  });
}

async function subscribed(c: Client, roomIds: string[]) {
  c.send({ op: "subscribe", roomIds });
  return c.next((m) => m.op === "subscribed" && roomIds.every((id) => m.roomIds.includes(id)));
}

async function dmBetween(a: Person, b: Person): Promise<Room> {
  await roomWith(a, [b]); // DMs need a shared room
  const res = await a.req("POST", "dms", { userId: b.id });
  expect(res.statusCode).toBe(201);
  return res.json() as Room;
}

describe("S4 + S5 + S7 together", () => {
  it("an @mention inside a real DM notifies the other person live (no subscriptions) with dm: true", async () => {
    const a = await person(app, "Quinn");
    const b = await person(app, "Rowan");
    const dm = await dmBetween(a, b);
    const cb = await connect(b); // subscribes to nothing: the user channel needs no room

    const res = await a.req("POST", `rooms/${dm.id}/messages`, { body: "@Rowan the pins are done" });
    expect(res.statusCode).toBe(201);
    const ev = await cb.next((m) => m.event === "notification.created", 500);
    expect(ev.data).toMatchObject({ kind: "mention", roomId: dm.id, messageId: res.json().id, dm: true });
    expect(ev.data.by).toMatchObject({ id: a.id, name: "Quinn" });
    expect(ev.data.roomName).toBe("Quinn"); // the DM's name for B, never the stored placeholder

    const page = (await b.req("GET", "notifications")).json() as NotificationsPage;
    expect(page.unread).toBe(1);
    expect(page.notifications[0]).toMatchObject({ roomId: dm.id, dm: true });
    cb.close();
  });

  it("a rename reaches the DM room live, renames the DM for the other person, and follows into `by`", async () => {
    const a = await person(app, "Sasha");
    const b = await person(app, "Tamsin");
    const dm = await dmBetween(a, b);
    await a.req("POST", `rooms/${dm.id}/messages`, { body: "@Tamsin hi" });
    const cb = await connect(b);
    await subscribed(cb, [dm.id]);

    expect((await a.req("PATCH", "me", { displayName: "Sasha Renamed" })).statusCode).toBe(200);
    const up = await cb.next((m) => m.event === "member.updated" && m.roomId === dm.id, 500);
    expect(up.data).toMatchObject({ type: "user", id: a.id, name: "Sasha Renamed", role: "member" });
    expect(up.data).not.toHaveProperty("email");

    const mine = (await b.req("GET", "rooms")).json() as RoomSummary[];
    const row = mine.find((r) => r.id === dm.id)!;
    expect(row.name).toBe("Sasha Renamed");
    expect(row.dmWith).toMatchObject({ id: a.id, name: "Sasha Renamed" });

    const page = (await b.req("GET", "notifications")).json() as NotificationsPage;
    expect(page.notifications[0].by?.name).toBe("Sasha Renamed");
    expect(page.notifications[0].roomName).toBe("Sasha Renamed");
    cb.close();
  });

  it("after a rename, that person's already-open socket types under the NEW name", async () => {
    const a = await person(app, "Before");
    const b = await person(app, "Watcher");
    const dm = await dmBetween(a, b);
    const [ca, cb] = [await connect(a), await connect(b)];
    await subscribed(ca, [dm.id]);
    await subscribed(cb, [dm.id]);

    expect((await a.req("PATCH", "me", { displayName: "After" })).statusCode).toBe(200);
    await ca.next((m) => m.event === "member.updated", 500); // the hub has seen it once A's own socket has
    ca.send({ op: "typing", roomId: dm.id });
    const t = await cb.next((m) => m.event === "typing" && m.roomId === dm.id, 500);
    expect(t.data.actor).toMatchObject({ id: a.id, name: "After" });
    ca.close();
    cb.close();
  });
});
