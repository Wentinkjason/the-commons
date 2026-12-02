// PHASE1-SPEC S4 tests: same pair twice -> same room (from either side); two simultaneous opens -> one room; self 400;
// stranger (no shared room) 404; unknown id 404; a third person can't be invited (403) or read the DM (404); leaving 409;
// role change 403; a DM message reaches the other person's socket and counts in their unread; GET /rooms shows dm,
// dmWith and the other person's current name. Plus: replies/reactions/typing/mentions on the unchanged room paths, the
// hub subscribing the other person's open socket on their member.joined, and migration 0002 applying on a database
// that already ran 0000 + 0001.
// Websocket tests use a real listening server on an ephemeral port (0) and real `ws` clients, like chat.test.ts.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import WebSocket from "ws";
import type { AddressInfo } from "node:net";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SESSION_COOKIE, type MessageView, type Room, type RoomSummary } from "@commons/shared";
import { buildApp } from "../app.js";
import { auditLog, notifications, roomMembers, rooms } from "../db/schema.js";
import { schema, type Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { DM_NOBODY, dmKeyOf, openDm as openDmService } from "./service.js";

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

// ---------------------------------------------------------------- helpers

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
  return c.next((m) => m.op === "subscribed" && roomIds.every((id) => m.roomIds.includes(id) || m.refused.includes(id)));
}

const openDm = (p: Person, userId: unknown) => p.req("POST", "dms", { userId });

/** Two people who share a room (so they may DM each other). */
async function pair(nameA?: string, nameB?: string): Promise<[Person, Person, string]> {
  const a = await person(app, nameA);
  const b = await person(app, nameB);
  const shared = await roomWith(a, [b]);
  return [a, b, shared];
}

const post = async (p: Person, roomId: string, body: string, replyTo?: string) => {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...(replyTo ? { replyTo } : {}) });
  if (res.statusCode !== 201) throw new Error(`post failed ${res.statusCode} ${res.body}`);
  return res.json() as MessageView;
};

// ---------------------------------------------------------------- opening

