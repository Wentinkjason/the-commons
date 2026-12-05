// What: the owner's call of 2026-12-02 (TG 36722, "Keep it"): a mod's hide STORES its reason (messages.hidden_reason),
// and the room's owner and mods, people only, read it: on their pages, the hide's own answer, the hide's message.edited
// to their sockets, a hidden line's history, and the room's audit (both lists; `?kind=moderation` now lists hides).
// Nobody else ever receives it: a plain member, the line's author, an agent (REST page, socket, wait, MCP read_messages
// and wait_for_messages), the event's own data on the bus. Plus: a repeat keeps the first reason; a line hidden with no
// stored reason (before this change) shows none anywhere; a mod made a member stops reading it; a deleted room still
// refuses every door; the column's CHECK holds a reason to a hidden line.
// Why: the reason is what a mod wrote to the room's owner and fellow mods about someone's line; the line's author reads
// "(hidden by a mod)" as before (the person acted on reads the role, never a name, and nothing more).
// How to tell it works: `npm test -w apps/api -- hide-reason` (real sockets on port 0, in-memory PGlite).
// What makes it stale: a new door that reads messages (pages, events, MCP tools: add it to the "never" list here), a web
// HIDE control, agents made room mods (they still never read a reason: the readers are people).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { and, eq } from "drizzle-orm";
import {
  HIDDEN_LINE_BODY, SESSION_COOKIE, type Actor, type AuditPage, type CreatedAgentKey, type MessageHistory, type MessagePage, type MessageView,
  type StoredSystemLine, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { AgentLimits } from "../core/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, isMessageMeta, type BusEvent, type BusMeta } from "../live/bus.js";
import { audit, type Ctx } from "../core/common.js";
import { postSystemLine } from "./system-lines.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let ctx: Ctx;
const bus = new InProcessBus();
const limits = new AgentLimits();
const published: { ev: BusEvent; meta?: BusMeta }[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, agentLimits: limits, badKeyLimiter: new LoginLimiter(100_000) });
  ctx = { db, bus, names: { ready: true }, limits, now: () => new Date() };
  bus.subscribe((ev, meta) => void published.push({ ev, meta }));
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const B = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";
/** The reason as typed (spaces and a newline around it, HTML-looking text inside) and as stored (trimmed). */
const TYPED = "  Spoiler <b>ending</b> ZQX-REASON\n";
const REASON = "Spoiler <b>ending</b> ZQX-REASON";
const MARK = "ZQX-REASON";

interface Sock { ws: WebSocket; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; received: any[]; raw: string[] }

function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const raw: string[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      raw.push(data.toString());
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received, raw,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
          const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const personSocket = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}

const bearer = (key: string, method: "GET" | "POST", u: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Reason Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  const p = await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "full" });
  expect(p.statusCode, p.body).toBe(200);
  return a;
}

async function line(roomId: string, actor: Actor, system: StoredSystemLine): Promise<MessageView> {
  const v = await postSystemLine(ctx, { roomId, actor, system });
  expect(v, JSON.stringify(system)).not.toBeNull();
  return v!;
}

const me = (p: Person): Actor => ({ type: "user", id: p.id });
const pageRes = (p: Person, roomId: string) => p.req("GET", `rooms/${roomId}/messages?limit=100`);
const lineIn = (page: MessagePage, id: string) => page.messages.find((m) => m.id === id);

/** Owner O, mod M, member P (the author of the line), member Q (a bystander), and O's agent A (full scope). */
async function scene() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Author"));
  const q = await person(app, unique("Bystander"));
  const name = unique("reasons");
  const roomId = await roomWith(o, [m, p, q], name);
  const role = await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" });
  expect(role.statusCode, role.body).toBe(200);
  const a = await agentIn(o, roomId);
  return { o, m, p, q, a, roomId, name };
}

