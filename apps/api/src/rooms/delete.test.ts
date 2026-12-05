// What: room delete, restore and purge (PHASE1-SPEC S2 "Room delete", 2026-12-02): one test for every status code the
// section names, plus what a delete does to everything around the room (the list, unread, invites, notifications,
// direct messages, agents, sockets, audit rows) and that a restore brings all of it back as it was. The purge: one room
// that fails to go doesn't stop the rooms after it (2026-12-04).
// Why: Jason made a test room in the live app and had no way to delete it; an owner can't leave their own room.
// A delete must close every door at once and stay recoverable for ROOM_RESTORE_DAYS days.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite; sockets are fake ones on a LiveHub sharing the app's
// bus, no port). The clock is injected (BuildAppOptions.roomPurge.now), so "31 days later" needs no sleep.
// The route-by-route walk of a deleted room is rooms/delete-doors.test.ts.
// What makes it stale: rooms gaining a second owner or a rename (confirmName compares the current name), the purge
// window changing (ROOM_RESTORE_DAYS), or room.deleted changing shape in packages/shared.
import { EventEmitter } from "node:events";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  ROOM_RESTORE_DAYS, type CreatedAgentKey, type DeletedRoom, type NotificationsPage, type Room, type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import {
  auditLog, invites, messageRevisions, messages, notifications, parkedRoomMembers, reactions, roomAgentState, roomMembers, rooms,
} from "../db/schema.js";
import { racingCtx } from "../testing/race.js";
import { deleteMessage, editMessage, setReaction } from "../chat/service.js";
import { createInvite } from "./service.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type AgentAccessEvent } from "../live/bus.js";
import { LiveHub } from "../live/hub.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { CONFIRM_NAME, DM_CANT_DELETE, OWNER_ONLY_DELETE, RoomPurge, purgeDeletedRooms } from "./delete.js";
import { lockRoom, shareRoom } from "../core/common.js";
import { HttpError } from "../errors.js";

