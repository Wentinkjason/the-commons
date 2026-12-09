// What: outside review 33 (GPT, 12/8 handoff, "Agent integration reliability"), the notification findings that a test
// can show on our own code:
//   NT01 a delayed acknowledgment must not consume newer work. A `message` (and `forum.reply`, `friend.online`) row is
//        renewed in place under the same id; each renewal now raises its `generation` (shown on the view once it is past
//        1), and POST /notifications/read takes `seen: [{id, generation}]`, which marks a row read only while its
//        generation is still the one observed. Plain `ids` and `all: true` keep today's meaning (back compatible).
//   NT03 forum renewal re-decides read/unread in its UPDATE, so an acknowledgment that commits between its read of the
//        existing rows and its write can't leave a new reply without an unread row (notifications/write.ts
//        renewSubjectNotices; the seam renewSeams.afterSubjectRead puts the acknowledgment exactly there, since PGlite runs
//        one transaction at a time).
//   NT05 pagination: GET /notifications answers `next`, an opaque cursor carrying the last row's (time, id) as it was
//        read, so renewing or deleting that row between pages neither shifts nor breaks the next page.
// Why: an agent that read a room's notice, then acknowledged it by id after the room talked again, marked the new talk
// read without ever seeing it; a forum reply could land with no unread mark; a page boundary renewed meanwhile repeated
// rows on the next page, and one deleted meanwhile was a 400.
// How to tell it works: `npx vitest run src/notifications/review33` in apps/api. Each case failed on main 6ed7bba8
// (seen-ack: 400, nothing to say "I saw generation 1"; forum: the reply's row stayed read; paging: the renewed row came
// back on page 2, the deleted one a 400) and passes with the fixes.
// What makes it stale: a renewal written somewhere other than notifications/write.ts (it must raise `generation` too),
// or the bell moving off GET /notifications' cursor.
// Written 2026-12-08, outside review 33 (GPT, 12/8 handoff).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, eq } from "drizzle-orm";
import type { ForumThreadView, NotificationView, NotificationsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { renewSeams } from "./write.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const DAY = 86_400_000;
let t = Date.parse("2026-12-08T12:00:00Z");
const clock = () => new Date(t);
const later = () => { t += 11_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), joinLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0 });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
const say = async (p: Person, roomId: string, body: string) => {
  later();
  return ok<{ id: string }>(await p.req("POST", `rooms/${roomId}/messages`, { body }), 201);
};
const page = async (p: Person, q = "") => ok<NotificationsPage>(await p.req("GET", `notifications${q}`));
const roomRow = async (p: Person, roomId: string) => (await page(p)).notifications.find((x) => x.kind === "message" && x.roomId === roomId);

describe("NT01: an acknowledgment of what was seen never consumes a renewal written after it", () => {
  it("read generation 1, the room talks again (generation 2), acknowledge generation 1: the row stays unread", async () => {
    const ada = await person(app, unique("Ada"));
    const bo = await person(app, unique("Bo"));
    const room = await roomWith(ada, [bo]);
    await say(ada, room, "one");
    const seen = (await roomRow(bo, room))!;
    expect(seen.readAt).toBeUndefined();
    const g1 = seen.generation ?? 1;
    expect(g1).toBe(1);
    await say(ada, room, "two"); // renewed in place: the same id
    const renewed = (await roomRow(bo, room))!;
    expect(renewed.id).toBe(seen.id);
    expect(renewed.generation).toBe(2);
    // The delayed acknowledgment of what Bo saw before "two".
    const ack = ok<{ unread: number }>(await bo.req("POST", "notifications/read", { seen: [{ id: seen.id, generation: g1 }] }));
    expect(ack.unread).toBe(1);
    const after = (await roomRow(bo, room))!;
    expect(after.readAt).toBeUndefined();
    expect(after.count).toBe(2);
    // Acknowledging the generation actually seen now marks it read.
    ok(await bo.req("POST", "notifications/read", { seen: [{ id: seen.id, generation: renewed.generation }] }));
    expect((await roomRow(bo, room))!.readAt).toBeDefined();
  });

  it("back compatible: `ids` (and `all`) still mark the row read whatever its generation; exactly one of ids, seen, all", async () => {
    const ada = await person(app, unique("Ada"));
    const bo = await person(app, unique("Bo"));
    const room = await roomWith(ada, [bo]);
    await say(ada, room, "one");
    const id = (await roomRow(bo, room))!.id;
    await say(ada, room, "two");
    ok(await bo.req("POST", "notifications/read", { ids: [id] }));
    expect((await roomRow(bo, room))!.readAt).toBeDefined();
    const both = await bo.req("POST", "notifications/read", { ids: [id], seen: [{ id, generation: 1 }] });
    expect(both.statusCode).toBe(400);
    // A generation that isn't a positive whole number is the body's 400.
    expect((await bo.req("POST", "notifications/read", { seen: [{ id, generation: 0 }] })).statusCode).toBe(400);
  });

  it("generation is on the live notification.created view too (the same view builder), and 1 is never written out", async () => {
    const ada = await person(app, unique("Ada"));
    const bo = await person(app, unique("Bo"));
    const room = await roomWith(ada, [bo]);
    await say(ada, room, "one");
    const first = (await roomRow(bo, room))!;
    expect("generation" in first).toBe(false);
    await say(ada, room, "two");
    await say(ada, room, "three");
    expect((await roomRow(bo, room))!.generation).toBe(3);
  });
});

