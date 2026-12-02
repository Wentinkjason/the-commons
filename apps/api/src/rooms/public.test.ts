// What: public rooms (PHASE1-SPEC S2 "Public rooms", 2026-12-02): GET /rooms/public, POST /rooms/:id/join and the
// owner's PATCH /rooms/:id {visibility}. One test for every status code the section names, the role matrix on the
// switch, paging, the live events (room.updated to the room, member.joined reaching the joiner's other sockets), the
// join limit and what going private does.
// Why: Jason asked in the live app (2026-12-02) for "a toggle to make a room private or public"; before this every room
// was invite-only and rooms.visibility was stored but never read.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite; real `ws` clients on an ephemeral port; the join
// limiter's clock is injected, so "a minute later" needs no sleep).
// What makes it stale: Phase 3 M1 (a guest who left should come back a guest) and M3 (a banned or suspended person
// can't join): see rooms/public.ts refuseBarredJoin and the M1 note in joinPublicRoom; or the cursor's shape changing.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { and, eq } from "drizzle-orm";
import {
  JOINS_PER_MINUTE, PUBLIC_ROOM_WARNING, SESSION_COOKIE,
  type CreatedAgentKey, type MessagePage, type PublicRoomsPage, type Room, type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, roomMembers } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { DM_PUBLIC, JOIN_TOO_FAST, OWNER_ONLY_VISIBILITY } from "./public.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let clock = Date.parse("2026-12-02T12:00:00.000Z");
const joinLimiter = new LoginLimiter(JOINS_PER_MINUTE, 60_000, () => clock);

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter });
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
/** Each test's joins come a minute after the last test's, so the limit never carries over. */
const freshMinute = () => { clock += 61_000; };

const bearer = (key: string, method: "GET" | "POST" | "PATCH", u: string, payload?: unknown) =>
  app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
const err = (res: { statusCode: number; json: () => unknown; body: string }, status: number, error: string) => {
  expect(res.statusCode, res.body).toBe(status);
  expect(res.json()).toEqual({ error });
};
const makePublic = async (owner: Person, roomId: string) => {
  const res = await owner.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as Room;
};
const list = async (p: Person, q = "") => {
  const res = await p.req("GET", `rooms/public${q}`);
  expect(res.statusCode, res.body).toBe(200);
  return res.json() as PublicRoomsPage;
};
const auditRows = (roomId: string, action: string) =>
  db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, action)));

interface Client {
  received: any[];
  send: (o: unknown) => void;
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  close: () => void;
}
function connect(headers: Record<string, string>): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      received,
      send: (o) => ws.send(JSON.stringify(o)),
      close: () => ws.close(),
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
const sockOf = (p: Person) => connect({ cookie: `${SESSION_COOKIE}=${p.sid}` });
async function subscribed(c: Client, roomId: string) {
  c.send({ op: "subscribe", roomIds: [roomId] });
  const ack = await c.next((m) => m.op === "subscribed" && m.roomIds?.includes(roomId));
  expect(ack.roomIds).toEqual([roomId]);
}

/** Owner O, mod M, member P, guest G in one private room. */
async function fixture() {
  const o = await person(app, unique("Pub Owner"));
  const m = await person(app, unique("Pub Mod"));
  const p = await person(app, unique("Pub Member"));
  const g = await person(app, unique("Pub Guest"));
  const roomId = await roomWith(o, [m, p, g], unique("pub room"));
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
  return { o, m, p, g, roomId };
}
async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const made = await owner.req("POST", "agents", { name: unique("Pub Bot") });
  expect(made.statusCode, made.body).toBe(201);
  const key = made.json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: key.agent.id })).statusCode).toBe(201);
  return key;
}