const DAY = 86_400_000;
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let clock = new Date("2026-12-02T12:00:00.000Z");
const bus = new InProcessBus();
const access: AgentAccessEvent[] = [];
const purges: number[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({
    db, bus, badKeyLimiter: new LoginLimiter(100_000),
    roomPurge: new RoomPurge({ now: () => clock, onRun: (n) => purges.push(n) }),
  });
  bus.subscribeAgentAccess((ev) => access.push(ev));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;

async function agentOf(p: Person): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
const bearer = (key: string, method: "GET" | "POST" | "DELETE", u: string, payload?: unknown) =>
  app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
const post = async (p: Person, roomId: string, body: string, extra: Record<string, unknown> = {}) => {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json() as { id: string };
};
const del = (p: Person, roomId: string, confirmName?: unknown) =>
  p.req("DELETE", `rooms/${roomId}`, confirmName === undefined ? undefined : { confirmName });

/** Owner O, mod M, member P, guest G in one room, with an invite code left unused. */
async function fixture(name = unique("doomed room")) {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Member"));
  const g = await person(app, unique("Guest"));
  const roomId = await roomWith(o, [m, p, g], name);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
  const code = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
  return { o, m, p, g, roomId, name, code };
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("DELETE /rooms/:id: every status code", () => {
  it("204 for the owner typing the name (trimmed); the room leaves GET /rooms for everyone", async () => {
    const { o, p, roomId, name } = await fixture();
    expect((await o.req("GET", "rooms")).json().map((r: RoomSummary) => r.id)).toContain(roomId);
    const res = await del(o, roomId, `  ${name}  `);
    expect(res.statusCode, res.body).toBe(204);
    expect(res.body).toBe("");
    for (const who of [o, p]) {
      expect((await who.req("GET", "rooms")).json().map((r: RoomSummary) => r.id)).not.toContain(roomId);
      expect((await who.req("GET", `rooms/${roomId}`)).json()).toEqual({ error: "Room not found" });
    }
    const [row] = await db.select().from(rooms).where(eq(rooms.id, roomId));
    expect(row.deletedAt?.toISOString()).toBe(clock.toISOString());
    expect(row.deletedBy).toBe(o.id);
  });

  it("400 when confirmName is missing, wrong, another case, or not a string; nothing changes", async () => {
    const { o, roomId, name } = await fixture(unique("Case Room"));
    for (const body of [undefined, {}, { confirmName: "" }, { confirmName: "wrong" }, { confirmName: name.toLowerCase() }]) {
      const res = await o.req("DELETE", `rooms/${roomId}`, body);
      expect(res.statusCode, JSON.stringify(body)).toBe(400);
      expect(res.json()).toEqual({ error: CONFIRM_NAME });
    }
    const notString = await o.req("DELETE", `rooms/${roomId}`, { confirmName: 5 });
    expect(notString.statusCode).toBe(400);
    expect((await o.req("GET", `rooms/${roomId}`)).statusCode).toBe(200);
  });

  it("204 when the name is typed as the page shows it: whitespace runs read as one space, invisible characters left out", async () => {
    // Repair (2026-12-02, verifier): a name stored with two spaces, a tab, a line break or a zero-width character
    // shows on the page with HTML's collapsed whitespace and no invisible character, so the owner typing what they
    // see got the 400 for good. Both sides are compared in roomConfirmKey's form now (packages/shared).
    const o = await person(app, unique("Spacey"));
    for (const [stored, typed] of [
      ["two  spaces", "two spaces"], ["a\tb", "a b"], ["a\nb", "a b"], ["a​b", "ab"], ["a ​ b", "a b"],
    ]) {
      // Test crew run 3 (bug 14): a new room name may not hold a tab or a line break any more, so these are written as
      // a name stored before that rule (the case this repair is for) rather than created through the route.
      const made = await o.req("POST", "rooms", { name: `legacy ${n}`, visibility: "private" });
      expect(made.statusCode, made.body).toBe(201);
      const roomId = made.json().id as string;
      await db.update(rooms).set({ name: `${stored} ${n}` }).where(eq(rooms.id, roomId));
      expect((await del(o, roomId, `${typed} ${n}`)).statusCode, JSON.stringify(stored)).toBe(204);
    }
    // Still not a looser match than that: another case, a missing space, an extra letter are all 400.
    const roomId = await roomWith(o, [], "Spaced  Out");
    for (const typed of ["spaced out", "SpacedOut", "Spaced Outt"]) {
      expect((await del(o, roomId, typed)).statusCode, typed).toBe(400);
    }
    expect((await del(o, roomId, "Spaced Out")).statusCode).toBe(204);
  });

  it("403 for a mod, a member and a guest (the owner's sentence); 404 for a non-member, an unknown and a malformed id", async () => {
    const { m, p, g, roomId, name } = await fixture();
    for (const who of [m, p, g]) {
      const res = await del(who, roomId, name);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: OWNER_ONLY_DELETE });
    }
    const stranger = await person(app);
    for (const id of [roomId, "00000000-0000-4000-8000-000000000000", "not-a-room"]) {
      const res = await del(stranger, id, name);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Room not found" });
    }
  });

  it("403 for an agent key (people only), 401 signed out, 403 without the CSRF header", async () => {
    const { o, roomId, name } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent, key } = await agentOf(o);
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    const asAgent = await bearer(key, "DELETE", `rooms/${roomId}`, { confirmName: name });
    expect(asAgent.statusCode).toBe(403);
    expect(asAgent.json()).toEqual({ error: "Agents can't use this route" });
    const anon = await app.inject({ method: "DELETE", url: `/api/v1/rooms/${roomId}`, headers: { "x-commons": "1" }, payload: { confirmName: name } });
    expect(anon.statusCode).toBe(401);
    const noCsrf = await app.inject({ method: "DELETE", url: `/api/v1/rooms/${roomId}`, cookies: { commons_session: o.sid }, payload: { confirmName: name } });
    expect(noCsrf.statusCode).toBe(403);
    expect((await o.req("GET", `rooms/${roomId}`)).statusCode).toBe(200);
  });

  it("403 for a direct message, in the DM wording, for either member", async () => {
    const a = await person(app, unique("Dee"));
    const b = await person(app, unique("Em"));
    await roomWith(a, [b], unique("shared"));
    const dm = (await a.req("POST", "dms", { userId: b.id })).json() as Room;
    for (const who of [a, b]) {
      const res = await del(who, dm.id, dm.name);
      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({ error: DM_CANT_DELETE });
    }
  });

  it("deleting a deleted room is the unknown-room 404 (same value), and an uppercase id finds the same room", async () => {
    const { o, roomId, name } = await fixture();
    expect((await del(o, roomId.toUpperCase(), name)).statusCode).toBe(204);
    const again = await del(o, roomId, name);
    expect(again.statusCode).toBe(404);
    expect(again.json()).toEqual({ error: "Room not found" });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "room.delete")));
    expect(rows.length).toBe(1);
  });

  it("the owner after a hand-off is a mod (403); the new owner deletes", async () => {
    const { o, m, roomId, name } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "owner" })).statusCode).toBe(200);
    expect((await del(o, roomId, name)).statusCode).toBe(403);
    expect((await del(m, roomId, name)).statusCode).toBe(204);
  });

  it("names are not reserved: a new room may take a deleted room's name, and a live one's (names were never unique)", async () => {
    const { o, roomId, name } = await fixture();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    const again = await o.req("POST", "rooms", { name, visibility: "private" });
    expect(again.statusCode).toBe(201);
    const twin = await o.req("POST", "rooms", { name, visibility: "private" });
    expect(twin.statusCode).toBe(201);
  });
});

