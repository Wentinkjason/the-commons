// What: PHASE3-SPEC M1's invite half (the owner's decision 5 of 2026-12-04, PLAN.md TG 37223: "Invite links: a list with
// REVOKE; new links last 7 days and 25 uses"), against the real app on a fake clock:
//   - the defaults: a code made with neither limit lasts 7 days and 25 uses (by the clock, and at the 26th use); asked
//     limits inside the route's are kept; a code made before (no limit, no end) is left as it was and still works;
//   - GET /rooms/:id/invites by role: the owner and mods every code, newest first, with who revoked one and when; a member
//     or a guest only their own, a revoked one as `revoked` and no more; a stranger 404; an agent key 403 as the room's
//     other mod-only routes; a DM 403;
//   - POST /rooms/:id/invites/:code/revoke by role: the owner and mods any code, anyone their own, someone else's 403;
//     unknown, another room's (404 in the same words), already revoked, used up and expired codes (409 in words), a junk
//     key (400); the audit row (and `?kind=moderation`); a revoked code is then 410 at accept with no use taken, and
//     preview `valid: false`; a deleted room is 404 on both; a muted member lists and revokes their own, a muted mod is
//     refused on someone else's; a suspended person is out (404); a ban's cancelled codes list as revoked by the owner;
//     two revokes at once: one 200, one 409.
// Why: the decision is the owner's; every rule here is one he can read in the list.
// How to tell it works: `npm test -w apps/api -- rooms/invites`.
// What makes it stale: the defaults changing (packages/shared INVITE_DEFAULT_*), paging the list, or an MCP tool for codes.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  INVITE_SENTENCES as S, MOD_SENTENCES, type CreatedAgentKey, type Invite, type InvitePreview,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, invites } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { inviteRef } from "./invites.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let t = Date.UTC(2031, 2, 3, 12);
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const DAY = 86_400_000;
let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const err = (res: { statusCode: number; body: string }) => [res.statusCode, JSON.parse(res.body).error];
const bearer = (key: string, method: "GET" | "POST", u: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
const make = async (p: Person, roomId: string, body: object = {}) => {
  const r = await p.req("POST", `rooms/${roomId}/invites`, body);
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Invite;
};
const list = async (p: Person, roomId: string) => {
  const r = await p.req("GET", `rooms/${roomId}/invites`);
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as Invite[];
};
const revoke = (p: Person, roomId: string, code: string) => p.req("POST", `rooms/${roomId}/invites/${code}/revoke`);
const preview = async (code: string) => (await app.inject({ method: "GET", url: `/api/v1/invites/${code}` })).json() as InvitePreview;

/** Owner O, mod M, member A, guest G in one private room (the one roomWith code has two uses taken: tick past it). */
async function world() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const a = await person(app, unique("Member"));
  const g = await person(app, unique("Guest"));
  const roomId = await roomWith(o, [m, a, g], unique("invite room"));
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
  t += 1000;
  return { o, m, a, g, roomId };
}