describe("PATCH /rooms/:id {visibility}: the owner's switch", () => {
  it("role matrix: owner 200; mod, member, guest 403; a stranger and an unknown or malformed id 404; signed out 401; no CSRF 403", async () => {
    const { o, m, p, g, roomId } = await fixture();
    const stranger = await person(app, unique("Stranger"));
    for (const who of [m, p, g]) err(await who.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true }), 403, OWNER_ONLY_VISIBILITY);
    err(await stranger.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true }), 404, "Room not found");
    err(await o.req("PATCH", "rooms/00000000-0000-4000-8000-000000000000", { visibility: "public", confirm: true }), 404, "Room not found");
    err(await o.req("PATCH", "rooms/not-an-id", { visibility: "public", confirm: true }), 404, "Room not found");
    const anon = await app.inject({ method: "PATCH", url: `/api/v1/rooms/${roomId}`, headers: { "x-commons": "1" }, payload: { visibility: "public", confirm: true } });
    expect(anon.statusCode).toBe(401);
    const noCsrf = await app.inject({
      method: "PATCH", url: `/api/v1/rooms/${roomId}`, cookies: { [SESSION_COOKIE]: o.sid }, payload: { visibility: "public", confirm: true },
    });
    expect(noCsrf.statusCode).toBe(403);
    const room = await makePublic(o, roomId);
    expect(room).toMatchObject({ id: roomId, visibility: "public", myRole: "owner" });
    // A mod can't take it back private either.
    err(await m.req("PATCH", `rooms/${roomId}`, { visibility: "private" }), 403, OWNER_ONLY_VISIBILITY);
    expect((await o.req("GET", `rooms/${roomId}`)).json().visibility).toBe("public");
  });

  it("going public needs confirm: true (else 400 with the warning); the body's shape is checked; an id in any case works", async () => {
    const { o, roomId } = await fixture();
    err(await o.req("PATCH", `rooms/${roomId}`, { visibility: "public" }), 400, PUBLIC_ROOM_WARNING);
    err(await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: false }), 400, PUBLIC_ROOM_WARNING);
    err(await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: "yes" }), 400, "confirm must be true or false");
    err(await o.req("PATCH", `rooms/${roomId}`, { visibility: "secret" }), 400, "visibility must be one of: private, public");
    err(await o.req("PATCH", `rooms/${roomId}`, {}), 400, "visibility is required");
    err(await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true, name: "x" }), 400, "Unknown field: name");
    expect((await o.req("GET", `rooms/${roomId}`)).json().visibility).toBe("private"); // none of those changed it
    expect((await auditRows(roomId, "room.visibility")).length).toBe(0);
    const room = (await o.req("PATCH", `rooms/${roomId.toUpperCase()}`, { visibility: "public", confirm: true })).json() as Room;
    expect(room.id).toBe(roomId);
    expect(room.visibility).toBe("public");
  });

  it("audits room.visibility with the old and new value, ids only; a same-value write is a no-op (no event, no audit row)", async () => {
    const { o, p, roomId } = await fixture();
    const sp = await sockOf(p);
    await subscribed(sp, roomId);
    await makePublic(o, roomId);
    const ev = await sp.next((x) => x.event === "room.updated");
    expect(ev).toMatchObject({ roomId, data: { roomId, visibility: "public", by: { type: "user", id: o.id } } });
    let rows = await auditRows(roomId, "room.visibility");
    expect(rows.map((r) => r.target)).toEqual([`room:${roomId}:private->public`]);
    expect(rows[0]).toMatchObject({ actorType: "user", actorId: o.id });
    // Same value, with or without confirm: 200, the Room as it is, nothing written or sent.
    const again = await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true });
    expect(again.statusCode).toBe(200);
    expect(again.json().visibility).toBe("public");
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "public" })).statusCode).toBe(200);
    // Back to private: the event says so, and a later post shows no second "public" event was sent in between.
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "private" })).json().visibility).toBe("private");
    await sp.next((x) => x.event === "room.updated" && x.data.visibility === "private");
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "private" })).statusCode).toBe(200); // same value
    await o.req("POST", `rooms/${roomId}/messages`, { body: "after the switches" });
    await sp.next((x) => x.event === "message.created");
    expect(sp.received.filter((x) => x.event === "room.updated").map((x) => x.data.visibility)).toEqual(["public", "private"]);
    rows = await auditRows(roomId, "room.visibility");
    expect(rows.map((r) => r.target).sort()).toEqual([`room:${roomId}:private->public`, `room:${roomId}:public->private`].sort());
    sp.close();
  });

  it("a direct message can never be public: 403 for either member, in the DM wording", async () => {
    const a = await person(app, unique("Dm A"));
    const b = await person(app, unique("Dm B"));
    await roomWith(a, [b], unique("shared"));
    const dm = (await a.req("POST", "dms", { userId: b.id })).json() as Room;
    for (const who of [a, b]) err(await who.req("PATCH", `rooms/${dm.id}`, { visibility: "public", confirm: true }), 403, DM_PUBLIC);
    expect((await a.req("GET", `rooms/${dm.id}`)).json().visibility).toBe("private");
    expect((await list(await person(app, unique("Looker")))).rooms.map((r) => r.id)).not.toContain(dm.id);
  });

  it("an agent key is 403 on all three new routes (agents join only when their owner adds them)", async () => {
    const { o, roomId } = await fixture();
    const key = await agentIn(o, roomId);
    await makePublic(o, roomId);
    err(await bearer(key.key, "GET", "rooms/public"), 403, "Agents can't use this route");
    err(await bearer(key.key, "POST", `rooms/${roomId}/join`), 403, "Agents can't use this route");
    err(await bearer(key.key, "PATCH", `rooms/${roomId}`, { visibility: "private" }), 403, "Agents can't use this route");
  });
});