describe("NT03: a forum reply keeps its unread mark when an acknowledgment lands between the renewal's read and write", () => {
  it("the follower's unread row is read meanwhile: the new reply brings it back unread with the new reply", async () => {
    const a = await person(app, unique("Starter"));
    const b = await person(app, unique("Follower"));
    t += DAY + 1_000; // past the new-account wait for posting
    later();
    const th = ok<ForumThreadView>(await a.req("POST", "forums/c/general/threads", { title: unique("Do rooms need memory"), body: "first" }), 201);
    later();
    ok(await b.req("POST", `forums/t/${th.id}/posts`, { body: "b joins" }), 201); // b follows now
    later();
    ok(await a.req("POST", `forums/t/${th.id}/posts`, { body: "reply one" }), 201); // b: one unread forum.reply
    const forumRows = async () => (await page(b)).notifications.filter((x: NotificationView) => x.kind === "forum.reply" && x.threadId === th.id);
    const [before] = await forumRows();
    expect(before.readAt).toBeUndefined();
    // b's acknowledgment commits between the renewal's read of the existing rows and its write.
    renewSeams.afterSubjectRead = async (tx) => {
      await tx.update(notifications).set({ readAt: clock() }).where(eq(notifications.id, before.id));
    };
    try {
      later();
      ok(await a.req("POST", `forums/t/${th.id}/posts`, { body: "reply two" }), 201);
    } finally {
      renewSeams.afterSubjectRead = undefined;
    }
    const rows = await forumRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(before.id);
    expect(rows[0].readAt).toBeUndefined();
    expect(rows[0].postNumber).toBe(4);
  });
});

describe("NT05: the page cursor carries the boundary as it was read", () => {
  async function threeRooms() {
    const ada = await person(app, unique("Ada"));
    const bo = await person(app, unique("Bo"));
    const rooms: string[] = [];
    for (let i = 0; i < 3; i++) rooms.push(await roomWith(ada, [bo], unique("room")));
    for (const r of rooms) await say(ada, r, "hello");
    return { ada, bo, rooms };
  }
  const next = (p: NotificationsPage) => p.next ?? p.notifications.at(-1)!.id;

  it("renewing the boundary row between pages neither repeats nor skips a row", async () => {
    const { ada, bo, rooms } = await threeRooms();
    const p1 = await page(bo, "?limit=2");
    expect(p1.notifications.map((x) => x.roomId)).toEqual([rooms[2], rooms[1]]);
    expect(p1.hasMore).toBe(true);
    await say(ada, rooms[1], "again"); // the boundary row moves to the top
    const p2 = await page(bo, `?limit=2&before=${encodeURIComponent(next(p1))}`);
    expect(p2.notifications.map((x) => x.roomId)).toEqual([rooms[0]]);
    expect(p2.hasMore).toBe(false);
    expect(p2.next).toBeUndefined();
  });

  it("deleting the boundary row between pages still pages on", async () => {
    const { bo, rooms } = await threeRooms();
    const p1 = await page(bo, "?limit=2");
    const boundary = p1.notifications.at(-1)!;
    await db.delete(notifications).where(and(eq(notifications.id, boundary.id), eq(notifications.userId, bo.id)));
    const p2 = await page(bo, `?limit=2&before=${encodeURIComponent(next(p1))}`);
    expect(p2.notifications.map((x) => x.roomId)).toEqual([rooms[0]]);
  });

  it("an id still works as `before` (old clients), and a cursor that doesn't read is the same 400", async () => {
    const { bo, rooms } = await threeRooms();
    const p1 = await page(bo, "?limit=2");
    const p2 = await page(bo, `?limit=2&before=${p1.notifications.at(-1)!.id}`);
    expect(p2.notifications.map((x) => x.roomId)).toEqual([rooms[0]]);
    const bad = await bo.req("GET", "notifications?before=not-a-cursor");
    expect(bad.statusCode).toBe(400);
    expect(bad.json().error).toBe("before is not one of your notifications");
  });
});