describe("S4 open a DM", () => {
  it("same pair twice -> same room, from either side: 201 then 200; Room has dm, dmWith, the other's name", async () => {
    const [a, b] = await pair("Ada Opener", "Bo Other");
    const first = await openDm(a, b.id);
    expect(first.statusCode).toBe(201);
    const room = first.json() as Room;
    expect(room).toMatchObject({ dm: true, name: "Bo Other", visibility: "private", myRole: "member", unread: 0 });
    expect(room.dmWith).toMatchObject({ type: "user", id: b.id, name: "Bo Other", role: "member", isAgent: false });
    expect(room.description).toBeUndefined();

    const again = await openDm(a, b.id);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(room.id);

    const fromB = await openDm(b, a.id);
    expect(fromB.statusCode).toBe(200);
    expect(fromB.json()).toMatchObject({ id: room.id, dm: true, name: "Ada Opener", dmWith: { id: a.id, name: "Ada Opener" } });

    // Exactly two members, both "member"; one audit row for the one create (re-opening writes nothing).
    const members = await db.select().from(roomMembers).where(eq(roomMembers.roomId, room.id));
    expect(members.map((m) => [m.memberId, m.role]).sort()).toEqual([[a.id, "member"], [b.id, "member"]].sort());
    const audit = await db.select().from(auditLog).where(eq(auditLog.roomId, room.id));
    expect(audit.map((r) => [r.action, r.actorId, r.target])).toEqual([["dm.open", a.id, `user:${b.id}`]]);
    const [row] = await db.select().from(rooms).where(eq(rooms.id, room.id));
    expect(row.settings).toEqual({ dm: true });
    expect(row.dmKey).toBe(dmKeyOf({ type: "user", id: a.id }, { type: "user", id: b.id }));
  });

  it("two simultaneous opens (both directions, several each) create exactly one room", async () => {
    const [a, b] = await pair();
    const results = await Promise.all([
      openDm(a, b.id), openDm(b, a.id), openDm(a, b.id), openDm(b, a.id), openDm(a, b.id), openDm(b, a.id),
    ]);
    const ids = new Set(results.map((r) => r.json().id));
    expect(ids.size).toBe(1);
    expect(results.filter((r) => r.statusCode === 201)).toHaveLength(1);
    expect(results.filter((r) => r.statusCode === 200)).toHaveLength(5);
    const dmRooms = await db.select().from(rooms).where(eq(rooms.dmKey, dmKeyOf({ type: "user", id: a.id }, { type: "user", id: b.id })));
    expect(dmRooms).toHaveLength(1);
    expect(await db.select().from(roomMembers).where(eq(roomMembers.roomId, dmRooms[0].id))).toHaveLength(2);
  });

  it("losing the race (another open commits between my lookup and my insert) returns the winner's room, writes nothing", async () => {
    // PGlite runs one transaction at a time, so the HTTP test above never reaches ON CONFLICT. Force it: a db whose
    // transaction() first commits a competing DM for the pair (as a second API process would), then runs ours.
    const [a, b] = await pair();
    const A = { type: "user" as const, id: a.id };
    const B = { type: "user" as const, id: b.id };
    let winnerId = "";
    const raced = new Proxy(db, {
      get(target, prop, receiver) {
        if (prop !== "transaction") return Reflect.get(target, prop, receiver);
        return async (fn: Parameters<Db["transaction"]>[0]) => {
          const [w] = await target
            .insert(rooms)
            .values({ name: "direct message", visibility: "private", createdBy: b.id, settings: { dm: true }, dmKey: dmKeyOf(A, B) })
            .returning();
          winnerId = w.id;
          await target.insert(roomMembers).values([
            { roomId: w.id, memberType: "user", memberId: a.id, role: "member" },
            { roomId: w.id, memberType: "user", memberId: b.id, role: "member" },
          ]);
          return target.transaction(fn);
        };
      },
    }) as Db;
    const { room, created } = await openDmService({ db: raced, bus: new InProcessBus() }, A, B, {});
    expect(created).toBe(false);
    expect(room.id).toBe(winnerId);
    expect(room).toMatchObject({ dm: true, dmWith: { id: b.id } });
    expect(await db.select().from(rooms).where(eq(rooms.dmKey, dmKeyOf(A, B)))).toHaveLength(1);
    expect(await db.select().from(auditLog).where(eq(auditLog.roomId, winnerId))).toHaveLength(0);
  });

  it("the database itself refuses a second room for the same pair (unique index on rooms.dm_key)", async () => {
    const [a, b] = await pair();
    const dmKey = dmKeyOf({ type: "user", id: a.id }, { type: "user", id: b.id });
    await db.insert(rooms).values({ name: "direct message", visibility: "private", createdBy: a.id, settings: { dm: true }, dmKey });
    await expect(
      db.insert(rooms).values({ name: "direct message", visibility: "private", createdBy: b.id, settings: { dm: true }, dmKey }),
    ).rejects.toThrow();
    // Ordinary rooms keep dm_key NULL, and any number of NULLs is fine.
    await roomWith(a);
    await roomWith(a);
  });

  it("self is 400; a stranger (no shared room) is 404; an unknown or malformed id is 404 with the same message", async () => {
    const [a] = await pair();
    const self = await openDm(a, a.id);
    expect(self.statusCode).toBe(400);
    expect(self.json().error).toBe("You can't message yourself");

    const stranger = await person(app);
    const s = await openDm(a, stranger.id);
    expect(s.statusCode).toBe(404);
    const unknown = await openDm(a, "00000000-0000-4000-8000-000000000000");
    expect(unknown.statusCode).toBe(404);
    const malformed = await openDm(a, "not-a-uuid");
    expect(malformed.statusCode).toBe(404);
    // Same answer for "exists but you share nothing" and "doesn't exist": no probing which ids are real.
    expect(s.json()).toEqual(unknown.json());
    expect(s.json()).toEqual({ error: DM_NOBODY });
    // The stranger can't open one with a either, and nothing was created.
    expect((await openDm(stranger, a.id)).statusCode).toBe(404);
    expect(await db.select().from(rooms).where(eq(rooms.dmKey, dmKeyOf({ type: "user", id: a.id }, { type: "user", id: stranger.id })))).toHaveLength(0);
  });

  it("an id in another letter case is the same person: same room (200), one dm_key, and my own id uppercased is 400", async () => {
    // Repair: uuids compare case-insensitively in Postgres, but dm_key is text built from the request string, so an
    // uppercased copy of b's id used to pass every check and mint a second (unleavable) DM for the same pair.
    const [a, b] = await pair();
    const first = await openDm(a, b.id);
    expect(first.statusCode).toBe(201);
    const roomId = first.json().id;
    const upper = await openDm(a, b.id.toUpperCase());
    expect(upper.statusCode).toBe(200);
    expect(upper.json().id).toBe(roomId);
    const mixed = b.id.replace(/[a-f]/, (c) => c.toUpperCase());
    const m = await openDm(a, mixed);
    expect(m.statusCode).toBe(200);
    expect(m.json().id).toBe(roomId);
    const fromB = await openDm(b, a.id.toUpperCase());
    expect(fromB.statusCode).toBe(200);
    expect(fromB.json().id).toBe(roomId);
    const dmRows = await db.select().from(rooms).where(eq(rooms.createdBy, a.id));
    expect(dmRows.filter((r) => r.dmKey !== null)).toHaveLength(1);

    const self = await openDm(a, a.id.toUpperCase());
    expect(self.statusCode).toBe(400);
    expect(self.json().error).toBe("You can't message yourself");
  });

  it("body, session and CSRF rules", async () => {
    const [a, b] = await pair();
    expect((await a.req("POST", "dms", {})).statusCode).toBe(400);
    expect((await a.req("POST", "dms", { userId: "" })).statusCode).toBe(400);
    // (Fastify's ajv strips unknown properties rather than refusing them, same as every other route.)
    expect((await app.inject({ method: "POST", url: "/api/v1/dms", headers: { "x-commons": "1" }, payload: { userId: b.id } })).statusCode).toBe(401);
    const noCsrf = await app.inject({ method: "POST", url: "/api/v1/dms", cookies: { [SESSION_COOKIE]: a.sid }, payload: { userId: b.id } });
    expect(noCsrf.statusCode).toBe(403);
  });

  it("an existing DM still opens after the shared room is gone (it is itself a shared room)", async () => {
    const owner = await person(app);
    const [a, b] = [await person(app), await person(app)];
    const shared = await roomWith(owner, [a, b]);
    const dm = (await openDm(a, b.id)).json() as Room;
    expect((await b.req("DELETE", `rooms/${shared}/members/me`)).statusCode).toBe(204);
    const again = await openDm(b, a.id);
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(dm.id);
  });
});

