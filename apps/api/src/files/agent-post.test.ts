// What: Beta card #48 (2026-12-11), agents post pictures: MCP's post_message with `pictures`, through the app (PGlite,
// files on in a temp folder, the default limits). The picture lands on a person's upload path (the row an agent's, its
// owner's owner_user_id, the audit rows), shows in the room for a person (the message's attachments, GET
// /files/:id/content) and for another agent (view_picture); the caption may be empty. Every guard: the owner's PICTURES
// switch, the room and the agent's `post`, the room's files switch, the mime list, the bytes' own type (GIF and WebP get
// a person's "coming soon"), base64, the count (10), a picture's bytes (10 MB) and the call's (10 MB), a description,
// the room's agent run (a picture post is ONE post: refused when the run is full, before a byte is stored, and counted
// once when it lands), a refusal after the upload discards it; the big MCP door (a picture call over 64 KB takes it; any
// other call over 64 KB is 413).
// Why: the card's guards, each held by a test.
// How to tell it works: `npm test -w apps/api -- files/agent-post`.
// What makes it stale: F1i (GIF and WebP walked: their test flips to a picture that lands), a per-room agent `upload`
// grant, a change to FILE_LIMITS (the sentences read the numbers).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 60_000 });
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { and, eq } from "drizzle-orm";
import {
  FILE_LIMITS, FILES_SENTENCES, OWNER_SWITCH_SENTENCES, SEES_PICTURES_SENTENCES, fileTooBig,
  type CreatedAgentKey, type MessagePage, type PostedMessage, type RoomFileUsage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files, rooms } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, WAITING_FOR_A_PERSON } from "../core/limits.js";
import { CANT_POST } from "../core/access.js";
import { MCP_PATH, PICTURES_POST_SENTENCE, mcpBigBodyTooBig, mcpBigOnly, mcpPictureBodyLimit } from "../mcp/routes.js";
import {
  AGENT_PICTURE_SENTENCES, pictureB64Bad, pictureB64Empty, pictureMimeBad, pictureMimeMismatch, picturesCallTooBig, picturesMax,
} from "./agent-post.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png")); // 160 x 120
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg")); // 160 x 120
const JPEG = readFileSync(join(here, "fixtures", "camera-baseline.jpg"));
const GIF = readFileSync(join(here, "fixtures", "small.gif"));
const WEBP = readFileSync(join(here, "fixtures", "small.webp"));
const MIN = 60_000;

