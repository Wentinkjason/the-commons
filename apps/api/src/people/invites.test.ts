// What: INVITE TO A ROOM (people/invites.ts, 2026-12-06) through the real routes on PGlite: who may invite (a member who
// isn't a guest, not muted, not a DM), whom (someone the inviter could find: an open page or a shared room, no block
// either way; else the one 404), the bell row (room.invite: JOIN joins, NO THANKS declines, quiet to the inviter), the
// person-locked code (unknown to anyone else, no description in its preview, not in the room's link list), the hour's
// limit counted from rows, the quiet days after NO THANKS, + INVITE's member search and a person's room list.
// Why: the owner's 2026-12-06 ask: "send an invite to a chat room ... no link pasting needed".
// How to tell it works: `npm test -w apps/api -- people/invites`.
// What makes it stale: FRIENDS-SPEC FR2 (fold the friend invite into this), M7 (a site suspension).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import {
  INVITE_SENTENCES, PEOPLE_LIMITS, PEOPLE_SENTENCES, type Invite, type InviteRoomOptions, type NotificationView, type NotificationsPage,
  type PersonInviteMade, type RoomInviteCandidates,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, invites, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let clock = Date.parse("2026-12-06T12:00:00Z");
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), clock: () => new Date(clock) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} Pinv${++n}x`;
const open = (p: Person) => p.req("PATCH", "me", { profileVisibility: "everyone" });
const invite = (from: Person, roomId: string, to: Person | string) =>
  from.req("POST", `rooms/${roomId}/person-invites`, { userId: typeof to === "string" ? to : to.id });
const bell = async (p: Person) => ((await p.req("GET", "notifications")).json() as NotificationsPage);
const inviteRows = async (p: Person) => (await bell(p)).notifications.filter((x) => x.kind === "room.invite");

/** Dad (page open to everyone) and his son, who share no room; the son owns a room. */
async function scene() {
  const son = await person(app, unique("Son"));
  const dad = await person(app, unique("Dad"));
  await open(dad);
  const roomName = unique("son's room");
  const roomId = await roomWith(son, [], roomName);
  return { son, dad, roomId, roomName };
}

describe("INVITE TO A ROOM, the happy path (the owner's son and the owner)", () => {
  it("201, the bell row reads who and which room with JOIN's code; JOIN puts them in and settles the row", async () => {
    const { son, dad, roomId, roomName } = await scene();
    const res = await invite(son, roomId, dad);
    expect(res.statusCode, res.body).toBe(201);
    const made = res.json() as PersonInviteMade;
    expect(made).toMatchObject({ roomId, userId: dad.id });
    expect(Date.parse(made.expiresAt) - clock).toBe(PEOPLE_LIMITS.inviteDays * 24 * 3600 * 1000);
    const [row] = await inviteRows(dad);
    expect(row).toMatchObject({ kind: "room.invite", roomName, inviteState: "open", by: { id: son.id, name: son.name } });
    expect(row.roomId).toBeUndefined(); // not a member yet: the row doesn't open the room
    expect(row.inviteCode).toMatch(/^[A-Za-z0-9_-]{12}$/);
    const unreadBefore = (await bell(dad)).unread;
    // The preview of the code, to its person: the room's name and who asked, never the description.
    await expect((await son.req("PATCH", `rooms/${roomId}/about`, { description: "secret plans" })).statusCode).toBe(200);
    const pv = await dad.req("GET", `invites/${row.inviteCode}`);
    expect(pv.statusCode).toBe(200);
    expect(pv.json()).toMatchObject({ room: { id: roomId, name: roomName }, invitedBy: son.name, valid: true });
    expect(pv.json().room.description).toBeUndefined();
    // JOIN.
    const joined = await dad.req("POST", `invites/${row.inviteCode}/accept`);
    expect(joined.statusCode, joined.body).toBe(200);
    expect(joined.json().id).toBe(roomId);
    const after = (await inviteRows(dad))[0];
    expect(after).toMatchObject({ inviteState: "joined", roomId });
    expect(after.inviteCode).toBeUndefined();
    expect(after.readAt).toBeTruthy();
    expect((await bell(dad)).unread).toBe(unreadBefore - 1);
    // Now a member: a second invite is 409 in the sentence.
    const again = await invite(son, roomId, dad);
    expect(again.statusCode).toBe(409);
    expect(again.json().error).toBe(PEOPLE_SENTENCES.already(dad.name));
  });

  it("a person-locked code is unknown to anyone else (preview and accept, signed in or not) and never in the room's link list", async () => {
    const { son, dad, roomId } = await scene();
    const other = await person(app, unique("Nosy"));
    await invite(son, roomId, dad);
    const code = (await inviteRows(dad))[0].inviteCode!;
    const unknown = await other.req("GET", "invites/zzzzzzzzzzzz");
    for (const res of [
      await other.req("GET", `invites/${code}`), await other.req("POST", `invites/${code}/accept`),
      await app.inject({ method: "GET", url: `/api/v1/invites/${code}` }),
    ]) {
      expect(res.statusCode).toBe(404);
      expect(res.json().error).toBe(INVITE_SENTENCES.notFound);
    }
    expect(unknown.json().error).toBe(INVITE_SENTENCES.notFound);
    const links = (await son.req("GET", `rooms/${roomId}/invites`)).json() as Invite[];
    expect(links.some((l) => l.code === code)).toBe(false);
  });
});

describe("NO THANKS", () => {
  it("204 (again 204), the row reads declined and is read; the inviter is told nothing: a re-invite in the quiet days is the same 200 with nothing sent", async () => {
    const { son, dad, roomId } = await scene();
    await invite(son, roomId, dad);
    const code = (await inviteRows(dad))[0].inviteCode!;
    expect((await dad.req("POST", `invites/${code}/decline`)).statusCode).toBe(204);
    expect((await dad.req("POST", `invites/${code}/decline`)).statusCode).toBe(204);
    const row = (await inviteRows(dad))[0];
    expect(row).toMatchObject({ inviteState: "declined" });
    expect(row.readAt).toBeTruthy();
    expect((await dad.req("POST", `invites/${code}/accept`)).statusCode).toBe(410); // the code is dead
    const quiet = await invite(son, roomId, dad);
    expect(quiet.statusCode).toBe(200);
    expect(quiet.json()).toMatchObject({ roomId, userId: dad.id });
    expect(await inviteRows(dad)).toHaveLength(1); // nothing new in his bell
    // The member search reads them as "invited" too (never "said no").
    const found = (await son.req("GET", `rooms/${roomId}/person-invites?q=${encodeURIComponent(dad.name)}`)).json() as RoomInviteCandidates;
    expect(found.people[0]).toMatchObject({ id: dad.id, state: "invited" });
    // After the quiet days, a new invite goes out.
    // (The NO THANKS is moved back in time rather than the clock forward: a month on, the sessions would have lapsed.)
    await db.update(invites).set({ declinedAt: new Date(clock - (PEOPLE_LIMITS.declineQuietDays + 1) * 24 * 3600 * 1000) }).where(eq(invites.code, code));
    const later = await invite(son, roomId, dad);
    expect(later.statusCode).toBe(201);
    expect(await inviteRows(dad)).toHaveLength(2);
    // Only the person it's for can decline; anyone else: the unknown code's 404.
    const code2 = (await inviteRows(dad)).find((r) => r.inviteState === "open")!.inviteCode!;
    expect((await son.req("POST", `invites/${code2}/decline`)).statusCode).toBe(404);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.actorId, dad.id), eq(auditLog.action, "invite.decline")));
    expect(audits).toHaveLength(1);
  });

  it("a second invite while one is open is 200 with no second bell row", async () => {
    const { son, dad, roomId } = await scene();
    expect((await invite(son, roomId, dad)).statusCode).toBe(201);
    expect((await invite(son, roomId, dad)).statusCode).toBe(200);
    expect(await inviteRows(dad)).toHaveLength(1);
  });
});

describe("who may invite whom", () => {
  it("someone I can't find (page for room-mates only, no room shared), an unknown id, a malformed one: one 404 body", async () => {
    const { son, roomId } = await scene();
    const hidden = await person(app, unique("Hid"));
    const a = await invite(son, roomId, hidden);
    const b = await invite(son, roomId, "00000000-0000-4000-8000-000000000000");
    const c = await invite(son, roomId, "not-an-id");
    for (const r of [a, b, c]) {
      expect(r.statusCode).toBe(404);
      expect(r.body).toBe(a.body);
    }
    expect(a.json().error).toBe(PEOPLE_SENTENCES.nobody);
    expect((await invite(son, roomId, son)).statusCode).toBe(400);
  });

  it("a block either way is the same 404, and writes nothing", async () => {
    const { son, dad, roomId } = await scene();
    const shared = await roomWith(son, [dad], unique("both"));
    void shared;
    expect((await dad.req("PUT", `blocks/${son.id}`)).statusCode).toBe(204);
    const r1 = await invite(son, roomId, dad);
    expect(r1.statusCode).toBe(404);
    expect(r1.json().error).toBe(PEOPLE_SENTENCES.nobody);
    expect((await dad.req("DELETE", `blocks/${son.id}`)).statusCode).toBe(204);
    expect((await son.req("PUT", `blocks/${dad.id}`)).statusCode).toBe(204);
    expect((await invite(son, roomId, dad)).statusCode).toBe(404);
    expect(await inviteRows(dad)).toHaveLength(0);
  });

  // Ship 39 (2026-12-06, FRIENDS x PEOPLE): a block revokes the open invites between the two, either way.
  it("a block revokes an open invite either way: the code answers as expired and the bell row closes", async () => {
    const { son, dad, roomId } = await scene();
    const made = await invite(son, roomId, dad);
    expect(made.statusCode, made.body).toBe(201);
    const [row] = await inviteRows(dad);
    expect(row).toMatchObject({ inviteState: "open" });
    // The invited one blocks the inviter.
    expect((await dad.req("PUT", `blocks/${son.id}`)).statusCode).toBe(204);
    const [after] = await inviteRows(dad);
    expect(after.closed).toBe(true);
    expect((await dad.req("POST", `invites/${row.inviteCode}/accept`)).statusCode).toBe(410);
    // The inviter blocks the invited one: the same.
    const { son: s2, dad: d2, roomId: r2 } = await scene();
    expect((await invite(s2, r2, d2)).statusCode).toBe(201);
    const [row2] = await inviteRows(d2);
    expect((await s2.req("PUT", `blocks/${d2.id}`)).statusCode).toBe(204);
    expect((await d2.req("POST", `invites/${row2.inviteCode}/accept`)).statusCode).toBe(410);
  });

  it("a room-mate whose page is for room-mates only can be invited to another of my rooms (I can find them)", async () => {
    const a = await person(app, unique("Ann"));
    const b = await person(app, unique("Bob"));
    await roomWith(a, [b], unique("where we met"));
    const other = await roomWith(a, [], unique("my other room"));
    expect((await invite(a, other, b)).statusCode).toBe(201);
  });

  it("a guest can't (createInvite's words), a member can, not in a DM, not in a room I'm not in", async () => {
    const { son, dad, roomId } = await scene();
    const mem = await person(app, unique("Mem"));
    const code = (await son.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    await mem.req("POST", `invites/${code}/accept`);
    expect((await invite(mem, roomId, dad)).statusCode).toBe(201); // a member invites, as with links
    const guest = await person(app, unique("Gst"));
    await guest.req("POST", `invites/${code}/accept`);
    const roleRes = await son.req("PATCH", `rooms/${roomId}/members/user/${guest.id}`, { role: "guest" });
    expect(roleRes.statusCode, roleRes.body).toBeLessThan(300);
    const g = await invite(guest, roomId, dad);
    expect(g.statusCode).toBe(403);
    expect(g.json().error).toBe("Guests can't invite people");
    const dm = (await son.req("POST", "dms", { userId: mem.id })).json();
    expect((await invite(son, dm.id, dad)).statusCode).toBe(403);
    const stranger = await person(app, unique("Str"));
    expect((await invite(stranger, roomId, dad)).statusCode).toBe(404);
  });
});

describe("the limit: a handful an hour, counted from rows", () => {
  it(`the ${PEOPLE_LIMITS.invitesPerHour + 1}th new invite in an hour is 429 with retryAfter; an hour later it goes`, async () => {
    const me = await person(app, unique("Busy"));
    const roomId = await roomWith(me, [], unique("busy room"));
    const people: Person[] = [];
    for (let i = 0; i <= PEOPLE_LIMITS.invitesPerHour; i++) {
      const p = await person(app, unique("Guest"));
      await open(p);
      people.push(p);
    }
    for (let i = 0; i < PEOPLE_LIMITS.invitesPerHour; i++) expect((await invite(me, roomId, people[i])).statusCode).toBe(201);
    expect((await invite(me, roomId, people[0])).statusCode).toBe(200); // an open one again: not counted, not refused
    const over = await invite(me, roomId, people[PEOPLE_LIMITS.invitesPerHour]);
    expect(over.statusCode).toBe(429);
    expect(over.json().error).toBe(PEOPLE_SENTENCES.tooMany(60));
    expect(over.json().retryAfter).toBe(3600);
    clock += 3600 * 1000 + 1000;
    expect((await invite(me, roomId, people[PEOPLE_LIMITS.invitesPerHour])).statusCode).toBe(201);
  });
});

describe("the lists behind the buttons", () => {
  it("+ INVITE's search: the directory's rule, each with member / invited / none", async () => {
    const { son, dad, roomId } = await scene();
    const tag = `Fam${++n}q`;
    const mate = await person(app, `${tag} Mate`);
    const openP = await person(app, `${tag} Open`);
    const hidden = await person(app, `${tag} Hidden`);
    await open(openP);
    await roomWith(son, [mate], unique("other"));
    const inRoom = await person(app, `${tag} Inside`);
    await open(inRoom);
    const code = (await son.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    await inRoom.req("POST", `invites/${code}/accept`);
    await invite(son, roomId, openP);
    const res = await son.req("GET", `rooms/${roomId}/person-invites?q=${tag}`);
    expect(res.statusCode).toBe(200);
    const got = Object.fromEntries((res.json() as RoomInviteCandidates).people.map((p) => [p.id, p.state]));
    expect(got).toEqual({ [mate.id]: "none", [openP.id]: "invited", [inRoom.id]: "member" });
    expect(got[hidden.id]).toBeUndefined();
    void dad;
  });

  it("a person's INVITE TO A ROOM list: my non-guest group rooms with their state; 404 for someone I can't find", async () => {
    const { son, dad, roomId, roomName } = await scene();
    const other = await roomWith(son, [dad], unique("both of us"));
    await son.req("POST", "dms", { userId: dad.id });
    const res = await son.req("GET", `people/${dad.id}/invite-rooms`);
    expect(res.statusCode, res.body).toBe(200);
    const rooms = (res.json() as InviteRoomOptions).rooms;
    expect(rooms.find((r) => r.id === roomId)).toEqual({ id: roomId, name: roomName, state: "none" });
    expect(rooms.find((r) => r.id === other)?.state).toBe("member");
    expect(rooms.every((r) => r.name !== "direct message")).toBe(true); // no DM
    const hidden = await person(app, unique("Hid"));
    const no = await son.req("GET", `people/${hidden.id}/invite-rooms`);
    expect(no.statusCode).toBe(404);
    expect(no.json().error).toBe(PEOPLE_SENTENCES.nobody);
  });

  it("a deleted room closes the bell row (no room fact at all)", async () => {
    const { son, dad, roomId, roomName } = await scene();
    await invite(son, roomId, dad);
    expect((await son.req("DELETE", `rooms/${roomId}`, { confirmName: roomName })).statusCode).toBeLessThan(300);
    const row = (await inviteRows(dad))[0] as NotificationView;
    expect(row.closed).toBe(true);
    expect(row.roomName).toBeUndefined();
    expect(row.inviteCode).toBeUndefined();
    const rows = await db.select().from(invites).where(eq(invites.forUserId, dad.id));
    expect(rows).toHaveLength(1);
    const notes = await db.select().from(notifications).where(and(eq(notifications.userId, dad.id), eq(notifications.kind, "room.invite")));
    expect(notes[0].payload).toEqual({ roomId, code: rows[0].code }); // ids and the code only
  });
});
