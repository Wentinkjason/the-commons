// What: UPLOADS-SPEC F1d, files/attach.test.ts: attaching files to a message through the app (PGlite, files on in one
// temp folder, a real listening port for the sockets): each case of the one attach 400, the 11th id, the shape 400s, a
// message of pictures only, the exact key sets of a person's FileView, a pending view and a stub (for each reader), every
// MessageView builder carrying `attachments` (the 201, message.created, both editMessage answers, message.edited, a page,
// MCP's read) and an agent's cut in each of those (its page, the wait, MCP, its socket), a cancel landing between upload
// and attach, the room's switch at attach, the bell's `pictures`, the description window by the clock and `file.updated`
// reaching people and no agent socket, a deleted message taking its files with it.
// Why: the spec's test list for files/attach.test.ts; rule 9 (an agent reads {id, kind, size} and nothing else).
// How to tell it works: `npm test -w apps/api -- files/attach`. Broken by hand when written (2026-12-03): the uploader
// check removed from files/attach.ts lockAttachments ("someone else's" passes), the hub's cut removed (the agent's socket
// test sees a full FileView).
// What makes it stale: F1e (removal through DELETE /files/:id instead of the database here; a restore's event), F3
// (agents attach and read file events), F4 (comments take attachments).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.setConfig({ testTimeout: 30_000 }); // whole uploads through the app; past the 5 s default under a full suite's load
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { and, eq } from "drizzle-orm";
import {
  FILES_SENTENCES as S, OWNER_SWITCH_SENTENCES, fileNameOf, SESSION_COOKIE, attachmentNotYours, type CreatedAgentKey, type FileView, type LiveFileView,
  type MessagePage, type MessageView, type NotificationsPage,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files, rooms } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { racingCtx } from "../testing/race.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { AgentLimits } from "../core/limits.js";
import { postMessage } from "../chat/service.js";
import type { Ctx } from "../core/common.js";
import { fileKeys } from "./store.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png")); // 160 x 120
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg")); // 160 x 120
const MINUTE = 60_000;

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let port: number;
const bus = new InProcessBus();
const events: BusEvent[] = [];
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  bus.subscribe((ev) => void events.push(ev));
  app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

let n = 0;
/** Each test moves the clock a minute on, so nobody meets the 30-starts-a-minute window. */
const tick = () => { t += MINUTE; };
const post = (p: Person, roomId: string, payload: Record<string, unknown>) => p.req("POST", `rooms/${roomId}/messages`, payload);
const bearer = (key: string, method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) => app.inject({
  method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}),
});
const sorted = (o: object) => Object.keys(o).sort();
const pic = (p: Person, roomId: string, opts: { thumb?: Buffer; alt?: string } = {}) => uploadPicture(app, p, roomId, PNG, { thumb: THUMB, ...opts });
async function agentIn(o: Person, roomId: string): Promise<CreatedAgentKey> {
  const a = (await o.req("POST", "agents", { name: `Attach Bot ${++n}` })).json() as CreatedAgentKey;
  const res = await o.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(res.statusCode, res.body).toBe(201);
  return a;
}

interface Sock { ws: WebSocket; got: any[]; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }
function sock(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const got: any[] = [];
    ws.on("message", (raw) => got.push(JSON.parse(raw.toString())));
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, got,
      next: async (p, ms = 3000) => {
        const until = Date.now() + ms;
        while (Date.now() < until) {
          const hit = got.find(p);
          if (hit) return hit;
          await new Promise((r) => setTimeout(r, 10));
        }
        throw new Error("timed out waiting for a frame");
      },
    }));
  });
}
async function subscribed(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && m.roomIds?.includes(roomId));
}

