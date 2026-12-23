// What: MOD-CONTROLS-SPEC sections 3 and 7, telling people and keeping the record: one bell row per action and one per
// lift, with the reason, the issuer's role (never the name, to the person: TG 37223 item 2; a site admin is the one
// exception) and until when; the owner's row about a mod's suspension with names; the rows reading the same after the
// person is out, after a rename, and (with the stored name and no id) after the room is deleted and purged, in the bell
// and GET /me/sanctions alike; no socket but the person's and the room's staff hearing of a mute; a reason naming
// someone notifies nobody; the audit rows of section 7 and `?kind=moderation`.
// Why: the person must learn what happened and why, and nobody else may read the reason.
// How to tell it works: `npm test -w apps/api -- moderation/notices`.
// What makes it stale: appeals (M4), a room rename feature, a change to the owner's decision on names.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { SESSION_COOKIE, type AuditEntry, type MySanction, type NotificationView, type NotificationsPage, type Sanction } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { inviteRef } from "../rooms/invites.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { RoomPurge } from "../rooms/delete.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const roomEvents: BusEvent[] = [];
const memberEvents: { key: string; event: string }[] = [];
let t = Date.UTC(2031, 3, 1, 12);
const clock = () => new Date(t);
const purge = new RoomPurge({ now: clock, everyMs: 0 });
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, clock, roomPurge: purge, badKeyLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => roomEvents.push(ev));
  bus.subscribeMembers((key, ev) => memberEvents.push({ key, event: ev.event }));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const act = (kind: string, id: string, extra: Record<string, unknown> = {}) => ({
  target: { type: "user", id }, kind, reason: "Spam, again", ...(kind === "ban" ? {} : { duration: 3600 }), ...extra,
});
async function world() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const a = await person(app, unique("Ada"));
  const b = await person(app, unique("Ben"));
  const name = unique("shop");
  const roomId = await roomWith(o, [m, a, b], name);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  return { o, m, a, b, roomId, name };
}
const bellOf = async (p: Person) => ((await p.req("GET", "notifications")).json() as NotificationsPage).notifications.filter((x) => x.kind === "moderation");