describe("M1 defaults: a new code lasts 7 days and 25 uses", () => {
  it("made with neither limit: 25 uses, 7 days from now by the app's clock, active; asked limits are kept", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("defaults"));
    const made = await make(o, roomId);
    expect(made).toMatchObject({ roomId, uses: 0, maxUses: 25, status: "active", valid: true, createdAt: new Date(t).toISOString() });
    expect(made.expiresAt).toBe(new Date(t + 7 * DAY).toISOString());
    const asked = await make(o, roomId, { maxUses: 3, expiresIn: 3600 });
    expect(asked).toMatchObject({ maxUses: 3, expiresAt: new Date(t + 3_600_000).toISOString() });
    const most = await make(o, roomId, { maxUses: 1000, expiresIn: 30 * 86_400 });
    expect(most).toMatchObject({ maxUses: 1000, expiresAt: new Date(t + 30 * DAY).toISOString() });
    const onlyUses = await make(o, roomId, { maxUses: 2 });
    expect(onlyUses).toMatchObject({ maxUses: 2, expiresAt: new Date(t + 7 * DAY).toISOString() });
    const onlyTime = await make(o, roomId, { expiresIn: 120 });
    expect(onlyTime).toMatchObject({ maxUses: 25, expiresAt: new Date(t + 120_000).toISOString() });
    expect(err(await o.req("POST", `rooms/${roomId}/invites`, { maxUses: 1001 }))[0]).toBe(400);
    expect(err(await o.req("POST", `rooms/${roomId}/invites`, { expiresIn: 30 * 86_400 + 1 }))[0]).toBe(400);
    // Stored as made: the row holds the limits (no reading-time default).
    const [row] = await db.select().from(invites).where(eq(invites.code, made.code));
    expect(row).toMatchObject({ maxUses: 25, uses: 0 });
    expect(row.expiresAt?.toISOString()).toBe(made.expiresAt);
  });

  it("a default code is refused at its 26th use and after its 7 days, by the clock", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("limits"));
    const { code } = await make(o, roomId);
    await db.update(invites).set({ uses: 24 }).where(eq(invites.code, code)); // 24 people in already
    const p25 = await person(app, unique("Twenty-fifth"));
    expect((await p25.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    const p26 = await person(app, unique("Twenty-sixth"));
    expect(err(await p26.req("POST", `invites/${code}/accept`))).toEqual([410, S.gone]);
    expect((await list(o, roomId)).find((i) => i.code === code)).toMatchObject({ uses: 25, maxUses: 25, status: "used_up", valid: false });

    const timed = await make(o, roomId);
    t += 7 * DAY - 1000;
    expect((await preview(timed.code)).valid).toBe(true);
    t += 2000;
    expect((await preview(timed.code)).valid).toBe(false);
    expect(err(await (await person(app)).req("POST", `invites/${timed.code}/accept`))).toEqual([410, S.gone]);
    expect((await list(o, roomId)).find((i) => i.code === timed.code)).toMatchObject({ status: "expired", valid: false });
  });

  it("a code made before the defaults (no limit, no end) is left as it was: listed active with no limit, and still lets people in", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("old code"));
    await db.insert(invites).values({ code: `old-${n}-${Date.now()}`.slice(0, 20), roomId, createdBy: o.id, uses: 40 });
    const [old] = await list(o, roomId);
    expect(old).toMatchObject({ uses: 40, status: "active", valid: true, createdBy: { id: o.id, name: o.name } });
    expect(old).not.toHaveProperty("maxUses");
    expect(old).not.toHaveProperty("expiresAt");
    expect(old).not.toHaveProperty("createdAt"); // no invite.create row: no time, sorted last
    t += 400 * DAY;
    expect((await (await person(app)).req("POST", `invites/${old.code}/accept`)).statusCode).toBe(200);
    const [row] = await db.select().from(invites).where(eq(invites.code, old.code));
    expect(row).toMatchObject({ maxUses: null, expiresAt: null, uses: 41 });
  });
});

