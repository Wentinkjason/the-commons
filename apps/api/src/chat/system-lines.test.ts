// What: PHASE3-SPEC B1, stored system lines (chat/system-lines.ts postSystemLine and hideMessage, the 409s in
// chat/service.ts), through the app on in-memory PGlite (app.inject; no port). Every test the spec's B1 section names:
// a line pages between the chat around it; edit, delete (author and mod) and react are 409 (upvote has no route yet: a
// todo until P1); a mod hides one and it pages hidden for everyone, a member's hide is 403, a chat message's 409; unread
// does not rise for a line and rises for the next chat message; an agent under `mentions` lists a line that names it and
// not one naming someone else; the line reaches the wait with a later seq than the message before; a failing insert
// leaves the caller's 2xx; no stored body or system holds a card or doc title (a marker-title fixture over every row).
// Plus: the lines are left out of agents' post buckets and the "8 in a row" count; MCP's read and wait tools return them
// and its edit, delete and react tools get the same 409; a reply to a line posts and the read marker may name one.
// Repair (2026-12-02, checker): a line's history answers what its page answers (a hidden one, the hidden view only); an
// actor outside the room or unknown gets no line. Sockets, the wait and MCP under `mentions`: system-lines-live.test.ts.
// Why: a system line is the one way a board, a doc or an assignment speaks in the room, in the platform's voice; it
// must carry ids and fixed words only, reach the agents it names, and never be changed by anyone.
// How to tell it works: `npm test -w apps/api`.
// What makes it stale: B2a-D3 calling postSystemLine (each caller's own tests then cover its line), P1's upvote route
// (the todo below becomes a test), a new system-line kind (its fields in packages/shared SYSTEM_LINE_FIELDS).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  HIDDEN_LINE_BODY, type AuditPage, type CreatedAgentKey, type MessageHistory, type MessagePage, type MessageView, type Room,
  type StoredSystemLine, type WaitResult,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messageMentions, messages, notifications } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, trailingAgentPosts, waitingForAPerson } from "../core/limits.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { audit, type Ctx } from "../core/common.js";
import { HIDE_REASON_RULE, ONLY_SYSTEM_LINES_HIDE, SYSTEM_LINE_FIXED, hideMessage, postSystemLine } from "./system-lines.js";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
const bus = new InProcessBus();
const limits = new AgentLimits();
let ctx: Ctx;
const events: BusEvent[] = [];
const PROBE = "/api/v1/b1-probe/:roomId";
const probeLog = { error: vi.fn() };

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, agentLimits: limits, badKeyLimiter: new LoginLimiter(100_000) });
  ctx = { db, bus, names: { ready: true }, limits, now: () => new Date() };
  bus.subscribe((ev) => void events.push(ev));
  // A caller like B2a's: commits its own write (an audit row here), then posts its line with a database that fails.
  app.post<{ Params: { roomId: string } }>(PROBE, async (req, reply) => {
    await audit(db, ctx, { type: "user", id: req.params.roomId }, "probe.write", {}, req.params.roomId, "probe");
    const broken = new Proxy(db, {
      get: (t, p) => (p === "transaction" ? () => Promise.reject(new Error("insert failed")) : Reflect.get(t, p)),
    }) as Db;
    const line = await postSystemLine(
      { ...ctx, db: broken },
      { roomId: req.params.roomId, actor: { type: "user", id: req.params.roomId }, system: { kind: "board.created", boardId: req.params.roomId } },
      probeLog,
    );
    return reply.code(201).send({ line });
  });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const B = "11111111-1111-4111-8111-111111111111";
const C = "22222222-2222-4222-8222-222222222222";
const D = "33333333-3333-4333-8333-333333333333";
const card = { boardId: B, cardId: C, cardNumber: 12 };

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function agentIn(owner: Person, roomId: string, scope?: string): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Line Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  const add = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  if (scope) {
    const p = await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope });
    expect(p.statusCode, p.body).toBe(200);
  }
  return a;
}

