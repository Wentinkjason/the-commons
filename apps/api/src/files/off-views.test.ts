// What: files switched OFF after having been on (owner's decision, PLAN.md "Decided 2026-12-03 22:58" item 6, Jason TG
// 36922): every message view leaves out its pictures and removed-file stubs (`attachments` absent: the shared
// MessageView has it optional, and the web draws nothing without it), and a mention carries no `pictures` count. One
// database, three apps in turn: files on (post pictures, a stub, mentions of a person and an agent), the same database
// with files off (read every path), files on again (all of it back, the files rows never touched).
// Why: F1g made the web draw none with files off; the API still sent them on every builder (files/views.ts
// attachmentsFor ran regardless of the switch), so an agent, MCP or any other client still saw pictures and stubs.
// How to tell it works: `npm test -w apps/api -- files/off-views` (PGlite, app.inject, ws on an ephemeral port). Paths
// walked with files off: REST pages (a person and an agent), the wait, MCP read_messages and post_message, the post's
// 201 and message.created (bus, a person's socket, an agent's socket), the edit's no-op and changed answers and
// message.edited (bus, both sockets), the bell (a person's and an agent's GET /notifications, and a live
// notification.created), and an edit can't empty a pictures-only message on a hidden picture.
// What makes it stale: a new MessageView builder or a new notification carrying file facts (walk it here too), F2/F3
// (other file kinds, agents' uploads), or the switch moving off BuildAppOptions.files.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import WebSocket from "ws";
import { inArray } from "drizzle-orm";
import { SESSION_COOKIE, type CreatedAgentKey, type LiveFileView, type MessagePage, type MessageView, type NotificationsPage } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { agentFileView } from "./views.js";
import { testDb } from "../testing/db.js";
import { testFiles, uploadPicture, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";

const here = dirname(fileURLToPath(import.meta.url));
const PNG = readFileSync(join(here, "fixtures", "chrome-canvas.png"));
const THUMB = readFileSync(join(here, "fixtures", "chrome-canvas.jpg"));
const MINUTE = 60_000;

type App = ReturnType<typeof buildApp>;
let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);