describe("M1 the list: GET /rooms/:id/invites", () => {
  it("the owner and mods see every code, newest first, with its maker; a member and a guest only their own", async () => {
    const w = await world();
    const byO = await make(w.o, w.roomId); t += 1000;
    const byM = await make(w.m, w.roomId); t += 1000;
    const byA = await make(w.a, w.roomId); t += 1000;
    // The guest made one as a member, before a demotion (a guest can't make one now).
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.g.id}`, { role: "member" })).statusCode).toBe(200);
    const byG = await make(w.g, w.roomId); t += 1000;
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.g.id}`, { role: "guest" })).statusCode).toBe(200);
    expect(err(await w.g.req("POST", `rooms/${w.roomId}/invites`, {}))).toEqual([403, "Guests can't invite people"]);

    const all = await list(w.o, w.roomId);
    // roomWith's code (made first) is last; then newest first.
    expect(all.map((i) => i.code).slice(0, 4)).toEqual([byG.code, byA.code, byM.code, byO.code]);
    expect(all).toHaveLength(5);
    expect(all[0]).toMatchObject({ createdBy: { type: "user", id: w.g.id, name: w.g.name }, status: "active", valid: true, maxUses: 25, uses: 0 });
    expect(all[2].createdAt).toBe(byM.createdAt);
    expect(await list(w.m, w.roomId)).toEqual(all);
    expect((await list(w.a, w.roomId)).map((i) => i.code)).toEqual([byA.code]);
    expect((await list(w.g, w.roomId)).map((i) => i.code)).toEqual([byG.code]);
  });

  it("a stranger is 404, an agent key 403 (the answer GET /sanctions gives it), a DM 403", async () => {
    const w = await world();
    const stranger = await person(app, unique("Stranger"));
    expect(err(await stranger.req("GET", `rooms/${w.roomId}/invites`))).toEqual([404, "Room not found"]);
    expect(err(await stranger.req("GET", `rooms/not-a-room/invites`))).toEqual([404, "Room not found"]);
    expect((await w.o.req("GET", `rooms/${w.roomId.toUpperCase()}/invites`)).statusCode).toBe(200); // ids in any case
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const bot = (await w.a.req("POST", "agents", { name: unique("Invite Bot") })).json() as CreatedAgentKey;
    expect((await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    const code = (await make(w.a, w.roomId)).code;
    const agentList = await bearer(bot.key, "GET", `rooms/${w.roomId}/invites`);
    const agentSanctions = await bearer(bot.key, "GET", `rooms/${w.roomId}/sanctions`);
    expect(agentList.statusCode).toBe(403);
    expect(agentList.json()).toEqual(agentSanctions.json());
    const agentRevoke = await bearer(bot.key, "POST", `rooms/${w.roomId}/invites/${code}/revoke`);
    expect(agentRevoke.statusCode).toBe(403);
    expect(agentRevoke.json()).toEqual(agentSanctions.json());
    const dm = await w.o.req("POST", "dms", { userId: w.a.id });
    expect(dm.statusCode, dm.body).toBeLessThan(300);
    const dmId = dm.json().id as string;
    expect(err(await w.o.req("GET", `rooms/${dmId}/invites`))).toEqual([403, S.dmNone]);
    expect(err(await w.o.req("POST", `rooms/${dmId}/invites/${code}/revoke`))).toEqual([403, S.dmNone]);
  });
});

