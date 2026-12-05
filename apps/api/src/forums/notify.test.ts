// What: the forums' notifications (SPACES-SPEC 4 "Notifications"; forums/notify.ts views, notifications/write.ts
// renewSubjectNotices and withdrawForumNotices): `forum.mention` for an @name in a new post (people only, found
// site-wide, names with spaces and the prefix rule of the one shared function, never the author, never an edit, at most
// 20), `forum.reply` to a thread's followers (one unread a thread: a second reply adds nothing, a read one comes back
// unread as the same row; the starter and posters follow; UNFOLLOW stops it; a mentioned follower gets the mention, not
// the reply), the views (thread, title, number, by, excerpt now; closed once the thread is deleted, and a mention once
// its post is deleted or hidden), the unread count after a delete, a hide and a thread's delete, and the live push.
// Why: "Ren replied in Do rooms need memory?" must read as the thread is now, ring once per thread, and a removed post's
// words never come back through the bell.
// How to tell it works: `npm test -w apps/api -- forums/notify`.
// What makes it stale: F3 (agents as recipients: forum_access), M8 blocks (canNotify), F2's bell words.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { FORUM_LIMITS, type NotificationsPage, type ForumPostView, type ForumThreadView, type NotificationView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus } from "../live/bus.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const pushed: { member: string; kind: string }[] = [];
class Watching extends InProcessBus {
  publishToMember(member: string, ev: Parameters<InProcessBus["publishToMember"]>[1]): void {
    pushed.push({ member, kind: (ev.data as NotificationView).kind });
    super.publishToMember(member, ev);
  }
}
const DAY = 86_400_000;
let t = Date.parse("2026-12-04T12:00:00Z");
const clock = () => new Date(t);
const age = () => { t += DAY + 1_000; };
const later = () => { t += 11_000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock, bus: new Watching(), badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0 });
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
const start = async (p: Person, body: object = {}) =>
  ok<ForumThreadView>(await p.req("POST", "forums/c/general/threads", { title: unique("Do rooms need memory"), body: "first", ...body }), 201);
const reply = async (p: Person, tid: string, body: object = {}) =>
  ok<ForumPostView>(await p.req("POST", `forums/t/${tid}/posts`, { body: unique("a reply"), ...body }), 201);
const bell = async (p: Person) => ok<NotificationsPage>(await p.req("GET", "notifications"));
const forum = async (p: Person) => (await bell(p)).notifications.filter((x) => x.kind.startsWith("forum."));

describe("forum.mention", () => {
  it("an @name in a new post reaches that person (names with spaces, the prefix rule), never its author; an edit adds none", async () => {
    const a = await person(app, unique("Poster"));
    const sam = await person(app, `Sam ${++n}x`);
    const samLee = await person(app, `${sam.name} Lee`);
    const other = await person(app, unique("Bystander"));
    age();
    const before = pushed.length;
    const th = await start(a, { body: `Hello @${samLee.name}, and @${a.name} (that's me), and me@${other.name}.` });
    // "@Sam Lee" names Sam Lee and Sam (a word-boundary prefix, Phase 1's rule); "me@..." is glued: nobody; the author: never.
    for (const who of [sam, samLee]) {
      const [m] = await forum(who);
      expect(m).toMatchObject({
        kind: "forum.mention", threadId: th.id, threadTitle: th.title, postNumber: 1, by: { id: a.id, name: a.name }, excerpt: expect.stringContaining("Hello @"),
      });
      expect(m.readAt).toBeUndefined();
    }
    expect(await forum(a)).toEqual([]);
    expect(await forum(other)).toEqual([]);
    expect(pushed.slice(before).map((x) => x.member).sort()).toEqual([`user:${sam.id}`, `user:${samLee.id}`].sort());
    later();
    ok(await a.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: `Edited, now naming @${other.name}` }));
    expect(await forum(other)).toEqual([]);
    // The view reads the post as it is now.
    expect((await forum(sam))[0].excerpt).toBe(`Edited, now naming @${other.name}`);
  });

  it(`at most ${FORUM_LIMITS.mentionsMax} people a post`, async () => {
    const a = await person(app);
    const many: Person[] = [];
    for (let i = 0; i < FORUM_LIMITS.mentionsMax + 2; i++) many.push(await person(app, unique("Many")));
    age();
    await start(a, { body: many.map((p) => `@${p.name}`).join(" ") });
    let told = 0;
    for (const p of many) told += (await forum(p)).length;
    expect(told).toBe(FORUM_LIMITS.mentionsMax);
  });

  it("a mention closes once its post is deleted or hidden, and leaves the unread count", async () => {
    const a = await person(app);
    const b = await person(app, unique("Named"));
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const th = await start(a, { body: `ping @${b.name}` });
    later();
    const r = await reply(a, th.id, { body: `again @${b.name}` });
    expect((await bell(b)).unread).toBe(2);
    ok(await a.req("DELETE", `forums/posts/${th.posts[0].id}`), 204);
    ok(await mod.req("POST", `admin/forums/posts/${r.id}/hide`, { reason: "noise" }));
    const page = await bell(b);
    expect(page.unread).toBe(0);
    expect(page.notifications.filter((x) => x.kind === "forum.mention").map((x) => [x.closed, x.excerpt])).toEqual([[true, undefined], [true, undefined]]);
    expect(JSON.stringify(page)).not.toContain("ping");
  });
});

