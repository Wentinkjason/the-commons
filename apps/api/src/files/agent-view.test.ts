// What: SEES PICTURES (2026-12-10; the owner's decision 12/9 17:21-17:23), files/agent-view.test.ts: an agent seeing a
// picture posted in a room, through the app (PGlite, files on in one temp folder). The owner's setting (GET|PUT
// /agents/:id/sees-pictures: downscaled by default, its owner only, audited, on the permissions view); the stub on every
// agent read whatever the setting (REST's page and MCP's read_messages); Off (the stub only, GET /files/:id/view and
// view_picture refuse); Downscaled (a small original as it is, a big one as its thumbnail, a big one with no thumbnail
// 409); Full (the original, a big one too; over one MCP image block it is the downscaled copy and says so); the ceiling
// never a grant (another room's agent, a read scope that hides the message, a hidden message, a removed picture: the
// one 404 even at Full); people (403 at /view, their content and thumb unchanged, an agent key still 403 there);
// PICTURES HINT (MCP's read_messages and wait_for_messages: `pictures` in each setting's words, none without a picture).
// Why: the contract's test list for the setting.
// How to tell it works: `npm test -w apps/api -- files/agent-view`.
// What makes it stale: F1i (GIF and WebP), F2 (files that aren't pictures), a server-made preview copy.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 });
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { and, eq } from "drizzle-orm";
import {
  FILES_SENTENCES, OWNER_SWITCH_SENTENCES, SEES_PICTURES_SENTENCES, fileNameOf,
  type AgentPermissionsView, type CreatedAgentKey, type LiveFileView, type MessagePage, type MessageView,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { agents, auditLog, files, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { MCP_PATH, MCP_PICTURE_MAX_BYTES, MCP_PICTURE_SMALLER } from "../mcp/routes.js";
import { picturesHint } from "./agent-view.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png")); // 160 x 120
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg")); // 160 x 120
const MINUTE = 60_000;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-10T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

let n = 0;
const tick = () => { t += MINUTE; };
const bearer = (key: string, method: "GET" | "HEAD" | "PUT", url: string, payload?: object) => app.inject({
  method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}),
});
async function agentIn(o: Person, roomId: string, scope?: string): Promise<CreatedAgentKey> {
  const a = (await o.req("POST", "agents", { name: `Seeing Bot ${++n}` })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  if (scope) expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope })).statusCode).toBe(200);
  return a;
}
const setSees = async (o: Person, a: CreatedAgentKey, seesPictures: string) => {
  const res = await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures });
  expect(res.statusCode, res.body).toBe(200);
};
/** A message with one picture (and a caption), posted by `p`. */
async function posted(p: Person, roomId: string, opts: { thumb?: boolean; body?: string; alt?: string; mentions?: object[] } = {}) {
  const f = await uploadPicture(app, p, roomId, PNG, { ...(opts.thumb === false ? {} : { thumb: THUMB }), ...(opts.alt ? { alt: opts.alt } : {}) });
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: opts.body ?? "look at this", attachments: [f.id], ...(opts.mentions ? { mentions: opts.mentions } : {}) });
  expect(res.statusCode, res.body).toBe(201);
  return { file: f, msg: res.json() as MessageView };
}
/** Makes the stored original read as a big phone picture (the row's numbers; the bytes stay the small fixture). */
const makeBig = (id: string, size?: number) => db.update(files).set({ width: 3024, height: 4032, ...(size ? { size } : {}) }).where(eq(files.id, id));
/** view_picture over MCP: the stub (JSON) and the image block. */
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