describe("telling the person and the owner", () => {
  it("one row per action and per lift, with the reason, the role and until; the person never reads who", async () => {
    const w = await world();
    const mute = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("mute", w.a.id))).json() as Sanction;
    expect((await w.m.req("POST", `rooms/${w.roomId}/sanctions/${mute.id}/lift`, { reason: "Talked it over" })).statusCode).toBe(200);
    const rows = await bellOf(w.a);
    expect(rows).toHaveLength(2);
    const [lifted, issued] = rows;
    expect(issued).toMatchObject({
      sanctionId: mute.id, sanctionKind: "mute", sanctionWhat: "issued", byRole: "mod", reason: "Spam, again", until: mute.expiresAt,
      roomId: w.roomId, roomName: w.name, endedHow: "lifted",
    });
    expect(lifted).toMatchObject({ sanctionId: mute.id, sanctionWhat: "lifted", byRole: "mod", endReason: "Talked it over", endedHow: "lifted" });
    for (const r of rows) {
      expect(r).not.toHaveProperty("by");
      expect(r).not.toHaveProperty("endedBy");
      expect(JSON.stringify(r)).not.toContain(w.m.id);
      expect(JSON.stringify(r)).not.toContain(w.m.name);
    }
    // The owner gets no row for a mod's mute (only suspensions and bans).
    expect(await bellOf(w.o)).toEqual([]);
    // The person's own list: no name either.
    const mine = (await w.a.req("GET", "me/sanctions")).json() as MySanction[];
    expect(mine[0]).toMatchObject({ id: mute.id, byRole: "mod", endedHow: "lifted", endReason: "Talked it over" });
    expect(mine[0]).not.toHaveProperty("by");
    // A site admin reading their own row sees the name (TG 37223 item 2: the owner and site admins see the name).
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, w.b.id));
    const onAdmin = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("mute", w.b.id))).json() as Sanction;
    expect((await bellOf(w.b)).find((x) => x.sanctionId === onAdmin.id)?.by).toMatchObject({ id: w.m.id });
    expect(((await w.b.req("GET", "me/sanctions")).json() as MySanction[])[0].by).toMatchObject({ id: w.m.id });
  });

  it("a change is one row ('changed'); the owner's row for a mod's suspension names both, and its reason only while they are staff", async () => {
    const w = await world();
    const first = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("suspend", w.a.id))).json() as Sanction;
    const second = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("suspend", w.a.id, { duration: 7200 }))).json() as Sanction;
    const mine = await bellOf(w.a);
    expect(mine.map((x) => [x.sanctionId, x.sanctionWhat])).toEqual([[second.id, "changed"], [first.id, "issued"]]);
    const owners = await bellOf(w.o);
    expect(owners.map((x) => [x.sanctionId, x.sanctionWhat])).toEqual([[second.id, "changed"], [first.id, "issued"]]);
    expect(owners[0]).toMatchObject({ subject: { id: w.a.id }, by: { id: w.m.id }, reason: "Spam, again", until: second.expiresAt });
    // The owner hands off and leaves: their row keeps the facts, not the reason.
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m.id}`, { role: "owner" })).statusCode).toBe(200);
    expect((await w.o.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(200 + 4);
    const after = await bellOf(w.o);
    expect(after[0]).toMatchObject({ subject: { id: w.a.id }, sanctionKind: "suspend" });
    expect(after[0]).not.toHaveProperty("reason");
  });

  // The merge with blocks (2026-12-05): canNotify refuses a blocker's every kind but `moderation`. Through the real
  // issue path: the person blocked the mod, and the owner blocked the mod too; both rows are still written.
  it("a block never stops a moderation row: to the person who blocked the mod, and to the owner who blocked the mod", async () => {
    const w = await world();
    expect((await w.a.req("PUT", `blocks/${w.m.id}`)).statusCode).toBeLessThan(300);
    expect((await w.o.req("PUT", `blocks/${w.m.id}`)).statusCode).toBeLessThan(300);
    const s = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("suspend", w.a.id))).json() as Sanction;
    expect((await bellOf(w.a)).map((x) => [x.sanctionId, x.sanctionWhat, x.byRole])).toEqual([[s.id, "issued", "mod"]]);
    expect((await bellOf(w.o)).map((x) => [x.sanctionId, x.sanctionWhat])).toEqual([[s.id, "issued"]]);
  });

  it("the rows read the same after the person is out and after a rename; after a delete and a purge: the stored name, no id", async () => {
    const w = await world();
    const s = (await w.o.req("POST", `rooms/${w.roomId}/sanctions`, act("ban", w.a.id))).json() as Sanction;
    const strip = (v: NotificationView) => ({ ...v, readAt: undefined });
    const before = (await bellOf(w.a)).map(strip);
    await db.update(rooms).set({ name: "renamed somehow" }).where(eq(rooms.id, w.roomId)); // no rename route today
    expect((await bellOf(w.a)).map(strip)).toEqual(before);
    expect(((await w.a.req("GET", "me/sanctions")).json() as MySanction[])[0].room).toEqual({ id: w.roomId, name: w.name });
    await db.update(rooms).set({ name: w.name }).where(eq(rooms.id, w.roomId));
    expect((await w.o.req("DELETE", `rooms/${w.roomId}`, { confirmName: w.name })).statusCode).toBe(204);
    const check = async () => {
      const bell = await bellOf(w.a);
      expect(bell[0]).toMatchObject({ sanctionId: s.id, roomName: w.name, sanctionKind: "ban" });
      expect(bell[0]).not.toHaveProperty("roomId");
      const res = await w.a.req("GET", "me/sanctions");
      expect(res.statusCode, res.body).toBe(200);
      const mine = res.json() as MySanction[];
      expect(mine[0]).toMatchObject({ id: s.id, room: { name: w.name }, canReturn: false });
      expect(mine[0].room).not.toHaveProperty("id");
      for (const body of [JSON.stringify(bell), JSON.stringify(mine)]) expect(body).not.toContain(w.roomId);
    };
    await check();
    t += 31 * 24 * 3600 * 1000; // past the 30 days a deleted room waits
    await purge.runOnce(db);
    expect(await db.select().from(rooms).where(eq(rooms.id, w.roomId))).toEqual([]);
    // Sessions slide with every request but not over 31 idle days: sign in again, then the same checks.
    const email = (await db.select().from(users).where(eq(users.id, w.a.id)))[0].email;
    const login = await app.inject({ method: "POST", url: "/api/v1/auth/login", headers: { "x-commons": "1" }, payload: { email, password: "correct horse battery" } });
    expect(login.statusCode, login.body).toBe(200);
    const sid = login.cookies.find((c) => c.name === SESSION_COOKIE)!.value;
    w.a.req = (method, url, payload) => app.inject({
      method, url: `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: sid }, ...(payload !== undefined ? { payload: payload as object } : {}),
    });
    await check(); // purged: room_id emptied, the stored name kept
  });

  it("nothing about a mute reaches anyone but the person and the room's staff; a reason naming someone notifies nobody", async () => {
    const w = await world();
    roomEvents.length = 0;
    memberEvents.length = 0;
    const s = await w.o.req("POST", `rooms/${w.roomId}/sanctions`, act("mute", w.a.id, { reason: `ask @${w.b.name} about it` }));
    expect(s.statusCode, s.body).toBe(201);
    expect(roomEvents).toEqual([]); // the room is told nothing
    const keys = [...new Set(memberEvents.map((e) => `${e.key}:${e.event}`))].sort();
    expect(keys).toEqual([
      `user:${w.a.id}:notification.created`, `user:${w.m.id}:moderation.changed`, `user:${w.o.id}:moderation.changed`,
    ].sort());
    expect(((await w.b.req("GET", "notifications")).json() as NotificationsPage).notifications).toEqual([]);
  });
});