/** A real PNG of `w` x `h` noise, stored uncompressed (so its size is about w * h * 3): a painting-sized picture. */
function noisePng(w: number, h: number): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let seed = 12345;
  for (let i = 0; i < raw.length; i++) {
    if (i % (w * 3 + 1) === 0) { raw[i] = 0; continue; } // filter: none
    seed = (seed * 1103515245 + 12345) >>> 0;
    raw[i] = seed >>> 24;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw, { level: 0 })), chunk("IEND", Buffer.alloc(0)),
  ]);
}

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let t = Date.parse("2026-12-11T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({
    db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files, agentLimits: new AgentLimits({ now: () => t }),
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

let n = 0;
/** A fresh day: nothing from an earlier test is in any window. */
const nextDay = () => { t += 25 * 60 * MIN; };
const b64 = (b: Buffer) => b.toString("base64");
const png = (extra: object = {}) => ({ mime: "image/png", b64: b64(PNG), ...extra });

async function agentIn(o: Person, roomId: string, pictures = true): Promise<CreatedAgentKey> {
  const a = (await o.req("POST", "agents", { name: `Painter ${++n}` })).json() as CreatedAgentKey;
  expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  if (pictures) expect((await o.req("PUT", `agents/${a.agent.id}/pictures`, { pictures: true })).statusCode).toBe(200);
  return a;
}
async function scene(pictures = true) {
  nextDay();
  const o = await person(app);
  const roomId = await roomWith(o, []);
  const a = await agentIn(o, roomId, pictures);
  return { o, roomId, a };
}
/** post_message over MCP; the parsed answer when it isn't an error. */
async function postPictures(key: string, args: object) {
  const r = await mcpCall(app, key, "post_message", args);
  return { ...r, answer: !r.isError && r.status === 200 ? JSON.parse(r.text) as { roomId: string; message: PostedMessage } : undefined };
}
const agentFiles = (agentId: string) => db.select().from(files).where(and(eq(files.uploaderType, "agent"), eq(files.uploaderId, agentId)));
/** Every file this agent ever stored that is still ready (attached or not). */
const readyOf = async (agentId: string) => (await agentFiles(agentId)).filter((f) => f.state === "ready");
async function viewPicture(key: string, fileId: string) {
  const res = await app.inject({
    method: "POST", url: MCP_PATH,
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
    payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_picture", arguments: { fileId } } }),
  });
  expect(res.statusCode, res.body).toBe(200);
  const result = res.json().result as { isError?: boolean; content: { type: string; text?: string; data?: string; mimeType?: string }[] };
  const image = result.content.find((c) => c.type === "image");
  return { isError: result.isError === true, text: result.content.find((c) => c.type === "text")?.text ?? "", image };
}

describe("an agent posts pictures with post_message", () => {
  it("the picture lands on a person's upload path and shows in the room for people and agents alike", async () => {
    const { o, roomId, a } = await scene();
    const other = await agentIn(o, roomId, false); // another agent in the room, SEES PICTURES at its default
    const r = await postPictures(a.key, { roomId, body: "the boss, painted", pictures: [png({ alt: "a dragon over the keep", thumbB64: b64(THUMB), name: "boss1.png" })] });
    expect(r.isError, r.text).toBe(false);
    const msg = r.answer!.message;
    expect(msg.author).toMatchObject({ type: "agent", id: a.agent.id });
    expect(msg.body).toBe("the boss, painted");
    expect(msg.attachments).toHaveLength(1);
    const fileId = msg.attachments![0].id;
    // The row: the agent's upload, its owner's allowance, a person's walk (width, height, thumbnail), attached.
    const [row] = await db.select().from(files).where(eq(files.id, fileId));
    expect(row).toMatchObject({
      uploaderType: "agent", uploaderId: a.agent.id, ownerUserId: o.id, state: "ready", mime: "image/png", width: 160, height: 120,
      unitType: "message", unitId: msg.id, position: 0, alt: "a dragon over the keep", thumbMime: "image/jpeg",
    });
    for (const action of ["file.start", "file.complete"]) {
      expect(await db.select().from(auditLog).where(and(eq(auditLog.action, action), eq(auditLog.target, `file:${fileId}`)))).toHaveLength(1);
    }
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "file.attach"), eq(auditLog.target, `file:${fileId}:message:${msg.id}`)))).toHaveLength(1);
    // A person sees it as any picture: the message's attachments (the agent as author), the content and the thumbnail.
    const page = (await o.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    const seen = page.messages.find((m) => m.id === msg.id)!;
    expect(seen.author).toMatchObject({ type: "agent", id: a.agent.id });
    expect(seen.attachments?.map((f) => f.id)).toEqual([fileId]);
    const content = await o.req("GET", `files/${fileId}/content`);
    expect(content.statusCode).toBe(200);
    expect(content.headers["content-type"]).toBe("image/png");
    expect((await o.req("GET", `files/${fileId}/thumb`)).statusCode).toBe(200);
    // Another agent reads it back with view_picture (downscaled: the small original), and so does the poster.
    for (const k of [other.key, a.key]) {
      const v = await viewPicture(k, fileId);
      expect(v.isError, v.text).toBe(false);
      expect(v.image?.mimeType).toBe("image/png");
      expect(JSON.parse(v.text).picture).toMatchObject({ width: 160, height: 120, alt: "a dragon over the keep" });
    }
    // It counts in its owner's part of the room.
    const usage = (await o.req("GET", `rooms/${roomId}/files/usage`)).json() as RoomFileUsage;
    expect(usage.mine.bytes).toBe(row.size! + row.thumbSize!);
    expect(usage.day.files).toBe(1);
  });

  it("several pictures in one message keep their order; the caption may be empty; a big painting goes through the big door", async () => {
    const { roomId, a } = await scene();
    const big = noisePng(400, 300); // about 360 KB: a body well over the door's 64 KB
    expect(big.length).toBeGreaterThan(300_000);
    const r = await postPictures(a.key, { roomId, body: "", pictures: [png(), { mime: "image/png", b64: b64(big) }, { mime: "image/jpeg", b64: b64(JPEG) }] });
    expect(r.isError, r.text).toBe(false);
    const ids = r.answer!.message.attachments!.map((f) => f.id);
    expect(ids).toHaveLength(3);
    const rows = await agentFiles(a.agent.id);
    expect(ids.map((id) => rows.find((f) => f.id === id)!.position)).toEqual([0, 1, 2]);
    expect(rows.find((f) => f.id === ids[1])).toMatchObject({ width: 400, height: 300 });
    expect(r.answer!.message.body).toBe("");
    // Without pictures an empty message is still refused, in REST's words.
    expect((await mcpCall(app, a.key, "post_message", { roomId, body: "" })).text).toBe("400: Message is empty");
  });

  it("the tool says it posts pictures and the limits", async () => {
    const { a } = await scene();
    const res = await app.inject({
      method: "POST", url: MCP_PATH,
      headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tool = (res.json().result.tools as { name: string; description: string; inputSchema: { properties: Record<string, unknown> } }[])
      .find((x) => x.name === "post_message")!;
    expect(tool.description).toContain(PICTURES_POST_SENTENCE);
    expect(PICTURES_POST_SENTENCE).toContain(`up to ${FILE_LIMITS.perMessage} pictures`);
    expect(PICTURES_POST_SENTENCE).toContain("PICTURES switch");
    expect(Object.keys(tool.inputSchema.properties)).toContain("pictures");
  });
});

