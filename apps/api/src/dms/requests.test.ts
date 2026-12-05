// What: DM requests (owner decision 2026-12-04 item 8, TG 37223; dms/service.ts openDm's rules, dms/requests.ts) through
// the real routes: a first DM between two people who share only a public room is a request (202 DmRequested), with a
// `dm.request` notice and a line in the inbox; ACCEPT makes the DM (201) and the asker's next open finds it; DECLINE is
// quiet (the asker's re-ask answers the same body, as while it waited); my own open toward someone who asked me is my
// yes; a private room shared still opens the DM at once; a request lapses after DM_REQUEST_LAPSE_DAYS (then a re-ask is a
// new request); only the person asked answers, everyone else meets one 404; agents meet the hook's 403.
// Why: so someone met in a public room can't drop a message into my DMs without my yes (the outside review's M8).
// How to tell it works: `npm test -w apps/api -- dms/requests`.
// What makes it stale: FRIENDS-SPEC FR1b (friends DM without a request), a note on a request (there is none).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";
import {
  DM_REQUEST_SENTENCES, type CreatedAgentKey, type DmRequested, type DmRequestsList, type NotificationsPage, type Room, type RoomSummary,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, dmRequests, notifications, rooms } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { DM_NOBODY, dmKeyOf } from "./service.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const open = (p: Person, other: Person | string) => p.req("POST", "dms", { userId: typeof other === "string" ? other : other.id });
const inbox = async (p: Person) => ((await p.req("GET", "dms/requests")).json() as DmRequestsList).requests;
const bell = async (p: Person) => ((await p.req("GET", "notifications")).json() as NotificationsPage).notifications.filter((x) => x.kind === "dm.request");
const dmKey = (a: Person, b: Person) => dmKeyOf({ type: "user", id: a.id }, { type: "user", id: b.id });

/** A and B, in one PUBLIC room together and nothing else. */
async function publicPair() {
  const a = await person(app, unique("Ada"));
  const b = await person(app, unique("Bo"));
  const roomId = await roomWith(a, [b], unique("the square"));
  expect((await a.req("PATCH", `rooms/${roomId}`, { visibility: "public", confirm: true })).statusCode).toBe(200);
  return { a, b, roomId };
}