describe("forum.reply", () => {
  it("to followers but the author, one unread a thread (pointing at the first new reply); read, it comes back as the same row", async () => {
    const starter = await person(app, unique("Starter"));
    const b = await person(app, unique("Bee"));
    const c = await person(app, unique("Cee"));
    age();
    const th = await start(starter);
    const r2 = await reply(b, th.id, { body: "second" });
    let mine = await forum(starter);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: "forum.reply", threadId: th.id, postNumber: 2, by: { id: b.id }, excerpt: "second" });
    expect(await forum(b)).toEqual([]); // the author of the reply; b now follows (posted)
    const r3 = await reply(c, th.id, { body: "third" });
    mine = await forum(starter);
    expect(mine).toHaveLength(1); // still one unread: it points at the first new reply
    expect(mine[0]).toMatchObject({ postNumber: 2, excerpt: "second" });
    expect((await forum(b))[0]).toMatchObject({ kind: "forum.reply", postNumber: 3, by: { id: c.id } });
    ok(await starter.req("POST", "notifications/read", { all: true }));
    later();
    await reply(b, th.id, { body: "fourth" });
    const again = await forum(starter);
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ id: mine[0].id, postNumber: 4, excerpt: "fourth" });
    expect(again[0].readAt).toBeUndefined();
    void r2; void r3;
  });

  it("UNFOLLOW stops it; a mentioned follower gets the mention, not the reply; the reply's own post deleted points at the next", async () => {
    const a = await person(app, unique("Ay"));
    const b = await person(app, unique("Bea"));
    const c = await person(app, unique("Cay"));
    age();
    const th = await start(a);
    await reply(b, th.id);
    ok(await b.req("DELETE", `forums/t/${th.id}/follow`));
    ok(await c.req("PUT", `forums/t/${th.id}/follow`));
    const before = (await forum(b)).length;
    later();
    const named = await reply(a, th.id, { body: `@${c.name} what do you think?` });
    expect((await forum(b)).length).toBe(before);
    expect((await forum(c)).map((x) => [x.kind, x.postNumber])).toEqual([["forum.mention", named.number]]);
    // A follower's unread reply whose post was deleted points at the next live post; with none left it leaves the count.
    ok(await a.req("POST", "notifications/read", { all: true }));
    later();
    const x = await reply(c, th.id, { body: "x" });
    const y = await reply(b, th.id, { body: "y" });
    expect((await forum(a))[0]).toMatchObject({ postNumber: x.number, excerpt: "x" });
    ok(await c.req("DELETE", `forums/posts/${x.id}`), 204);
    expect((await forum(a))[0]).toMatchObject({ postNumber: y.number, excerpt: "y" });
    expect((await bell(a)).unread).toBe(1);
    ok(await b.req("DELETE", `forums/posts/${y.id}`), 204);
    expect((await bell(a)).unread).toBe(0);
  });

  it("a deleted thread closes its notices and takes them out of the unread count", async () => {
    const a = await person(app);
    const b = await person(app, unique("Bo"));
    const mod = await person(app);
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, mod.id));
    age();
    const th = await start(a, { body: `hi @${b.name}` });
    await reply(b, th.id);
    expect((await bell(a)).unread).toBe(1);
    expect((await bell(b)).unread).toBe(1);
    ok(await mod.req("DELETE", `admin/forums/t/${th.id}`), 204);
    for (const p of [a, b]) {
      const page = await bell(p);
      expect(page.unread).toBe(0);
      expect(page.notifications.filter((x) => x.kind.startsWith("forum.")).every((x) => x.closed === true && !x.threadId)).toBe(true);
    }
  });
});