async function post(p: Person, roomId: string, body: string, extra: object = {}): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

const me = (p: Person) => ({ type: "user" as const, id: p.id });

async function line(roomId: string, actor: { type: "user" | "agent"; id: string }, system: StoredSystemLine, mentions?: { type: "user" | "agent"; id: string }[]) {
  const v = await postSystemLine(ctx, { roomId, actor, system, ...(mentions ? { mentions } : {}) });
  expect(v, JSON.stringify(system)).not.toBeNull();
  return v!;
}

const page = async (p: Person, roomId: string) => (await p.req("GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage;
const unread = async (p: Person, roomId: string) => ((await p.req("GET", `rooms/${roomId}`)).json() as Room).unread;

/** Owner O, mod M, member P. */
async function scene() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [m, p], unique("lines"));
  const role = await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" });
  expect(role.statusCode, role.body).toBe(200);
  return { o, m, p, roomId };
}

describe("stored system lines (PHASE3-SPEC B1)", () => {
  it("a line pages between the chat around it, with its kind and ids, a fixed body, and a message.created event", async () => {
    const { o, p, roomId } = await scene();
    const before = await post(p, roomId, "before the line");
    events.length = 0;
    const v = await line(roomId, me(o), { kind: "card.moved", ...card, fromColumnId: D, toColumnId: B });
    const after = await post(p, roomId, "after the line");
    expect(v).toMatchObject({
      roomId, author: { type: "user", id: o.id }, body: "card #12 moved", reactions: [],
      system: { kind: "card.moved", boardId: B, cardId: C, cardNumber: 12, fromColumnId: D, toColumnId: B },
    });
    expect(v.hidden).toBeUndefined();
    const got = await page(p, roomId);
    expect(got.messages.map((m) => m.id).slice(0, 3)).toEqual([after.id, v.id, before.id]);
    expect(got.messages[1]).toEqual(v);
    const created = events.filter((e) => e.event === "message.created" && (e.data as MessageView).id === v.id);
    expect(created).toHaveLength(1);
    expect(created[0].data).toEqual(v);
    // A reply to one posts; the read marker may name one.
    expect((await post(p, roomId, "replying to the line", { replyTo: v.id })).replyTo).toBe(v.id);
    expect((await p.req("POST", `rooms/${roomId}/read`, { messageId: v.id })).statusCode).toBe(204);
  });

  it("ids are stored canonical (lowercase); no audit row of its own (the caller's write audits)", async () => {
    const { o, roomId } = await scene();
    const v = await line(roomId, me(o), { kind: "doc.created", docId: D.toUpperCase() });
    expect(v.system).toEqual({ kind: "doc.created", docId: D });
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.kind, row.system, row.body]).toEqual(["system", { kind: "doc.created", docId: D }, "doc created"]);
    expect(await db.select().from(auditLog).where(eq(auditLog.target, `message:${v.id}`))).toEqual([]);
  });

  it("edit, delete (author and mod) and react are 409 System lines can't be changed", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await line(roomId, me(p), { kind: "card.created", ...card });
    const tries: [Person, Method, string, unknown?][] = [
      [p, "PATCH", `messages/${v.id}`, { body: "rewritten" }],
      [o, "PATCH", `messages/${v.id}`, { body: "rewritten" }],
      [p, "DELETE", `messages/${v.id}`],
      [m, "DELETE", `messages/${v.id}`],
      [o, "DELETE", `messages/${v.id}`],
      [p, "PUT", `messages/${v.id}/reactions/%F0%9F%91%8D`],
      [o, "PUT", `messages/${v.id}/reactions/%F0%9F%91%8D`],
      [o, "DELETE", `messages/${v.id}/reactions/%F0%9F%91%8D`],
    ];
    for (const [who, method, url, body] of tries) {
      const res = await who.req(method, url, body);
      expect([res.statusCode, res.json()], `${method} ${url} as ${who.name}`).toEqual([409, { error: SYSTEM_LINE_FIXED }]);
    }
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.body, row.deletedAt, row.editedAt]).toEqual(["card #12 created", null, null]);
  });

  it.todo("upvoting a system line is 409 (P1's route doesn't exist yet)");

  it("a mod hides one: it pages hidden for everyone; a member's hide 403, a chat message 409, a repeat 200 with nothing written", async () => {
    const { o, m, p, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    const chat = await post(p, roomId, "plain chat");
    const v = await line(roomId, me(p), { kind: "card.assigned", ...card, assignee: { type: "agent", id: a.agent.id } }, [{ type: "agent", id: a.agent.id }]);
    expect((await p.req("POST", `messages/${v.id}/hide`, { reason: "spam line" })).statusCode).toBe(403);
    expect((await bearer(a.key, "POST", `messages/${v.id}/hide`, { reason: "spam line" })).statusCode).toBe(403);
    const onChat = await m.req("POST", `messages/${chat.id}/hide`, { reason: "spam line" });
    expect([onChat.statusCode, onChat.json()]).toEqual([409, { error: ONLY_SYSTEM_LINES_HIDE }]);
    for (const reason of ["no", " ab ", "x".repeat(501), "\u0000abc", undefined, 42]) {
      const res = await m.req("POST", `messages/${v.id}/hide`, reason === undefined ? {} : { reason });
      expect(res.statusCode, `reason ${JSON.stringify(reason)}: ${res.body}`).toBe(400);
    }
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: "spam", extra: 1 })).statusCode).toBe(400);
    const short = await m.req("POST", `messages/${v.id}/hide`, { reason: "  ab\n" });
    expect([short.statusCode, short.json()]).toEqual([400, { error: HIDE_REASON_RULE }]);
    expect(await db.select().from(auditLog).where(eq(auditLog.target, `message:${v.id}`))).toEqual([]); // nothing so far

    const hidden = { ...v, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true };
    delete (hidden as Partial<MessageView>).agentMentions;
    // 2026-12-05 (owner's call TG 36722): the reason is stored; the owner's and mods' copies carry it, no one else's
    // (chat/hide-reason.test.ts has the whole rule).
    const withReason = { ...hidden, hiddenReason: "spam line" };
    const res = await m.req("POST", `messages/${v.id}/hide`, { reason: "spam line" });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual(withReason);
    for (const who of [o, m]) expect((await page(who, roomId)).messages.find((x) => x.id === v.id), who.name).toEqual(withReason);
    expect((await page(p, roomId)).messages.find((x) => x.id === v.id)).toEqual(hidden);
    const agentPage = (await bearer(a.key, "GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage;
    expect(agentPage.messages.find((x) => x.id === v.id)).toEqual(hidden);
    expect(JSON.stringify(agentPage)).not.toContain("card #12");
    // Kept its seq and place; still a system line (409 on change), hidden once only.
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.kind, row.body, row.hiddenByType, row.hiddenById, row.hiddenAt !== null]).toEqual(["system", "card #12 assigned", "user", m.id, true]);
    expect((await o.req("PATCH", `messages/${v.id}`, { body: "x" })).statusCode).toBe(409);
    const hides = await db.select().from(auditLog).where(and(eq(auditLog.action, "message.hide"), eq(auditLog.target, `message:${v.id}`)));
    expect(hides).toHaveLength(1);
    expect(hides[0]).toMatchObject({ actorType: "user", actorId: m.id, roomId });
    // The audit row's own fields hold ids only: the reason is nowhere in it (it is stored once, on the line).
    expect(JSON.stringify(hides[0])).not.toContain("spam");
    const again = await o.req("POST", `messages/${v.id}/hide`, { reason: "spam line again" });
    expect([again.statusCode, again.json()]).toEqual([200, withReason]); // a repeat: the first reason stays
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "message.hide"), eq(auditLog.target, `message:${v.id}`)))).toHaveLength(1);
    // The owner and mods see the hide in the room's audit log.
    const log = (await o.req("GET", `rooms/${roomId}/audit`)).json() as AuditPage;
    expect(log.entries.some((e) => e.action === "message.hide" && e.target === `message:${v.id}`)).toBe(true);
  });

  it("history answers a line as pages do: its system; once hidden, only the hidden view (no old text, no agentMentions)", async () => {
    // Repair (2026-12-02, checker): GET /messages/:id/history answered a hidden line's stored body and the agents it named.
    const { o, m, p, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    const v = await line(roomId, me(p), { kind: "card.assigned", ...card, cardNumber: 101, assignee: { type: "agent", id: a.agent.id } },
      [{ type: "agent", id: a.agent.id }]);
    const before = await o.req("GET", `messages/${v.id}/history`);
    expect(before.statusCode, before.body).toBe(200);
    expect(before.json()).toMatchObject({ messageId: v.id, roomId, body: "card #101 assigned", system: v.system, agentMentions: [a.agent.id], revisions: [] });
    expect("hidden" in before.json()).toBe(false);
    expect((await m.req("POST", `messages/${v.id}/hide`, { reason: "wrong card" })).statusCode).toBe(200);
    for (const who of [o, m]) {
      const res = await who.req("GET", `messages/${v.id}/history`);
      expect(res.statusCode, `${who.name}: ${res.body}`).toBe(200);
      const h = res.json() as MessageHistory;
      expect(h).toMatchObject({ messageId: v.id, roomId, author: { type: "user", id: p.id }, body: HIDDEN_LINE_BODY, system: { kind: "hidden" }, hidden: true, revisions: [] });
      expect("agentMentions" in h, who.name).toBe(false);
      expect(res.body, who.name).not.toContain("card #101");
      expect(res.body, who.name).not.toContain(a.agent.id);
    }
    expect((await p.req("GET", `messages/${v.id}/history`)).statusCode).toBe(403); // a member, as before
  });

  it("an actor who isn't in the room, or doesn't exist, gets no line: refused and logged, nothing stored", async () => {
    // Repair (2026-12-02, checker): a stranger's or a nobody's id was stored as the line's author.
    const { o, roomId } = await scene();
    const outsider = await person(app, unique("Outsider"));
    const elsewhere = await person(app, unique("Elsewhere"));
    const loose = (await elsewhere.req("POST", "agents", { name: unique("Loose Bot") })).json() as CreatedAgentKey;
    const log = { error: vi.fn() };
    const actors = [me(outsider), { type: "agent" as const, id: loose.agent.id }, { type: "user" as const, id: D }, { type: "agent" as const, id: D }];
    for (const actor of actors) {
      const got = await postSystemLine(ctx, { roomId, actor, system: { kind: "board.created", boardId: B } }, log);
      expect(got, JSON.stringify(actor)).toBeNull();
    }
    expect(log.error).toHaveBeenCalledTimes(actors.length);
    expect(await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).toEqual([]);
    // The owner, a member, still gets one.
    await line(roomId, me(o), { kind: "board.created", boardId: B });
  });

  it("the hide sends one message.edited with the hidden view, and none for a repeat", async () => {
    const { m, roomId } = await scene();
    const v = await line(roomId, me(m), { kind: "board.created", boardId: B });
    events.length = 0;
    const res = await m.req("POST", `messages/${v.id}/hide`, { reason: "wrong board" });
    expect(res.statusCode).toBe(200);
    await m.req("POST", `messages/${v.id}/hide`, { reason: "wrong board" });
    const edited = events.filter((e) => e.event === "message.edited");
    // 2026-12-05 (TG 36722): the mod's answer carries the reason; the room's event never does (chat/hide-reason.test.ts).
    const { hiddenReason, ...shared } = res.json() as MessageView;
    expect(hiddenReason).toBe("wrong board");
    expect(edited.map((e) => e.data)).toEqual([shared]);
    expect(res.json()).toMatchObject({ hidden: true, system: { kind: "hidden" }, body: "(hidden by a mod)" });
  });

  it("hideMessage at the service: a person without moderate and an agent are 403; an unknown message 404", async () => {
    const { o, p, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    const v = await line(roomId, me(o), { kind: "doc.deleted", docId: D });
    await expect(hideMessage(ctx, me(p), v.id, { reason: "nope" }, {})).rejects.toMatchObject({ status: 403 });
    await expect(hideMessage(ctx, { type: "agent", id: a.agent.id }, v.id, { reason: "nope" }, {})).rejects.toMatchObject({ status: 403 });
    await expect(hideMessage(ctx, me(o), D, { reason: "nope" }, {})).rejects.toMatchObject({ status: 404 });
    const outsider = await person(app, unique("Outsider"));
    await expect(hideMessage(ctx, me(outsider), v.id, { reason: "nope" }, {})).rejects.toMatchObject({ status: 404 });
  });

  it("unread does not rise for a line and rises for the next chat message", async () => {
    const { o, p, roomId } = await scene();
    const first = await post(o, roomId, "hello");
    expect((await p.req("POST", `rooms/${roomId}/read`, { messageId: first.id })).statusCode).toBe(204);
    expect(await unread(p, roomId)).toBe(0);
    await line(roomId, me(o), { kind: "card.archived", ...card });
    await line(roomId, { type: "user", id: p.id }, { kind: "doc.restored", docId: D });
    expect(await unread(p, roomId)).toBe(0);
    expect(((await p.req("GET", "rooms")).json() as { id: string; unread: number }[]).find((r) => r.id === roomId)?.unread).toBe(0);
    await post(o, roomId, "a chat message");
    expect(await unread(p, roomId)).toBe(1);
  });

  it("an agent under mentions lists a line that names it, not one naming someone else; mentions write rows, not notifications", async () => {
    const { o, p, roomId } = await scene();
    const a = await agentIn(o, roomId, "mentions");
    const stranger = await person(app, unique("Stranger"));
    const named = await line(roomId, me(p), { kind: "card.assigned", ...card, assignee: { type: "agent", id: a.agent.id } },
      [{ type: "agent", id: a.agent.id }, { type: "user", id: p.id }, { type: "user", id: stranger.id }]);
    const other = await line(roomId, me(p), { kind: "card.assigned", ...card, assignee: { type: "user", id: o.id } }, [{ type: "user", id: o.id }]);
    const listed = ((await bearer(a.key, "GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage).messages.map((m) => m.id);
    expect(listed).toContain(named.id);
    expect(listed).not.toContain(other.id);
    expect(named.agentMentions).toEqual([a.agent.id]);
    // The author and anyone not in the room are left out; the agent gets a row, no notification is written.
    const rows = await db.select().from(messageMentions).where(inArray(messageMentions.messageId, [named.id, other.id]));
    expect(rows.map((r) => `${r.messageId === named.id ? "named" : "other"}:${r.memberType}:${r.memberId}`).sort()).toEqual(
      [`named:agent:${a.agent.id}`, `other:user:${o.id}`].sort(),
    );
    const notes = await db.select().from(notifications).where(sql`${notifications.payload}->>'messageId' in (${named.id}, ${other.id})`);
    expect(notes).toEqual([]);
    // The single message routes: the hidden one is 404 for the agent (as any message its scope hides).
    expect((await bearer(a.key, "PATCH", `messages/${other.id}`, { body: "x" })).statusCode).toBe(404);
    expect((await bearer(a.key, "PATCH", `messages/${named.id}`, { body: "x" })).statusCode).toBe(409);
  });

  it("the line reaches the wait (and wakes one) with a later seq than the message before", async () => {
    const { o, p, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    const head = (await bearer(a.key, "GET", `messages/wait?roomIds=${roomId}`)).json() as WaitResult;
    const chat = await post(p, roomId, "the message before");
    const v = await line(roomId, me(o), { kind: "doc.edited", docId: D, count: 3 });
    const got = (await bearer(a.key, "GET", `messages/wait?cursor=${head.cursor}&timeout=0&roomIds=${roomId}`)).json() as WaitResult;
    expect(got.messages.map((m) => m.id)).toEqual([chat.id, v.id]);
    expect(got.messages[1]).toEqual(v);
    const [c, l] = await Promise.all([chat.id, v.id].map(async (id) => (await db.select({ seq: messages.seq }).from(messages).where(eq(messages.id, id)))[0].seq));
    expect(l).toBeGreaterThan(c);
    // A wait already open wakes on the line.
    const waiting = bearer(a.key, "GET", `messages/wait?cursor=${got.cursor}&timeout=10&roomIds=${roomId}`);
    await new Promise((r) => setTimeout(r, 30));
    const next = await line(roomId, me(o), { kind: "doc.deleted", docId: D });
    const woke = (await waiting).json() as WaitResult;
    expect(woke.messages.map((m) => m.id)).toEqual([next.id]);
  });

  it("MCP: read_messages and wait_for_messages return lines; edit_message, delete_message and react get the 409", async () => {
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    const v = await line(roomId, me(o), { kind: "board.created", boardId: B });
    const read = await mcpCall(app, a.key, "read_messages", { roomId });
    expect(read.isError, read.text).toBe(false);
    expect((JSON.parse(read.text) as MessagePage).messages.find((m) => m.id === v.id)).toEqual(v);
    const waited = await mcpCall(app, a.key, "wait_for_messages", { cursor: "0", timeoutSec: 0, roomIds: [roomId] });
    expect((JSON.parse(waited.text) as WaitResult).messages.find((m) => m.id === v.id)).toEqual(v);
    for (const [tool, args] of [
      ["edit_message", { messageId: v.id, body: "rewritten" }],
      ["delete_message", { messageId: v.id }],
      ["react", { messageId: v.id, emoji: "+1" }],
    ] as const) {
      expect(await mcpCall(app, a.key, tool, args), tool).toMatchObject({ isError: true, text: `409: ${SYSTEM_LINE_FIXED}` });
    }
  });

  it("left out of agents' post buckets and of the 8-in-a-row count; a person's line doesn't reset it", async () => {
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    // 2026-12-05: the default became 15; the room's own number set to 8 keeps this one agent under its 10 a minute.
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 8 } })).statusCode).toBe(200);
    const agent = { type: "agent" as const, id: a.agent.id };
    // Twelve lines by the agent: past its 10-a-minute room bucket, had they counted.
    for (let i = 0; i < 12; i++) await line(roomId, agent, { kind: "card.created", ...card, cardNumber: i + 1 });
    for (let i = 0; i < 8; i++) {
      const res = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: `agent post ${i}` });
      expect(res.statusCode, `post ${i}: ${res.body}`).toBe(201);
    }
    await line(roomId, me(o), { kind: "board.created", boardId: B }); // a person's line is not a person's post
    const ninth = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "one more" });
    // Since 2026-12-04 the refusal also says what lifts it (`lifts`, `hint`).
    expect([ninth.statusCode, ninth.json()]).toEqual([429, { error: "Waiting for a person", ...waitingForAPerson("room", 8).body }]);
  });

  it("a restart's seed of the 8-in-a-row count reads chat only", async () => {
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId, "full");
    for (let i = 0; i < 5; i++) {
      expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: `seeded ${i}` })).statusCode).toBe(201);
    }
    await line(roomId, me(o), { kind: "doc.created", docId: D });
    await line(roomId, { type: "agent", id: a.agent.id }, { kind: "doc.edited", docId: D, count: 2 });
    await line(roomId, { type: "agent", id: a.agent.id }, { kind: "doc.edited", docId: D, count: 4 });
    expect(await trailingAgentPosts(db, roomId, 8)).toBe(5);
  });

  it("a failing insert leaves the caller's 2xx: the line is logged, never thrown", async () => {
    const { o, roomId } = await scene();
    probeLog.error.mockClear();
    const res = await o.req("POST", PROBE.replace(":roomId", roomId));
    expect([res.statusCode, res.json()]).toEqual([201, { line: null }]);
    expect(probeLog.error).toHaveBeenCalledTimes(1);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "probe.write"), eq(auditLog.roomId, roomId)))).toHaveLength(1);
    expect(await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).toEqual([]);
    // A deleted room: the same (nothing stored, no throw).
    const name = ((await o.req("GET", `rooms/${roomId}`)).json() as Room).name;
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    expect(await postSystemLine(ctx, { roomId, actor: me(o), system: { kind: "board.created", boardId: B } }, probeLog)).toBeNull();
    expect(probeLog.error).toHaveBeenCalledTimes(2);
  });

  it("no stored body or system holds a card or doc title (marker titles, every row)", async () => {
    const { o, p, roomId } = await scene();
    const MARK = "MARKERTITLE7Q";
    const log = { error: vi.fn() };
    const bad: Record<string, unknown>[] = [
      { kind: "board.created", boardId: B, name: MARK },
      { kind: "card.created", ...card, title: MARK },
      { kind: "card.moved", ...card, fromColumnId: D, toColumnId: B, toColumn: MARK },
      { kind: "card.moved", ...card, fromColumnId: MARK, toColumnId: B },
      { kind: "card.assigned", ...card, assignee: { type: "user", id: p.id, name: MARK } },
      { kind: "card.archived", ...card, cardNumber: MARK },
      { kind: "card.archived", boardId: B, cardId: C, cardNumber: 1.5 },
      { kind: "card.archived", boardId: B, cardId: C, cardNumber: -1 },
      { kind: "card.archived", boardId: B, cardId: C }, // a field missing
      { kind: "doc.created", docId: D, title: MARK },
      { kind: "doc.edited", docId: D, count: MARK },
      { kind: "doc.renamed", docId: D },
      { kind: "hidden" },
      { kind: "member.joined", actor: { id: p.id, name: MARK } },
      { kind: MARK },
    ];
    for (const s of bad) {
      const got = await postSystemLine(ctx, { roomId, actor: me(o), system: s as unknown as StoredSystemLine }, log);
      expect(got, JSON.stringify(s)).toBeNull();
    }
    expect(log.error).toHaveBeenCalledTimes(bad.length);
    const good: StoredSystemLine[] = [
      { kind: "board.created", boardId: B },
      { kind: "card.created", ...card },
      { kind: "card.moved", ...card, fromColumnId: D, toColumnId: B },
      { kind: "card.assigned", ...card, assignee: { type: "user", id: p.id } },
      { kind: "card.archived", ...card },
      { kind: "doc.created", docId: D },
      { kind: "doc.deleted", docId: D },
      { kind: "doc.restored", docId: D },
      { kind: "doc.edited", docId: D, count: 2 },
    ];
    for (const s of good) await line(roomId, me(o), s);
    const rows = await db.select({ body: messages.body, system: messages.system, kind: messages.kind }).from(messages);
    expect(rows.filter((r) => r.kind === "system" && r.system && (r.system as { boardId?: string }).boardId === B).length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(r.body, "body").not.toContain(MARK);
      expect(JSON.stringify(r.system ?? null), "system").not.toContain(MARK);
    }
    expect((await page(o, roomId)).messages.filter((m) => m.system).length).toBe(good.length);
  });
});
