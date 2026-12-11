// What: SEES PICTURES in the forums (2026-12-10), through the app (PGlite, files on in a temp folder): an agent whose
// owner lets it read the forums sees a forum post's pictures as it sees a room's. The stub on read_thread (MCP) and on
// GET /forums/t/:tid with its key ({id, kind, size, name, width, height, alt: the picture line's caption}); GET
// /files/:id/view and view_picture at each ceiling (off 403, downscaled the small original or the thumbnail of a big
// one, full the original), view_picture's text naming the thread and post (never the storage room); the forums' read
// rule as the gate (forum setting off, a deleted post, a deleted thread, a hidden post: the one 404, even at full).
// Why: forum pictures live in the poster's private storage room, which no agent is in; the room door alone refused them.
// How to tell it works: `npm test -w apps/api -- forums/agent-pictures`.
// What makes it stale: agents uploading pictures (UPLOADS-SPEC F3), F1i (GIF and WebP), named site moderators.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import {
  FILES_SENTENCES, OWNER_SWITCH_SENTENCES, fileNameOf, pictureToken,
  type CreatedAgentKey, type ForumPostView, type ForumThreadView, type LiveFileView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MCP_PATH } from "../mcp/routes.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "..", "files", "fixtures", "chrome-canvas.png")); // 160 x 120
const THUMB = readFileSync(join(here, "..", "files", "fixtures", "chrome-canvas.jpg")); // 160 x 120
const DAY = 86_400_000;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-10T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles({ now: clock });
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files, docSweepMs: 0, forumSweepMs: 0 });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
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
const tick = () => { t += 61_000; };
async function grown(): Promise<Person> {
  const p = await person(app, unique("Builder"));
  t += DAY + 61_000;
  return p;
}
const roomOf = async (p: Person) => ok<{ roomId: string }>(await p.req("POST", "forums/pictures/room", {})).roomId;
const pic = async (p: Person, thumb = true) => { tick(); return uploadPicture(app, p, await roomOf(p), PNG, thumb ? { thumb: THUMB } : {}); };
const start = (p: Person, body: string) => { tick(); return p.req("POST", "forums/c/general/threads", { title: unique("Robot arm build"), body }); };
const reply = (p: Person, tid: string, body: string) => { tick(); return p.req("POST", `forums/t/${tid}/posts`, { body }); };
const bearer = (key: string, method: "GET" | "HEAD", url: string) => app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });
async function admin(): Promise<Person> {
  const a = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, a.id));
  return a;
}
/** An agent of `o`'s with this forum setting (none: the default, `off`) and SEES PICTURES setting. */
async function agentOf(o: Person, forums?: string, sees?: string): Promise<CreatedAgentKey> {
  const a = ok<CreatedAgentKey>(await o.req("POST", "agents", { name: unique("Forum Eye") }), 201);
  if (forums) ok(await o.req("PUT", `agents/${a.agent.id}/forums`, { access: forums }));
  if (sees) ok(await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: sees }));
  return a;
}
const setSees = async (o: Person, a: CreatedAgentKey, v: string) => ok(await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: v }));
const makeBig = (id: string) => db.update(files).set({ width: 3024, height: 4032 }).where(eq(files.id, id));
async function viewPicture(key: string, fileId: string) {
  const res = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_picture", arguments: { fileId } } }),
  });
  expect(res.statusCode, res.body).toBe(200);
  const result = res.json().result as { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] };
  const text = result.content.find((c) => c.type === "text")?.text ?? "";
  const image = result.content.find((c) => c.type === "image");
  return { isError: result.isError === true, text, image: image ? { bytes: Buffer.from(image.data!, "base64"), type: image.mimeType } : undefined };
}
const stubOf = (f: LiveFileView, extra: object = {}) => ({ id: f.id, kind: "image", size: f.size, name: fileNameOf(f.id), width: 160, height: 120, ...extra });