describe("GET /rooms/public", () => {
  it("lists public rooms only: not a private one, a DM or a deleted one; counts, activity and joined", async () => {
    freshMinute();
    const { o, p, roomId } = await fixture();
    await agentIn(o, roomId);
    const stranger = await person(app, unique("Browser"));
    const privateRoom = await roomWith(o, [], unique("still private"));
    let page = await list(stranger, "?limit=100");
    expect(page.rooms.map((r) => r.id)).not.toContain(roomId);
    expect(page.rooms.map((r) => r.id)).not.toContain(privateRoom);
    await makePublic(o, roomId);
    const msg = (await p.req("POST", `rooms/${roomId}/messages`, { body: "public hello" })).json() as { createdAt: string };
    page = await list(stranger, "?limit=100");
    const row = page.rooms.find((r) => r.id === roomId)!;
    const { name, createdAt } = (await o.req("GET", `rooms/${roomId}`)).json() as { name: string; createdAt: string };
    // Home page (2026-12-02): every row also says when the room was made (NEW ROOMS sorts on it).
    expect(row).toEqual({ id: roomId, name, memberCount: 4, agentCount: 1, lastActivityAt: msg.createdAt, createdAt, joined: false });
    expect(page.rooms.map((r) => r.id)).not.toContain(privateRoom);
    // A member sees joined: true; the newest activity is first.
    const mine = await list(p, "?limit=100");
    expect(mine.rooms[0]).toMatchObject({ id: roomId, joined: true });
    // Deleted: gone from the list for everyone.
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    for (const who of [stranger, p, o]) expect((await list(who, "?limit=100")).rooms.map((r) => r.id)).not.toContain(roomId);
    err(await stranger.req("POST", `rooms/${roomId}/join`), 404, "Room not found");
  });

  it("pages most recently active first with no duplicates or gaps, even when a listed room gets a new message", async () => {
    const owner = await person(app, unique("Pager"));
    const stranger = await person(app, unique("Pager Reader"));
    const made: string[] = [];
    for (let i = 0; i < 7; i++) {
      const id = await roomWith(owner, [], unique("paged"));
      await makePublic(owner, id);
      await owner.req("POST", `rooms/${id}/messages`, { body: `room ${i}` });
      made.push(id);
      await sleep(3); // distinct milliseconds, so the expected order is known
    }
    const seen: string[] = [];
    let page = await list(stranger, "?limit=3");
    expect(page.hasMore).toBe(true);
    seen.push(...page.rooms.map((r) => r.id));
    // The newest of the first page gets a message between pages: it must not come round again.
    await owner.req("POST", `rooms/${page.rooms[0].id}/messages`, { body: "bump" });
    while (page.hasMore) {
      expect(page.next).toEqual(expect.any(String));
      page = await list(stranger, `?limit=3&before=${encodeURIComponent(page.next!)}`);
      seen.push(...page.rooms.map((r) => r.id));
    }
    expect(page.next).toBeUndefined();
    expect(new Set(seen).size).toBe(seen.length); // no duplicates
    const mineInOrder = seen.filter((id) => made.includes(id));
    expect(mineInOrder).toEqual([...made].reverse()); // newest activity first, nothing skipped
    // Times never go up down the list.
    err(await stranger.req("GET", "rooms/public?before=nonsense"), 400, "before is not a cursor from this list");
    err(await stranger.req("GET", "rooms/public?limit=0"), 400, "limit must be at least 1");
    err(await stranger.req("GET", "rooms/public?limit=101"), 400, "limit must be at most 100");
    expect((await app.inject({ method: "GET", url: "/api/v1/rooms/public" })).statusCode).toBe(401);
  });
});