describe("what a delete closes", () => {
  it("unread counts, messages, members, invites (preview and accept say expired), audit, history", async () => {
    const { o, p, roomId, name, code } = await fixture();
    const msg = await post(o, roomId, "hello before the end");
    expect((await p.req("GET", "rooms")).json().find((r: RoomSummary) => r.id === roomId).unread).toBe(1);
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    expect((await p.req("GET", "rooms")).json().some((r: RoomSummary) => r.id === roomId)).toBe(false);
    for (const [method, u] of [
      ["GET", `rooms/${roomId}/messages`], ["GET", `rooms/${roomId}/members`], ["GET", `rooms/${roomId}/audit`],
      ["GET", `messages/${msg.id}/history`],
    ] as const) {
      const res = await o.req(method, u);
      expect(res.statusCode, u).toBe(404);
    }
    const stranger = await person(app);
    const preview = await app.inject({ method: "GET", url: `/api/v1/invites/${code}` });
    expect(preview.statusCode).toBe(410);
    expect(preview.json()).toEqual({ error: "That invite has expired or been used up" });
    const accept = await stranger.req("POST", `invites/${code}/accept`);
    expect(accept.statusCode).toBe(410);
    expect(accept.json()).toEqual({ error: "That invite has expired or been used up" });
    expect(await db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId))).toEqual([]);
  });

  it("notifications for the room close (no roomId, no room name, no message text) and open again after a restore", async () => {
    const { o, m, p, g, roomId, name } = await fixture(unique("Bell Room"));
    // Repair (2026-12-02, verifier, critical): the excerpt of a deleted room's message was still in the bell.
    const text = (who: Person) => `@${who.name} the door code is PLATYPUS77`;
    for (const who of [m, p, g]) await post(o, roomId, text(who));
    await post(m, roomId, text(o));
    // Every message rings (2026-12-05): beside its mention, each member but O has the room's `message` line (the posts
    // that didn't mention them; the newest is M's); O was mentioned by the only post that wasn't its own.
    const kinds = (page: NotificationsPage, kind: string) => page.notifications.find((n) => n.kind === kind);
    const open = (await p.req("GET", "notifications")).json() as NotificationsPage;
    expect(kinds(open, "mention")!.roomId).toBe(roomId);
    expect(kinds(open, "mention")!.excerpt).toBe(text(p));
    expect(kinds(open, "message")).toMatchObject({ roomId, roomName: name, excerpt: text(o) });
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    for (const who of [o, m, p, g]) {
      const closed = (await who.req("GET", "notifications")).json() as NotificationsPage;
      expect(closed.notifications.length, who.name).toBe(who === o ? 1 : 2); // still listed, as rows in a room I can't open
      for (const n of closed.notifications) {
        expect(n.roomId, `${who.name} ${n.kind}`).toBeUndefined();
        expect(n.excerpt, `${who.name} ${n.kind}`).toBeUndefined();
      }
      expect(JSON.stringify(closed)).not.toContain(name);
      expect(JSON.stringify(closed)).not.toContain("PLATYPUS77");
    }
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    const reopened = (await p.req("GET", "notifications")).json() as NotificationsPage;
    expect(kinds(reopened, "mention")!.roomId).toBe(roomId);
    expect(kinds(reopened, "mention")!.roomName).toBe(name);
    expect(kinds(reopened, "mention")!.excerpt).toBe(text(p));
    expect(kinds(reopened, "message")).toMatchObject({ roomId, roomName: name, excerpt: text(o) });
  });

  it("a mention I got in a room I had already left shows no text once that room is deleted, and its text again after a restore", async () => {
    const { o, p, roomId, name } = await fixture(unique("Left Room"));
    await post(o, roomId, `@${p.name} before you go: PLATYPUS78`);
    expect((await p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const left = (await p.req("GET", "notifications")).json() as NotificationsPage;
    expect(left.notifications[0].excerpt).toContain("PLATYPUS78"); // S5: the stored excerpt, while the message is unchanged
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    const gone = (await p.req("GET", "notifications")).json() as NotificationsPage;
    expect(JSON.stringify(gone)).not.toContain("PLATYPUS78");
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    expect(((await p.req("GET", "notifications")).json() as NotificationsPage).notifications[0].excerpt).toContain("PLATYPUS78");
  });

  it("a deleted room is no shared room for opening a direct message (404)", async () => {
    const { o, p, roomId, name } = await fixture();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    const res = await o.req("POST", "dms", { userId: p.id });
    expect(res.statusCode).toBe(404);
  });

  it("agents lose the room at once: their key gets 404 everywhere in it, and agent access is published", async () => {
    const { o, p, roomId, name } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent, key } = await agentOf(p);
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    expect((await bearer(key, "GET", `rooms/${roomId}`)).statusCode).toBe(200);
    access.length = 0;
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    expect(access).toEqual([{ agentId: agent.id, reason: "membership", roomId }]); // run 3, UX 32: the room rides along
    for (const u of [`rooms/${roomId}`, `rooms/${roomId}/messages`, `rooms/${roomId}/members`]) {
      expect((await bearer(key, "GET", u)).statusCode, u).toBe(404);
    }
    expect((await bearer(key, "POST", `rooms/${roomId}/messages`, { body: "still here?" })).statusCode).toBe(404);
    expect((await bearer(key, "GET", "rooms")).json().some((r: RoomSummary) => r.id === roomId)).toBe(false);
  });

  it("a writer that passed its membership check before the delete committed stops at the room lock (404)", async () => {
    const { o, roomId, name } = await fixture();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    await expect(db.transaction((tx) => lockRoom(tx, roomId))).rejects.toThrow(HttpError);
    await expect(db.transaction((tx) => shareRoom(tx, roomId))).rejects.toThrow("Room not found");
  });
});