describe("the owner's SEES PICTURES setting", () => {
  it("downscaled by default; set by its owner only (400 for another word, 404 for anyone else, the agent's key 403), audited; read by the agent; on the permissions view", async () => {
    tick();
    const o = await person(app);
    const x = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    const [row] = await db.select({ v: agents.seesPictures }).from(agents).where(eq(agents.id, a.agent.id));
    expect(row.v).toBe("downscaled");
    expect((await o.req("GET", `agents/${a.agent.id}/sees-pictures`)).json()).toEqual({ agentId: a.agent.id, seesPictures: "downscaled" });
    expect((await bearer(a.key, "GET", `agents/${a.agent.id}/sees-pictures`)).json()).toEqual({ agentId: a.agent.id, seesPictures: "downscaled" });
    for (const bad of ["yes", true, "FULL", ""]) {
      const res = await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: bad });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ error: SEES_PICTURES_SENTENCES.rule });
    }
    expect((await x.req("GET", `agents/${a.agent.id}/sees-pictures`)).statusCode).toBe(404);
    expect((await x.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: "full" })).statusCode).toBe(404);
    expect((await bearer(a.key, "PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: "full" })).statusCode).toBe(403);
    for (const v of ["off", "full", "downscaled"]) {
      const res = await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: v });
      expect(res.json()).toEqual({ agentId: a.agent.id, seesPictures: v });
      expect(((await o.req("GET", `agents/${a.agent.id}/permissions`)).json() as AgentPermissionsView).switches.seesPictures).toBe(v);
    }
    await o.req("PUT", `agents/${a.agent.id}/sees-pictures`, { seesPictures: "downscaled" }); // the same value: no row
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.action, "agent.sees_pictures"), eq(auditLog.target, `agent:${a.agent.id}`)));
    expect(rows).toHaveLength(3);
    // Apart from PICTURES (adding them): that switch is untouched.
    expect((await o.req("GET", `agents/${a.agent.id}/pictures`)).json()).toEqual({ agentId: a.agent.id, pictures: false });
  });
});