describe("a hide's reason: stored, read by the room's owner and mods only (owner's call TG 36722)", () => {
  it("stored trimmed on the line; the mod's answer, the owner's and the mod's pages carry it; the audit row stays ids only", async () => {
    const { o, m, p, q, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    const res = await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED });
    expect(res.statusCode, res.body).toBe(200);
    const hidden = { ...v, body: HIDDEN_LINE_BODY, system: { kind: "hidden" }, hidden: true };
    expect(res.json()).toEqual({ ...hidden, hiddenReason: REASON });
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.hiddenReason, row.hiddenById, row.body]).toEqual([REASON, m.id, "board created"]);
    for (const who of [o, m]) expect(lineIn((await pageRes(who, roomId)).json(), v.id), who.name).toEqual({ ...hidden, hiddenReason: REASON });
    for (const who of [p, q]) {
      const r = await pageRes(who, roomId);
      expect(lineIn(r.json(), v.id), who.name).toEqual(hidden);
      expect(r.body, who.name).not.toContain(MARK);
    }
    const [row2] = await db.select().from(auditLog).where(and(eq(auditLog.action, "message.hide"), eq(auditLog.target, `message:${v.id}`)));
    expect(row2).toMatchObject({ actorType: "user", actorId: m.id, roomId });
    expect(JSON.stringify(row2)).not.toContain(MARK); // the audit row points at the line; the reason lives once, on it
  });

  it("history: the owner and mods read it; a member is 403 as before and never sees it", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "card.created", boardId: B, cardId: C, cardNumber: 4 });
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    for (const who of [o, m]) {
      const h = (await who.req("GET", `messages/${v.id}/history`)).json() as MessageHistory;
      expect(h, who.name).toMatchObject({ hidden: true, system: { kind: "hidden" }, body: HIDDEN_LINE_BODY, hiddenReason: REASON });
    }
    const mine = await p.req("GET", `messages/${v.id}/history`);
    expect(mine.statusCode).toBe(403);
    expect(mine.body).not.toContain(MARK);
  });

  it("the audit: both lists carry it on the message.hide row (?kind=moderation now lists hides), owner and mods only", async () => {
    const { o, m, p, a, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    for (const who of [o, m]) {
      for (const url of [`rooms/${roomId}/audit?kind=moderation`, `rooms/${roomId}/audit`]) {
        const r = await who.req("GET", url);
        expect(r.statusCode, `${who.name} ${url}: ${r.body}`).toBe(200);
        const rows = (r.json() as AuditPage).entries.filter((e) => e.action === "message.hide");
        expect(rows, `${who.name} ${url}`).toHaveLength(1);
        // "hidden by <name>: <reason>": the mod's name (the actor) and the reason.
        expect(rows[0]).toMatchObject({ target: `message:${v.id}`, actor: { type: "user", id: m.id, name: m.name }, reason: REASON });
      }
    }
    for (const url of [`rooms/${roomId}/audit?kind=moderation`, `rooms/${roomId}/audit`]) {
      const member = await p.req("GET", url);
      expect(member.statusCode, url).toBe(403);
      expect(member.body).not.toContain(MARK);
      const agent = await bearer(a.key, "GET", url);
      expect(agent.statusCode, url).toBe(403);
      expect(agent.body).not.toContain(MARK);
    }
  });

  it("never reaches an agent: its REST page, the wait, MCP read_messages and wait_for_messages show the hidden view only", async () => {
    const { m, p, a, roomId } = await scene();
    const head = ((await bearer(a.key, "GET", `messages/wait?roomIds=${roomId}`)).json() as WaitResult).cursor;
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    const hidden = { ...v, body: HIDDEN_LINE_BODY, system: { kind: "hidden" }, hidden: true };
    const rest = await bearer(a.key, "GET", `rooms/${roomId}/messages?limit=100`);
    expect(lineIn(rest.json(), v.id)).toEqual(hidden);
    expect(rest.body).not.toContain(MARK);
    const waited = await bearer(a.key, "GET", `messages/wait?cursor=${encodeURIComponent(head)}&timeout=0&roomIds=${roomId}`);
    expect((waited.json() as WaitResult).messages.find((x) => x.id === v.id)).toEqual(hidden);
    expect(waited.body).not.toContain(MARK);
    const read = await mcpCall(app, a.key, "read_messages", { roomId, limit: 50 });
    expect(read.isError, read.text).toBe(false);
    expect(lineIn(JSON.parse(read.text), v.id)).toEqual(hidden);
    expect(read.text).not.toContain(MARK);
    const mw = await mcpCall(app, a.key, "wait_for_messages", { cursor: head, timeoutSec: 0, roomIds: [roomId] });
    expect(mw.isError, mw.text).toBe(false);
    expect((JSON.parse(mw.text) as WaitResult).messages.find((x) => x.id === v.id)).toEqual(hidden);
    expect(mw.text).not.toContain(MARK);
    // And the agent's own history and hide doors stay shut (people only), saying nothing of the reason.
    for (const [method, url, body] of [["GET", `messages/${v.id}/history`], ["POST", `messages/${v.id}/hide`, { reason: "again please" }]] as const) {
      const r = await bearer(a.key, method, url, body);
      expect(r.statusCode, `${method} ${url}`).toBe(403);
      expect(r.body).not.toContain(MARK);
    }
  });

  it("sockets: the owner's and the mod's message.edited carry it; the author's, a member's and the agent's never do", async () => {
    const { o, m, p, q, a, roomId } = await scene();
    const socks = { o: await personSocket(o), m: await personSocket(m), p: await personSocket(p), q: await personSocket(q), a: await open({ authorization: `Bearer ${a.key}` }) };
    for (const s of Object.values(socks)) await subscribe(s, roomId);
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    published.length = 0;
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    const edited = (s: Sock) => s.next((x) => x.event === "message.edited" && x.data.id === v.id);
    const hidden = { ...v, body: HIDDEN_LINE_BODY, system: { kind: "hidden" }, hidden: true };
    for (const k of ["o", "m"] as const) expect((await edited(socks[k])).data, k).toEqual({ ...hidden, hiddenReason: REASON });
    for (const k of ["p", "q", "a"] as const) expect((await edited(socks[k])).data, k).toEqual(hidden);
    // A later event on every socket marks that every frame of the hide has landed; then no frame but the owner's and the
    // mod's holds the reason, and none holds the meta or its readers.
    const after = await line(roomId, me(o), { kind: "board.created", boardId: C });
    for (const s of Object.values(socks)) await s.next((x) => x.event === "message.created" && x.data.id === after.id);
    for (const k of ["p", "q", "a"] as const) for (const f of socks[k].raw) expect(f, k).not.toContain(MARK);
    for (const s of Object.values(socks)) for (const f of s.raw) expect(f).not.toMatch(/"meta"|"readers"/);
    // On the bus: the event's data holds no reason; the meta beside it names the reason and exactly the owner and the mod.
    const ours = published.filter((e) => e.ev.event === "message.edited" && (e.ev.data as MessageView).id === v.id);
    expect(ours).toHaveLength(1);
    expect(ours[0].ev.data).toEqual(hidden);
    expect(JSON.stringify(ours[0].ev)).not.toContain(MARK);
    const meta = ours[0].meta;
    expect(isMessageMeta(meta) && meta.hiddenReason?.reason).toBe(REASON);
    expect(isMessageMeta(meta) ? [...(meta.hiddenReason?.readers ?? [])].sort() : null).toEqual([`user:${o.id}`, `user:${m.id}`].sort());
    for (const s of Object.values(socks)) s.ws.close();
  });

  it("a repeat (another mod, another reason) writes nothing: the first reason stays", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    published.length = 0;
    const again = await o.req("POST", `messages/${v.id}/hide`, { reason: "a different reason" });
    expect(again.statusCode).toBe(200);
    expect((again.json() as MessageView).hiddenReason).toBe(REASON);
    expect(published.filter((e) => e.ev.event === "message.edited")).toEqual([]);
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.hiddenReason, row.hiddenById]).toEqual([REASON, m.id]);
  });

  it("a line hidden with no stored reason (before this change) shows none: no key on any page, history or audit row", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    // As B1 wrote a hide until 2026-12-05: the row hidden, one audit row, no reason anywhere.
    await db.update(messages).set({ hiddenAt: new Date(), hiddenByType: "user", hiddenById: m.id }).where(eq(messages.id, v.id));
    await audit(db, ctx, me(m), "message.hide", {}, roomId, `message:${v.id}`);
    for (const who of [o, m, p]) {
      const got = lineIn((await pageRes(who, roomId)).json(), v.id)!;
      expect(got.hidden, who.name).toBe(true);
      expect("hiddenReason" in got, who.name).toBe(false);
    }
    expect("hiddenReason" in ((await o.req("GET", `messages/${v.id}/history`)).json() as MessageHistory)).toBe(false);
    for (const url of [`rooms/${roomId}/audit?kind=moderation`, `rooms/${roomId}/audit`]) {
      const rows = ((await o.req("GET", url)).json() as AuditPage).entries.filter((e) => e.action === "message.hide");
      expect(rows, url).toHaveLength(1);
      expect("reason" in rows[0], url).toBe(false);
    }
  });

  it("a mod made a member stops reading it (pages and the audit); made a mod again, reads it again", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    expect((await o.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    expect(lineIn((await pageRes(m, roomId)).json(), v.id)?.hiddenReason).toBe(REASON);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "member" })).statusCode).toBe(200);
    const asMember = await pageRes(m, roomId);
    expect("hiddenReason" in lineIn(asMember.json(), v.id)!).toBe(false);
    expect(asMember.body).not.toContain(MARK);
    expect((await m.req("GET", `rooms/${roomId}/audit?kind=moderation`)).statusCode).toBe(403);
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
    expect(lineIn((await pageRes(m, roomId)).json(), v.id)?.hiddenReason).toBe(REASON);
  });

  it("a deleted room still refuses every door (pages, history, audit, a hide), for the owner and the mod alike", async () => {
    const { o, m, p, roomId, name } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    const w = await line(roomId, me(p), { kind: "board.created", boardId: C });
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: TYPED })).statusCode).toBe(200);
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    for (const who of [o, m]) {
      for (const [method, url, body] of [
        ["GET", `rooms/${roomId}/messages?limit=100`], ["GET", `messages/${v.id}/history`],
        ["GET", `rooms/${roomId}/audit?kind=moderation`], ["GET", `rooms/${roomId}/audit`],
        ["POST", `messages/${w.id}/hide`, { reason: "too late now" }],
      ] as const) {
        const r = await who.req(method, url, body);
        expect(r.statusCode, `${who.name} ${method} ${url}: ${r.body}`).toBe(404);
        expect(r.body).not.toContain(MARK);
      }
    }
    const [row] = await db.select().from(messages).where(eq(messages.id, w.id));
    expect([row.hiddenAt, row.hiddenReason]).toEqual([null, null]);
  });

  it("the column's CHECK: a reason only on a hidden line, never empty", async () => {
    const { p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "board.created", boardId: B });
    const refused = async (set: Partial<typeof messages.$inferInsert>) => {
      try { await db.update(messages).set(set).where(eq(messages.id, v.id)); return false; } catch { return true; }
    };
    expect(await refused({ hiddenReason: "on a line nobody hid" }), "a reason on a visible line").toBe(true);
    expect(await refused({ hiddenAt: new Date(), hiddenByType: "user", hiddenById: p.id, hiddenReason: "" }), "an empty reason").toBe(true);
    expect(await refused({ hiddenAt: new Date(), hiddenByType: "user", hiddenById: p.id, hiddenReason: "x".repeat(501) }), "past 500").toBe(true);
    expect(await refused({ hiddenAt: new Date(), hiddenByType: "user", hiddenById: p.id, hiddenReason: "fine" }), "a fair one").toBe(false);
  });
});
