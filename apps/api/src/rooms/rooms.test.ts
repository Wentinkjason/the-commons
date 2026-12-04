// PHASE1-SPEC S2 tests: non-member gets 404; expired/used-up invite 410; mod can't promote to owner;
// owner leave blocked. Plus the shapes the web shell reads (Room, RoomSummary, RoomMember, Invite, InvitePreview)
// and the audit rows every write path owes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import { auditLog, invites, roomMembers } from "../db/schema.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith } from "../testing/people.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

describe("S2 rooms", () => {
  it("create -> creator is owner; GET /rooms lists it; GET /rooms/:id returns Room", async () => {
    const a = await person(app);
    const res = await a.req("POST", "rooms", { name: "  workshop ", description: "bench talk", visibility: "private" });
    expect(res.statusCode).toBe(201);
    const room = res.json();
    expect(room).toMatchObject({ name: "workshop", description: "bench talk", visibility: "private", unread: 0, myRole: "owner" });
    expect(typeof room.createdAt).toBe("string");

    const list = (await a.req("GET", "rooms")).json();
    // SPACES-SPEC TT1: every row says its kind; a POST /rooms room is a workspace room.
    expect(list).toEqual([{ id: room.id, name: "workshop", description: "bench talk", visibility: "private", unread: 0, kind: "workspace" }]);

    const got = await a.req("GET", `rooms/${room.id}`);
    expect(got.statusCode).toBe(200);
    expect(got.json()).toEqual(room);

    const rows = await db.select().from(auditLog).where(eq(auditLog.roomId, room.id));
    expect(rows.map((r) => r.action)).toEqual(["room.create"]);
  });

  it("rejects a bad room body and requires a session", async () => {
    const a = await person(app);
    expect((await a.req("POST", "rooms", { name: "x", visibility: "secret" })).statusCode).toBe(400);
    expect((await a.req("POST", "rooms", { name: "   ", visibility: "public" })).statusCode).toBe(400);
    expect((await app.inject({ method: "GET", url: "/api/v1/rooms" })).statusCode).toBe(401);
  });

  it("non-member gets 404 (not 403) on the room, its members and its messages", async () => {
    const a = await person(app);
    const stranger = await person(app);
    const roomId = await roomWith(a);
    for (const url of [`rooms/${roomId}`, `rooms/${roomId}/members`, `rooms/${roomId}/messages`]) {
      const res = await stranger.req("GET", url);
      expect(res.statusCode, url).toBe(404);
    }
    expect((await stranger.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(404);
    expect((await stranger.req("GET", "rooms/not-a-uuid")).statusCode).toBe(404);
    expect((await stranger.req("GET", `rooms/00000000-0000-4000-8000-000000000000`)).statusCode).toBe(404);
    expect((await stranger.req("GET", "rooms")).json()).toEqual([]);
  });

  it("invite: create, preview without a session, accept joins as member, re-accept doesn't burn a use", async () => {
    const a = await person(app, "Alice Owner");
    const b = await person(app);
    const roomId = await roomWith(a, [], "garden");
    const inv = await a.req("POST", `rooms/${roomId}/invites`, { maxUses: 2, expiresIn: 3600 });
    expect(inv.statusCode).toBe(201);
    const invite = inv.json();
    expect(invite).toMatchObject({ roomId, maxUses: 2, uses: 0 });
    expect(invite.code).toMatch(/^[A-Za-z0-9_-]{12}$/);
    expect(new Date(invite.expiresAt).getTime()).toBeGreaterThan(Date.now());

    const preview = await app.inject({ method: "GET", url: `/api/v1/invites/${invite.code}` });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toEqual({ code: invite.code, room: { id: roomId, name: "garden" }, invitedBy: "Alice Owner", valid: true });
    expect((await app.inject({ method: "GET", url: "/api/v1/invites/nope" })).statusCode).toBe(404);

    const acc = await b.req("POST", `invites/${invite.code}/accept`);
    expect(acc.statusCode).toBe(200);
    expect(acc.json()).toMatchObject({ id: roomId, name: "garden", myRole: "member" });
    expect((await b.req("POST", `invites/${invite.code}/accept`)).statusCode).toBe(200);
    const [row] = await db.select().from(invites).where(eq(invites.code, invite.code));
    expect(row.uses).toBe(1);

    const members = (await b.req("GET", `rooms/${roomId}/members`)).json();
    expect(members).toEqual([
      { type: "user", id: a.id, name: "Alice Owner", role: "owner", isAgent: false },
      { type: "user", id: b.id, name: b.name, role: "member", isAgent: false },
    ]);
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.actorId, b.id)));
    expect(audit.map((r) => r.action)).toEqual(["invite.accept"]);
  });

  it("accepts an invite with no body at all (POST /rooms/:id/invites)", async () => {
    const a = await person(app);
    const roomId = await roomWith(a);
    const res = await app.inject({
      method: "POST",
      url: `/api/v1/rooms/${roomId}/invites`,
      headers: { "x-commons": "1" },
      cookies: { commons_session: a.sid },
    });
    expect(res.statusCode).toBe(201);
  });

  it("expired invite is 410", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a);
    const { code } = (await a.req("POST", `rooms/${roomId}/invites`, { expiresIn: 60 })).json();
    await db.update(invites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(invites.code, code));
    const res = await b.req("POST", `invites/${code}/accept`);
    expect(res.statusCode).toBe(410);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json().valid).toBe(false);
    expect((await b.req("GET", `rooms/${roomId}`)).statusCode).toBe(404);
  });

  it("used-up invite is 410", async () => {
    const a = await person(app);
    const b = await person(app);
    const c = await person(app);
    const roomId = await roomWith(a);
    const { code } = (await a.req("POST", `rooms/${roomId}/invites`, { maxUses: 1 })).json();
    expect((await b.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    expect((await c.req("POST", `invites/${code}/accept`)).statusCode).toBe(410);
    expect((await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json().valid).toBe(false);
  });

  it("owner leave blocked; a member can leave; leaving again is 404", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const blocked = await a.req("DELETE", `rooms/${roomId}/members/me`);
    expect(blocked.statusCode).toBe(409);
    expect((await a.req("GET", `rooms/${roomId}`)).statusCode).toBe(200);

    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect((await b.req("GET", `rooms/${roomId}`)).statusCode).toBe(404);
    expect((await b.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(404);
  });

  it("mod can't promote to owner (or mod); mod can move members between member and guest", async () => {
    const owner = await person(app);
    const mod = await person(app);
    const m = await person(app);
    const roomId = await roomWith(owner, [mod, m]);
    const setRole = (by: typeof owner, who: typeof owner, role: string) =>
      by.req("PATCH", `rooms/${roomId}/members/user/${who.id}`, { role });

    const made = await setRole(owner, mod, "mod");
    expect(made.statusCode).toBe(200);
    expect(made.json()).toMatchObject({ type: "user", id: mod.id, role: "mod" });

    expect((await setRole(mod, m, "owner")).statusCode).toBe(403);
    expect((await setRole(mod, mod, "owner")).statusCode).toBe(403);
    expect((await setRole(mod, m, "mod")).statusCode).toBe(403);
    expect((await setRole(mod, owner, "member")).statusCode).toBe(403);
    expect((await setRole(mod, m, "guest")).json().role).toBe("guest");
    expect((await setRole(mod, m, "member")).json().role).toBe("member");
    expect((await setRole(m, mod, "member")).statusCode).toBe(403);
    expect((await setRole(owner, owner, "member")).statusCode).toBe(409);
    expect((await owner.req("PATCH", `rooms/${roomId}/members/user/not-a-uuid`, { role: "guest" })).statusCode).toBe(404);
    expect((await setRole(owner, m, "superuser")).statusCode).toBe(400);
  });

  it("owner hands off: target becomes owner, old owner becomes mod and can then leave", async () => {
    const a = await person(app);
    const b = await person(app);
    const roomId = await roomWith(a, [b]);
    const res = await a.req("PATCH", `rooms/${roomId}/members/user/${b.id}`, { role: "owner" });
    expect(res.statusCode).toBe(200);
    const roles = await db.select().from(roomMembers).where(eq(roomMembers.roomId, roomId));
    expect(Object.fromEntries(roles.map((r) => [r.memberId, r.role]))).toEqual({ [a.id]: "mod", [b.id]: "owner" });
    expect((await a.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const audit = await db.select().from(auditLog).where(and(eq(auditLog.roomId, roomId), eq(auditLog.action, "member.role")));
    expect(audit).toHaveLength(2);
  });

  it("guests can't create invites", async () => {
    const a = await person(app);
    const g = await person(app);
    const roomId = await roomWith(a, [g]);
    await a.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" });
    expect((await g.req("POST", `rooms/${roomId}/invites`, {})).statusCode).toBe(403);
  });
});