/** One app on the shared database: files on (tf) or off; its own bus (an app's close closes its bus), events kept. */
function appWith(filesOn: boolean) {
  const bus = new InProcessBus();
  const events: BusEvent[] = [];
  bus.subscribe((ev) => void events.push(ev));
  const app = buildApp({ db, bus, clock, badKeyLimiter: new LoginLimiter(100_000), ...(filesOn ? { files: tf.files } : {}) });
  return { app, events };
}
/** The same person (their session is in the database) talking to another app. */
const on = (app: App, p: Person): Person => ({
  ...p,
  req: (method, url, payload) => app.inject({
    method, url: url.startsWith("/") ? url : `/api/v1/${url}`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  }),
});
const bearer = (app: App, key: string, method: "GET" | "POST", url: string) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` } });

interface Sock { ws: WebSocket; got: any[]; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }
function sock(port: number, headers: Record<string, string>): Promise<Sock> {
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

// The world made with files on, read with files off and on again.
let o: Person;
let m: Person;
let agent: CreatedAgentKey;
let roomId: string;
let head: string; // the agent's wait cursor from before the posts
let withPics: MessageView; // two pictures, mentions m (typed) and the agent (by id)
let picsOnly: MessageView; // one picture, an empty body
let withStub: MessageView; // one picture, then removed by its uploader (a stub to people)
let fileIds: string[];
let rowsBefore: string;
const snapshot = async () => JSON.stringify(await db.select().from(files).where(inArray(files.id, fileIds)).orderBy(files.id));

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
}, 60_000);
afterAll(async () => {
  await tf?.close();
  await close?.();
});

describe("files on, then off, then on again (one database)", () => {
  it("files on: pictures, a stub, and the mention's count, as F1d built them", async () => {
    const { app } = appWith(true);
    await app.ready();
    try {
      o = await person(app, "Off Owner");
      m = await person(app, "Off Member");
      roomId = await roomWith(o, [m]);
      agent = (await o.req("POST", "agents", { name: "Off Views Bot" })).json() as CreatedAgentKey;
      expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: agent.agent.id })).statusCode).toBe(201);
      head = (await bearer(app, agent.key, "GET", "messages/wait?timeout=0")).json().cursor as string;
      const pic = () => uploadPicture(app, o, roomId, PNG, { thumb: THUMB });
      const [f, g, h, k] = [await pic(), await pic(), await pic(), await pic()];
      fileIds = [f.id, g.id, h.id, k.id];
      const post = async (payload: object) => {
        const res = await o.req("POST", `rooms/${roomId}/messages`, payload);
        expect(res.statusCode, res.body).toBe(201);
        return res.json() as MessageView;
      };
      withPics = await post({ body: `@${m.name} look`, attachments: [f.id, g.id], mentions: [{ type: "agent", id: agent.agent.id }] });
      picsOnly = await post({ body: "", attachments: [h.id] });
      withStub = await post({ body: "this one goes", attachments: [k.id] });
      expect((await o.req("DELETE", `files/${k.id}`)).statusCode).toBe(204); // the uploader's removal: a stub
      const page = ((await m.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages;
      const byId = new Map(page.map((x) => [x.id, x]));
      expect(byId.get(withPics.id)!.attachments).toHaveLength(2);
      expect(byId.get(picsOnly.id)!.attachments).toHaveLength(1);
      expect(byId.get(withStub.id)!.attachments![0]).toHaveProperty("removed");
      // Every message rings (2026-12-05): the newest row is now the room's `message` line (the later posts renewed it); the
      // mention is found by its kind.
      const mention = (p: NotificationsPage) => p.notifications.find((n) => n.kind === "mention");
      expect(mention((await m.req("GET", "notifications")).json() as NotificationsPage)).toMatchObject({ kind: "mention", pictures: 2 });
      expect(mention((await bearer(app, agent.key, "GET", "notifications")).json() as NotificationsPage)).toMatchObject({ kind: "mention", pictures: 2 });
      rowsBefore = await snapshot();
    } finally {
      await app.close();
    }
  }, 60_000);

  it("files off: no view carries `attachments`, no mention carries `pictures`, on every path", async () => {
    t += MINUTE;
    const { app, events } = appWith(false);
    await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
    const port = (app.server.address() as AddressInfo).port;
    const O = on(app, o);
    const M = on(app, m);
    const noFiles = (label: string, v: unknown) => {
      expect(JSON.stringify(v), label).not.toContain("attachments");
      expect(JSON.stringify(v), label).not.toContain("pictures");
    };
    const agentSock = await sock(port, { authorization: `Bearer ${agent.key}` });
    const personSock = await sock(port, { cookie: `${SESSION_COOKIE}=${m.sid}` });
    try {
      await subscribed(agentSock, roomId);
      await subscribed(personSock, roomId);
      // REST pages: a person (the uploader and another member) and the agent.
      for (const [who, res] of [
        ["owner", await O.req("GET", `rooms/${roomId}/messages`)],
        ["member", await M.req("GET", `rooms/${roomId}/messages`)],
        ["agent", await bearer(app, agent.key, "GET", `rooms/${roomId}/messages`)],
      ] as const) {
        expect(res.statusCode, who).toBe(200);
        const ids = (res.json() as MessagePage).messages.map((x) => x.id);
        expect(ids, who).toEqual(expect.arrayContaining([withPics.id, picsOnly.id, withStub.id]));
        noFiles(`page as ${who}`, res.json());
      }
      // The wait (from before the posts), MCP's read.
      const waited = await bearer(app, agent.key, "GET", `messages/wait?timeout=0&cursor=${encodeURIComponent(head)}`);
      expect(waited.statusCode, waited.body).toBe(200);
      expect(waited.json().messages.map((x: MessageView) => x.id)).toEqual(expect.arrayContaining([withPics.id, picsOnly.id, withStub.id]));
      noFiles("the wait", waited.json());
      const read = await mcpCall(app, agent.key, "read_messages", { roomId });
      expect(read.isError, read.text).toBe(false);
      expect(JSON.parse(read.text).messages.length).toBeGreaterThanOrEqual(3);
      noFiles("MCP read_messages", read.text);
      // The bell: the person's and the agent's mention of the message with two pictures.
      const bell = (await M.req("GET", "notifications")).json() as NotificationsPage;
      expect(bell.notifications.find((n) => n.kind === "mention")).toMatchObject({ kind: "mention", messageId: withPics.id });
      noFiles("the person's bell", bell);
      const agentBell = (await bearer(app, agent.key, "GET", "notifications")).json() as NotificationsPage;
      expect(agentBell.notifications.find((n) => n.kind === "mention")).toMatchObject({ kind: "mention", messageId: withPics.id });
      // The room line, with files off, carries no `pictures` either (noFiles above read the whole bell).
      expect(bell.notifications.find((n) => n.kind === "message")).toBeDefined();
      noFiles("the agent's bell", agentBell);
      // Edits: the no-op answer, then a changed body (answer and message.edited on the bus and both sockets).
      const same = await O.req("PATCH", `messages/${withPics.id}`, { body: withPics.body });
      expect(same.statusCode, same.body).toBe(200);
      noFiles("the no-op edit's answer", same.json());
      events.length = 0;
      const edited = await O.req("PATCH", `messages/${withPics.id}`, { body: "look again" });
      expect(edited.statusCode, edited.body).toBe(200);
      expect(edited.json().body).toBe("look again");
      noFiles("the edit's answer", edited.json());
      noFiles("message.edited on the bus", events.find((e) => e.event === "message.edited"));
      noFiles("message.edited to a person", await personSock.next((x) => x.event === "message.edited" && x.data.id === withPics.id));
      noFiles("message.edited to an agent", await agentSock.next((x) => x.event === "message.edited" && x.data.id === withPics.id));
      const stubEdit = await O.req("PATCH", `messages/${withStub.id}`, { body: "this one went" });
      expect(stubEdit.statusCode, stubEdit.body).toBe(200);
      noFiles("the stub message's edit", stubEdit.json());
      noFiles("its message.edited to a person", await personSock.next((x) => x.event === "message.edited" && x.data.id === withStub.id));
      // A hidden picture no longer lets a body be empty: an edit to "" is the empty-message 400.
      expect((await O.req("PATCH", `messages/${picsOnly.id}`, { body: "" })).json()).toEqual({ error: "Message is empty (delete it instead)" });
      // A post (the person's 201, message.created everywhere, the live mention to m) and MCP's post_message.
      events.length = 0;
      const posted = await O.req("POST", `rooms/${roomId}/messages`, { body: `@${m.name} files are off` });
      expect(posted.statusCode, posted.body).toBe(201);
      noFiles("the post's 201", posted.json());
      noFiles("message.created on the bus", events.find((e) => e.event === "message.created"));
      noFiles("message.created to a person", await personSock.next((x) => x.event === "message.created" && x.data.id === posted.json().id));
      noFiles("message.created to an agent", await agentSock.next((x) => x.event === "message.created" && x.data.id === posted.json().id));
      noFiles("notification.created to a person", await personSock.next((x) => x.event === "notification.created" && x.data.messageId === posted.json().id));
      const mcpPost = await mcpCall(app, agent.key, "post_message", { roomId, body: "agent here" });
      expect(mcpPost.isError, mcpPost.text).toBe(false);
      noFiles("MCP post_message", mcpPost.text);
      // Still the unknown field with files off.
      expect((await O.req("POST", `rooms/${roomId}/messages`, { body: "x", attachments: [fileIds[0]] })).json()).toEqual({ error: "Unknown field: attachments" });
      // Nothing above touched a files row.
      expect(await snapshot()).toBe(rowsBefore);
    } finally {
      agentSock.ws.close();
      personSock.ws.close();
      await app.close();
    }
  }, 60_000);

  it("files on again: the same pictures, the stub and the count are back", async () => {
    t += MINUTE;
    const { app } = appWith(true);
    await app.ready();
    try {
      const M = on(app, m);
      const page = ((await M.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages;
      const byId = new Map(page.map((x) => [x.id, x]));
      expect(byId.get(withPics.id)!.attachments).toEqual(withPics.attachments);
      expect(byId.get(picsOnly.id)!.attachments).toEqual(picsOnly.attachments);
      expect(byId.get(withStub.id)!.attachments![0]).toMatchObject({ id: fileIds[3], removed: { by: "uploader" } });
      const agentPage = ((await bearer(app, agent.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages;
      expect(agentPage.find((x) => x.id === withPics.id)!.attachments).toEqual(withPics.attachments!.map((v) => agentFileView(v as LiveFileView)));
      const bell = ((await M.req("GET", "notifications")).json() as NotificationsPage).notifications.find((n) => n.messageId === withPics.id);
      expect(bell).toMatchObject({ kind: "mention", pictures: 2 });
      expect(await snapshot()).toBe(rowsBefore);
    } finally {
      await app.close();
    }
  }, 60_000);
});
