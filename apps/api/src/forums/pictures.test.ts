// What: pictures inline in forum posts (forums/pictures.ts, 2026-12-10) through the app (PGlite, files on in a temp
// folder): the person's picture room; a picture line in a thread's first post and in a reply, kept where it was written
// and read back as chat's FileView; the files gate's size and type refusals in that room; the one 400 for a foreign or
// unfinished file; who can fetch the bytes (signed out 401; a deleted thread, a deleted post, a hidden post 404 to a
// stranger, the author and a moderator still); an edit moving, adding and taking out a picture; a delete removing them;
// an agent's picture line (its owner's PICTURES switch, then the 400: agents post text only); files off.
// Why: the owner documents his robot arm build in a thread; the checks are chat's, so these prove the reuse holds.
// How to tell it works: `npm test -w apps/api -- forums/pictures`.
// What makes it stale: UPLOADS-SPEC F3 (agents upload), agents reading picture bytes.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 }); // whole uploads through the app
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import {
  FILES_SENTENCES as S, OWNER_SWITCH_SENTENCES, SESSION_COOKIE, attachmentNotYours, fileNameOf, fileTooBig, forumBodyParts, pictureToken,
  type CreatedAgentKey, type ForumPostView, type ForumThreadView, type LiveFileView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { mcpCall } from "../testing/mcp.js";
import { picturesHint } from "../files/agent-view.js";
import { purgeDeletedThreads } from "./sweep.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "..", "files", "fixtures", "chrome-canvas.png")); // 160 x 120
const THUMB = readFileSync(join(here, "..", "files", "fixtures", "chrome-canvas.jpg"));
const GIF = readFileSync(join(here, "..", "files", "fixtures", "small.gif"));
const MiB = 1024 * 1024;
const DAY = 86_400_000;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let off: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-10T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles({ now: clock });
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files, docSweepMs: 0, forumSweepMs: 0 });
  off = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, forumSweepMs: 0 });
  await app.ready();
  await off.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await off?.close();
  await tf?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
type Res = { statusCode: number; body: string; json: () => any };
const ok = <T = any>(res: Res, status = 200): T => {
  expect(res.statusCode, res.body).toBe(status);
  return (res.body ? res.json() : undefined) as T;
};
/** A person a day old (past the first-day caps), the clock moved past the 10 seconds and the start window. */
async function grown(): Promise<Person> {
  const p = await person(app, unique("Builder"));
  t += DAY + 61_000;
  return p;
}
const tick = () => { t += 61_000; };
const roomOf = async (p: Person) => ok<{ roomId: string }>(await p.req("POST", "forums/pictures/room", {})).roomId;
const pic = async (p: Person) => { tick(); return uploadPicture(app, p, await roomOf(p), PNG, { thumb: THUMB }); };
const start = (p: Person, body: string) => p.req("POST", "forums/c/general/threads", { title: unique("Robot arm build"), body });
const reply = (p: Person, tid: string, body: string) => { tick(); return p.req("POST", `forums/t/${tid}/posts`, { body }); };
const bytes = (who: Person | null, id: string, which: "content" | "thumb" = "content", a = app) => a.inject({
  method: "GET", url: `/api/v1/files/${id}/${which}`, ...(who ? { cookies: { [SESSION_COOKIE]: who.sid } } : {}),
});
async function admin(): Promise<Person> {
  const a = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, a.id));
  return a;
}
const rowOf = async (id: string) => (await db.select().from(files).where(eq(files.id, id)))[0];

describe("the picture room", () => {
  it("POST /forums/pictures/room: the person's own storage room, the same each time, hidden from their rooms; files off is 404", async () => {
    const p = await grown();
    const a = await roomOf(p);
    expect(await roomOf(p)).toBe(a);
    const rooms = ok<{ id: string }[]>(await p.req("GET", "rooms"));
    expect(rooms.map((r) => r.id)).not.toContain(a);
    expect((await off.inject({ method: "POST", url: "/api/v1/forums/pictures/room", cookies: { [SESSION_COOKIE]: p.sid }, headers: { "x-commons": "1" }, payload: {} })).statusCode).toBe(404);
    expect((await app.inject({ method: "POST", url: "/api/v1/forums/pictures/room", headers: { "x-commons": "1" }, payload: {} })).statusCode).toBe(401);
  });

  it("the files gate as chat's: over 10 MB is 413 at the start, a GIF is 415 at completion", async () => {
    const p = await grown();
    const roomId = await roomOf(p);
    const big = await p.req("POST", `rooms/${roomId}/uploads`, { size: 10 * MiB + 1 });
    expect(big.statusCode).toBe(413);
    expect(big.json()).toEqual({ error: fileTooBig(10 * MiB + 1) });
    tick();
    await expect(uploadPicture(app, p, roomId, GIF)).rejects.toThrow(new RegExp(`complete: 415 .*${S.gifWebpComing.slice(0, 20)}`));
  });
});