// ---------------------------------------------------------------- the DM's own rules

describe("S4 DM rules", () => {
  it("a third person can't be invited (403) and can't read or post in the DM (404)", async () => {
    const owner = await person(app);
    const a = await person(app);
    const b = await person(app);
    await roomWith(owner, [a, b]); // c shares a room with both and still can't get in
    const c = owner;
    const dm = (await openDm(a, b.id)).json() as Room;
    for (const p of [a, b]) {
      const inv = await p.req("POST", `rooms/${dm.id}/invites`, {});
      expect(inv.statusCode).toBe(403);
      expect(inv.json().error).toBe("A direct message can't have more people");
    }
    for (const url of [`rooms/${dm.id}`, `rooms/${dm.id}/members`, `rooms/${dm.id}/messages`]) {
      expect((await c.req("GET", url)).statusCode, url).toBe(404);
    }
    expect((await c.req("POST", `rooms/${dm.id}/messages`, { body: "let me in" })).statusCode).toBe(404);
    expect((await c.req("POST", `rooms/${dm.id}/invites`, {})).statusCode).toBe(404);
    expect((await c.req("GET", "rooms")).json().some((r: RoomSummary) => r.id === dm.id)).toBe(false);
    // Members list is exactly the two.
    const members = (await a.req("GET", `rooms/${dm.id}/members`)).json();
    expect(members.map((m: { id: string }) => m.id).sort()).toEqual([a.id, b.id].sort());
  });

  it("leaving is 409 with a clear message; role changes are 403 (either member, any target, any role)", async () => {
    const [a, b] = await pair();
    const dm = (await openDm(a, b.id)).json() as Room;
    for (const p of [a, b]) {
      const leave = await p.req("DELETE", `rooms/${dm.id}/members/me`);
      expect(leave.statusCode).toBe(409);
      expect(leave.json().error).toBe("You can't leave a direct message");
    }
    for (const [who, target, role] of [[a, b, "guest"], [a, b, "owner"], [a, a, "owner"], [b, a, "mod"], [b, b, "owner"]] as const) {
      const res = await who.req("PATCH", `rooms/${dm.id}/members/user/${target.id}`, { role });
      expect(res.statusCode).toBe(403);
      expect(res.json().error).toBe("Roles don't change in a direct message");
    }
    const roles = await db.select().from(roomMembers).where(eq(roomMembers.roomId, dm.id));
    expect(roles.every((r) => r.role === "member")).toBe(true);
    // An outsider still gets 404 (not 403) on both.
    const stranger = await person(app);
    expect((await stranger.req("DELETE", `rooms/${dm.id}/members/me`)).statusCode).toBe(404);
    expect((await stranger.req("PATCH", `rooms/${dm.id}/members/user/${a.id}`, { role: "guest" })).statusCode).toBe(404);
  });

  it("GET /rooms and GET /rooms/:id show dm, dmWith and the other person's CURRENT name (not stored)", async () => {
    const [a, b, shared] = await pair("Ann", "Ben");
    const dm = (await openDm(a, b.id)).json() as Room;
    const listA = (await a.req("GET", "rooms")).json() as RoomSummary[];
    const rowA = listA.find((r) => r.id === dm.id)!;
    expect(rowA).toMatchObject({ dm: true, name: "Ben", dmWith: { type: "user", id: b.id, name: "Ben", role: "member" } });
    const sharedRow = listA.find((r) => r.id === shared)!;
    expect(sharedRow.dm).toBeUndefined();
    expect(sharedRow.dmWith).toBeUndefined();

    expect((await b.req("PATCH", "me", { displayName: "Benjamin" })).statusCode).toBe(200);
    const rowAfter = ((await a.req("GET", "rooms")).json() as RoomSummary[]).find((r) => r.id === dm.id)!;
    expect(rowAfter.name).toBe("Benjamin");
    expect(rowAfter.dmWith?.name).toBe("Benjamin");
    const got = (await a.req("GET", `rooms/${dm.id}`)).json() as Room;
    expect(got).toMatchObject({ id: dm.id, dm: true, name: "Benjamin", dmWith: { id: b.id, name: "Benjamin" }, myRole: "member" });
    const fromB = (await b.req("GET", `rooms/${dm.id}`)).json() as Room;
    expect(fromB).toMatchObject({ name: "Ann", dmWith: { id: a.id, name: "Ann" } });
    // dmWith never carries an email.
    expect(JSON.stringify(got)).not.toContain("@example.com");
  });
});