describe("M1 REVOKE: POST /rooms/:id/invites/:code/revoke", () => {
  it("the owner revokes anyone's, a mod anyone's, a member and a guest their own; someone else's is 403", async () => {
    const w = await world();
    const byO = await make(w.o, w.roomId);
    const byM = await make(w.m, w.roomId);
    const byA = await make(w.a, w.roomId);
    const byA2 = await make(w.a, w.roomId);
    const byA3 = await make(w.a, w.roomId);
    expect(err(await revoke(w.a, w.roomId, byO.code))).toEqual([403, S.notYours]);
    expect(err(await revoke(w.a, w.roomId, byM.code))).toEqual([403, S.notYours]);
    expect(err(await revoke(w.g, w.roomId, byA.code))).toEqual([403, S.notYours]);

    t += 1000;
    const own = await revoke(w.a, w.roomId, byA.code);
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json()).toMatchObject({ code: byA.code, status: "revoked", valid: false });
    expect(own.json()).not.toHaveProperty("revokedBy"); // a member reads no who and when
    expect(own.json()).not.toHaveProperty("revokedAt");
    const byOwner = await revoke(w.o, w.roomId, byA2.code);
    expect(byOwner.json()).toMatchObject({ status: "revoked", revokedAt: new Date(t).toISOString(), revokedBy: { id: w.o.id, name: w.o.name } });
    const byMod = await revoke(w.m, w.roomId, byO.code); // the owner's code: any code in the room
    expect(byMod.json()).toMatchObject({ status: "revoked", revokedBy: { id: w.m.id } });
    expect((await revoke(w.m, w.roomId, byA3.code)).statusCode).toBe(200);
    expect((await revoke(w.o, w.roomId, byM.code)).statusCode).toBe(200);

    // The owner reads who and when; the member reads their codes as revoked and no more.
    const seen = await list(w.o, w.roomId);
    expect(seen.find((i) => i.code === byA.code)).toMatchObject({ status: "revoked", revokedBy: { id: w.a.id } });
    expect(seen.find((i) => i.code === byA2.code)).toMatchObject({ revokedBy: { id: w.o.id }, revokedAt: new Date(t).toISOString() });
    for (const i of await list(w.a, w.roomId)) {
      expect(i.status).toBe("revoked");
      expect(i).not.toHaveProperty("revokedBy");
      expect(i).not.toHaveProperty("revokedAt");
    }

    // A guest revokes a code of their own (made as a member, before a demotion).
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.g.id}`, { role: "member" })).statusCode).toBe(200);
    const byG = await make(w.g, w.roomId);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.g.id}`, { role: "guest" })).statusCode).toBe(200);
    expect((await revoke(w.g, w.roomId, byG.code)).json()).toMatchObject({ status: "revoked" });
  });

  it("refusals in words: unknown and another room's code 404 alike, already revoked, used up and expired 409, a junk key 400, a stranger 404", async () => {
    const w = await world();
    const other = await world();
    const elsewhere = await make(other.o, other.roomId);
    const unknown = await revoke(w.o, w.roomId, "no-such-code");
    expect(err(unknown)).toEqual([404, S.notFound]);
    const theirs = await revoke(w.o, w.roomId, elsewhere.code);
    expect([theirs.statusCode, theirs.body]).toEqual([unknown.statusCode, unknown.body]);
    expect((await preview(elsewhere.code)).valid).toBe(true); // untouched

    const code = (await make(w.o, w.roomId)).code;
    expect(err(await w.o.req("POST", `rooms/${w.roomId}/invites/${code}/revoke`, { reason: "x" }))).toEqual([400, "Unknown field: reason"]);
    expect((await revoke(w.o, w.roomId, code)).statusCode).toBe(200);
    expect(err(await revoke(w.o, w.roomId, code))).toEqual([409, S.alreadyRevoked]);

    const one = (await make(w.o, w.roomId, { maxUses: 1 })).code;
    expect((await (await person(app)).req("POST", `invites/${one}/accept`)).statusCode).toBe(200);
    expect(err(await revoke(w.o, w.roomId, one))).toEqual([409, S.usedUp]);

    const short = (await make(w.o, w.roomId, { expiresIn: 60 })).code;
    t += 61_000;
    expect(err(await revoke(w.o, w.roomId, short))).toEqual([409, S.expired]);

    const stranger = await person(app, unique("Stranger"));
    const live = (await make(w.o, w.roomId)).code;
    expect(err(await stranger.req("POST", `rooms/${w.roomId}/invites/${live}/revoke`))).toEqual([404, "Room not found"]);
    expect((await preview(live)).valid).toBe(true);
  });

  it("the audit row, and a revoked code refused at accept (410, no use taken) and in preview", async () => {
    const w = await world();
    const { code } = await make(w.a, w.roomId);
    const friend = await person(app, unique("Friend"));
    expect((await friend.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    expect((await revoke(w.m, w.roomId, code)).statusCode).toBe(200);
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, "invite.revoke"), eq(auditLog.target, inviteRef(code))));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actorType: "user", actorId: w.m.id, roomId: w.roomId });
    const moderation = (await w.o.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).json().entries as { action: string; target: string }[];
    expect(moderation.filter((x) => x.action === "invite.revoke").map((x) => x.target)).toEqual([inviteRef(code)]);
    expect(await preview(code)).toMatchObject({ code, valid: false });
    const late = await person(app, unique("Late"));
    expect(err(await late.req("POST", `invites/${code}/accept`))).toEqual([410, S.gone]);
    const [row] = await db.select().from(invites).where(eq(invites.code, code));
    expect(row).toMatchObject({ uses: 1, revokedBy: w.m.id });
    expect(row.revokedAt).not.toBeNull();
    // Already in stays in.
    expect((await friend.req("GET", `rooms/${w.roomId}`)).statusCode).toBe(200);
  });

  it("two revokes at once: one 200, the other 409; one audit row", async () => {
    const w = await world();
    const { code } = await make(w.a, w.roomId);
    const both = await Promise.all([revoke(w.o, w.roomId, code), revoke(w.a, w.roomId, code)]);
    expect(both.map((r) => r.statusCode).sort()).toEqual([200, 409]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "invite.revoke"), eq(auditLog.target, inviteRef(code))))).toHaveLength(1);
  });

  it("a deleted room is 404 on both, and its codes come back untouched with a restore", async () => {
    const w = await world();
    const { code } = await make(w.a, w.roomId);
    const name = (await w.o.req("GET", `rooms/${w.roomId}`)).json().name as string;
    expect((await w.o.req("DELETE", `rooms/${w.roomId}`, { confirmName: name })).statusCode).toBe(204);
    for (const p of [w.o, w.a]) {
      expect(err(await p.req("GET", `rooms/${w.roomId}/invites`))).toEqual([404, "Room not found"]);
      expect(err(await revoke(p, w.roomId, code))).toEqual([404, "Room not found"]);
    }
    expect((await w.o.req("POST", `rooms/${w.roomId}/restore`)).statusCode).toBe(200);
    expect((await list(w.a, w.roomId)).map((i) => [i.code, i.status])).toEqual([[code, "active"]]);
  });
});

