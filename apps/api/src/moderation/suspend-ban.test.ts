// What: MOD-CONTROLS-SPEC MC-A2 (suspend and ban in the API): the person is out of every door (room routes 404, the
// room gone from their list, the socket told member.left after their notice), invite accept and public JOIN refused
// with no use taken, return refused early and allowed after the clock, the saved seat (a guest comes back a guest, a mod
// a member, the read marker kept, the row deleted once used), a change replacing a suspension, their agents out (the
// wait ended, no re-add while out, re-added with old settings after), the owner's bell row for a mod's suspension; a
// ban's cancelled codes, banning someone already out, a ban closing nothing, and what a lift of each leaves (a lifted
// ban over a suspension leaves the suspension to run out and return to work; one that took the seat leaves return 404:
// review card #1, Juno 1).
// Why: a suspension or ban that one door forgets is no suspension; and the owner's decisions of 2026-12-04 (TG 37223:
// a suspension ends by itself; only the owner bans) must hold.
// How to tell it works: `npm test -w apps/api -- moderation/suspend-ban` (in-memory PGlite, app.inject, a fake clock).
// What makes it stale: M1 (a sticky demotion on a plain leave saves a seat too), a new way into a room, or appeals.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  MOD_SENTENCES as S, type CreatedAgentKey, type InvitePreview, type MessageView, type MySanction, type NotificationsPage, type Room,
  type RoomSummary, type Sanction,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { invites, roomMemberState, roomSanctions } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { inviteRef } from "../rooms/invites.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const order: string[] = [];