describe("a first DM over a public room is a request (decision 8)", () => {
  it("202 DmRequested; the asked person's bell and inbox; no DM yet; asking again answers the same body and writes nothing", async () => {
    const { a, b } = await publicPair();
    const asked = await open(a, b);
    expect(asked.statusCode, asked.body).toBe(202);
    const body = asked.json() as DmRequested;
    expect(body).toEqual({ requested: true, userId: b.id, requestedAt: expect.any(String) });
    expect(await db.select().from(rooms).where(eq(rooms.dmKey, dmKey(a, b)))).toEqual([]);
    const lines = await inbox(b);
    expect(lines).toEqual([{ id: expect.any(String), from: { id: a.id, name: a.name }, createdAt: body.requestedAt }]);
    const rows = await bell(b);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ by: { id: a.id, name: a.name }, requestId: lines[0].id, dmRequest: "open" });
    expect(rows[0].roomId).toBeUndefined();
    // The room lists stay as they were for both.
    for (const p of [a, b]) expect(((await p.req("GET", "rooms")).json() as RoomSummary[]).some((r) => r.dm)).toBe(false);
    // Again: the same 202 body, no second row, no second notice, no second audit row.
    const again = await open(a, b);
    expect([again.statusCode, again.body]).toEqual([202, asked.body]);
    expect(await db.select().from(dmRequests).where(eq(dmRequests.fromUserId, a.id))).toHaveLength(1);
    expect(await bell(b)).toHaveLength(1);
    expect((await db.select().from(auditLog).where(and(eq(auditLog.actorId, a.id), eq(auditLog.action, "dm.request"))))).toHaveLength(1);
    // A never sees a request in their own inbox.
    expect(await inbox(a)).toEqual([]);
  });

  it("ACCEPT: 201 the DM with both, the request accepted, the notice read and opening it; the asker's next open is the DM; again 404", async () => {
    const { a, b } = await publicPair();
    expect((await open(a, b)).statusCode).toBe(202);
    const [line] = await inbox(b);
    const ok = await b.req("POST", `dms/requests/${line.id}/accept`);
    expect(ok.statusCode, ok.body).toBe(201);
    const room = ok.json() as Room;
    expect(room).toMatchObject({ dm: true, dmWith: { id: a.id } });
    const [row] = await db.select().from(dmRequests).where(eq(dmRequests.id, line.id));
    expect(row.state).toBe("accepted");
    expect(row.answeredAt).not.toBeNull();
    const [notice] = await bell(b);
    expect(notice).toMatchObject({ dmRequest: "accepted", roomId: room.id, dm: true });
    expect(notice.readAt).toBeDefined();
    const fromA = await open(a, b);
    expect([fromA.statusCode, fromA.json().id]).toEqual([200, room.id]);
    expect((await a.req("POST", `rooms/${room.id}/messages`, { body: "thanks for saying yes" })).statusCode).toBe(201);
    expect((await b.req("POST", `dms/requests/${line.id}/accept`)).statusCode).toBe(404);
    expect(await inbox(b)).toEqual([]);
  });

  it("DECLINE: 204 and quiet (again 204); the asker's re-ask answers as while it waited; a declined one can't be accepted after", async () => {
    const { a, b } = await publicPair();
    const asked = await open(a, b);
    const [line] = await inbox(b);
    expect((await b.req("POST", `dms/requests/${line.id}/decline`)).statusCode).toBe(204);
    expect((await b.req("POST", `dms/requests/${line.id}/decline`)).statusCode).toBe(204);
    expect(await inbox(b)).toEqual([]);
    const [notice] = await bell(b);
    expect(notice).toMatchObject({ dmRequest: "declined" });
    expect(notice.readAt).toBeDefined();
    const again = await open(a, b);
    expect([again.statusCode, again.body]).toEqual([202, asked.body]); // nothing tells A
    expect(await bell(b)).toHaveLength(1); // and B isn't asked again
    const late = await b.req("POST", `dms/requests/${line.id}/accept`);
    expect([late.statusCode, late.json()]).toEqual([404, { error: DM_REQUEST_SENTENCES.notFound }]);
    // B changing their mind: B's own open is B's yes (rule 5), and the DM is made.
    const yes = await open(b, a);
    expect(yes.statusCode).toBe(201);
    expect((await db.select().from(dmRequests).where(eq(dmRequests.id, line.id)))[0].state).toBe("accepted");
  });

  it("they asked me and I open a DM: my yes (201), their request accepted, my notice read", async () => {
    const { a, b } = await publicPair();
    expect((await open(a, b)).statusCode).toBe(202);
    const mutual = await open(b, a);
    expect(mutual.statusCode).toBe(201);
    expect(await inbox(b)).toEqual([]);
    const [notice] = await bell(b);
    expect(notice).toMatchObject({ dmRequest: "accepted", roomId: (mutual.json() as Room).id });
    expect(notice.readAt).toBeDefined();
    expect(await db.select().from(dmRequests).where(eq(dmRequests.fromUserId, b.id))).toEqual([]); // B asked nobody
  });

  it("a private room shared opens the DM at once (201), public room or not; no room shared is the stranger's 404", async () => {
    const { a, b } = await publicPair();
    await roomWith(b, [a], unique("back room")); // private
    expect((await open(a, b)).statusCode).toBe(201);
    const stranger = await person(app, unique("Stranger"));
    const s = await open(a, stranger);
    expect([s.statusCode, s.json()]).toEqual([404, { error: DM_NOBODY }]);
    expect(await inbox(stranger)).toEqual([]);
  });

  it("a request lapses after the days: gone from the inbox and the bell's open, accept 404; a re-ask is a new request with a new notice", async () => {
    const { a, b } = await publicPair();
    const first = (await open(a, b)).json() as DmRequested;
    const [line] = await inbox(b);
    await db.update(dmRequests).set({ createdAt: sql`${dmRequests.createdAt} - interval '30 days 1 minute'` }).where(eq(dmRequests.id, line.id));
    expect(await inbox(b)).toEqual([]);
    const [stale] = await bell(b);
    expect(stale).toMatchObject({ closed: true });
    expect(stale.by).toBeUndefined();
    expect((await b.req("POST", `dms/requests/${line.id}/accept`)).statusCode).toBe(404);
    expect((await b.req("POST", `dms/requests/${line.id}/decline`)).statusCode).toBe(404);
    const second = await open(a, b);
    expect(second.statusCode).toBe(202);
    expect((second.json() as DmRequested).requestedAt).not.toBe(first.requestedAt);
    const again = await inbox(b);
    expect(again.map((x) => x.id)).toEqual([line.id]); // the same row, opened again
    const rows = await bell(b);
    expect(rows).toHaveLength(1); // the old notice went with it
    expect(rows[0]).toMatchObject({ dmRequest: "open" });
    expect(rows[0].readAt).toBeUndefined();
  });

  it("only the person asked answers: the asker, a third person, an unknown and a malformed id meet one 404; an agent key 403", async () => {
    const { a, b, roomId } = await publicPair();
    expect((await open(a, b)).statusCode).toBe(202);
    const [line] = await inbox(b);
    const c = await person(app, unique("Cy"));
    const answers = [
      await a.req("POST", `dms/requests/${line.id}/accept`), await c.req("POST", `dms/requests/${line.id}/accept`),
      await a.req("POST", `dms/requests/${line.id}/decline`), await b.req("POST", `dms/requests/${crypto.randomUUID()}/accept`),
      await b.req("POST", "dms/requests/not-an-id/decline"),
    ];
    for (const r of answers) expect([r.statusCode, r.json()]).toEqual([404, { error: DM_REQUEST_SENTENCES.notFound }]);
    expect((await db.select().from(dmRequests).where(eq(dmRequests.id, line.id)))[0].state).toBe("open");
    const made = await a.req("POST", "agents", { name: unique("Bot") });
    const key = (made.json() as CreatedAgentKey).key;
    void roomId;
    for (const [method, url] of [["GET", "dms/requests"], ["POST", `dms/requests/${line.id}/accept`], ["POST", `dms/requests/${line.id}/decline`]] as const) {
      const r = await app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });
      expect(r.statusCode, url).toBe(403);
    }
  });

  it("a request row gone (as when the asker's account goes: the foreign key cascades) leaves the inbox empty and the notice closed", async () => {
    const { a, b } = await publicPair();
    expect((await open(a, b)).statusCode).toBe(202);
    await db.execute(sql`delete from dm_requests where from_user_id = ${a.id}::uuid`);
    expect(await inbox(b)).toEqual([]);
    const [gone] = await bell(b);
    expect(gone).toMatchObject({ closed: true });
    expect((await db.select().from(notifications).where(eq(notifications.userId, b.id))).length).toBe(1);
  });
});