describe("POST /rooms/:id/join", () => {
  it("200 Room as a member, with the whole history; again 200 with no event and no audit row; others see the join", async () => {
    freshMinute();
    const { o, p, roomId } = await fixture();
    const before = (await o.req("POST", `rooms/${roomId}/messages`, { body: "said before it was public" })).json() as { id: string };
    await makePublic(o, roomId);
    const sp = await sockOf(p);
    await subscribed(sp, roomId);
    const q = await person(app, unique("Joiner"));
    const res = await q.req("POST", `rooms/${roomId}/join`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ id: roomId, myRole: "member", visibility: "public" });
    const joined = await sp.next((x) => x.event === "member.joined" && x.data.id === q.id);
    expect(joined.data).toMatchObject({ type: "user", id: q.id, role: "member" });
    const history = (await q.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(history.messages.map((m) => m.id)).toContain(before.id);
    expect((await q.req("GET", "rooms")).json().map((r: RoomSummary) => r.id)).toContain(roomId);
    expect((await auditRows(roomId, "room.join")).map((r) => [r.actorId, r.target])).toEqual([[q.id, `room:${roomId}`]]);
    // Again: the same Room, nothing written, nothing sent.
    const again = await q.req("POST", `rooms/${roomId}/join`);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ id: roomId, myRole: "member" });
    await o.req("POST", `rooms/${roomId}/messages`, { body: "marker" });
    await sp.next((x) => x.event === "message.created" && x.data.body === "marker");
    expect(sp.received.filter((x) => x.event === "member.joined" && x.data.id === q.id).length).toBe(1);
    expect((await auditRows(roomId, "room.join")).length).toBe(1);
    // The owner, already a member, joining their own public room: 200 and nothing else.
    expect((await o.req("POST", `rooms/${roomId}/join`)).json().myRole).toBe("owner");
    sp.close();
  });

  it("a private, unknown, malformed or deleted room and a direct message are the same 404; signed out 401; no CSRF 403", async () => {
    freshMinute();
    const { o, p, roomId } = await fixture();
    const q = await person(app, unique("Prober"));
    for (const id of [roomId, "00000000-0000-4000-8000-000000000000", "not-an-id", "x".repeat(300)]) {
      err(await q.req("POST", `rooms/${id}/join`), 404, "Room not found");
    }
    const dm = (await o.req("POST", "dms", { userId: p.id })).json() as Room;
    err(await q.req("POST", `rooms/${dm.id}/join`), 404, "Room not found");
    expect((await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/join`, headers: { "x-commons": "1" } })).statusCode).toBe(401);
    await makePublic(o, roomId);
    const noCsrf = await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/join`, cookies: { [SESSION_COOKIE]: q.sid } });
    expect(noCsrf.statusCode).toBe(403);
    expect((await q.req("POST", `rooms/${roomId.toUpperCase()}/join`)).json().id).toBe(roomId); // any letter case
  });

  it("going private keeps every member, stops new joins (404) and drops the room from a stranger's list", async () => {
    freshMinute();
    const { o, m, p, g, roomId } = await fixture();
    await makePublic(o, roomId);
    const q = await person(app, unique("Early"));
    expect((await q.req("POST", `rooms/${roomId}/join`)).statusCode).toBe(200);
    expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "private" })).statusCode).toBe(200);
    const members = (await o.req("GET", `rooms/${roomId}/members`)).json() as { id: string }[];
    expect(members.map((x) => x.id).sort()).toEqual([o.id, m.id, p.id, g.id, q.id].sort());
    const late = await person(app, unique("Late"));
    err(await late.req("POST", `rooms/${roomId}/join`), 404, "Room not found");
    expect((await list(late, "?limit=100")).rooms.map((r) => r.id)).not.toContain(roomId);
    // The early joiner still reads and posts.
    expect((await q.req("POST", `rooms/${roomId}/messages`, { body: "still here" })).statusCode).toBe(201);
  });

  it("invites still work for a public room; a person who left can join again (as a member, even after leaving as a guest: Phase 3 M1)", async () => {
    freshMinute();
    const { o, g, roomId } = await fixture();
    await makePublic(o, roomId);
    const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    const invited = await person(app, unique("Invited"));
    expect((await invited.req("POST", `invites/${code}/accept`)).json()).toMatchObject({ id: roomId, myRole: "member" });
    // Today's rule (Phase 1's for invites too): a guest who leaves and comes back is a member. Phase 3 M1 makes the
    // demotion stick; this pins today's behaviour so M1 has a test to change.
    expect((await g.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect((await g.req("POST", `rooms/${roomId}/join`)).json().myRole).toBe("member");
    const [row] = await db.select().from(roomMembers).where(and(eq(roomMembers.roomId, roomId), eq(roomMembers.memberId, g.id)));
    expect(row.role).toBe("member");
  });

  it(`${JOINS_PER_MINUTE} joins a minute per person: the next is 429 with retryAfter; a minute later it works`, async () => {
    freshMinute();
    const owner = await person(app, unique("Many"));
    const ids: string[] = [];
    for (let i = 0; i < JOINS_PER_MINUTE + 1; i++) {
      const id = await roomWith(owner, [], unique("many"));
      await makePublic(owner, id);
      ids.push(id);
    }
    const q = await person(app, unique("Hopper"));
    const other = await person(app, unique("Other Hopper"));
    for (const id of ids.slice(0, JOINS_PER_MINUTE)) expect((await q.req("POST", `rooms/${id}/join`)).statusCode).toBe(200);
    const over = await q.req("POST", `rooms/${ids[JOINS_PER_MINUTE]}/join`);
    expect(over.statusCode).toBe(429);
    expect(over.json()).toEqual({ error: JOIN_TOO_FAST, retryAfter: 60 });
    expect(over.headers["retry-after"]).toBe("60");
    expect((await q.req("GET", `rooms/${ids[JOINS_PER_MINUTE]}`)).statusCode).toBe(404); // not joined
    expect((await other.req("POST", `rooms/${ids[0]}/join`)).statusCode).toBe(200); // per person
    clock += 60_000;
    expect((await q.req("POST", `rooms/${ids[JOINS_PER_MINUTE]}/join`)).statusCode).toBe(200);
  });

  it("the joiner's second socket learns of the room without a reload (subscribed auto, then member.joined), then streams it", async () => {
    freshMinute();
    const { o, roomId } = await fixture();
    await makePublic(o, roomId);
    const q = await person(app, unique("Two Tabs"));
    const tab = await sockOf(q);
    tab.send({ op: "subscribe", roomIds: [] });
    await tab.next((x) => x.op === "subscribed");
    expect((await q.req("POST", `rooms/${roomId}/join`)).statusCode).toBe(200);
    const auto = await tab.next((x) => x.op === "subscribed" && x.auto === true);
    expect(auto.roomIds).toEqual([roomId]);
    await tab.next((x) => x.event === "member.joined" && x.data.id === q.id);
    await o.req("POST", `rooms/${roomId}/messages`, { body: "welcome" });
    expect((await tab.next((x) => x.event === "message.created")).data.body).toBe("welcome");
    tab.close();
  });
});