describe("POST /rooms/:id/messages with attachments", () => {
  it("each case of the one 400 (unknown, malformed, someone else's, another room's, unfinished, removed, expired, held, attached, twice)", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const other = await roomWith(o, []);
    const good = await pic(o, roomId);
    const theirs = await pic(m, roomId);
    const elsewhere = await pic(o, other);
    const unfinished = (await o.req("POST", `rooms/${roomId}/uploads`, { size: PNG.length })).json().id as string;
    const discarded = await pic(o, roomId);
    expect((await o.req("DELETE", `uploads/${discarded.id}`)).statusCode).toBe(204);
    const expired = await pic(o, roomId);
    await db.update(files).set({ state: "removed", removedHow: "expired", removedAt: clock(), purgeAt: clock() }).where(eq(files.id, expired.id));
    const held = await pic(o, roomId);
    await db.update(files).set({ heldAt: clock() }).where(eq(files.id, held.id));
    const attached = await pic(o, roomId);
    expect((await post(o, roomId, { body: "first", attachments: [attached.id] })).statusCode).toBe(201);
    const cases: [string, unknown[], number][] = [
      ["unknown", ["00000000-0000-4000-8000-00000000abcd"], 0], ["malformed", ["nope"], 0], ["someone else's", [theirs.id], 0],
      ["another room's", [elsewhere.id], 0], ["unfinished", [unfinished], 0], ["removed", [discarded.id], 0],
      ["expired", [expired.id], 0], ["held", [held.id], 0], ["already attached", [attached.id], 0],
      ["listed twice", [good.id, good.id.toUpperCase()], 1], ["good then bad", [good.id, theirs.id], 1],
    ];
    for (const [label, ids, i] of cases) {
      const res = await post(o, roomId, { body: label, attachments: ids });
      expect(res.statusCode, `${label}: ${res.body}`).toBe(400);
      expect(res.json(), label).toEqual({ error: attachmentNotYours(i) });
    }
    // Nothing was stored by a refused post: the good file is still mine, pending, and the room has one message.
    expect((await o.req("GET", `files/${good.id}`)).json()).toMatchObject({ id: good.id, pending: true });
    expect(((await o.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages).toHaveLength(1);
  });

  it("the shape: not a list or not all strings is the shape 400; an 11th id is the count 400; an empty list is none", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    for (const bad of ["x", [1], [null], { id: "x" }]) {
      const res = await post(o, roomId, { body: "hi", attachments: bad });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json()).toEqual({ error: S.attachmentsShape });
    }
    const eleven = Array.from({ length: 11 }, (_, i) => `00000000-0000-4000-8000-0000000000${String(i).padStart(2, "0")}`);
    expect((await post(o, roomId, { body: "hi", attachments: eleven })).json()).toEqual({ error: S.attachmentsMax });
    const none = await post(o, roomId, { body: "hi", attachments: [] });
    expect(none.statusCode).toBe(201);
    expect(none.json().attachments).toBeUndefined();
  });

  it("ten pictures in one message, in list order; pictures only with an empty body is 201; neither is 400", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const ten: LiveFileView[] = [];
    for (let i = 0; i < 10; i++) {
      if (i === 5) tick(); // the 30-starts-a-minute window is not what this test is about
      ten.push(await pic(o, roomId));
    }
    const order = [...ten].reverse().map((f) => f.id);
    const res = await post(o, roomId, { body: "   ", attachments: order });
    expect(res.statusCode, res.body).toBe(201);
    expect(res.json().body).toBe("");
    expect((res.json().attachments as FileView[]).map((f) => f.id)).toEqual(order);
    const rows = await db.select({ id: files.id, position: files.position }).from(files).where(eq(files.unitId, res.json().id));
    for (const r of rows) expect(r.position).toBe(order.indexOf(r.id));
    const neither = await post(o, roomId, { body: "", attachments: [] });
    expect(neither.statusCode).toBe(400);
    expect(neither.json()).toEqual({ error: "Message is empty" });
    // file.attach per file, ids only.
    const audits = await db.select({ target: auditLog.target }).from(auditLog).where(eq(auditLog.action, "file.attach"));
    for (const id of order) expect(audits.map((a) => a.target)).toContain(`file:${id}:message:${res.json().id}`);
  });

  it("an agent's attachments meet the one 400 (it has no files); a room whose switch changed since the upload is the start's 403", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const a = await agentIn(o, roomId);
    const mine = await pic(m, roomId);
    // YOUR AGENTS (2026-12-08, decision c): its owner's PICTURES switch first (off by default: 403, the same for any id).
    const switchOff = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "look", attachments: [mine.id] });
    expect(switchOff.statusCode, switchOff.body).toBe(403);
    expect(switchOff.json()).toEqual({ error: OWNER_SWITCH_SENTENCES.picturesOff });
    expect((await o.req("PUT", `agents/${a.agent.id}/pictures`, { pictures: true })).statusCode).toBe(200);
    const byAgent = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "look", attachments: [mine.id] });
    expect(byAgent.statusCode, byAgent.body).toBe(400);
    expect(byAgent.json()).toEqual({ error: attachmentNotYours(0) });
    await db.update(rooms).set({ settings: { files: { who: "mods" } } }).where(eq(rooms.id, roomId));
    expect((await post(m, roomId, { body: "x", attachments: [mine.id] })).json()).toEqual({ error: S.modsOnly });
    await db.update(rooms).set({ settings: { files: { who: "off" } } }).where(eq(rooms.id, roomId));
    const off = await post(m, roomId, { body: "x", attachments: [mine.id] });
    expect(off.statusCode).toBe(403);
    expect(off.json()).toEqual({ error: S.roomOff });
    expect((await post(m, roomId, { body: "words still work" })).statusCode).toBe(201);
  });

  it("a cancel landing between upload and attach (testing/race.ts) is the 400, never an attachment to a discarded file", async () => {
    tick();
    const o = await person(app);
    const roomId = await roomWith(o, []);
    const f = await pic(o, roomId);
    const ctx = {
      ...racingCtx(db, bus, () => o.req("DELETE", `uploads/${f.id}`)), names: { ready: true }, limits: new AgentLimits(), now: clock,
      files: app.filesRuntime,
    } as unknown as Ctx;
    await expect(postMessage(ctx, { type: "user", id: o.id }, roomId, { body: "late", attachments: [f.id] }, {}))
      .rejects.toMatchObject({ status: 400, message: attachmentNotYours(0) });
    const [row] = await db.select().from(files).where(eq(files.id, f.id));
    expect(row.state).toBe("removed");
    expect(row.unitId).toBeNull();
  });
});