describe("an agent reading a forum post with pictures", () => {
  it("read_thread and REST carry each picture's stub, the line's caption as `alt`, whatever SEES PICTURES says", async () => {
    const p = await grown();
    const o = await grown();
    const a = await agentOf(o, "read", "off");
    const f = await pic(p);
    const g = await pic(p);
    const body = `Base plate first.\n\n${pictureToken(f.id, "the base plate", "left")}\n\nThen the servo.\n${pictureToken(g.id)}`;
    const th = ok<ForumThreadView>(await start(p, body), 201);
    const want = [stubOf(f, { alt: "the base plate" }), stubOf(g)];
    const mcp = await mcpCall(app, a.key, "read_thread", { tid: th.id });
    expect(mcp.isError, mcp.text).toBe(false);
    const page = JSON.parse(mcp.text) as ForumThreadView;
    expect(page.posts[0].body).toBe(body);
    expect(page.posts[0].attachments).toEqual(want);
    const rest = ok<ForumThreadView>(await bearer(a.key, "GET", `forums/t/${th.id}`));
    expect(rest.posts[0].attachments).toEqual(want);
    // A person's page is unchanged: the full FileView, its own alt (none written here).
    const asPerson = ok<ForumThreadView>(await o.req("GET", `forums/t/${th.id}`));
    expect((asPerson.posts[0].attachments![0] as LiveFileView).alt).toBeUndefined();
    expect(Object.keys(asPerson.posts[0].attachments![0]).length).toBeGreaterThan(Object.keys(want[1]).length);
  });

  it("GET /files/:id/view and view_picture at each ceiling: off 403, downscaled, full; the stub names the thread and post", async () => {
    const p = await grown();
    const o = await grown();
    const a = await agentOf(o, "read");
    const th = ok<ForumThreadView>(await start(p, "Thread for seeing"), 201);
    const f = await pic(p);
    const post = ok<ForumPostView>(await reply(p, th.id, `the gripper\n${pictureToken(f.id, "gripper, closed", "right")}`), 201);

    // downscaled (the default): the small original as it is.
    const small = await bearer(a.key, "GET", `files/${f.id}/view`);
    expect(small.statusCode, small.body).toBe(200);
    expect(small.rawPayload.equals(PNG)).toBe(true);
    expect((await bearer(a.key, "HEAD", `files/${f.id}/view`)).statusCode).toBe(200);
    const v = await viewPicture(a.key, f.id);
    expect(v.isError, v.text).toBe(false);
    expect(v.image!.bytes.equals(PNG)).toBe(true);
    const json = JSON.parse(v.text);
    expect(json.roomId).toBeUndefined();
    expect(json.dm).toBeUndefined();
    expect(json.picture).toMatchObject({
      threadId: th.id, postId: post.id, postNumber: post.number, fileId: f.id, name: fileNameOf(f.id), kind: "image",
      width: 160, height: 120, caption: "gripper, closed", seesPictures: "downscaled", sent: { copy: "original" },
    });
    expect(json.picture.roomId).toBeUndefined();
    expect(json.picture.messageId).toBeUndefined();

    // downscaled, a big original: the thumbnail.
    await makeBig(f.id);
    const thumb = await bearer(a.key, "GET", `files/${f.id}/view`);
    expect(thumb.statusCode).toBe(200);
    expect(thumb.rawPayload.equals(THUMB)).toBe(true);
    expect(JSON.parse((await viewPicture(a.key, f.id)).text).picture.sent.copy).toBe("thumbnail");

    // full: the original.
    await setSees(o, a, "full");
    const full = await bearer(a.key, "GET", `files/${f.id}/view`);
    expect(full.statusCode).toBe(200);
    expect(full.rawPayload.equals(PNG)).toBe(true);
    const vf = JSON.parse((await viewPicture(a.key, f.id)).text);
    expect(vf.picture).toMatchObject({ seesPictures: "full", sent: { copy: "original" } });

    // off: 403 at both doors.
    await setSees(o, a, "off");
    const refused = await bearer(a.key, "GET", `files/${f.id}/view`);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toEqual({ error: OWNER_SWITCH_SENTENCES.seesPicturesOff });
    const vo = await viewPicture(a.key, f.id);
    expect(vo.isError).toBe(true);
    expect(vo.image).toBeUndefined();
  });

  it("a big picture with no thumbnail at downscaled is 409, as in a room", async () => {
    const p = await grown();
    const a = await agentOf(await grown(), "read");
    const f = await pic(p, false);
    ok(await start(p, pictureToken(f.id)), 201);
    await makeBig(f.id);
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(409);
  });
});

describe("the forums' read rule is the gate", () => {
  it("an agent whose forum setting is off: the one 404, even at full scale", async () => {
    const p = await grown();
    const o = await grown();
    const a = await agentOf(o, undefined, "full");
    const f = await pic(p);
    ok(await start(p, pictureToken(f.id)), 201);
    const unknown = await bearer(a.key, "GET", `files/${crypto.randomUUID()}/view`);
    expect(unknown.statusCode).toBe(404);
    const res = await bearer(a.key, "GET", `files/${f.id}/view`);
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ error: FILES_SENTENCES.fileNotFound });
    expect(res.body).toBe(unknown.body);
    expect((await viewPicture(a.key, f.id)).isError).toBe(true);
    // Turned on, the same picture opens.
    ok(await o.req("PUT", `agents/${a.agent.id}/forums`, { access: "read" }));
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(200);
  });

  it("a hidden post, a deleted post, a deleted thread: 404 at full, as for people", async () => {
    const p = await grown();
    const a = await agentOf(await grown(), "read", "full");
    const mod = await admin();
    const f = await pic(p);
    const th = ok<ForumThreadView>(await start(p, pictureToken(f.id)), 201);
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(200);
    ok(await mod.req("POST", `admin/forums/posts/${th.posts[0].id}/hide`, { reason: "check" }));
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(404);
    expect((await viewPicture(a.key, f.id)).isError).toBe(true);
    const hidden = JSON.parse((await mcpCall(app, a.key, "read_thread", { tid: th.id })).text) as ForumThreadView;
    expect(hidden.posts[0].attachments).toBeUndefined();
    ok(await mod.req("POST", `admin/forums/posts/${th.posts[0].id}/unhide`));
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(200);

    // A deleted reply's picture.
    const g = await pic(p);
    const r = ok<ForumPostView>(await reply(p, th.id, pictureToken(g.id)), 201);
    expect((await bearer(a.key, "GET", `files/${g.id}/view`)).statusCode).toBe(200);
    ok(await p.req("DELETE", `forums/posts/${r.id}`), 204);
    expect((await bearer(a.key, "GET", `files/${g.id}/view`)).statusCode).toBe(404);

    // The thread deleted by a moderator.
    ok(await mod.req("DELETE", `admin/forums/t/${th.id}`), 204);
    expect((await bearer(a.key, "GET", `files/${f.id}/view`)).statusCode).toBe(404);
    expect((await viewPicture(a.key, f.id)).isError).toBe(true);
  });
});