describe("attaching inline", () => {
  it("a thread's first post: the picture line between two paragraphs stays there, and the post carries chat's FileView", async () => {
    const p = await grown();
    const f = await pic(p);
    const body = `First the base plate.\n\n${pictureToken(f.id, "the base", "left")}\n\nThen the shoulder servo.`;
    const th = ok<ForumThreadView>(await start(p, body), 201);
    const first = th.posts[0];
    expect(first.body).toBe(body);
    expect(forumBodyParts(first.body!).map((x) => x.kind)).toEqual(["text", "picture", "text"]);
    expect(first.attachments).toHaveLength(1);
    const v = first.attachments![0] as LiveFileView;
    expect(v.id).toBe(f.id);
    expect(Object.keys(v).sort()).toEqual(Object.keys(f).filter((k) => k !== "pending" && k !== "expiresAt").sort());
    // Read again: the same order and the same file.
    const again = ok<ForumThreadView>(await p.req("GET", `forums/t/${th.id}`));
    expect(again.posts[0].body).toBe(body);
    expect(again.posts[0].attachments!.map((a) => a.id)).toEqual([f.id]);
    const row = await rowOf(f.id);
    expect(row.unitType).toBe("forum_post");
    expect(row.unitId).toBe(first.id);
    expect(row.position).toBe(0);
  });

  it("a reply: two pictures in their order; anyone signed in fetches them; signed out is 401", async () => {
    const p = await grown();
    const th = ok<ForumThreadView>(await start(p, "Thread for replies"), 201);
    const a = await pic(p);
    const b = await pic(p);
    const body = `${pictureToken(b.id, "", "full")}\nwiring\n${pictureToken(a.id, "gripper", "right")}`;
    const r = ok<ForumPostView>(await reply(p, th.id, body), 201);
    expect(r.attachments!.map((x) => x.id)).toEqual([b.id, a.id]);
    const stranger = await person(app, unique("Reader"));
    expect((await bytes(stranger, a.id)).statusCode).toBe(200);
    expect((await bytes(stranger, a.id, "thumb")).statusCode).toBe(200);
    expect((await stranger.req("GET", `files/${a.id}`)).statusCode).toBe(200);
    expect((await bytes(null, a.id)).statusCode).toBe(401);
  });

  it("the one 400: someone else's picture, an unfinished upload, one already in a post, the 11th", async () => {
    const p = await grown();
    const q = await grown();
    const theirs = await pic(q);
    const th = ok<ForumThreadView>(await start(p, "Thread for refusals"), 201);
    const res = await reply(p, th.id, `mine?\n${pictureToken(theirs.id)}`);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ error: attachmentNotYours(0) });
    const mine = await pic(p);
    const unfinished = ok<{ id: string }>(await p.req("POST", `rooms/${await roomOf(p)}/uploads`, { size: PNG.length }), 201);
    const two = await reply(p, th.id, `${pictureToken(mine.id)}\n${pictureToken(unfinished.id)}`);
    expect(two.json()).toEqual({ error: attachmentNotYours(1) });
    ok(await reply(p, th.id, pictureToken(mine.id)), 201);
    expect((await reply(p, th.id, pictureToken(mine.id))).json()).toEqual({ error: attachmentNotYours(0) });
    const eleven = Array.from({ length: 11 }, () => pictureToken(crypto.randomUUID())).join("\n");
    expect((await reply(p, th.id, eleven)).json()).toEqual({ error: S.attachmentsMax });
  });

  it("a token mid-line, or naming no uuid, is only text: nothing attached", async () => {
    const p = await grown();
    const f = await pic(p);
    const body = `look at ${pictureToken(f.id)} here\n![x](file:not-a-uuid)\n<img src=x onerror=alert(1)>`;
    const th = ok<ForumThreadView>(await start(p, body), 201);
    expect(th.posts[0].attachments).toBeUndefined();
    expect((await rowOf(f.id)).unitId).toBeNull();
  });
});

