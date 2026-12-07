// What: friends' presence (FRIENDS-SPEC FR1b, 2026-12-06; live/hub.ts announcePresence with friends/service.ts
// friendsAmong) with real ws clients: a friend who shares no room hears on and off with `friend: true, room: false`; a
// room-mate who isn't a friend hears `room: true, friend: false`; after an unfriend nothing reaches the old friend; a
// block ends it the same way; GET /presence (WHO'S ONLINE) never lists a friend who shares no room.
// How to tell it works: `npm test -w apps/api -- friends/presence`.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SESSION_COOKIE, type PresenceList } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { Presence } from "../live/presence.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), presence: new Presence({ graceMs: 30 }) });
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Client { got: { event?: string; data?: { member: { id: string }; online: boolean; room?: boolean; friend?: boolean } }[]; close: () => Promise<void> }
function connect(p: Person): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl, { headers: { cookie: `${SESSION_COOKIE}=${p.sid}` } });
    const got: Client["got"] = [];
    ws.on("message", (raw) => got.push(JSON.parse(raw.toString())));
    ws.on("error", reject);
    ws.on("open", () => resolve({ got, close: () => new Promise((res) => { ws.once("close", () => res()); ws.close(); }) }));
  });
}
const heard = (c: Client, id: string) => c.got.filter((m) => m.event === "presence" && m.data?.member.id === id).map((m) => m.data!);
async function until(fn: () => boolean, ms = 2000) {
  for (let t = 0; t < ms / 20 && !fn(); t++) await sleep(20);
}

async function friends(a: Person, b: Person) {
  const id = (await a.req("POST", "friends/requests", { userId: b.id })).json().request.id as string;
  expect((await b.req("POST", `friends/requests/${id}/accept`)).statusCode).toBe(200);
}

describe("friends' presence", () => {
  it("a friend with no shared room hears friend: true, room: false; a room-mate room: true, friend: false; WHO'S ONLINE lists only the room-mate", async () => {
    const dana = await person(app, unique("Dana"));
    const blake = await person(app, unique("Blake"));
    const casey = await person(app, unique("Casey"));
    const roomId = await roomWith(dana, [blake], unique("build"));
    await friends(dana, blake);
    expect((await blake.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204); // no shared room now
    await roomWith(dana, [casey], unique("other"));
    const b = await connect(blake);
    const c = await connect(casey);
    const d = await connect(dana);
    await until(() => heard(b, dana.id).length > 0 && heard(c, dana.id).length > 0);
    expect(heard(b, dana.id)).toEqual([expect.objectContaining({ online: true, room: false, friend: true })]);
    expect(heard(c, dana.id)).toEqual([expect.objectContaining({ online: true, room: true, friend: false })]);
    const who = (await blake.req("GET", "presence")).json() as PresenceList;
    expect(who.people.map((p) => p.id)).not.toContain(dana.id);
    expect(((await casey.req("GET", "presence")).json() as PresenceList).people.map((p) => p.id)).toContain(dana.id);
    // Her last tab closes: after the grace, off, to both.
    await d.close();
    await until(() => heard(b, dana.id).length > 1);
    expect(heard(b, dana.id)[1]).toMatchObject({ online: false, friend: true, room: false });
    // Unfriended: her next coming online reaches Blake no more (Casey still hears it).
    await blake.req("DELETE", `friends/${dana.id}`);
    const d2 = await connect(dana);
    await until(() => heard(c, dana.id).length > 2);
    await sleep(100);
    expect(heard(b, dana.id)).toHaveLength(2);
    await d2.close();
    await b.close();
    await c.close();
  });

  it("a block ends it at once", async () => {
    const dana = await person(app, unique("Dana"));
    const blake = await person(app, unique("Blake"));
    const roomId = await roomWith(dana, [blake], unique("build"));
    await friends(dana, blake);
    await blake.req("DELETE", `rooms/${roomId}/members/me`);
    const b = await connect(blake);
    expect((await dana.req("PUT", `blocks/${blake.id}`)).statusCode).toBe(204);
    const d = await connect(dana);
    await sleep(300);
    expect(heard(b, dana.id)).toEqual([]);
    await d.close();
    await b.close();
  });
});