describe("M1 and mod controls", () => {
  it("a muted member lists and revokes their own codes; a muted mod is refused on someone else's, in the mute's words", async () => {
    const w = await world();
    const aCode = (await make(w.a, w.roomId)).code;
    const mCode = (await make(w.m, w.roomId)).code;
    const oCode = (await make(w.o, w.roomId)).code;
    for (const p of [w.a, w.m]) {
      const r = await w.o.req("POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: p.id }, kind: "mute", reason: "Cool off" });
      expect(r.statusCode, r.body).toBe(201);
    }
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/invites`, {}))).toEqual([403, MOD_SENTENCES.muted]); // as before
    expect((await list(w.a, w.roomId)).map((i) => i.code)).toEqual([aCode]);
    expect((await revoke(w.a, w.roomId, aCode)).statusCode).toBe(200);
    expect((await list(w.m, w.roomId)).length).toBeGreaterThanOrEqual(3); // a muted mod still reads every code
    expect(err(await revoke(w.m, w.roomId, oCode))).toEqual([403, MOD_SENTENCES.muted]);
    expect((await preview(oCode)).valid).toBe(true);
    expect((await revoke(w.m, w.roomId, mCode)).statusCode).toBe(200); // their own
  });

  it("a suspended person is out of both (404); a ban's cancelled codes list as revoked by the owner", async () => {
    const w = await world();
    const aCode = (await make(w.a, w.roomId)).code;
    const gm = await make(w.m, w.roomId);
    const s = await w.o.req("POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: w.m.id }, kind: "suspend", reason: "Cool off", duration: 3600 });
    expect(s.statusCode, s.body).toBe(201);
    expect(err(await w.m.req("GET", `rooms/${w.roomId}/invites`))).toEqual([404, "Room not found"]);
    expect(err(await revoke(w.m, w.roomId, gm.code))).toEqual([404, "Room not found"]);
    expect((await preview(gm.code)).valid).toBe(true); // a suspension leaves their codes working (MC section 2)
    t += 1000;
    const ban = await w.o.req("POST", `rooms/${w.roomId}/sanctions`, { target: { type: "user", id: w.a.id }, kind: "ban", reason: "Spam" });
    expect(ban.statusCode, ban.body).toBe(201);
    expect((await list(w.o, w.roomId)).find((i) => i.code === aCode)).toMatchObject({
      status: "revoked", revokedBy: { id: w.o.id }, revokedAt: new Date(t).toISOString(),
    });
    expect(err(await revoke(w.o, w.roomId, aCode))).toEqual([409, S.alreadyRevoked]);
  });
});