let t = Date.UTC(2031, 1, 2, 12);
const clock = () => new Date(t);
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000) });
  bus.subscribe((ev) => order.push(`${ev.event}:${(ev.data as { id?: string })?.id ?? ""}`));
  bus.subscribeMembers((key, ev) => order.push(`${ev.event}>${key}`));
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const HOUR = 3600;
let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Body = Record<string, unknown>;
const act = (kind: string, id: string, extra: Body = {}): Body => ({
  target: { type: "user", id }, kind, reason: "Spam", ...(kind === "ban" ? {} : { duration: HOUR }), ...extra,
});
const issue = (p: Person, roomId: string, body: unknown) => p.req("POST", `rooms/${roomId}/sanctions`, body);
const lift = (p: Person, roomId: string, sid: string) => p.req("POST", `rooms/${roomId}/sanctions/${sid}/lift`, {});
const err = (res: { statusCode: number; body: string }) => [res.statusCode, JSON.parse(res.body).error];
const bearer = (key: string, method: "GET" | "POST", u: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

async function world(opts: { publicRoom?: boolean } = {}) {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const a = await person(app, unique("Ada"));
  const g = await person(app, unique("Gus"));
  const roomId = await roomWith(o, [m, a, g], unique("shop"));
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  if (opts.publicRoom) expect((await o.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
  return { o, m, a, g, roomId };
}
const listOf = async (p: Person) => ((await p.req("GET", "rooms")).json() as RoomSummary[]).map((r) => r.id);
const mine = async (p: Person) => (await p.req("GET", "me/sanctions")).json() as MySanction[];

describe("suspend (MC-A2)", () => {
  it("out of every door: room routes 404, gone from the list, the notice before member.left; accept and JOIN 403 with no use taken", async () => {
    const w = await world({ publicRoom: true });
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, { maxUses: 5 })).json().code as string;
    order.length = 0;
    const s = await issue(w.m, w.roomId, act("suspend", w.a.id));
    expect(s.statusCode, s.body).toBe(201);
    // The person's notice goes out before the room sees them go.
    const notice = order.findIndex((e) => e === `notification.created>user:${w.a.id}`);
    const left = order.findIndex((e) => e === `member.left:${w.a.id}`);
    expect(notice).toBeGreaterThanOrEqual(0);
    expect(left).toBeGreaterThan(notice);
    for (const [method, url] of [["GET", `rooms/${w.roomId}`], ["GET", `rooms/${w.roomId}/messages`], ["GET", `rooms/${w.roomId}/members`]] as const) {
      expect(err(await w.a.req(method, url)), url).toEqual([404, "Room not found"]);
    }
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/messages`, { body: "hi" }))).toEqual([404, "Room not found"]);
    expect(await listOf(w.a)).not.toContain(w.roomId);
    const until = new Date(t + HOUR * 1000).toISOString();
    expect(err(await w.a.req("POST", `invites/${code}/accept`))).toEqual([403, S.suspendedUntil(until)]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/join`))).toEqual([403, S.suspendedUntil(until)]);
    expect((await db.select().from(invites).where(eq(invites.code, code)))[0].uses).toBe(0);
    // Return: 403 early (in the same words), 200 after the clock; a second return writes nothing.
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([403, S.suspendedUntil(until)]);
    expect((await mine(w.a))[0]).toMatchObject({ id: s.json().id, kind: "suspend", canReturn: false, byRole: "mod", room: { id: w.roomId } });
    expect((await mine(w.a))[0]).not.toHaveProperty("by"); // "a mod" (TG 37223 item 2)
    t += HOUR * 1000;
    expect((await mine(w.a))[0]).toMatchObject({ canReturn: true, endedHow: "expired" });
    order.length = 0;
    const back = await w.a.req("POST", `rooms/${w.roomId}/return`);
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as Room).myRole).toBe("member");
    expect(order.filter((e) => e === `member.joined:${w.a.id}`)).toHaveLength(1);
    const again = await w.a.req("POST", `rooms/${w.roomId}/return`);
    expect(again.statusCode).toBe(200);
    expect(order.filter((e) => e === `member.joined:${w.a.id}`)).toHaveLength(1); // nothing written the second time
    const audits = (await w.o.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).json().entries as { action: string }[];
    expect(audits.filter((x) => x.action === "member.return")).toHaveLength(1);
    expect(await listOf(w.a)).toContain(w.roomId);
  });

  it("a guest returns a guest, a mod returns a member, the unread marker kept; the saved seat is used once", async () => {
    const w = await world();
    const m1 = ((await w.o.req("POST", `rooms/${w.roomId}/messages`, { body: "one" })).json() as MessageView).id;
    expect((await w.g.req("POST", `rooms/${w.roomId}/read`, { messageId: m1 })).statusCode).toBe(204);
    await w.o.req("POST", `rooms/${w.roomId}/messages`, { body: "two" });
    const unreadBefore = ((await w.g.req("GET", `rooms/${w.roomId}`)).json() as Room).unread;
    expect(unreadBefore).toBe(1);
    for (const p of [w.g, w.m]) expect((await issue(w.o, w.roomId, act("suspend", p.id, { duration: 60 }))).statusCode).toBe(201);
    t += 60_000;
    const g = (await w.g.req("POST", `rooms/${w.roomId}/return`)).json() as Room;
    expect([g.myRole, g.unread, g.lastReadMessageId]).toEqual(["guest", 1, m1]);
    expect(((await w.m.req("POST", `rooms/${w.roomId}/return`)).json() as Room).myRole).toBe("member");
    expect(await db.select().from(roomMemberState).where(and(eq(roomMemberState.roomId, w.roomId), eq(roomMemberState.userId, w.g.id)))).toEqual([]);
    // Promoted, leaves, rejoins by invite: a member with a fresh marker (the saved seat was deleted when used).
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.g.id}`, { role: "member" })).statusCode).toBe(200);
    expect((await w.g.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    const rejoined = (await w.g.req("POST", `invites/${code}/accept`)).json() as Room;
    expect([rejoined.myRole, rejoined.lastReadMessageId]).toEqual(["member", undefined]);
  });

  it("a suspension that ended 5 weeks ago is still listed, with canReturn", async () => {
    const w = await world();
    const s = (await issue(w.o, w.roomId, act("suspend", w.a.id))).json() as Sanction;
    const fiveWeeks = 35 * 24 * 3600 * 1000;
    await db.update(roomSanctions).set({ createdAt: new Date(t - fiveWeeks - 3600_000), expiresAt: new Date(t - fiveWeeks) }).where(eq(roomSanctions.id, s.id));
    expect((await mine(w.a)).find((x) => x.id === s.id)).toMatchObject({ canReturn: true, endedHow: "expired" });
    expect((await w.a.req("POST", `rooms/${w.roomId}/return`)).statusCode).toBe(200);
  });

  it("a new suspension on a suspended person replaces it, and they are not let back in between", async () => {
    const w = await world();
    const first = (await issue(w.m, w.roomId, act("suspend", w.a.id, { duration: 60 }))).json() as Sanction;
    t += 30_000;
    const second = await issue(w.m, w.roomId, act("suspend", w.a.id, { duration: 2 * HOUR }));
    expect(second.statusCode, second.body).toBe(201);
    t += 60_000; // past the first one's end
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([403, S.suspendedUntil((second.json() as Sanction).expiresAt!)]);
    const [old] = await db.select().from(roomSanctions).where(eq(roomSanctions.id, first.id));
    expect(old.endedHow).toBe("superseded");
    // A suspended person: suspend again is a change; mute (not a member) is 404; ban is the owner's.
    expect(err(await issue(w.m, w.roomId, act("mute", w.a.id)))).toEqual([404, S.noSuchMember]);
    expect(err(await issue(w.m, w.roomId, act("ban", w.a.id)))).toEqual([403, S.ownerOnlyBan]);
  });

  it("their agents leave with them (the wait ended), can't be re-added while out, and come back with old settings when re-added", async () => {
    const w = await world();
    const bot = (await w.a.req("POST", "agents", { name: unique("Ada Bot") })).json() as CreatedAgentKey;
    expect((await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id })).statusCode).toBe(201);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${bot.agent.id}`, { react: false })).statusCode).toBe(200);
    const waiting = bearer(bot.key, "GET", `messages/wait?cursor=0&timeout=20&roomIds=${w.roomId}`);
    await new Promise((r) => setTimeout(r, 50));
    expect((await issue(w.o, w.roomId, act("suspend", w.a.id, { duration: 60 }))).statusCode).toBe(201);
    const ended = await waiting;
    expect(ended.statusCode).not.toBe(200); // the access change ends it: the room is gone for the agent
    expect(err(await bearer(bot.key, "GET", `rooms/${w.roomId}`))).toEqual([404, "Room not found"]);
    expect((await mcpCall(app, bot.key, "read_messages", { roomId: w.roomId })).text).toBe("404: Room not found");
    const members = (await w.o.req("GET", `rooms/${w.roomId}/members`)).json() as { id: string }[];
    expect(members.map((x) => x.id)).not.toContain(bot.agent.id);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id }))).toEqual([404, "Room not found"]);
    const audits = (await w.o.req("GET", `rooms/${w.roomId}/audit`)).json().entries as { action: string; target: string; actor: { id: string } }[];
    expect(audits.find((x) => x.action === "room.agent.remove" && x.target === `agent:${bot.agent.id}`)?.actor.id).toBe(w.o.id);
    t += 60_000;
    expect((await w.a.req("POST", `rooms/${w.roomId}/return`)).statusCode).toBe(200);
    expect((await w.o.req("GET", `rooms/${w.roomId}/members`)).body).not.toContain(bot.agent.id); // not by itself
    const readded = await w.a.req("POST", `rooms/${w.roomId}/agents`, { agentId: bot.agent.id });
    expect(readded.statusCode, readded.body).toBe(201);
    expect(readded.json().agent).toMatchObject({ react: false }); // its old settings
  });

  it("the owner gets one bell row for a mod's suspension, none for their own", async () => {
    const w = await world();
    const byMod = (await issue(w.m, w.roomId, act("suspend", w.a.id))).json() as Sanction;
    const byOwner = (await issue(w.o, w.roomId, act("suspend", w.g.id))).json() as Sanction;
    const bell = ((await w.o.req("GET", "notifications")).json() as NotificationsPage).notifications.filter((x) => x.kind === "moderation");
    expect(bell.map((x) => x.sanctionId)).toEqual([byMod.id]);
    expect(bell[0]).toMatchObject({
      sanctionKind: "suspend", sanctionWhat: "issued", byRole: "mod", by: { id: w.m.id }, subject: { id: w.a.id }, reason: "Spam",
      roomId: w.roomId, until: byMod.expiresAt,
    });
    expect(byOwner.byRole).toBe("owner");
  });
});