// ---------------------------------------------------------------- chat paths, unchanged, on a DM

describe("S4 chat inside a DM (same room paths)", () => {
  it("a message reaches the other person's socket within 500 ms and counts in their unread; read clears it", async () => {
    const [a, b] = await pair();
    const dm = (await openDm(a, b.id)).json() as Room;
    const cb = await connect(b);
    const ack = await subscribed(cb, [dm.id]);
    expect(ack.roomIds).toEqual([dm.id]);

    const sent = Date.now();
    const m = await post(a, dm.id, "just us");
    const ev = await cb.next((x) => x.event === "message.created" && x.data.id === m.id, 500);
    expect(Date.now() - sent).toBeLessThan(500);
    expect(ev).toMatchObject({ roomId: dm.id, data: { body: "just us", author: { id: a.id, isAgent: false } } });

    const bRow = ((await b.req("GET", "rooms")).json() as RoomSummary[]).find((r) => r.id === dm.id)!;
    expect(bRow.unread).toBe(1);
    expect(((await a.req("GET", "rooms")).json() as RoomSummary[]).find((r) => r.id === dm.id)!.unread).toBe(0);
    expect((await b.req("GET", `rooms/${dm.id}`)).json().unread).toBe(1);
    expect((await b.req("POST", `rooms/${dm.id}/read`, { messageId: m.id })).statusCode).toBe(204);
    expect((await b.req("GET", `rooms/${dm.id}`)).json().unread).toBe(0);
    cb.close();
  });

  it("the other person's already-open socket is subscribed to a brand-new DM by their member.joined (no re-subscribe)", async () => {
    const [a, b, shared] = await pair();
    const cb = await connect(b);
    await subscribed(cb, [shared]); // b's screen only knows the shared room
    const dm = (await openDm(a, b.id)).json() as Room;
    const joined = await cb.next((x) => x.event === "member.joined" && x.roomId === dm.id, 500);
    expect(joined.data).toMatchObject({ type: "user", id: b.id, role: "member" });
    const m = await post(a, dm.id, "surprise");
    await cb.next((x) => x.event === "message.created" && x.data.id === m.id, 500);
    // Strangers' sockets learn nothing.
    const stranger = await person(app);
    const cs = await connect(stranger);
    await subscribed(cs, [shared]);
    await post(a, dm.id, "still private");
    await new Promise((r) => setTimeout(r, 100));
    expect(cs.received.filter((x) => x.roomId === dm.id)).toHaveLength(0);
    // And a stranger can't subscribe to it.
    const refused = await subscribed(cs, [dm.id]);
    expect(refused.refused).toEqual([dm.id]);
    cb.close();
    cs.close();
  });

  it("replies, reactions, typing and @mentions work in a DM exactly as in a room", async () => {
    const [a, b] = await pair("Cass", "Dmitri");
    const dm = (await openDm(a, b.id)).json() as Room;
    const ca = await connect(a);
    const cb = await connect(b);
    await subscribed(ca, [dm.id]);
    await subscribed(cb, [dm.id]);

    const first = await post(a, dm.id, "hey @Dmitri, got a minute?");
    const [note] = await db.select().from(notifications).where(eq(notifications.userId, b.id));
    expect(note).toMatchObject({ kind: "mention", payload: { roomId: dm.id, messageId: first.id } });
    expect(await db.select().from(notifications).where(eq(notifications.userId, a.id))).toHaveLength(0);

    const reply = await post(b, dm.id, "sure", first.id);
    expect(reply.replyTo).toBe(first.id);
    await ca.next((x) => x.event === "message.created" && x.data.id === reply.id, 500);

    const thumbs = encodeURIComponent("👍");
    expect((await b.req("PUT", `messages/${first.id}/reactions/${thumbs}`)).statusCode).toBe(200);
    const react = await ca.next((x) => x.event === "reaction.added" && x.data.messageId === first.id, 500);
    expect(react.data.reactions).toEqual([{ emoji: "👍", count: 1, mine: false }]);

    cb.send({ op: "typing", roomId: dm.id });
    const typing = await ca.next((x) => x.event === "typing" && x.roomId === dm.id, 500);
    expect(typing.data.actor).toMatchObject({ id: b.id, name: "Dmitri" });

    // Members can delete their own messages, not the other person's (both are plain members: nobody moderates a DM).
    expect((await a.req("DELETE", `messages/${reply.id}`)).statusCode).toBe(403);
    expect((await b.req("DELETE", `messages/${reply.id}`)).statusCode).toBe(204);
    await ca.next((x) => x.event === "message.deleted" && x.data.id === reply.id, 500);
    ca.close();
    cb.close();
  });
});