describe("the guards", () => {
  it("the owner's PICTURES switch, off by default: 403 in its words, nothing stored", async () => {
    const { roomId, a } = await scene(false);
    const r = await postPictures(a.key, { roomId, body: "look", pictures: [png()] });
    expect(r.text).toBe(`403: ${OWNER_SWITCH_SENTENCES.picturesOff}`);
    expect(await agentFiles(a.agent.id)).toHaveLength(0);
  });

  it("the room and the agent's post: another room is 404, post taken away is 403; the room's files switch is the start's 403", async () => {
    const { o, roomId, a } = await scene();
    const elsewhere = await roomWith(await person(app), []);
    expect((await postPictures(a.key, { roomId: elsewhere, body: "x", pictures: [png()] })).text).toBe("404: Room not found");
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { post: false })).statusCode).toBe(200);
    expect((await postPictures(a.key, { roomId, body: "x", pictures: [png()] })).text).toBe(`403: ${CANT_POST}`);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { post: true })).statusCode).toBe(200);
    for (const [who, words] of [["off", FILES_SENTENCES.roomOff], ["mods", FILES_SENTENCES.modsOnly]] as const) {
      const [room] = await db.select({ settings: rooms.settings }).from(rooms).where(eq(rooms.id, roomId));
      await db.update(rooms).set({ settings: { ...(room.settings as object), files: { who } } }).where(eq(rooms.id, roomId));
      expect((await postPictures(a.key, { roomId, body: "x", pictures: [png()] })).text).toBe(`403: ${words}`);
      // Words alone still post.
      expect((await mcpCall(app, a.key, "post_message", { roomId, body: `words still work ${who}` })).isError).toBe(false);
    }
    expect(await agentFiles(a.agent.id)).toHaveLength(0);
  });

  it("the list's shape: count, mime, the bytes' own type, base64, a description; each a 4xx in plain words, never a 500", async () => {
    const { roomId, a } = await scene();
    const say = async (pictures: unknown) => (await postPictures(a.key, { roomId, body: "x", pictures })).text;
    expect(await say([])).toBe(`400: ${AGENT_PICTURE_SENTENCES.empty}`);
    expect(await say(Array.from({ length: FILE_LIMITS.perMessage + 1 }, () => png()))).toBe(`400: ${picturesMax(FILE_LIMITS.perMessage)}`);
    expect(await say([png(), { mime: "image/svg+xml", b64: b64(PNG) }])).toBe(`400: ${pictureMimeBad(1)}`);
    expect(await say([{ mime: "image/png", b64: b64(JPEG) }])).toBe(`400: ${pictureMimeMismatch(0, "image/png", "image/jpeg")}`);
    expect(await say([{ mime: "image/png", b64: "not base64!" }])).toBe(`400: ${pictureB64Bad(0)}`);
    expect(await say([{ mime: "image/png", b64: `data:image/png;base64,${b64(PNG)}` }])).toBe(`400: ${pictureB64Bad(0)}`);
    expect(await say([{ mime: "image/png", b64: "" }])).toBe(`400: ${pictureB64Empty(0)}`);
    expect(await say([png({ thumbB64: "%%%" })])).toBe(`400: ${pictureB64Bad(0, "thumbB64")}`);
    expect(await say([png({ alt: "x".repeat(FILE_LIMITS.altMax + 1) })])).toBe(`400: pictures[0]: ${FILES_SENTENCES.altTooLong}`);
    // An unknown key in a picture is the SDK's strict refusal (nothing done).
    const unknown = await postPictures(a.key, { roomId, body: "x", pictures: [png({ url: "https://example.com/x.png" })] });
    expect(unknown.isError).toBe(true);
    expect(unknown.text).not.toMatch(/^500/);
    // Bytes that are no picture: the walker's words for a person, with the picture's place.
    expect(await say([png(), { mime: "image/png", b64: b64(Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")) }]))
      .toBe(`415: pictures[1]: ${FILES_SENTENCES.onlyPictures}`);
    // GIF and WebP: on the list, and refused by the bytes as a person's are ("coming soon").
    expect(await say([{ mime: "image/gif", b64: b64(GIF) }])).toBe(`415: pictures[0]: ${FILES_SENTENCES.gifWebpComing}`);
    expect(await say([{ mime: "image/webp", b64: b64(WEBP) }])).toBe(`415: pictures[0]: ${FILES_SENTENCES.gifWebpComing}`);
    // A refusal at the second picture discards the first one this call stored: nothing ready is left behind.
    expect(await readyOf(a.agent.id)).toHaveLength(0);
  });

  it("sizes: a picture over 10 MB, and one call's pictures over 10 MB together, are 413 before a byte is decoded", async () => {
    const { roomId, a } = await scene();
    const over = "A".repeat(4 * Math.ceil((FILE_LIMITS.fileBytes + 3) / 3));
    expect((await postPictures(a.key, { roomId, body: "x", pictures: [{ mime: "image/png", b64: over }] })).text)
      .toBe(`413: pictures[0]: ${fileTooBig(FILE_LIMITS.fileBytes + 3)}`);
    const half = "A".repeat(4 * Math.ceil((FILE_LIMITS.fileBytes / 2 + 30) / 3));
    const both = await postPictures(a.key, { roomId, body: "x", pictures: [{ mime: "image/png", b64: half }, { mime: "image/png", b64: half }] });
    expect(both.text).toMatch(/^413: /);
    expect(both.text).toBe(`413: ${picturesCallTooBig(2 * (FILE_LIMITS.fileBytes / 2 + 30), FILE_LIMITS.fileBytes)}`);
    expect(await agentFiles(a.agent.id)).toHaveLength(0);
  });

  it("the big door: past its limit is 413 before the body; a big call that isn't a picture post is 413 after it", async () => {
    const { roomId, a } = await scene();
    const limit = mcpPictureBodyLimit(FILE_LIMITS.fileBytes);
    const headers = { authorization: `Bearer ${a.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" };
    const tooLong = await app.inject({ method: "POST", url: MCP_PATH, headers: { ...headers, "content-length": String(limit + 1) }, payload: "{}" });
    expect(tooLong.statusCode).toBe(413);
    expect(tooLong.json()).toEqual({ error: mcpBigBodyTooBig(limit) });
    const padded = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "post_message", arguments: { roomId, body: "x".repeat(70_000) } } });
    const notPictures = await app.inject({ method: "POST", url: MCP_PATH, headers, payload: padded });
    expect(notPictures.statusCode).toBe(413);
    expect(notPictures.json()).toEqual({ error: mcpBigOnly(false) });
  });

  it("the room's agent run: a full run refuses a picture post before a byte is stored; a picture post counts as one post", async () => {
    const { o, roomId, a } = await scene();
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 2 } })).statusCode).toBe(200);
    for (let i = 0; i < 2; i++) expect((await mcpCall(app, a.key, "post_message", { roomId, body: `words ${i}` })).isError).toBe(false);
    const held = await postPictures(a.key, { roomId, body: "and a picture", pictures: [png()] });
    expect(held.text).toMatch(new RegExp(`^429: ${WAITING_FOR_A_PERSON}`));
    expect(await agentFiles(a.agent.id)).toHaveLength(0); // refused before the upload
    // The first refusal put the room's one waiting line (as a text post's would).
    const lines = ((await o.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages.filter((m) => m.system?.kind === "agents.waiting");
    expect(lines.map((m) => m.system)).toEqual([{ kind: "agents.waiting", count: 2 }]);
    // A person posts: the run starts again. The picture post is post 1, a text post is 2, the next is held.
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "go on" })).statusCode).toBe(201);
    expect((await postPictures(a.key, { roomId, body: "the boss", pictures: [png()] })).isError).toBe(false);
    expect((await mcpCall(app, a.key, "post_message", { roomId, body: "words again" })).isError).toBe(false);
    expect((await mcpCall(app, a.key, "post_message", { roomId, body: "one too many" })).text).toMatch(new RegExp(`^429: ${WAITING_FOR_A_PERSON}`));
  });

  it("a refusal after the pictures are stored (a reply to a message that isn't there) discards them", async () => {
    const { roomId, a } = await scene();
    const r = await postPictures(a.key, { roomId, body: "x", replyTo: "00000000-0000-4000-8000-000000000000", pictures: [png(), png()] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/^400: /);
    const rows = await agentFiles(a.agent.id);
    expect(rows).toHaveLength(2);
    for (const f of rows) expect(f.state).toBe("removed");
  });

  it("readers' SEES PICTURES still holds: off is 403; downscaled reads a big painting only through its thumbB64", async () => {
    const { o, roomId, a } = await scene();
    const reader = await agentIn(o, roomId, false);
    const big = noisePng(1200, 900); // over the downscaled side (1024 px)
    const thumb = noisePng(400, 300);
    const r = await postPictures(a.key, { roomId, body: "two copies", pictures: [{ mime: "image/png", b64: b64(big) }, { mime: "image/png", b64: b64(big), thumbB64: b64(thumb) }] });
    // The thumbnail is held to a person's (a still JPEG or PNG up to 480 px, at most 96 KB): this noise one is too heavy.
    expect(r.text).toBe(`400: pictures[1]: ${FILES_SENTENCES.thumbBad}`);
    const small = Buffer.from(THUMB); // 160 x 120 JPEG, the shape of a 1200 x 900 picture
    const ok = await postPictures(a.key, { roomId, body: "two copies", pictures: [{ mime: "image/png", b64: b64(big) }, { mime: "image/png", b64: b64(big), thumbB64: b64(small) }] });
    expect(ok.isError, ok.text).toBe(false);
    const [bare, withThumb] = ok.answer!.message.attachments!.map((f) => f.id);
    expect((await viewPicture(reader.key, bare)).text).toBe(`409: ${SEES_PICTURES_SENTENCES.noSmallCopy}`);
    const v = await viewPicture(reader.key, withThumb);
    expect(v.isError, v.text).toBe(false);
    expect(v.image?.mimeType).toBe("image/jpeg");
    expect((await o.req("PUT", `agents/${reader.agent.id}/sees-pictures`, { seesPictures: "off" })).statusCode).toBe(200);
    expect((await viewPicture(reader.key, withThumb)).text).toBe(`403: ${OWNER_SWITCH_SENTENCES.seesPicturesOff}`);
  });

  it("over REST an agent still adds no picture: the start is 403 not yet (post_message's `pictures` is the one way)", async () => {
    const { roomId, a } = await scene();
    const res = await app.inject({
      method: "POST", url: `/api/v1/rooms/${roomId}/uploads`, headers: { authorization: `Bearer ${a.key}` }, payload: { size: PNG.length },
    });
    expect(res.statusCode).not.toBe(201);
    expect(await agentFiles(a.agent.id)).toHaveLength(0);
  });
});