describe("a write racing the delete (repair 2026-12-02, verifier): the delete commits after the write's membership check", () => {
  // racingCtx runs the delete just before the service opens its transaction, i.e. after its membership read. On real
  // Postgres that is a delete committing in that window; before the repair edit, delete-message, react and
  // create-invite took no room lock and wrote into the deleted room, answering 2xx.
  const racing = (meanwhile: () => Promise<unknown>) =>
    ({ ...racingCtx(db, bus, meanwhile), names: { ready: true }, limits: new AgentLimits() }) as never;
  const me = (p: Person) => ({ type: "user" as const, id: p.id });

  it("editMessage: 404 Message not found, the body and the revisions unchanged", async () => {
    const { o, roomId, name } = await fixture();
    const msg = await post(o, roomId, "as it was");
    const raced = racing(() => del(o, roomId, name).then((r) => expect(r.statusCode).toBe(204)));
    await expect(editMessage(raced, me(o), msg.id, { body: "EDITED AFTER DELETE" }, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    const [row] = await db.select().from(messages).where(eq(messages.id, msg.id));
    expect(row.body).toBe("as it was");
    expect(row.editedAt).toBeNull();
    expect(await db.select().from(messageRevisions).where(eq(messageRevisions.messageId, msg.id))).toEqual([]);
  });

  it("deleteMessage: 404 Message not found, the message not deleted", async () => {
    const { o, roomId, name } = await fixture();
    const msg = await post(o, roomId, "keep me");
    const raced = racing(() => del(o, roomId, name));
    await expect(deleteMessage(raced, me(o), msg.id, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    const [row] = await db.select().from(messages).where(eq(messages.id, msg.id));
    expect(row.deletedAt).toBeNull();
  });

  it("setReaction: 404 Message not found, no reaction row", async () => {
    const { o, p, roomId, name } = await fixture();
    const msg = await post(o, roomId, "react to me");
    const raced = racing(() => del(o, roomId, name));
    await expect(setReaction(raced, me(p), msg.id, "👍", true, {})).rejects.toMatchObject({ status: 404, message: "Message not found" });
    expect(await db.select().from(reactions).where(eq(reactions.messageId, msg.id))).toEqual([]);
  });

  it("createInvite: 404 Room not found, no invite row", async () => {
    const { o, roomId, name } = await fixture();
    const before = await db.select().from(invites).where(eq(invites.roomId, roomId));
    const raced = racing(() => del(o, roomId, name));
    await expect(createInvite(raced, me(o), roomId, {}, {})).rejects.toMatchObject({ status: 404, message: "Room not found" });
    expect(await db.select().from(invites).where(eq(invites.roomId, roomId))).toEqual(before);
  });
});

describe("live: one room.deleted to people's sockets, then the room is dropped", () => {
  it("each subscribed person's socket gets room.deleted once, then {op:unsubscribed, left:true}; nothing after", async () => {
    const { o, p, roomId, name } = await fixture();
    const hub = new LiveHub({ db, bus, names: { ready: true }, limits: new AgentLimits() });
    const socks = [new FakeSocket(), new FakeSocket(), new FakeSocket()];
    hub.attach(socks[0] as never, { type: "user", id: o.id });
    hub.attach(socks[1] as never, { type: "user", id: p.id });
    const outsider = await person(app);
    hub.attach(socks[2] as never, { type: "user", id: outsider.id });
    for (const s of socks) s.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(100);
    expect(socks[0].sent.at(-1)).toEqual({ op: "subscribed", roomIds: [roomId], refused: [] });
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    for (const s of socks.slice(0, 2)) {
      const tail = s.sent.slice(1);
      expect(tail.length).toBe(2);
      expect(tail[0]).toMatchObject({ event: "room.deleted", roomId, data: { roomId } });
      expect(tail[1]).toEqual({ op: "unsubscribed", roomIds: [roomId], left: true });
    }
    expect(socks[2].sent.some((m) => m.event === "room.deleted")).toBe(false);
    // Nothing more reaches the room's old sockets, and a subscribe now is refused (no membership).
    bus.publish({ event: "message.created", roomId, data: { body: "ghost" }, at: new Date().toISOString() });
    socks[1].emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(100);
    expect(JSON.stringify(socks[1].sent)).not.toContain("ghost");
    expect(socks[1].sent.at(-1)).toEqual({ op: "subscribed", roomIds: [], refused: [roomId] });
    hub.close();
  });

  it("an agent's socket gets no room.deleted (people only) but is unsubscribed all the same", async () => {
    const { o, roomId, name } = await fixture();
    const hub = new LiveHub({ db, bus, names: { ready: true }, limits: new AgentLimits() });
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent } = await agentOf(o);
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    const sock = new FakeSocket();
    hub.attach(sock as never, { type: "agent", id: agent.id });
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    await sleep(100);
    expect(sock.sent.at(-1)).toEqual({ op: "subscribed", roomIds: [roomId], refused: [] });
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    expect(sock.sent.some((m) => m.event === "room.deleted")).toBe(false);
    expect(sock.sent.at(-1)).toEqual({ op: "unsubscribed", roomIds: [roomId], left: true });
    hub.close();
  });
});

describe("GET /rooms/deleted and POST /rooms/:id/restore", () => {
  it("lists my deleted rooms newest first with purgeAt and memberCount; nobody else's; agents 403", async () => {
    const a = await fixture(unique("first"));
    const b = await roomWith(a.o, [], unique("second"));
    const bName = (await a.o.req("GET", `rooms/${b}`)).json().name as string;
    expect((await del(a.o, a.roomId, a.name)).statusCode).toBe(204);
    const firstAt = clock;
    clock = new Date(clock.getTime() + 60_000);
    expect((await del(a.o, b, bName)).statusCode).toBe(204);
    const list = (await a.o.req("GET", "rooms/deleted")).json() as DeletedRoom[];
    expect(list.map((r) => r.id)).toEqual([b, a.roomId]);
    expect(list[1]).toEqual({
      id: a.roomId, name: a.name, deletedAt: firstAt.toISOString(),
      purgeAt: new Date(firstAt.getTime() + ROOM_RESTORE_DAYS * DAY).toISOString(), memberCount: 4,
    });
    expect(list[0].memberCount).toBe(1);
    expect((await a.p.req("GET", "rooms/deleted")).json()).toEqual([]);
    expect((await app.inject({ method: "GET", url: "/api/v1/rooms/deleted" })).statusCode).toBe(401);
    const { key } = await agentOf(a.o);
    expect((await bearer(key, "GET", "rooms/deleted")).statusCode).toBe(403);
    expect((await bearer(key, "POST", `rooms/${b}/restore`)).statusCode).toBe(403);
  });

  it("restore: 200 Room for the owner at deletion; members, roles, messages, read markers, invites, agents and settings come back", async () => {
    const { o, m, p, g, roomId, name, code } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 7 } })).statusCode).toBe(200);
    const { agent, key } = await agentOf(p);
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    const first = await post(o, roomId, "first");
    const second = await post(m, roomId, "second");
    expect((await p.req("POST", `rooms/${roomId}/read`, { messageId: first.id })).statusCode).toBe(204);
    const membersBefore = (await o.req("GET", `rooms/${roomId}/members`)).json();
    const pageBefore = (await o.req("GET", `rooms/${roomId}/messages`)).json();
    const pRoomBefore = (await p.req("GET", `rooms/${roomId}`)).json();
    const stateBefore = await db.select().from(roomAgentState).where(eq(roomAgentState.roomId, roomId));

    expect((await del(o, roomId, name)).statusCode).toBe(204);
    expect(await db.select().from(parkedRoomMembers).where(eq(parkedRoomMembers.roomId, roomId))).toHaveLength(5);
    access.length = 0;
    const res = await o.req("POST", `rooms/${roomId}/restore`);
    expect(res.statusCode, res.body).toBe(200);
    const room = res.json() as Room;
    expect(room).toMatchObject({ id: roomId, name, myRole: "owner", agentSettings: { policy: "members", max: 7 } });
    expect(access).toEqual([{ agentId: agent.id, reason: "membership", roomId }]); // run 3, UX 32: the room rides along

    expect((await o.req("GET", `rooms/${roomId}/members`)).json()).toEqual(membersBefore);
    expect((await o.req("GET", `rooms/${roomId}/messages`)).json()).toEqual(pageBefore);
    expect((await p.req("GET", `rooms/${roomId}`)).json()).toEqual(pRoomBefore); // read marker and unread (1: second)
    expect(pRoomBefore.unread).toBe(1);
    expect(await db.select().from(roomAgentState).where(eq(roomAgentState.roomId, roomId))).toEqual(stateBefore);
    expect(await db.select().from(parkedRoomMembers).where(eq(parkedRoomMembers.roomId, roomId))).toEqual([]);
    expect((await bearer(key, "GET", `rooms/${roomId}/messages`)).statusCode).toBe(200);
    expect((await g.req("GET", `rooms/${roomId}`)).json().myRole).toBe("guest");
    expect((await m.req("GET", `rooms/${roomId}`)).json().myRole).toBe("mod");
    void second;
    // The invite works again (it had no expiry).
    const newcomer = await person(app);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json().valid).toBe(true);
    expect((await newcomer.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    // Restoring a live room is 404 (same value).
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(404);
  });

  it("restore is 404 for anyone but the owner at deletion, for an unknown or malformed id, and after 30 days", async () => {
    const { o, m, roomId, name } = await fixture();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    for (const [who, id] of [[m, roomId], [o, "00000000-0000-4000-8000-000000000000"], [o, "nope"]] as const) {
      const res = await who.req("POST", `rooms/${id}/restore`);
      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Room not found" });
    }
    expect((await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/restore`, headers: { "x-commons": "1" } })).statusCode).toBe(401);
    const saved = clock;
    clock = new Date(saved.getTime() + ROOM_RESTORE_DAYS * DAY + 1);
    try {
      expect((await o.req("GET", "rooms/deleted")).json().some((r: DeletedRoom) => r.id === roomId)).toBe(false);
      expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(404);
    } finally {
      clock = saved;
    }
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
  });

  it("an invite that expired while the room was deleted stays expired after the restore", async () => {
    const { o, roomId, name } = await fixture();
    const inv = (await o.req("POST", `rooms/${roomId}/invites`, { expiresIn: 60 })).json();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.code, inv.code));
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    const preview = (await app.inject({ method: "GET", url: `/api/v1/invites/${inv.code}` })).json();
    expect(preview.valid).toBe(false);
  });

  it("an agent deleted while its room was deleted doesn't come back; the rest do", async () => {
    const { o, p, roomId, name } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent } = await agentOf(p);
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    expect((await p.req("DELETE", `agents/${agent.id}`)).statusCode).toBe(204);
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    const members = (await o.req("GET", `rooms/${roomId}/members`)).json() as { id: string }[];
    expect(members.map((x) => x.id)).not.toContain(agent.id);
    expect(members).toHaveLength(4);
  });

  it("a restore reaches every member's sockets as member.joined (the new-room path), each socket subscribed first", async () => {
    const { o, p, roomId, name } = await fixture();
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    const hub = new LiveHub({ db, bus, names: { ready: true }, limits: new AgentLimits() });
    const sp = new FakeSocket();
    hub.attach(sp as never, { type: "user", id: p.id });
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(200);
    expect(sp.sent[0]).toEqual({ op: "subscribed", roomIds: [roomId], refused: [], auto: true });
    const joined = sp.sent.filter((x) => x.event === "member.joined");
    expect(joined.length).toBe(4);
    expect(joined.map((x) => x.data.id)).toContain(p.id);
    bus.publish({ event: "message.created", roomId, data: { body: "back again" }, at: new Date().toISOString() });
    expect(JSON.stringify(sp.sent)).toContain("back again");
    hub.close();
  });
});

describe("purge", () => {
  it("removes a room deleted more than 30 days ago for good (rows cascade, its notifications too); audit rows stay, ids only", async () => {
    clock = new Date(clock.getTime() + DAY); // later than every delete in the tests above
    const { o, p, roomId, name } = await fixture();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const { agent } = await agentOf(o);
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.id })).statusCode).toBe(201);
    await post(o, roomId, `SECRETTEXT for @${p.name} remember this`, { mentions: [{ type: "agent", id: agent.id }] });
    // A mention in another room of the same people stays (only the purged room's rows go).
    const keep = await roomWith(o, [p], unique("kept room"));
    await post(o, keep, `@${p.name} this one stays`);
    expect((await del(o, roomId, name)).statusCode).toBe(204);
    const deletedAt = clock;
    clock = new Date(clock.getTime() + 1000);
    const younger = await fixture();
    expect((await del(younger.o, younger.roomId, younger.name)).statusCode).toBe(204);
    const exists = async (id: string) => (await db.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, id))).length === 1;
    // One millisecond short of 30 days: both stay (and the tests' older deletes go, which is fine).
    await purgeDeletedRooms(db, new Date(deletedAt.getTime() + ROOM_RESTORE_DAYS * DAY - 1));
    expect(await exists(roomId)).toBe(true);
    expect(await exists(younger.roomId)).toBe(true);
    // Exactly 30 days: the first goes, the younger one (a second later) stays.
    expect(await purgeDeletedRooms(db, new Date(deletedAt.getTime() + ROOM_RESTORE_DAYS * DAY))).toBe(1);
    expect(await exists(younger.roomId)).toBe(true);
    expect((await younger.o.req("POST", `rooms/${younger.roomId}/restore`)).statusCode).toBe(200);
    for (const table of [rooms]) expect(await db.select().from(table).where(eq(rooms.id, roomId))).toEqual([]);
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toEqual([]);
    expect(await db.select().from(invites).where(eq(invites.roomId, roomId))).toEqual([]);
    expect(await db.select().from(parkedRoomMembers).where(eq(parkedRoomMembers.roomId, roomId))).toEqual([]);
    const trail = await db.select().from(auditLog).where(eq(auditLog.roomId, roomId));
    expect(trail.map((r) => r.action)).toEqual(expect.arrayContaining(["room.create", "room.delete", "room.purge"]));
    const purgeRow = trail.find((r) => r.action === "room.purge")!;
    expect(purgeRow).toMatchObject({ actorType: "user", actorId: o.id, target: `room:${roomId}` });
    for (const r of trail) expect(r.target ?? "").not.toContain(name);
    // Repair (2026-12-02, verifier): the purged room's notification rows went on holding its text (excerpt) and the
    // mentioner's name in their payload, people's and agents' alike, for good. The purge deletes them now.
    const leftOver = await db.select().from(notifications).where(sql`${notifications.payload}->>'roomId' = ${roomId}`);
    expect(leftOver).toEqual([]);
    expect(JSON.stringify(await db.select().from(notifications))).not.toContain("SECRETTEXT");
    const view = (await p.req("GET", "notifications")).json() as NotificationsPage;
    expect(view.notifications.map((x) => x.roomId)).toEqual([keep]);
    expect(view.unread).toBe(1);
    expect((await o.req("POST", `rooms/${roomId}/restore`)).statusCode).toBe(404);
  });

  it("runs at app start and on its timer; app.close() stops the timer", async () => {
    const { db: db2, close: close2 } = await testDb();
    const runs: number[] = [];
    let now = new Date("2026-12-02T12:00:00.000Z");
    const app2 = buildApp({ db: db2, roomPurge: new RoomPurge({ now: () => now, everyMs: 40, onRun: (k) => runs.push(k) }) });
    await app2.ready();
    expect(runs.length).toBeGreaterThanOrEqual(1); // at start
    const o = await person(app2, unique("Timer Owner"));
    const roomId = await roomWith(o, [], "timer room");
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: "timer room" })).statusCode).toBe(204);
    now = new Date(now.getTime() + ROOM_RESTORE_DAYS * DAY + 1);
    const deadline = Date.now() + 3000;
    while (!runs.includes(1) && Date.now() < deadline) await sleep(20);
    expect(runs).toContain(1);
    expect(await db2.select().from(rooms).where(eq(rooms.id, roomId))).toEqual([]);
    await app2.close();
    const count = runs.length;
    await sleep(200);
    expect(runs.length).toBe(count);
    await close2();
  }, 60_000); // a second in-memory database and app: migrations alone can take seconds under a full parallel run

  it("one room that can't be purged doesn't stop the rooms after it; it is reported, stays, and is tried again next run", async () => {
    // Its own database: the trigger below must not reach the other tests' rooms.
    const { db: db3, close: close3 } = await testDb();
    let now = new Date("2026-12-02T12:00:00.000Z");
    const runs: number[] = [];
    const purge3 = new RoomPurge({ now: () => now, onRun: (k) => runs.push(k) });
    const app3 = buildApp({ db: db3, badKeyLimiter: new LoginLimiter(100_000), roomPurge: purge3 });
    try {
      await app3.ready();
      const o = await person(app3, unique("Purge Owner"));
      const made: string[] = [];
      for (let i = 0; i < 3; i++) {
        const name = unique("purge room");
        const roomId = await roomWith(o, [], name);
        expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
        made.push(roomId);
      }
      // The purge goes through due rooms by ascending id: the middle one fails (standing in for any one room's failure:
      // a lock timeout, a bad row, a key a later migration adds), and it would fail first on every run.
      const order = [...made].sort();
      await db3.execute(sql.raw(`
        create function refuse_one_room() returns trigger language plpgsql as $f$
        begin if old.id = '${order[1]}'::uuid then raise exception 'this room will not go'; end if; return old; end $f$
      `));
      await db3.execute(sql.raw("create trigger refuse_one_room before delete on rooms for each row execute function refuse_one_room()"));
      const left = async (id: string) => (await db3.select({ id: rooms.id }).from(rooms).where(eq(rooms.id, id))).length;
      now = new Date(now.getTime() + ROOM_RESTORE_DAYS * DAY + 1);
      const failed: string[] = [];
      expect(await purgeDeletedRooms(db3, now, { failed: (roomId) => failed.push(roomId) })).toBe(2);
      expect([await left(order[0]), await left(order[1]), await left(order[2])]).toEqual([0, 1, 0]);
      expect(failed).toEqual([order[1]]);
      // The timer's run logs the room and goes on (never throws), and reports what it purged.
      const logged: unknown[] = [];
      const log = { error: (o: unknown) => logged.push(o), info: () => undefined } as never;
      runs.length = 0;
      await purge3.runOnce(db3, log);
      expect(runs).toEqual([0]);
      expect(logged).toEqual([expect.objectContaining({ roomId: order[1] })]);
      // Once whatever stopped it is gone, the next run takes it.
      await db3.execute(sql.raw("drop trigger refuse_one_room on rooms"));
      expect(await purgeDeletedRooms(db3, now)).toBe(1);
      expect(await left(order[1])).toBe(0);
    } finally {
      await app3.close();
      await close3();
    }
  }, 60_000); // a second in-memory database and app

  it("the purge at start is the injected clock's (no room purged early); onRun reports 0 when nothing is due", async () => {
    expect(purges.length).toBeGreaterThanOrEqual(1);
    expect(purges[0]).toBe(0);
  });
});