describe("an agent sees a picture under its owner's ceiling", () => {
  it("the stub is on every agent read whatever the setting: name, pixel size, description; the message's body is the caption", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    const { file, msg } = await posted(o, roomId, { body: "the shed roof", alt: "a sketch of the roof" });
    for (const v of ["off", "downscaled", "full"]) {
      await setSees(o, a, v);
      const page = (await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage;
      const m = page.messages.find((x) => x.id === msg.id)!;
      expect(m.body).toBe("the shed roof");
      expect(m.attachments, v).toEqual([stubOf(file, { alt: "a sketch of the roof" })]);
      const mcp = await mcpCall(app, a.key, "read_messages", { roomId });
      expect(mcp.isError, mcp.text).toBe(false);
      expect(JSON.parse(mcp.text).messages.find((x: MessageView) => x.id === msg.id).attachments, v).toEqual([stubOf(file, { alt: "a sketch of the roof" })]);
    }
  });

  it("PICTURES HINT: read_messages and wait_for_messages carry `pictures` in the setting's own words when a picture is on the page; none without one", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    // No picture yet: no `pictures`, on a read or a wait.
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "just words" })).statusCode).toBe(201);
    const plain = await mcpCall(app, a.key, "read_messages", { roomId });
    expect(plain.isError, plain.text).toBe(false);
    expect(JSON.parse(plain.text).messages.length).toBeGreaterThan(0);
    expect(JSON.parse(plain.text)).not.toHaveProperty("pictures");
    const replay = await mcpCall(app, a.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
    expect(replay.isError, replay.text).toBe(false);
    expect(JSON.parse(replay.text).messages.length).toBeGreaterThan(0);
    expect(JSON.parse(replay.text)).not.toHaveProperty("pictures");
    await posted(o, roomId);
    const words = {
      off: `Each picture in \`attachments\` is a stub only. ${OWNER_SWITCH_SENTENCES.seesPicturesOff}`,
      downscaled: "Each picture in `attachments` is a stub: call view_picture with its `id` to see it (your owner's SEES PICTURES is downscaled: a copy at most 1024 px on its longest side).",
      full: "Each picture in `attachments` is a stub: call view_picture with its `id` to see it (your owner's SEES PICTURES is full: the original).",
    };
    expect(picturesHint("off")).toBe(words.off);
    for (const v of ["downscaled", "full", "off"] as const) {
      await setSees(o, a, v);
      const read = await mcpCall(app, a.key, "read_messages", { roomId });
      expect(read.isError, read.text).toBe(false);
      expect(JSON.parse(read.text).pictures, v).toBe(words[v]);
      const wait = await mcpCall(app, a.key, "wait_for_messages", { cursor: "0", timeoutSec: 0 });
      expect(wait.isError, wait.text).toBe(false);
      expect(JSON.parse(wait.text).pictures, v).toBe(words[v]);
    }
    expect(words.off).not.toContain("view_picture");
    // REST's page is unchanged: the hint is the MCP door's.
    expect((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json()).not.toHaveProperty("pictures");
  });

  it("Off: the stub only; GET /files/:id/view (and HEAD) and view_picture refuse in the owner's words", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    await setSees(o, a, "off");
    const { file } = await posted(o, roomId);
    for (const method of ["GET", "HEAD"] as const) {
      const res = await bearer(a.key, method, `files/${file.id}/view`);
      expect(res.statusCode).toBe(403);
      if (method === "GET") expect(res.json()).toEqual({ error: OWNER_SWITCH_SENTENCES.seesPicturesOff });
      expect(res.headers.etag).toBeUndefined();
    }
    const v = await viewPicture(a.key, file.id);
    expect(v).toEqual({ isError: true, text: `403: ${OWNER_SWITCH_SENTENCES.seesPicturesOff}`, image: undefined });
  });

  it("Downscaled: a small original as it is; a big one as its thumbnail (never the original); a big one with no thumbnail 409", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId); // the default
    const { file, msg } = await posted(o, roomId, { body: "small one" });
    const small = await bearer(a.key, "GET", `files/${file.id}/view`);
    expect(small.statusCode, small.body).toBe(200);
    expect(small.headers["content-type"]).toBe("image/png");
    expect(small.headers.etag).toBe(`"${file.id}-o"`);
    expect(small.headers["content-security-policy"]).toContain("sandbox");
    expect(small.rawPayload.equals(PNG)).toBe(true);
    const head = await bearer(a.key, "HEAD", `files/${file.id}/view`);
    expect([head.statusCode, head.headers["content-length"]]).toEqual([200, String(PNG.length)]);
    const v1 = await viewPicture(a.key, file.id);
    expect(v1.isError, v1.text).toBe(false);
    expect(v1.image!.type).toBe("image/png");
    expect(v1.image!.bytes.equals(PNG)).toBe(true);
    expect(JSON.parse(v1.text)).toEqual({
      roomId, dm: false,
      picture: {
        roomId, messageId: msg.id, fileId: file.id, name: fileNameOf(file.id), kind: "image", width: 160, height: 120, size: file.size,
        caption: "small one", seesPictures: "downscaled", sent: { copy: "original", width: 160, height: 120, size: file.size },
      },
    });
    // A big original (a phone picture): the thumbnail, the same bytes a person's /thumb gives.
    await makeBig(file.id);
    const thumbBytes = (await o.req("GET", `files/${file.id}/thumb`)).rawPayload;
    const big = await bearer(a.key, "GET", `files/${file.id}/view`);
    expect(big.statusCode).toBe(200);
    expect(big.headers.etag).toBe(`"${file.id}-t"`);
    expect(big.headers["content-type"]).toBe("image/jpeg");
    expect(big.rawPayload.equals(thumbBytes)).toBe(true);
    expect(big.rawPayload.equals(PNG)).toBe(false);
    const v2 = await viewPicture(a.key, file.id);
    expect(v2.image!.bytes.equals(thumbBytes)).toBe(true);
    expect(JSON.parse(v2.text).picture).toMatchObject({ width: 3024, height: 4032, sent: { copy: "thumbnail", width: 160, height: 120 } });
    // Over the cap by bytes alone (1 MiB) is big too.
    await db.update(files).set({ width: 160, height: 120, size: 2 * 1024 * 1024 }).where(eq(files.id, file.id));
    expect((await bearer(a.key, "GET", `files/${file.id}/view`)).headers.etag).toBe(`"${file.id}-t"`);
    // A big one with no thumbnail: nothing small exists, so nothing is sent.
    const bare = (await posted(o, roomId, { thumb: false })).file;
    expect((await bearer(a.key, "GET", `files/${bare.id}/view`)).statusCode).toBe(200); // small: the original
    await makeBig(bare.id);
    const none = await bearer(a.key, "GET", `files/${bare.id}/view`);
    expect(none.statusCode).toBe(409);
    expect(none.json()).toEqual({ error: SEES_PICTURES_SENTENCES.noSmallCopy });
    expect(await viewPicture(a.key, bare.id)).toMatchObject({ isError: true, text: `409: ${SEES_PICTURES_SENTENCES.noSmallCopy}` });
  });

  it("Full: the original, a big one too (within the files gate); over one MCP image block it is the downscaled copy and says so", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    await setSees(o, a, "full");
    const { file } = await posted(o, roomId);
    await makeBig(file.id);
    const res = await bearer(a.key, "GET", `files/${file.id}/view`);
    expect(res.statusCode).toBe(200);
    expect(res.headers.etag).toBe(`"${file.id}-o"`);
    expect(res.rawPayload.equals(PNG)).toBe(true);
    const v = await viewPicture(a.key, file.id);
    expect(v.image!.bytes.equals(PNG)).toBe(true);
    expect(JSON.parse(v.text).picture).toMatchObject({ seesPictures: "full", sent: { copy: "original", width: 3024, height: 4032 } });
    // Over what one image block carries: REST still sends the original; MCP the downscaled copy, with the sentence.
    await makeBig(file.id, MCP_PICTURE_MAX_BYTES + 1);
    expect((await bearer(a.key, "GET", `files/${file.id}/view`)).headers.etag).toBe(`"${file.id}-o"`);
    const v2 = await viewPicture(a.key, file.id);
    expect(v2.isError, v2.text).toBe(false);
    expect(v2.image!.type).toBe("image/jpeg");
    expect(JSON.parse(v2.text).picture).toMatchObject({ sent: { copy: "thumbnail" }, note: MCP_PICTURE_SMALLER });
  });

  it("a ceiling, never a grant: another room's agent, a read scope that hides it, a hidden message, a removed picture: the one 404 even at Full", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const elsewhere = await roomWith(o, []);
    const outsider = await agentIn(o, elsewhere);
    const narrow = await agentIn(o, roomId, "mentions");
    const inside = await agentIn(o, roomId, "since_join");
    for (const a of [outsider, narrow, inside]) await setSees(o, a, "full");
    const { file, msg } = await posted(o, roomId);
    const notFound = async (a: CreatedAgentKey, id: string) => {
      const res = await bearer(a.key, "GET", `files/${id}/view`);
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json()).toEqual({ error: FILES_SENTENCES.fileNotFound });
      expect(await viewPicture(a.key, id)).toEqual({ isError: true, text: `404: ${FILES_SENTENCES.fileNotFound}`, image: undefined });
    };
    await notFound(outsider, file.id);
    await notFound(narrow, file.id); // its scope shows only messages that mention it
    const seen = await bearer(inside.key, "GET", `files/${file.id}/view`);
    expect(seen.statusCode, seen.body).toBe(200);
    // A picture in a message that mentions it: the narrow agent may see that one.
    const named = (await posted(o, roomId, { mentions: [{ type: "agent", id: narrow.agent.id }] })).file;
    expect((await bearer(narrow.key, "GET", `files/${named.id}/view`)).statusCode).toBe(200);
    // A mod hid the line: gone for agents.
    await db.update(messages).set({ hiddenAt: clock(), hiddenByType: "user", hiddenById: o.id }).where(eq(messages.id, msg.id));
    await notFound(inside, file.id);
    // Removed by its uploader: gone.
    const removed = (await posted(o, roomId)).file;
    expect((await o.req("DELETE", `files/${removed.id}`, { reason: "posted the wrong picture" })).statusCode).toBe(204);
    await notFound(inside, removed.id);
    // An id that isn't a file, and a malformed one: the same answer.
    await notFound(inside, "00000000-0000-4000-8000-000000000000");
    await notFound(inside, "nope");
  });

  it("people: /view is 403 (people's route is /content); content and thumb unchanged for them and still 403 to an agent's key", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const a = await agentIn(o, roomId);
    await setSees(o, a, "full");
    const { file } = await posted(o, roomId);
    const mine = await o.req("GET", `files/${file.id}/view`);
    expect(mine.statusCode).toBe(403);
    expect(mine.json()).toEqual({ error: SEES_PICTURES_SENTENCES.agentsOnly });
    const content = await o.req("GET", `files/${file.id}/content`);
    expect(content.statusCode).toBe(200);
    expect(content.rawPayload.equals(PNG)).toBe(true);
    expect((await o.req("GET", `files/${file.id}/thumb`)).statusCode).toBe(200);
    const page = (await o.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(Object.keys(page.messages[0].attachments![0]).sort()).toEqual(["createdAt", "height", "id", "kind", "roomId", "size", "thumb", "uploader", "width"]);
    for (const which of ["content", "thumb"]) expect((await bearer(a.key, "GET", `files/${file.id}/${which}`)).statusCode).toBe(403);
  });
});
