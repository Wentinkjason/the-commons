// PHASE1-SPEC S7 tests: live profile updates over the real websocket.
// WHY: an avatar change once only showed for others after a reload; these pin the fix end to end
// (PATCH /me -> bus -> hub -> another person's socket) on a real listening server and real `ws` clients.
// Works when: all pass under `npm test` (in-memory PGlite, ephemeral port, no Docker).
// Stale when: member.updated's payload or trigger rules change (PHASE1-SPEC S7 decisions). Agent renames and an
// owner's rename re-emitting for their agents are tested in agents/agents.test.ts (PHASE2-SPEC A1a).
// Negative cases ("receives nothing") use a fence instead of a sleep: the bus delivers in publish order over one
// socket, so if the fence event arrives and no member.updated came before it, none was sent.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { SAMPLE_SPRITES, SESSION_COOKIE, type RoomMember, type ServerEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog } from "../db/schema.js";
import type { Db } from "../db/index.js";
import type { EventBus } from "../live/bus.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { profileChanged } from "./service.js"; // Phase 2 A1a: the publish moved to core/common.ts publishMemberUpdated

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let wsUrl: string;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.listen({ port: 0, host: "127.0.0.1" });
  wsUrl = `ws://127.0.0.1:${(app.server.address() as AddressInfo).port}/ws`;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

// ---------------------------------------------------------------- websocket client helper (as in chat.test.ts)

interface Client {
  received: any[];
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
        received,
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
  return c.next((m) => m.op === "subscribed");
}

const updates = (c: Client) => c.received.filter((m) => m.event === "member.updated") as ServerEvent<RoomMember>[];
const sprite = (name: keyof typeof SAMPLE_SPRITES) => ({ kind: "sprite" as const, rows: [...SAMPLE_SPRITES[name]] });
const ROOM_MEMBER_KEYS = ["type", "id", "name", "role", "isAgent", "ownerName", "avatar", "inVoice", "speaking", "online"];

/** Fence: B posts in the room; once B's socket sees that message, everything published before it has arrived. */
async function fence(c: Client, poster: Person, roomId: string) {
  const res = await poster.req("POST", `rooms/${roomId}/messages`, { body: `fence ${Math.random()}` });
  expect(res.statusCode).toBe(201);
  const id = res.json().id as string;
  await c.next((m) => m.event === "message.created" && m.data.id === id);
}

// ---------------------------------------------------------------- tests