describe("ban (MC-A2; only the room's owner bans: TG 37223 item 1)", () => {
  it("an old unlimited code and public JOIN are 403; codes the person made are cancelled (410, preview invalid), others' keep working", async () => {
    const w = await world({ publicRoom: true });
    const ownersCode = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    const theirCode = (await w.a.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    const ban = await issue(w.o, w.roomId, act("ban", w.a.id));
    expect(ban.statusCode, ban.body).toBe(201);
    expect(ban.json()).not.toHaveProperty("expiresAt");
    expect(err(await w.a.req("POST", `invites/${ownersCode}/accept`))).toEqual([403, S.banned]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/join`))).toEqual([403, S.banned]);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([403, S.banned]);
    const friend = await person(app, unique("Friend"));
    expect(err(await friend.req("POST", `invites/${theirCode}/accept`))).toEqual([410, "That invite has expired or been used up"]);
    expect(((await friend.req("GET", `invites/${theirCode}`)).json() as InvitePreview).valid).toBe(false);
    expect((await friend.req("POST", `invites/${ownersCode}/accept`)).statusCode).toBe(200);
    const audit = (await w.o.req("GET", `rooms/${w.roomId}/audit?kind=moderation`)).json().entries as { action: string; target: string }[];
    expect(audit.map((x) => x.action).sort()).toEqual(["invite.revoke", "room.sanction.ban"]);
    expect(audit.find((x) => x.action === "invite.revoke")?.target).toBe(inviteRef(theirCode));
    expect((await mine(w.a))[0]).toMatchObject({ kind: "ban", canReturn: false, byRole: "owner" });
  });

  it("banning someone who already left works and leaves a guest's saved seat alone; never in the room is 404; a creator who handed off and left can be", async () => {
    const w = await world();
    expect((await issue(w.o, w.roomId, act("suspend", w.g.id, { duration: 60 }))).statusCode).toBe(201);
    const [seat] = await db.select().from(roomMemberState).where(and(eq(roomMemberState.roomId, w.roomId), eq(roomMemberState.userId, w.g.id)));
    expect(seat.roleCap).toBe("guest");
    expect((await issue(w.o, w.roomId, act("ban", w.g.id))).statusCode).toBe(201);
    const [after] = await db.select().from(roomMemberState).where(and(eq(roomMemberState.roomId, w.roomId), eq(roomMemberState.userId, w.g.id)));
    expect(after).toEqual(seat);
    expect((await w.a.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    expect((await issue(w.o, w.roomId, act("ban", w.a.id))).statusCode).toBe(201);
    const stranger = await person(app, unique("Stranger"));
    expect(err(await issue(w.o, w.roomId, act("ban", stranger.id)))).toEqual([404, S.noSuchMember]);
    // The creator hands the room to the mod and leaves; the new owner bans the creator.
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/members/user/${w.m.id}`, { role: "owner" })).statusCode).toBe(200);
    expect((await w.o.req("DELETE", `rooms/${w.roomId}/members/me`)).statusCode).toBe(204);
    expect((await issue(w.m, w.roomId, act("ban", w.o.id))).statusCode).toBe(201);
  });

  it("a ban closes nothing: the owner's mute still counts once the ban is lifted; after a lift return is 404 and a fresh invite works", async () => {
    const w = await world();
    expect((await issue(w.o, w.roomId, act("mute", w.a.id, { duration: undefined }))).statusCode).toBe(201);
    const ban = (await issue(w.o, w.roomId, act("ban", w.a.id))).json() as Sanction;
    expect((await lift(w.o, w.roomId, ban.id)).statusCode).toBe(200);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([404, "Room not found"]);
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    expect((await w.a.req("POST", `invites/${code}/accept`)).statusCode).toBe(200);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/messages`, { body: "back" }))).toEqual([403, S.muted]);
    expect(((await w.a.req("GET", `rooms/${w.roomId}`)).json() as Room).myStanding?.kind).toBe("mute");
  });

  it("a ban over a suspension, lifted: the suspension still counts, and return works once it runs out (review card #1, Juno 1)", async () => {
    const w = await world();
    const DAY = 24 * HOUR;
    const s = (await issue(w.o, w.roomId, act("suspend", w.a.id, { duration: 3 * DAY }))).json() as Sanction;
    const ban = (await issue(w.o, w.roomId, act("ban", w.a.id))).json() as Sanction; // they are out: it sits on top
    expect((await lift(w.o, w.roomId, ban.id)).statusCode).toBe(200);
    // While the suspension runs, return is still refused, in its words.
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([403, S.suspendedUntil(s.expiresAt!)]);
    expect((await mine(w.a)).some((x) => x.canReturn)).toBe(false);
    t += 3 * DAY * 1000; // past the suspension's end
    const rows = await mine(w.a);
    expect(rows.find((x) => x.id === s.id)).toMatchObject({ canReturn: true, endedHow: "expired" });
    expect(rows.find((x) => x.id === ban.id)).toMatchObject({ canReturn: false, endedHow: "lifted" });
    const back = await w.a.req("POST", `rooms/${w.roomId}/return`);
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as Room).myRole).toBe("member");
  });

  it("a lifted ban that took the seat still counts: an older lifted suspension doesn't let them back without an invite", async () => {
    const w = await world();
    const s = (await issue(w.m, w.roomId, act("suspend", w.a.id))).json() as Sanction;
    expect((await lift(w.m, w.roomId, s.id)).statusCode).toBe(200);
    expect((await w.a.req("POST", `rooms/${w.roomId}/return`)).statusCode).toBe(200);
    const ban = (await issue(w.o, w.roomId, act("ban", w.a.id))).json() as Sanction; // they are in: the ban takes the seat
    expect((await lift(w.o, w.roomId, ban.id)).statusCode).toBe(200);
    expect(err(await w.a.req("POST", `rooms/${w.roomId}/return`))).toEqual([404, "Room not found"]);
    expect((await mine(w.a)).some((x) => x.canReturn)).toBe(false);
    const code = (await w.o.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    expect((await w.a.req("POST", `invites/${code}/accept`)).statusCode).toBe(200); // the way back after a lifted ban
  });

  it("a lifted suspension lets them back without an invite; after a lifted ban the old codes stay cancelled", async () => {
    const w = await world();
    const s = (await issue(w.m, w.roomId, act("suspend", w.a.id))).json() as Sanction;
    expect((await lift(w.m, w.roomId, s.id)).statusCode).toBe(200);
    expect((await mine(w.a)).find((x) => x.id === s.id)).toMatchObject({ canReturn: true, endedHow: "lifted" });
    expect((await w.a.req("POST", `rooms/${w.roomId}/return`)).statusCode).toBe(200);
    const code = (await w.a.req("POST", `rooms/${w.roomId}/invites`, {})).json().code as string;
    const ban = (await issue(w.o, w.roomId, act("ban", w.a.id))).json() as Sanction;
    expect((await lift(w.o, w.roomId, ban.id)).statusCode).toBe(200);
    const friend = await person(app, unique("Friend"));
    expect(err(await friend.req("POST", `invites/${code}/accept`))).toEqual([410, "That invite has expired or been used up"]);
  });
});