describe("the record (MC section 7)", () => {
  it("each audit row is written; ?kind=moderation returns them with the reason, the person, the kind and the end; the default list gains only room.agent.remove", async () => {
    const w = await world();
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const bot = (await w.a.req("POST", "agents", { name: unique("Ada Bot") })).json() as { agent: { id: string } };
    expect((await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    const code = (await w.a.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    const defaultBefore = ((await w.o.req("GET", `rooms/${w.roomId}/audit`)).json().entries as AuditEntry[]).length;
    const mute = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("mute", w.b.id))).json() as Sanction;
    await w.m.req("POST", `rooms/${w.roomId}/sanctions/${mute.id}/lift`, {});
    const susp = (await w.m.req("POST", `rooms/${w.roomId}/sanctions`, act("suspend", w.a.id, { duration: 60 }))).json() as Sanction;
    t += 60_000;
    expect((await w.a.req("POST", `rooms/${w.roomId}/return`)).statusCode).toBe(200);
    const ban = (await w.o.req("POST", `rooms/${w.roomId}/sanctions`, act("ban", w.a.id))).json() as Sanction;
    const entries = (await w.o.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).json().entries as AuditEntry[];
    expect(entries.map((e) => [e.action, e.target, e.actor.id])).toEqual([
      ["invite.revoke", inviteRef(code), w.o.id],
      ["room.sanction.ban", `sanction:${ban.id}`, w.o.id],
      ["member.return", `user:${w.a.id}`, w.a.id],
      ["room.sanction.suspend", `sanction:${susp.id}`, w.m.id],
      ["room.sanction.lift", `sanction:${mute.id}`, w.m.id],
      ["room.sanction.mute", `sanction:${mute.id}`, w.m.id],
    ]);
    expect(entries.find((e) => e.action === "room.sanction.suspend")).toMatchObject({ reason: "Spam, again", subject: { id: w.a.id }, sanctionKind: "suspend", until: susp.expiresAt });
    expect(entries.find((e) => e.action === "room.sanction.ban")).toMatchObject({ subject: { id: w.a.id }, sanctionKind: "ban" });
    expect(entries.find((e) => e.action === "room.sanction.ban")).not.toHaveProperty("until");
    const plain = (await w.o.req("GET", `rooms/${w.roomId}/audit`)).json().entries as AuditEntry[];
    const added = plain.slice(0, plain.length - defaultBefore).map((e) => e.action);
    expect(added).toEqual(["room.agent.remove"]); // the suspension took the agent out (only suspensions take agents out)
    expect((await w.a.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).statusCode).toBe(404);
    expect((await w.b.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).statusCode).toBe(403);
    expect((await w.o.req("GET", `rooms/${w.roomId}/audit?kind=other`)).statusCode).toBe(400);
  });
});