describe("S7 member.updated (live profile updates)", () => {
  it("A changes avatar: B receives member.updated within 500 ms with the new avatar and no email", async () => {
    const a = await person(app, "Avery");
    const b = await person(app, "Blake");
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    await subscribed(cb, [roomId]);

    const t0 = Date.now();
    const res = await a.req("PATCH", "me", { avatar: sprite("ren") });
    expect(res.statusCode).toBe(200);
    const ev = await cb.next((m) => m.event === "member.updated", 500);
    expect(Date.now() - t0).toBeLessThan(500);

    expect(ev.roomId).toBe(roomId);
    expect(ev.data).toEqual({ type: "user", id: a.id, name: "Avery", role: "owner", isAgent: false, avatar: sprite("ren") });
    expect(ev.data).not.toHaveProperty("email");
    expect(JSON.stringify(ev)).not.toContain("@example.com");
    for (const k of Object.keys(ev.data)) expect(ROOM_MEMBER_KEYS).toContain(k);
    cb.close();
  });

  it("A changes displayName: B receives the new name; A's own socket gets it too", async () => {
    const a = await person(app, "Old Name");
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const [ca, cb] = [await connect(a), await connect(b)];
    await subscribed(ca, [roomId]);
    await subscribed(cb, [roomId]);

    expect((await a.req("PATCH", "me", { displayName: "  New Name  " })).statusCode).toBe(200);
    const ev = await cb.next((m) => m.event === "member.updated", 500);
    expect(ev.data).toMatchObject({ id: a.id, name: "New Name", role: "owner" });
    expect(ev.data).not.toHaveProperty("avatar"); // no avatar set: absent, as in GET members
    const mine = await ca.next((m) => m.event === "member.updated", 500);
    expect(mine.data.name).toBe("New Name");
    // REST agrees with what went over the wire.
    const members = (await b.req("GET", `rooms/${roomId}/members`)).json() as RoomMember[];
    expect(members.find((m) => m.id === a.id)).toEqual(ev.data);
    ca.close();
    cb.close();
  });

  it("one event per shared room, each with A's role in that room", async () => {
    const a = await person(app);
    const b = await person(app);
    const owned = await roomWith(a, [b], "a owns");
    const joined = await roomWith(b, [a], "b owns");
    const cb = await connect(b);
    await subscribed(cb, [owned, joined]);

    await a.req("PATCH", "me", { displayName: "Two Rooms" });
    await fence(cb, b, joined);
    const evs = updates(cb);
    expect(evs.map((e) => e.roomId).sort()).toEqual([owned, joined].sort());
    expect(evs.find((e) => e.roomId === owned)!.data.role).toBe("owner");
    expect(evs.find((e) => e.roomId === joined)!.data.role).toBe("member");
    cb.close();
  });

  it("someone who shares no room with A receives nothing", async () => {
    const a = await person(app);
    const b = await person(app);
    const c = await person(app);
    const shared = await roomWith(a, [b]);
    const cRoom = await roomWith(c);
    const cc = await connect(c);
    const ack = await subscribed(cc, [cRoom, shared]); // tries A's room too: refused
    expect(ack.refused).toEqual([shared]);

    await a.req("PATCH", "me", { avatar: sprite("nora"), displayName: "Nobody You Know" });
    await fence(cc, c, cRoom);
    expect(updates(cc)).toEqual([]);
    cc.close();
  });

  it("a bio-only patch emits nothing (RoomMember has no bio); an unchanged name emits nothing", async () => {
    const a = await person(app, "Steady");
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    await subscribed(cb, [roomId]);

    expect((await a.req("PATCH", "me", { bio: "new bio" })).statusCode).toBe(200);
    expect((await a.req("PATCH", "me", { displayName: "Steady" })).statusCode).toBe(200);
    await fence(cb, b, roomId);
    expect(updates(cb)).toEqual([]);
    // The audit trail still records both changes (S1 rule: every mutating call).
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorId, a.id), eq(auditLog.action, "me.update")));
    expect(rows).toHaveLength(2);
    cb.close();
  });

  it("an invalid avatar (or name) is still 400 and emits nothing", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const cb = await connect(b);
    await subscribed(cb, [roomId]);

    expect((await a.req("PATCH", "me", { avatar: { kind: "photo", url: "javascript:alert(1)" } })).statusCode).toBe(400);
    expect((await a.req("PATCH", "me", { avatar: { kind: "sprite", rows: ["x"] } })).statusCode).toBe(400);
    expect((await a.req("PATCH", "me", { displayName: "   " })).statusCode).toBe(400);
    expect((await a.req("PATCH", "me", { displayName: "Fine", avatar: { kind: "nope" } })).statusCode).toBe(400);
    await fence(cb, b, roomId);
    expect(updates(cb)).toEqual([]);
    const me = (await a.req("GET", "me")).json();
    expect(me.avatar).toBeNull();
    cb.close();
  });

  it("clearing the avatar (null) emits a RoomMember without an avatar", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    await a.req("PATCH", "me", { avatar: sprite("hal") });
    const cb = await connect(b);
    await subscribed(cb, [roomId]);

    expect((await a.req("PATCH", "me", { avatar: null })).statusCode).toBe(200);
    const ev = await cb.next((m) => m.event === "member.updated", 500);
    expect(ev.data.id).toBe(a.id);
    expect(ev.data).not.toHaveProperty("avatar");
    cb.close();
  });

  it("a broken bus never fails the PATCH (the change is committed either way)", async () => {
    const throwing: EventBus = {
      publish: () => { throw new Error("bus down"); },
      subscribe: () => () => undefined,
      publishToMember: () => { throw new Error("bus down"); }, // S5 user channel, the member channel since A4a
      subscribeMembers: () => () => undefined,
      publishSessionEnded: () => { throw new Error("bus down"); }, // repair: session channel
      subscribeSessionEnded: () => () => undefined,
      publishAgentAccess: () => { throw new Error("bus down"); }, // Phase 2 A2: agent access channel
      subscribeAgentAccess: () => () => undefined,
      publishDoc: () => { throw new Error("bus down"); }, // PHASE3-SPEC D2: doc channel
      subscribeDoc: () => () => undefined,
      close: () => undefined,
    };
    const app2 = buildApp({ db, bus: throwing });
    try {
      const a = await person(app2);
      await roomWith(a);
      const res = await a.req("PATCH", "me", { displayName: "Still Saved" });
      expect(res.statusCode).toBe(200);
      expect(res.json().displayName).toBe("Still Saved");
    } finally {
      await app2.close();
    }
  });

  it("profileChanged compares only what RoomMember shows", () => {
    expect(profileChanged({ displayName: "A", avatar: null }, { displayName: "A", avatar: null })).toBe(false);
    expect(profileChanged({ displayName: "A", avatar: null }, { displayName: "B", avatar: null })).toBe(true);
    expect(profileChanged({ displayName: "A", avatar: null }, { displayName: "A", avatar: "{}" })).toBe(true);
  });
});