describe("live: room.updated", () => {
  it("reaches every person in the room, never an agent (not on A4a's list)", async () => {
    const { o, p, roomId } = await fixture();
    const key = await agentIn(o, roomId);
    const sp = await sockOf(p);
    await subscribed(sp, roomId);
    const sa = await connect({ authorization: `Bearer ${key.key}` });
    await subscribed(sa, roomId);
    await makePublic(o, roomId);
    await sp.next((x) => x.event === "room.updated");
    await o.req("POST", `rooms/${roomId}/messages`, { body: "after public" });
    await sa.next((x) => x.event === "message.created" && x.data.body === "after public");
    expect(sa.received.some((x) => x.event === "room.updated")).toBe(false);
    sp.close();
    sa.close();
  });
});

describe("POST /rooms: new rooms are private by default", () => {
  it("visibility left out is private and unlisted; public on create is allowed (an empty room has nothing to read yet)", async () => {
    const o = await person(app, unique("Maker"));
    const res = await o.req("POST", "rooms", { name: unique("default") });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().visibility).toBe("private");
    const stranger = await person(app, unique("Lister"));
    expect((await list(stranger, "?limit=100")).rooms.map((r) => r.id)).not.toContain(res.json().id);
    const pub = await o.req("POST", "rooms", { name: unique("open"), visibility: "public" });
    expect(pub.json().visibility).toBe("public");
    expect((await list(stranger, "?limit=100")).rooms.map((r) => r.id)).toContain(pub.json().id);
  });
});