// ---------------------------------------------------------------- migration 0002 on an existing database

describe("S4 migration 0002 (rooms.dm_key)", () => {
  it("applies on a database that already ran 0000 + 0001 and keeps its rows", async () => {
    const full = fileURLToPath(new URL("../../drizzle", import.meta.url));
    const old = mkdtempSync(join(tmpdir(), "commons-mig-"));
    try {
      // A migrations folder as it was before S4: only 0000 + 0001 in the journal.
      cpSync(full, old, { recursive: true });
      const journal = JSON.parse(readFileSync(join(old, "meta", "_journal.json"), "utf8"));
      journal.entries = journal.entries.filter((e: { tag: string }) => e.tag.startsWith("0000") || e.tag.startsWith("0001"));
      expect(journal.entries).toHaveLength(2);
      writeFileSync(join(old, "meta", "_journal.json"), JSON.stringify(journal));

      const client = new PGlite();
      const pre = drizzle(client, { schema });
      await migrate(pre, { migrationsFolder: old });
      await client.exec(`
        insert into users (id, email, password_hash, display_name) values ('11111111-1111-4111-8111-111111111111', 'x@example.com', 'h', 'X');
        insert into rooms (name, visibility, created_by) values ('before s4', 'private', '11111111-1111-4111-8111-111111111111');
      `);
      const hasCol = async () =>
        (await client.query<{ n: number }>(`select count(*)::int as n from information_schema.columns where table_name = 'rooms' and column_name = 'dm_key'`)).rows[0].n;
      expect(await hasCol()).toBe(0);

      await migrate(pre, { migrationsFolder: full });
      expect(await hasCol()).toBe(1);
      const rows = (await client.query<{ name: string; dm_key: string | null }>(`select name, dm_key from rooms`)).rows;
      expect(rows).toEqual([{ name: "before s4", dm_key: null }]);
      const idx = await client.query(`select indexname from pg_indexes where tablename = 'rooms' and indexname = 'rooms_dm_key'`);
      expect(idx.rows).toHaveLength(1);
      await client.close();
    } finally {
      rmSync(old, { recursive: true, force: true });
    }
  });
});