describe("who sees a forum picture", () => {
  it("a deleted thread, a hidden post: the stranger's 404 (as an unknown id); the author and a moderator still see a hidden one", async () => {
    const p = await grown();
    const f = await pic(p);
    const th = ok<ForumThreadView>(await start(p, pictureToken(f.id)), 201);
    const stranger = await person(app, unique("Stranger"));
    const mod = await admin();
    const unknown = await bytes(stranger, crypto.randomUUID());
    expect(unknown.statusCode).toBe(404);
    ok(await mod.req("POST", `admin/forums/posts/${th.posts[0].id}/hide`, { reason: "check" }));
    const hidden = await bytes(stranger, f.id);
    expect(hidden.statusCode).toBe(404);
    expect(hidden.body).toBe(unknown.body);
    expect((await bytes(p, f.id)).statusCode).toBe(200);
    expect((await bytes(mod, f.id)).statusCode).toBe(200);
    const asStranger = ok<ForumThreadView>(await stranger.req("GET", `forums/t/${th.id}`));
    expect(asStranger.posts[0].attachments).toBeUndefined();
    ok(await mod.req("POST", `admin/forums/posts/${th.posts[0].id}/unhide`));
    expect((await bytes(stranger, f.id)).statusCode).toBe(200);
    ok(await mod.req("DELETE", `admin/forums/t/${th.id}`), 204);
    expect((await bytes(stranger, f.id)).statusCode).toBe(404);
    expect((await bytes(p, f.id)).statusCode).toBe(404);
    // The purge after the keep time removes the picture for good.
    t += 31 * DAY;
    await purgeDeletedThreads({ db, now: clock } as never);
    expect((await rowOf(f.id)).state).toBe("removed");
  });

  it("deleting a post removes its pictures: 404 to everyone, the row `removed`", async () => {
    const p = await grown();
    const th = ok<ForumThreadView>(await start(p, "Thread for a delete"), 201);
    const f = await pic(p);
    const r = ok<ForumPostView>(await reply(p, th.id, `gone soon\n${pictureToken(f.id)}`), 201);
    ok(await p.req("DELETE", `forums/posts/${r.id}`), 204);
    expect((await bytes(p, f.id)).statusCode).toBe(404);
    expect((await bytes(await person(app, unique("Other")), f.id)).statusCode).toBe(404);
    expect((await rowOf(f.id)).state).toBe("removed");
    const read = ok<ForumThreadView>(await p.req("GET", `forums/t/${th.id}`));
    expect(read.posts.find((x) => x.id === r.id)!.attachments).toBeUndefined();
  });
});

describe("editing", () => {
  it("an edit moves a picture, adds one and takes one out (that one is removed); the order follows the body", async () => {
    const q = await grown(); // made first: a later grown() moves the clock a day, past the edit window
    const p = await grown();
    const theirs = await pic(q);
    const a = await pic(p);
    const b = await pic(p);
    const th = ok<ForumThreadView>(await start(p, `one\n${pictureToken(a.id)}\ntwo\n${pictureToken(b.id, "", "left")}`), 201);
    const c = await pic(p);
    const body = `${pictureToken(b.id, "", "right")}\none\n${pictureToken(c.id)}\ntwo`;
    const edited = ok<ForumPostView>(await p.req("PATCH", `forums/posts/${th.posts[0].id}`, { body }));
    expect(edited.body).toBe(body);
    expect(edited.attachments!.map((x) => x.id)).toEqual([b.id, c.id]);
    expect((await rowOf(a.id)).state).toBe("removed");
    expect((await bytes(p, a.id)).statusCode).toBe(404);
    expect((await rowOf(b.id)).position).toBe(0);
    expect((await rowOf(c.id)).position).toBe(1);
    // Someone else's picture can't come in through an edit either.
    const bad = await p.req("PATCH", `forums/posts/${th.posts[0].id}`, { body: `${body}\n${pictureToken(theirs.id)}` });
    expect(bad.statusCode).toBe(400);
    expect(bad.json()).toEqual({ error: attachmentNotYours(2) });
  });
});