describe("the room audit view (repair 2026-12-02, verifier)", () => {
  it("GET /rooms/:id/audit shows room.visibility and room.join to the owner, ids only; a member is still 403", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("audited"));
    await makePublic(o, roomId);
    freshMinute();
    const q = await person(app, unique("Joiner"));
    expect((await q.req("POST", `rooms/${roomId}/join`)).statusCode).toBe(200);
    const res = await o.req("GET", `rooms/${roomId}/audit`);
    expect(res.statusCode, res.body).toBe(200);
    const entries = res.json().entries as { action: string; actor: { id: string }; roomId?: string; target?: string; ip?: string }[];
    expect(entries.find((e) => e.action === "room.visibility")).toMatchObject({ actor: { id: o.id }, roomId, target: `room:${roomId}:private->public` });
    expect(entries.find((e) => e.action === "room.join")).toMatchObject({ actor: { id: q.id }, roomId, target: `room:${roomId}` });
    for (const e of entries) expect(e.ip, e.action).toBeUndefined();
    expect((await q.req("GET", `rooms/${roomId}/audit`)).statusCode).toBe(403);
  });
});

describe("a role change is live (repair 2026-12-02, verifier)", () => {
  it("PATCH role sends member.updated with the new role to the room, the person's own tab included; a hand-off sends both rows; same role sends nothing", async () => {
    const o = await person(app, unique("Role Owner"));
    const p = await person(app, unique("Role Member"));
    const roomId = await roomWith(o, [p], unique("role room"));
    const sp = await sockOf(p);
    const so = await sockOf(o);
    await subscribed(sp, roomId);
    await subscribed(so, roomId);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${p.id}`, { role: "mod" })).statusCode).toBe(200);
    const mine = await sp.next((x) => x.event === "member.updated" && x.data.id === p.id);
    expect(mine).toMatchObject({ roomId, data: { type: "user", id: p.id, role: "mod" } });
    await so.next((x) => x.event === "member.updated" && x.data.id === p.id && x.data.role === "mod");
    // The same role again: a no-op, no event.
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${p.id}`, { role: "mod" })).statusCode).toBe(200);
    // A hand-off: the new owner's row and the old owner's (now mod) row.
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${p.id}`, { role: "owner" })).statusCode).toBe(200);
    await sp.next((x) => x.event === "member.updated" && x.data.id === p.id && x.data.role === "owner");
    await so.next((x) => x.event === "member.updated" && x.data.id === o.id && x.data.role === "mod");
    expect(sp.received.filter((x) => x.event === "member.updated" && x.data.id === p.id && x.data.role === "mod").length).toBe(1);
    sp.close();
    so.close();
  });
});