describe("the views", () => {
  it("exact key sets: a person's FileView, a pending view, and a stub as each reader reads it", async () => {
    tick();
    const o = await person(app);
    const mod = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [mod, m]);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${mod.id}`, { role: "mod" })).statusCode).toBe(200);
    const pending = await pic(m, roomId, { alt: "a sketch" });
    expect(sorted(pending)).toEqual(["alt", "createdAt", "expiresAt", "height", "id", "kind", "pending", "roomId", "size", "thumb", "uploader", "width"]);
    expect(sorted((await m.req("GET", `files/${pending.id}`)).json())).toEqual(sorted(pending));
    const msg = (await post(m, roomId, { body: "see", attachments: [pending.id] })).json() as MessageView;
    const live = (await o.req("GET", `files/${pending.id}`)).json() as LiveFileView;
    expect(sorted(live)).toEqual(["alt", "createdAt", "height", "id", "kind", "roomId", "size", "thumb", "uploader", "width"]);
    expect(live).toEqual({
      id: pending.id, roomId, kind: "image", size: pending.size, width: 160, height: 120, alt: "a sketch",
      thumb: pending.thumb, uploader: { type: "user", id: m.id }, createdAt: pending.createdAt,
    });
    expect(msg.attachments).toEqual([live]);
    // A mod removed it (F1e writes these columns; here the database does): the stub for each reader.
    const until = new Date(t + 60 * MINUTE);
    await db.update(files).set({
      state: "removed", removedAt: clock(), removedByType: "user", removedById: mod.id, removedHow: "mod", removeReason: "off topic",
      restoreUntil: until, purgeAt: until,
    }).where(eq(files.id, pending.id));
    const stubFor = async (p: Person) => (await p.req("GET", `files/${pending.id}`)).json();
    const at = clock().toISOString();
    expect(await stubFor(mod)).toEqual({ id: pending.id, roomId, removed: { by: "mod", at, canRestore: true, restoreUntil: until.toISOString(), reason: "off topic" } });
    expect(await stubFor(o)).toEqual({ id: pending.id, roomId, removed: { by: "mod", at, canRestore: true, restoreUntil: until.toISOString(), reason: "off topic" } });
    expect(await stubFor(m)).toEqual({ id: pending.id, roomId, removed: { by: "mod", at, canRestore: false, reason: "off topic" } });
    const plain = await person(app);
    const inv = (await o.req("POST", `rooms/${roomId}/invites`, {})).json().code as string;
    await plain.req("POST", `invites/${inv}/accept`);
    expect(await stubFor(plain)).toEqual({ id: pending.id, roomId, removed: { by: "mod", at, canRestore: false } });
    // In the message, as a page shows it to each reader, and nothing of the file beside the stub.
    const page = (await plain.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(page.messages.find((x) => x.id === msg.id)!.attachments).toEqual([{ id: pending.id, roomId, removed: { by: "mod", at, canRestore: false } }]);
    // An hour later nobody may undo it any more.
    t += 61 * MINUTE;
    expect((await stubFor(mod)).removed.canRestore).toBe(false);
    // A hold reads as the admin's, with no reason (nobody but the admin is told of a hold).
    await db.update(files).set({ state: "ready", removedAt: null, removedByType: null, removedById: null, removedHow: null, removeReason: null, restoreUntil: null, purgeAt: null, heldAt: clock() }).where(eq(files.id, pending.id));
    expect(await stubFor(m)).toEqual({ id: pending.id, roomId, removed: { by: "admin", at: clock().toISOString(), canRestore: false } });
  });

  it("every builder carries attachments: the 201, message.created, a page, both edit answers, message.edited; an agent's cut everywhere", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const a = await agentIn(o, roomId);
    const agentSock = await sock({ authorization: `Bearer ${a.key}` });
    const personSock = await sock({ cookie: `${SESSION_COOKIE}=${m.sid}` });
    await subscribed(agentSock, roomId);
    await subscribed(personSock, roomId);
    const head = (await bearer(a.key, "GET", "messages/wait?timeout=0")).json().cursor as string;
    const f = await pic(o, roomId);
    const g = await pic(o, roomId);
    events.length = 0;
    const res = await post(o, roomId, { body: "two", attachments: [f.id, g.id] });
    expect(res.statusCode).toBe(201);
    const msg = res.json() as MessageView;
    const people = [f.id, g.id].map((id) => ({ ...(id === f.id ? f : g), pending: undefined, expiresAt: undefined }))
      .map((v) => JSON.parse(JSON.stringify(v)));
    // SEES PICTURES (2026-12-10): the stub joined {id, kind, size}: the site's name and the pixel size (no alt here).
    const cut = [f, g].map((v) => ({ id: v.id, kind: "image", size: v.size, name: fileNameOf(v.id), width: 160, height: 120 }));
    expect(msg.attachments).toEqual(people);
    const created = events.find((e) => e.event === "message.created")!;
    expect((created.data as MessageView).attachments).toEqual(people);
    expect(((await m.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages[0].attachments).toEqual(people);
    expect((await personSock.next((x) => x.event === "message.created" && x.data.id === msg.id)).data.attachments).toEqual(people);
    // The agent: its page, the wait, MCP's read, its socket: the stub and nothing else.
    expect(((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages[0].attachments).toEqual(cut);
    const waited = (await bearer(a.key, "GET", `messages/wait?timeout=0&cursor=${encodeURIComponent(head)}`)).json();
    expect(waited.messages.find((x: MessageView) => x.id === msg.id).attachments).toEqual(cut);
    const mcp = await mcpCall(app, a.key, "read_messages", { roomId });
    expect(mcp.isError, mcp.text).toBe(false);
    expect(JSON.parse(mcp.text).messages[0].attachments).toEqual(cut);
    expect((await agentSock.next((x) => x.event === "message.created" && x.data.id === msg.id)).data.attachments).toEqual(cut);
    // Edits: the no-op answer, the changed answer and message.edited; an edit may empty the body while a file is live.
    const same = await o.req("PATCH", `messages/${msg.id}`, { body: "two" });
    expect(same.json().attachments).toEqual(people);
    events.length = 0;
    const emptied = await o.req("PATCH", `messages/${msg.id}`, { body: "" });
    expect(emptied.statusCode, emptied.body).toBe(200);
    expect(emptied.json()).toMatchObject({ body: "", attachments: people });
    expect((events.find((e) => e.event === "message.edited")!.data as MessageView).attachments).toEqual(people);
    expect((await agentSock.next((x) => x.event === "message.edited" && x.data.id === msg.id)).data.attachments).toEqual(cut);
    expect((await o.req("PATCH", `messages/${msg.id}`, { body: "x", attachments: [] })).json()).toEqual({ error: "Unknown field: attachments" });
    // A removed file is a stub to people and is left out for the agent; with none left the agent's copy has none.
    await db.update(files).set({ state: "removed", removedAt: clock(), removedByType: "user", removedById: o.id, removedHow: "uploader", restoreUntil: new Date(t + 60 * MINUTE), purgeAt: new Date(t + 60 * MINUTE) }).where(eq(files.id, g.id));
    expect(((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages[0].attachments).toEqual([cut[0]]);
    await db.update(files).set({ state: "removed", removedAt: clock(), removedByType: "user", removedById: o.id, removedHow: "uploader" }).where(eq(files.id, f.id));
    const agentPage = ((await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages[0];
    expect(agentPage.attachments).toBeUndefined();
    const edited = await o.req("PATCH", `messages/${msg.id}`, { body: "now with words" });
    expect(edited.json().attachments.map((x: FileView) => sorted(x))).toEqual([["id", "removed", "roomId"], ["id", "removed", "roomId"]]);
    expect((await agentSock.next((x) => x.event === "message.edited" && x.data.body === "now with words")).data.attachments).toBeUndefined();
    // With no live file left, the body can't be emptied again.
    expect((await o.req("PATCH", `messages/${msg.id}`, { body: "" })).json()).toEqual({ error: "Message is empty (delete it instead)" });
    // Nothing a view must not carry, anywhere above.
    const all = JSON.stringify([msg, created, events, agentSock.got, personSock.got]);
    for (const secret of ["sha256", "storage", "declared", "mime", "owner_user", "received", "held"]) expect(all).not.toContain(secret);
    agentSock.ws.close();
    personSock.ws.close();
  });

  it("the bell: a mention of a message with pictures counts them while the reader may open it, and not after they leave", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const ids = [(await pic(o, roomId)).id, (await pic(o, roomId)).id];
    expect((await post(o, roomId, { body: `@${m.name} look`, attachments: ids })).statusCode).toBe(201);
    const bell = async () => ((await m.req("GET", "notifications")).json() as NotificationsPage).notifications[0];
    expect(await bell()).toMatchObject({ kind: "mention", pictures: 2 });
    expect(Object.keys(await bell())).not.toContain("fileId");
    expect((await m.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const after = await bell();
    expect(after.closed).toBe(true);
    expect(after.pictures).toBeUndefined();
  });
});

describe("PATCH /files/:id (the description)", () => {
  it("the uploader only, while unattached and for 15 minutes after attaching, by the clock; file.updated to people only", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const a = await agentIn(o, roomId);
    const agentSock = await sock({ authorization: `Bearer ${a.key}` });
    const personSock = await sock({ cookie: `${SESSION_COOKIE}=${m.sid}` });
    await subscribed(agentSock, roomId);
    await subscribed(personSock, roomId);
    const f = await pic(o, roomId);
    const alts = async () => (await db.select({ action: auditLog.action }).from(auditLog).where(and(eq(auditLog.action, "file.alt"), eq(auditLog.target, `file:${f.id}`)))).length;
    events.length = 0;
    const first = await o.req("PATCH", `files/${f.id}`, { alt: "  a plan  " });
    expect(first.statusCode, first.body).toBe(200);
    expect(first.json()).toMatchObject({ id: f.id, alt: "a plan", pending: true });
    expect(await alts()).toBe(1);
    expect(events.filter((e) => e.event === "file.updated")).toEqual([]); // unattached: nothing is sent
    expect((await o.req("PATCH", `files/${f.id}`, { alt: "a plan" })).statusCode).toBe(200);
    expect(await alts()).toBe(1); // same value: no audit row
    // Refusals.
    expect((await o.req("PATCH", `files/${f.id}`, {})).json()).toEqual({ error: "alt is required" });
    expect((await o.req("PATCH", `files/${f.id}`, { alt: "x".repeat(501) })).json()).toEqual({ error: S.altTooLong });
    expect((await o.req("PATCH", `files/${f.id}`, { alt: "x", name: "y" })).statusCode).toBe(400);
    expect((await m.req("PATCH", `files/${f.id}`, { alt: "mine now" })).json()).toEqual({ error: S.fileNotFound }); // not visible to m yet
    const msg = (await post(o, roomId, { body: "plan", attachments: [f.id] })).json() as MessageView;
    const other = await m.req("PATCH", `files/${f.id}`, { alt: "mine now" });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toEqual({ error: S.onlyUploaderDescribes });
    t += 15 * MINUTE;
    events.length = 0;
    const late = await o.req("PATCH", `files/${f.id}`, { alt: "the plan" });
    expect(late.statusCode, late.body).toBe(200);
    expect(late.json()).toEqual(expect.objectContaining({ alt: "the plan" }));
    expect(late.json().pending).toBeUndefined();
    const updated = { roomId, fileId: f.id, unit: { type: "message", id: msg.id }, alt: "the plan" };
    expect(events.filter((e) => e.event === "file.updated").map((e) => e.data)).toEqual([updated]);
    expect((await personSock.next((x) => x.event === "file.updated")).data).toEqual(updated);
    const cleared = await o.req("PATCH", `files/${f.id}`, { alt: "" });
    expect(cleared.json().alt).toBeUndefined();
    expect((await personSock.next((x) => x.event === "file.updated" && !("alt" in x.data))).data).toEqual({ roomId, fileId: f.id, unit: { type: "message", id: msg.id } });
    t += 1;
    const closed = await o.req("PATCH", `files/${f.id}`, { alt: "too late" });
    expect(closed.statusCode).toBe(409);
    expect(closed.json()).toEqual({ error: S.describeWindow });
    expect(await alts()).toBe(3);
    await new Promise((r) => setTimeout(r, 100));
    expect(agentSock.got.some((x) => x.event === "file.updated")).toBe(false);
    agentSock.ws.close();
    personSock.ws.close();
  });
});

describe("DELETE /messages/:id takes its files with it", () => {
  it("removed (how message, purge due now, no undo) in the delete's transaction; the marker after; every door 404 at once", async () => {
    tick();
    const o = await person(app);
    const m = await person(app);
    const roomId = await roomWith(o, [m]);
    const f = await pic(o, roomId);
    const msg = (await post(o, roomId, { body: "soon gone", attachments: [f.id] })).json() as MessageView;
    expect((await m.req("GET", `files/${f.id}/content`)).statusCode).toBe(200);
    expect((await m.req("DELETE", `messages/${msg.id}`)).statusCode).toBe(403); // a member can't delete o's message
    expect((await o.req("DELETE", `messages/${msg.id}`)).statusCode).toBe(204);
    const [row] = await db.select().from(files).where(eq(files.id, f.id));
    expect(row).toMatchObject({ state: "removed", removedHow: "message", removedById: o.id, restoreUntil: null });
    expect(row.purgeAt!.getTime()).toBe(t);
    expect(await tf.store.exists(fileKeys(f.id).gone)).toBe(true);
    for (const path of [`files/${f.id}`, `files/${f.id}/content`, `files/${f.id}/thumb`]) {
      for (const who of [o, m]) {
        const res = await who.req("GET", path);
        expect(res.statusCode, path).toBe(404);
        expect(res.json()).toEqual({ error: S.fileNotFound });
      }
    }
    const page = (await m.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(page.messages[0]).toMatchObject({ id: msg.id, deleted: true });
    expect(page.messages[0].attachments).toBeUndefined();
  });
});