describe("agents", () => {
  it("an agent's picture line: its owner's PICTURES switch first (403), then the one 400; text-only posts go through", async () => {
    const o = await grown();
    const made = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Arm Bot") }), 201);
    ok(await o.req("PUT", `agents/${made.agent.id}/forums`, { access: "reply" }));
    const th = ok<ForumThreadView>(await start(o, "Thread for an agent"), 201);
    const f = await pic(o);
    const as = (body: string) => { tick(); return app.inject({ method: "POST", url: `/api/v1/forums/t/${th.id}/posts`, headers: { authorization: `Bearer ${made.key}` }, payload: { body } }); };
    const offSwitch = await as(pictureToken(f.id));
    expect(offSwitch.statusCode).toBe(403);
    expect(offSwitch.json()).toEqual({ error: OWNER_SWITCH_SENTENCES.picturesOff });
    ok(await o.req("PUT", `agents/${made.agent.id}/pictures`, { pictures: true }));
    const on = await as(pictureToken(f.id));
    expect(on.statusCode).toBe(400);
    expect(on.json()).toEqual({ error: attachmentNotYours(0) });
    const text = ok<ForumPostView>(await as("text only"), 201);
    expect(text.attachments).toBeUndefined();
    // An agent reading the thread gets chat's agent stub of a person's picture (SEES PICTURES: name and pixel size; the
    // line's caption as `alt`, forums/agent-pictures.test.ts).
    const own = ok<ForumPostView>(await reply(o, th.id, pictureToken(f.id)), 201);
    const read = await app.inject({ method: "GET", url: `/api/v1/forums/t/${th.id}`, headers: { authorization: `Bearer ${made.key}` } });
    const seen = (read.json() as ForumThreadView).posts.find((x) => x.id === own.id)!;
    expect(seen.attachments).toEqual([{ id: f.id, kind: "image", size: f.size, name: fileNameOf(f.id), width: 160, height: 120 }]);
    // PICTURES HINT (2026-12-10): MCP's read_thread carries the room's line, in the setting's words, and the pointer
    // holds (view_picture opens a forum picture); at `off` it names the owner's switch; no picture, no line.
    const viaMcp = async () => {
      const r = await mcpCall(app, made.key, "read_thread", { tid: th.id });
      expect(r.isError, r.text).toBe(false);
      return JSON.parse(r.text) as ForumThreadView & { pictures?: string };
    };
    expect((await viaMcp()).pictures).toBe(picturesHint("downscaled"));
    expect(picturesHint("downscaled")).toBe("Each picture in `attachments` is a stub: call view_picture with its `id` to see it (your owner's SEES PICTURES is downscaled: a copy at most 1024 px on its longest side).");
    const opened = await mcpCall(app, made.key, "view_picture", { fileId: f.id });
    expect(opened.isError, opened.text).toBe(false);
    ok(await o.req("PUT", `agents/${made.agent.id}/sees-pictures`, { seesPictures: "full" }));
    expect((await viaMcp()).pictures).toBe("Each picture in `attachments` is a stub: call view_picture with its `id` to see it (your owner's SEES PICTURES is full: the original).");
    ok(await o.req("PUT", `agents/${made.agent.id}/sees-pictures`, { seesPictures: "off" }));
    expect((await viaMcp()).pictures).toBe(`Each picture in \`attachments\` is a stub only. ${OWNER_SWITCH_SENTENCES.seesPicturesOff}`);
    const bare = ok<ForumThreadView>(await start(o, "Words only"), 201);
    const none = await mcpCall(app, made.key, "read_thread", { tid: bare.id });
    expect(none.isError, none.text).toBe(false);
    expect(JSON.parse(none.text)).not.toHaveProperty("pictures");
  });
});

describe("files off", () => {
  it("a picture line is only text: the post goes, nothing attached, no attachments in the view", async () => {
    const p = await grown();
    const f = await pic(p);
    const res = await off.inject({
      method: "POST", url: "/api/v1/forums/c/general/threads", cookies: { [SESSION_COOKIE]: p.sid }, headers: { "x-commons": "1" },
      payload: { title: unique("Off"), body: pictureToken(f.id) },
    });
    const th = ok<ForumThreadView>(res, 201);
    expect(th.posts[0].attachments).toBeUndefined();
    expect((await rowOf(f.id)).unitId).toBeNull();
  });
});
