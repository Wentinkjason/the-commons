// What: TABLETOP-SPEC T1a through the app (in-memory PGlite, app.inject, real sockets on port 0, a fake app clock):
// POST /rooms/:id/rolls and MCP roll_dice. The 201 and the line's exact keys and fields; every 400 sentence and the
// unknown field; message.created to people and to agents by scope (a since_join agent sees a roll, a mentions agent does
// not, the roller always); edit, delete and react 409 and a mod's hide 403 "Rolls can't be hidden." while other lines
// still hide; MCP's answer equal to REST's; an agent without post and a muted one 403; the buckets by the clock (two
// agents of one owner sharing dice.owner.room, three owners' agents sharing dice.room.agent, the day buckets with small
// numbers); ten agent rolls don't touch chat's "Waiting for a person", and a person's roll doesn't lift it; the dice run
// (the 21st agent roll in a row 429, a person's roll or chat post lifts it, a restarted process seeds the same count);
// a failing insert stores nothing; 404s with one body; DMs roll; a chat message shaped like a roll stays chat;
// systemLineOf's refusals and acceptances; the writer grep; and what docs/AGENTS.md says about the tool.
// Why: "nobody fakes a roll, agent or person": these pin every door, number and sentence the spec gives the dice.
// How to tell it works: `npm test -w apps/api`.
// SPACES-SPEC TT1 (2026-12-04): every roll here is at a table (tableWith); a DM and a workspace room answer 409.
// What makes it stale: T2 (table rolls carry tableId), T3 (check rolls), a number in TABLETOP-SPEC's "Limits".
import type { AddressInfo } from "node:net";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import WebSocket from "ws";
import { and, eq } from "drizzle-orm";
import {
  DICE_AT_A_TABLE, ROLL_MODIFIER, ROLL_NOT_DICE, ROLL_ONLY_AT_A_TABLE, ROLL_TOO_MANY, SESSION_COOKIE, SYSTEM_LINE_FIELDS, SYSTEM_LINE_KINDS,
  type CreatedAgentKey, type MessagePage, type MessageView, type StoredSystemLine,
} from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, messages } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, tableWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits, registeredBuckets, waitingForAPerson } from "../core/limits.js";
import { InProcessBus } from "../live/bus.js";
import type { Ctx } from "../core/common.js";
import { ROLLS_CANT_BE_HIDDEN, SYSTEM_LINE_FIXED, postSystemLine, systemLineOf } from "../chat/system-lines.js";
import { ROLL_DICE_WORDS } from "../mcp/routes.js";
import { rollDice } from "./dice.js";
import { DICE_ROLLS_IN_A_ROW, trailingAgentRolls } from "./limits.js";

/** The two runs' refusals as REST answers them (since 2026-12-04 `lifts` and `hint` say only a person lifts them). */
const WAITING_CHAT = { error: "Waiting for a person", ...waitingForAPerson("room", 8).body };
const WAITING_DICE = { error: "Waiting for a person", ...waitingForAPerson("dice", DICE_ROLLS_IN_A_ROW).body };

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let t = Date.parse("2026-12-03T12:00:00Z");
const clock = () => new Date(t);
const bus = new InProcessBus();
const limits = new AgentLimits({ now: () => t });
let ctx: Ctx;
const tick = (ms = 61_000) => { t += ms; };

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, clock, agentLimits: limits, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
  ctx = { db, bus, names: { ready: true }, limits, now: clock };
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

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

/** An agent of `owner` added to the room; `perms` set by `admin` (the room's owner or a mod; default the agent's owner). */
async function agentIn(owner: Person, roomId: string, perms: Record<string, unknown> = {}, admin: Person = owner): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Dice Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  const add = await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(add.statusCode, add.body).toBe(201);
  if (Object.keys(perms).length) {
    const p = await admin.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, perms);
    expect(p.statusCode, p.body).toBe(200);
  }
  return a;
}

async function roll(p: Person, roomId: string, dice = "1d20+3"): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/rolls`, { dice });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function agentRoll(a: CreatedAgentKey, roomId: string, dice = "1d6"): Promise<MessageView> {
  const res = await bearer(a.key, "POST", `rooms/${roomId}/rolls`, { dice });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** Owner O, mod M, member P, in a room of their own. */
async function scene() {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Mod"));
  const p = await person(app, unique("Member"));
  const roomId = await tableWith(o, [m, p], unique("dice")); // SPACES-SPEC TT1: dice live at a table
  expect((await o.req("PATCH", `rooms/${roomId}/members/user/${m.id}`, { role: "mod" })).statusCode).toBe(200);
  // Agents may be added by any member (the room's agent policy), so owners other than O can bring theirs.
  expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members", max: 10, maxPerOwner: 4 } })).statusCode).toBe(200);
  return { o, m, p, roomId };
}

// ---------------------------------------------------------------- sockets

interface Sock { ws: WebSocket; received: any[]; next: (p: (m: any) => boolean, ms?: number) => Promise<any> }
function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const w = { pred, resolve: (m: any) => { clearTimeout(to); res(m); } };
          const to = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error(`timed out waiting for ws message; got ${JSON.stringify(received).slice(0, 600)}`)); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
const created = (s: Sock, id: string) => s.received.some((m) => m.event === "message.created" && m.data.id === id);

// ---------------------------------------------------------------- the route

describe("POST /rooms/:id/rolls (TABLETOP-SPEC T1a)", () => {
  it("201 with the line: its exact keys, a dice.rolled system the server rolled, the fixed body, one audit row", async () => {
    const { p, roomId } = await scene();
    const res = await p.req("POST", `rooms/${roomId}/rolls`, { dice: "1D20 + 3" });
    expect(res.statusCode, res.body).toBe(201);
    const v = res.json() as MessageView;
    expect(Object.keys(v).sort()).toEqual(["author", "body", "createdAt", "id", "reactions", "roomId", "system"]);
    expect(Object.keys(v.system!).sort()).toEqual(["dice", "kind", "rolls", "total"]);
    const s = v.system as StoredSystemLine;
    expect(s.kind).toBe("dice.rolled");
    expect(s.dice).toBe("1d20+3");
    expect(s.rolls).toHaveLength(1);
    expect(s.rolls![0]).toHaveLength(1);
    const face = s.rolls![0][0];
    expect(face >= 1 && face <= 20).toBe(true);
    expect(s.total).toBe(face + 3);
    expect(v.body).toBe(`rolled 1d20+3: ${face} + 3 = ${face + 3}`);
    expect(v.author).toMatchObject({ type: "user", id: p.id });
    expect(v.reactions).toEqual([]);
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.kind, row.body, row.system]).toEqual(["system", v.body, s]);
    const rows = await db.select().from(auditLog).where(eq(auditLog.target, `message:${v.id}`));
    expect(rows.map((r) => [r.action, r.actorType, r.actorId, r.roomId])).toEqual([["dice.roll", "user", p.id, roomId]]);
    // The page shows the same line.
    const page = (await p.req("GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(page.messages.find((x) => x.id === v.id)).toEqual(v);
    // Advantage stores both d20s and keeps the higher.
    const adv = (await roll(p, roomId, "d20+5 adv")).system as StoredSystemLine;
    expect(adv.dice).toBe("1d20+5 adv");
    expect(adv.rolls![0]).toHaveLength(2);
    expect(adv.total).toBe(Math.max(...adv.rolls![0]) + 5);
  });

  it("400 with the shared sentences and the unknown field; nothing stored, nothing counted", async () => {
    const { p, roomId } = await scene();
    const cases: [unknown, string][] = [
      [{}, "dice is required"],
      [{ dice: 20 }, "dice must be text"],
      [{ dice: null }, "dice is required"],
      [{ dice: "hello" }, ROLL_NOT_DICE],
      [{ dice: "31d6" }, ROLL_TOO_MANY],
      [{ dice: "1d20+51" }, ROLL_MODIFIER],
      [{ dice: "1d20", rolls: [[20]] }, "Unknown field: rolls"],
      [{ dice: "1d20", total: 20 }, "Unknown field: total"],
    ];
    for (const [body, error] of cases) {
      const res = await p.req("POST", `rooms/${roomId}/rolls`, body);
      expect([res.statusCode, res.json()], JSON.stringify(body)).toEqual([400, { error }]);
    }
    const noBody = await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/rolls`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid } });
    expect(noBody.statusCode).toBe(400); // the edge: "The request body must be an object"
    expect(await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).toEqual([]);
    // None of them took a slot: twenty rolls still go through in this minute.
    for (let i = 0; i < 20; i++) await roll(p, roomId, "1d4");
    tick();
  });

  it("401 signed out; 404 Room not found with one body for an unknown room, a malformed id, an outsider and a member who left", async () => {
    const { o, roomId } = await scene();
    const gone = await person(app, unique("Leaver"));
    const inv = (await o.req("POST", `rooms/${roomId}/invites`, {})).json() as { code: string };
    expect((await gone.req("POST", `invites/${inv.code}/accept`)).statusCode).toBe(200);
    await roll(gone, roomId);
    expect((await gone.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    const outsider = await person(app, unique("Outsider"));
    const signedOut = await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/rolls`, headers: { "x-commons": "1" }, payload: { dice: "1d20" } });
    expect(signedOut.statusCode).toBe(401);
    for (const [who, id] of [[outsider, roomId], [gone, roomId], [o, B], [o, "not-a-room"]] as const) {
      const res = await who.req("POST", `rooms/${id}/rolls`, { dice: "1d20" });
      expect([res.statusCode, res.json()], `${who.name} ${id}`).toEqual([404, { error: "Room not found" }]);
    }
    // A removed agent: the same body, over REST and MCP.
    const a = await agentIn(o, roomId);
    await agentRoll(a, roomId);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${a.agent.id}`)).statusCode).toBe(204);
    const res = await bearer(a.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d20" });
    expect([res.statusCode, res.json()]).toEqual([404, { error: "Room not found" }]);
    expect(await mcpCall(app, a.key, "roll_dice", { roomId, dice: "1d20" })).toMatchObject({ isError: true, text: "404: Room not found" });
  });

  // SPACES-SPEC TT1 (2.1): T1a let DMs roll; dice now live at a table, DMs included in the refusal.
  it("a DM and a workspace room don't roll: 409 Dice live at a table. (people, agents, MCP); nothing is stored", async () => {
    const a = await person(app, unique("Dm A"));
    const b = await person(app, unique("Dm B"));
    const workRoom = await roomWith(a, [b], unique("met here")); // a DM opens between people who share a room
    const dm = await a.req("POST", "dms", { userId: b.id });
    expect(dm.statusCode, dm.body).toBeLessThan(300);
    const dmId = (dm.json() as { id: string }).id;
    const before = (await db.select().from(messages)).length;
    for (const r of [dmId, workRoom]) {
      const res = await b.req("POST", `rooms/${r}/rolls`, { dice: "2d6" });
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toEqual({ error: DICE_AT_A_TABLE });
      // Even a roll it can't read: the room's kind answers first.
      expect((await b.req("POST", `rooms/${r}/rolls`, { dice: "hello" })).json()).toEqual({ error: DICE_AT_A_TABLE });
    }
    const agent = await agentIn(a, workRoom, { scope: "full" });
    const res = await bearer(agent.key, "POST", `rooms/${workRoom}/rolls`, { dice: "1d20" });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ error: DICE_AT_A_TABLE });
    expect(await mcpCall(app, agent.key, "roll_dice", { roomId: workRoom, dice: "1d20" })).toMatchObject({ isError: true, text: `409: ${DICE_AT_A_TABLE}` });
    expect((await db.select().from(messages)).length).toBe(before);
    // An outsider still gets the room's 404, never the kind.
    const stranger = await person(app, unique("Stranger"));
    expect((await stranger.req("POST", `rooms/${workRoom}/rolls`, { dice: "1d20" })).json()).toEqual({ error: "Room not found" });
  });

  it("edit, delete and react are 409; a mod's hide is 403 Rolls can't be hidden.; other system lines still hide", async () => {
    const { o, m, p, roomId } = await scene();
    const v = await roll(p, roomId);
    for (const [who, method, url, body] of [
      [p, "PATCH", `messages/${v.id}`, { body: "rolled 1d20+3: 20 + 3 = 23" }],
      [p, "DELETE", `messages/${v.id}`],
      [m, "DELETE", `messages/${v.id}`],
      [o, "PUT", `messages/${v.id}/reactions/%F0%9F%91%8D`],
    ] as [Person, Method, string, unknown?][]) {
      const res = await who.req(method, url, body);
      expect([res.statusCode, res.json()], `${method} ${url}`).toEqual([409, { error: SYSTEM_LINE_FIXED }]);
    }
    for (const mod of [m, o]) {
      const hide = await mod.req("POST", `messages/${v.id}/hide`, { reason: "bad roll" });
      expect([hide.statusCode, hide.json()], mod.name).toEqual([403, { error: ROLLS_CANT_BE_HIDDEN }]);
    }
    expect(ROLLS_CANT_BE_HIDDEN).toBe("Rolls can't be hidden.");
    expect((await p.req("POST", `messages/${v.id}/hide`, { reason: "bad roll" })).statusCode).toBe(403); // not a mod
    const [row] = await db.select().from(messages).where(eq(messages.id, v.id));
    expect([row.hiddenAt, row.body, row.editedAt, row.deletedAt]).toEqual([null, v.body, null, null]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "message.hide"), eq(auditLog.target, `message:${v.id}`)))).toEqual([]);
    // Another kind of line still hides.
    const board = await postSystemLine(ctx, { roomId, actor: { type: "user", id: o.id }, system: { kind: "board.created", boardId: B } });
    const hide = await m.req("POST", `messages/${board!.id}/hide`, { reason: "wrong board" });
    expect(hide.statusCode, hide.body).toBe(200);
    expect(hide.json()).toMatchObject({ hidden: true });
  });

  it("message.created reaches people, a since_join agent and the roller agent; a mentions agent never sees a roll it isn't named on", { timeout: 30_000 }, async () => {
    const { o, p, roomId } = await scene();
    // Another owner's agent: a mentions restriction on one of O's agents binds O's others in the room (rooms/agents.ts rule F).
    const since = await agentIn(p, roomId, { scope: "since_join" }, o);
    const watcher = await agentIn(o, roomId, { scope: "mentions" });
    const roller = await agentIn(o, roomId, { scope: "mentions" });
    const socks = {
      p: await open({ cookie: `${SESSION_COOKIE}=${p.sid}` }),
      since: await open({ authorization: `Bearer ${since.key}` }),
      watcher: await open({ authorization: `Bearer ${watcher.key}` }),
      roller: await open({ authorization: `Bearer ${roller.key}` }),
    };
    try {
      for (const s of Object.values(socks)) await subscribe(s, roomId);
      const byPerson = await roll(o, roomId, "1d8");
      const byAgent = await agentRoll(roller, roomId, "1d10");
      for (const [name, s] of [["person", socks.p], ["since_join", socks.since]] as const) {
        for (const v of [byPerson, byAgent]) {
          const got = await s.next((m) => m.event === "message.created" && m.data.id === v.id).catch((e) => {
            throw new Error(`${name} ${v === byPerson ? "person's" : "agent's"} roll: ${e.message}`);
          });
          expect(got.data, name).toEqual(v);
        }
      }
      await socks.roller.next((m) => m.event === "message.created" && m.data.id === byAgent.id);
      // A post that names the watcher by id: it arrives after both rolls on every socket, so what came before is all.
      const ping = await o.req("POST", `rooms/${roomId}/messages`, { body: "ping", mentions: [{ type: "agent", id: watcher.agent.id }, { type: "agent", id: roller.agent.id }] });
      expect(ping.statusCode, ping.body).toBe(201);
      await socks.watcher.next((m) => m.event === "message.created" && m.data.id === ping.json().id);
      await socks.roller.next((m) => m.event === "message.created" && m.data.id === ping.json().id);
      expect(created(socks.watcher, byPerson.id) || created(socks.watcher, byAgent.id)).toBe(false);
      expect(created(socks.roller, byPerson.id)).toBe(false);
      // The pages agree.
      const page = async (k: CreatedAgentKey) => ((await bearer(k.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage).messages.map((x) => x.id);
      expect(await page(since)).toEqual(expect.arrayContaining([byPerson.id, byAgent.id]));
      expect(await page(watcher)).not.toContain(byPerson.id);
      expect(await page(watcher)).not.toContain(byAgent.id);
      expect(await page(roller)).toContain(byAgent.id);
    } finally {
      for (const s of Object.values(socks)) s.ws.close();
    }
  });

  it("MCP roll_dice answers REST's shape (the line view), through the same service; its refusals are REST's", async () => {
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId, { scope: "full" });
    const r = await mcpCall(app, a.key, "roll_dice", { roomId, dice: "2d6+1d4-1" });
    expect(r.isError, r.text).toBe(false);
    const v = JSON.parse(r.text) as MessageView;
    const rest = await agentRoll(a, roomId, "1d6");
    expect(Object.keys(v).sort()).toEqual(Object.keys(rest).sort());
    expect(v.system).toMatchObject({ kind: "dice.rolled", dice: "2d6+1d4-1" });
    expect(v.author).toMatchObject({ type: "agent", id: a.agent.id });
    const page = (await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json() as MessagePage;
    expect(page.messages.find((x) => x.id === v.id)).toEqual(v);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "dice.roll"), eq(auditLog.target, `message:${v.id}`)))).toHaveLength(1);
    expect(await mcpCall(app, a.key, "roll_dice", { roomId, dice: "hello" })).toMatchObject({ isError: true, text: `400: ${ROLL_NOT_DICE}` });
    expect(await mcpCall(app, a.key, "roll_dice", { roomId: B, dice: "1d20" })).toMatchObject({ isError: true, text: "404: Room not found" });
    expect((await mcpCall(app, a.key, "roll_dice", { roomId, dice: "1d20", rolls: [[20]] })).isError).toBe(true); // strict
    tick();
  });

  it("an agent without post is 403 You can't post in this room; a muted agent 403 You are muted in this room", async () => {
    const { o, roomId } = await scene();
    const quiet = await agentIn(o, roomId, { post: false });
    const muted = await agentIn(o, roomId, { muted: true });
    const a = await bearer(quiet.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d20" });
    expect([a.statusCode, a.json()]).toEqual([403, { error: "You can't post in this room" }]);
    const b = await bearer(muted.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d20" });
    expect([b.statusCode, b.json()]).toEqual([403, { error: "You are muted in this room" }]);
    expect(await mcpCall(app, muted.key, "roll_dice", { roomId, dice: "1d20" })).toMatchObject({ isError: true, text: "403: You are muted in this room" });
    expect(await db.select().from(messages).where(and(eq(messages.roomId, roomId), eq(messages.kind, "system")))).toEqual([]);
  });

  it("a chat message shaped like a roll is stored as chat", async () => {
    const { p, roomId } = await scene();
    const res = await p.req("POST", `rooms/${roomId}/messages`, { body: "rolled 1d20: 20" });
    expect(res.statusCode).toBe(201);
    const [row] = await db.select().from(messages).where(eq(messages.id, res.json().id));
    expect([row.kind, row.system]).toEqual(["chat", null]);
    expect(res.json().system).toBeUndefined();
  });

  it("a failing insert stores nothing: no line, no audit row (the roll lands whole or answers an error)", async () => {
    const { p, roomId } = await scene();
    const broken = new Proxy(db, {
      get: (target, prop) => (prop === "transaction"
        ? (fn: (tx: unknown) => Promise<unknown>) => target.transaction(async (tx) => {
          await fn(tx);
          throw new Error("insert failed");
        })
        : Reflect.get(target, prop)),
    }) as Db;
    await expect(rollDice({ ...ctx, db: broken }, { type: "user", id: p.id }, roomId, { dice: "1d20" }, {})).rejects.toThrow("insert failed");
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toEqual([]);
    expect(await db.select().from(auditLog).where(and(eq(auditLog.action, "dice.roll"), eq(auditLog.roomId, roomId)))).toEqual([]);
  });
});

// ---------------------------------------------------------------- the buckets and the run

describe("dice buckets and the dice run (TABLETOP-SPEC T1a)", () => {
  it("the dice lane's registered buckets equal the spec's Limits table", () => {
    const dice = registeredBuckets().filter((b) => b.name.startsWith("dice.")).map((b) => [b.name, b.limit, b.windowMs, b.keys.join("+")]);
    const MIN = 60_000;
    const DAY = 24 * 60 * MIN;
    expect(dice.sort()).toEqual([
      ["dice.agent", 10, MIN, "agent+room"],
      ["dice.agent.day", 300, DAY, "agent"],
      ["dice.owner", 600, DAY, "owner"],
      ["dice.owner.room", 15, MIN, "owner+room"],
      ["dice.person", 20, MIN, "person+room"],
      ["dice.room.agent", 30, MIN, "room"],
    ].sort());
  });

  it("a person: 20 a minute per room, the 21st 429 Slow down with retryAfter; another room has its own; a minute later again", async () => {
    const { p, roomId } = await scene();
    const other = await tableWith(p, [], unique("other dice"));
    for (let i = 0; i < 20; i++) await roll(p, roomId, "1d4");
    const res = await p.req("POST", `rooms/${roomId}/rolls`, { dice: "1d4" });
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ error: "Slow down" });
    expect(res.json().retryAfter).toBeGreaterThan(0);
    expect(res.headers["retry-after"]).toBe(String(res.json().retryAfter));
    await roll(p, other, "1d4");
    tick();
    await roll(p, roomId, "1d4");
    tick();
  });

  it("an agent: 10 a minute per room; two agents of one owner share 15; three owners' agents share the room's 30", async () => {
    const { o, p, m, roomId } = await scene();
    const a1 = await agentIn(o, roomId, { scope: "full" });
    const a2 = await agentIn(o, roomId, { scope: "full" });
    for (let i = 0; i < 10; i++) await agentRoll(a1, roomId);
    const eleventh = await bearer(a1.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d6" });
    expect([eleventh.statusCode, eleventh.json().error]).toEqual([429, "Slow down"]);
    await roll(p, roomId); // a person's roll keeps the run short (that rule has its own test)
    for (let i = 0; i < 5; i++) await agentRoll(a2, roomId);
    const sixteenth = await bearer(a2.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d6" }); // a2's own 6th: the owner's 16th
    expect([sixteenth.statusCode, sixteenth.json().error]).toEqual([429, "Slow down"]);
    tick();
    // Three owners: 10 + 10 + 10 fill the room's 30; a fourth owner's agent is refused in that minute.
    const b1 = await agentIn(p, roomId);
    const c1 = await agentIn(m, roomId);
    const d = await person(app, unique("Fourth owner"));
    const inv = (await o.req("POST", `rooms/${roomId}/invites`, {})).json() as { code: string };
    expect((await d.req("POST", `invites/${inv.code}/accept`)).statusCode).toBe(200);
    const d1 = await agentIn(d, roomId);
    for (const k of [a1, b1, c1]) {
      for (let i = 0; i < 10; i++) await agentRoll(k, roomId);
      await roll(p, roomId); // the run, again
    }
    const thirtyFirst = await bearer(d1.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d6" });
    expect([thirtyFirst.statusCode, thirtyFirst.json().error]).toEqual([429, "Slow down"]);
    tick();
    await agentRoll(d1, roomId);
    tick();
  });

  it("the day buckets: per agent and per owner across rooms (small numbers on a second app over the same database)", async () => {
    const small = new AgentLimits({ now: () => t, overrides: { "dice.agent.day": 3, "dice.owner": 5 } });
    const app2 = buildApp({ db, bus, clock, agentLimits: small, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
    await app2.ready();
    try {
      const { o, roomId } = await scene();
      const other = await tableWith(o, [], unique("second room"));
      const a = await agentIn(o, roomId, { scope: "full" });
      const b = await agentIn(o, other, { scope: "full" });
      const go = (k: CreatedAgentKey, r: string) => app2.inject({ method: "POST", url: `/api/v1/rooms/${r}/rolls`, headers: { authorization: `Bearer ${k.key}` }, payload: { dice: "1d6" } });
      // a is in roomId only: a roll it tries in the other room is the 404 and takes nothing.
      expect((await go(a, roomId)).statusCode).toBe(201);
      expect((await go(a, other)).statusCode).toBe(404);
      expect((await go(a, roomId)).statusCode).toBe(201);
      expect((await go(a, roomId)).statusCode).toBe(201);
      tick();
      const fourth = await go(a, roomId);
      expect([fourth.statusCode, fourth.json().error]).toEqual([429, "Slow down"]);
      // The owner's 5: three of a's, then two of b's in another room, then b is refused though its own day has room.
      expect((await go(b, other)).statusCode).toBe(201);
      expect((await go(b, other)).statusCode).toBe(201);
      tick();
      const sixth = await go(b, other);
      expect([sixth.statusCode, sixth.json().error]).toEqual([429, "Slow down"]);
      tick(24 * 60 * 60_000);
      expect((await go(b, other)).statusCode).toBe(201);
    } finally {
      await app2.close();
    }
  });

  it("ten agent rolls don't touch chat's Waiting for a person; a person's roll doesn't lift it, a person's post does", async () => {
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId, { scope: "full" });
    // 2026-12-05: the default became 15, past one agent's 10 a minute; the room's own number (its owner's) is 8 here.
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 8 } })).statusCode).toBe(200);
    const post = (body: string) => bearer(a.key, "POST", `rooms/${roomId}/messages`, { body });
    for (let i = 0; i < 4; i++) expect((await post(`before ${i}`)).statusCode).toBe(201);
    for (let i = 0; i < 10; i++) await agentRoll(a, roomId);
    tick();
    for (let i = 0; i < 4; i++) expect((await post(`after ${i}`)).statusCode).toBe(201);
    const ninth = await post("a ninth");
    expect([ninth.statusCode, ninth.json()]).toEqual([429, WAITING_CHAT]);
    await roll(o, roomId); // decided in the spec: a person's roll does NOT reset chat's run
    expect((await post("still waiting")).statusCode).toBe(429);
    expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "here I am" })).statusCode).toBe(201);
    expect((await post("thanks")).statusCode).toBe(201);
    tick();
  });

  it("the dice run: two agents' 21st roll in a row is 429 Waiting for a person; a person's roll or chat post lifts it; an agent's chat post doesn't", async () => {
    const { o, p, roomId } = await scene();
    const a = await agentIn(o, roomId);
    const b = await agentIn(p, roomId);
    const twenty = async () => {
      for (let i = 0; i < 10; i++) {
        await agentRoll(a, roomId);
        await agentRoll(b, roomId);
        if (i === 4) expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "an agent's chat" })).statusCode).toBe(201);
      }
    };
    const refused = async (k: CreatedAgentKey) => {
      const res = await bearer(k.key, "POST", `rooms/${roomId}/rolls`, { dice: "1d6" });
      expect([res.statusCode, res.json()]).toEqual([429, WAITING_DICE]);
      const { error, ...rest } = WAITING_DICE;
      expect(await mcpCall(app, k.key, "roll_dice", { roomId, dice: "1d6" })).toMatchObject({ isError: true, text: `429: ${error} ${JSON.stringify(rest)}` });
    };
    await twenty();
    await refused(a);
    await refused(b);
    tick(10 * 60_000); // waiting doesn't lift it
    await refused(a);
    await roll(o, roomId); // a person's roll does
    await agentRoll(a, roomId);
    tick();
    // Again to 20, then a person's chat post lifts it.
    for (let i = 0; i < 19; i++) await agentRoll(i % 2 ? a : b, roomId).then(() => (i === 9 ? tick() : undefined));
    await refused(b);
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "back" })).statusCode).toBe(201);
    await agentRoll(b, roomId);
    tick();
  });

  it("a restarted process seeds the same count from the room's dice lines and people's posts", async () => {
    const { o, p, roomId } = await scene();
    const a = await agentIn(o, roomId);
    const b = await agentIn(p, roomId);
    await roll(o, roomId);
    for (let i = 0; i < 20; i++) {
      await agentRoll(i % 2 ? a : b, roomId);
      if (i === 9) {
        tick();
        expect((await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "an agent's chat neither counts nor breaks it" })).statusCode).toBe(201);
      }
    }
    expect(await trailingAgentRolls(db, roomId, 20)).toBe(20);
    tick();
    const fresh = new AgentLimits({ now: () => t });
    const app2 = buildApp({ db, bus, clock, agentLimits: fresh, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
    await app2.ready();
    try {
      const go = (k: CreatedAgentKey) => app2.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/rolls`, headers: { authorization: `Bearer ${k.key}` }, payload: { dice: "1d6" } });
      const res = await go(a);
      expect([res.statusCode, res.json()]).toEqual([429, WAITING_DICE]);
      // A person's chat post (any process) breaks the seeded run: the next restart reads it.
      expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "a person" })).statusCode).toBe(201);
      expect(await trailingAgentRolls(db, roomId, 20)).toBe(0);
      const again = buildApp({ db, bus, clock, agentLimits: new AgentLimits({ now: () => t }), badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
      await again.ready();
      try {
        const ok = await again.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/rolls`, headers: { authorization: `Bearer ${b.key}` }, payload: { dice: "1d6" } });
        expect(ok.statusCode, ok.body).toBe(201);
      } finally {
        await again.close();
      }
    } finally {
      await app2.close();
    }
    tick();
  });
});

// ---------------------------------------------------------------- systemLineOf

describe("systemLineOf with dice.rolled and the typed fields (T1a)", () => {
  const good = { kind: "dice.rolled", dice: "2d6+1d4-1", rolls: [[4, 5], [2]], total: 10 };
  const bad = (s: unknown) => expect(() => systemLineOf(s), JSON.stringify(s)).toThrow();

  it("refuses a die above its sides, a wrong count, a wrong total, a non-normal dice, an extra field, adv with one d20", () => {
    expect(systemLineOf(good)).toEqual(good);
    bad({ ...good, rolls: [[4, 7], [2]] }); // a d6 showing 7
    bad({ ...good, rolls: [[4, 0], [2]] });
    bad({ ...good, rolls: [[4, 5, 1], [2]] }); // wrong count
    bad({ ...good, rolls: [[4, 5]] }); // a term missing
    bad({ ...good, total: 11 });
    bad({ ...good, dice: "2D6+1d4-1" }); // not its normal form
    bad({ ...good, dice: "2d6 + 1d4 - 1" });
    bad({ ...good, dice: "1d4+2d6-1" }); // another expression: the rolls no longer fit
    bad({ ...good, dice: "hello" });
    bad({ ...good, note: "nat 20!" }); // an extra field
    bad({ ...good, tableId: B }); // T2's, not yet
    bad({ kind: "dice.rolled", dice: "1d20 adv", rolls: [[14]], total: 14 }); // adv stores both d20s
    bad({ kind: "dice.rolled", dice: "1d20 adv", rolls: [[14, 6]], total: 6 }); // adv keeps the higher
    bad({ ...good, rolls: "4,5" }); // faces: lists of whole numbers
    bad({ ...good, rolls: [[4.5, 5], [2]] });
    bad({ ...good, total: 10.5 });
    bad({ ...good, total: "10" });
    bad({ ...good, dice: 20 });
  });

  it("accepts a total of 0 and of -3", () => {
    expect(systemLineOf({ kind: "dice.rolled", dice: "1d4-1", rolls: [[1]], total: 0 }).total).toBe(0);
    expect(systemLineOf({ kind: "dice.rolled", dice: "1d4-5", rolls: [[2]], total: -3 }).total).toBe(-3);
    expect(systemLineOf({ kind: "dice.rolled", dice: "1d20 dis", rolls: [[14, 6]], total: 6 }).total).toBe(6);
  });

  it("every B1 kind still refuses a missing field, and its fields keep their types", () => {
    const value: Record<string, unknown> = {
      boardId: B, cardId: B, cardNumber: 3, fromColumnId: B, toColumnId: B, docId: B, assignee: { type: "user", id: B }, count: 2,
      number: 4,
      // TABLETOP-SPEC T2a's fields (a table.initiative line of `count` 2: two entries, two d20s, two modifiers).
      tableId: "7KQ2M9AB", how: "took", entries: [B, B.replace(/.$/, "f")], faces: [12, 3], mods: [2, -1],
      // HEX-ARENA-SPEC's fields (an arena.started line of `count` 2; arena.ended's result).
      arenaId: B, unit: 0, target: 3, amount: 5, hp: 1, result: "won",
      // 2026-12-05: arena.tally's lists, one entry a hero (two heroes here).
      felled: [2, 0], dealt: [9, 0], healed: [0, 5],
      // POLLS (2026-12-05): poll.created's poll.
      pollId: B,
      // Card #24: arena.ability's ability (one of the classes' keys).
      ability: "shield",
      // Card #8 (2026-12-17): arena.boss's two words.
      boss: "corvin", beat: "phase2",
    };
    // HEX-ARENA-SPEC: an arena.roll carries one die: a heal's d4 (an attack would carry its `versus`, optional here).
    const arenaRoll: Record<string, unknown> = { ...value, faces: [3], mods: [2], outcome: "heal" };
    for (const kind of SYSTEM_LINE_KINDS.filter((k) => k !== "dice.rolled")) {
      const line: Record<string, unknown> = { kind };
      for (const f of SYSTEM_LINE_FIELDS[kind]) line[f] = (kind === "arena.roll" ? arenaRoll : value)[f];
      expect(systemLineOf(line), kind).toEqual(line);
      for (const f of SYSTEM_LINE_FIELDS[kind]) {
        const { [f]: _, ...missing } = line;
        bad(missing);
      }
    }
    bad({ kind: "doc.edited", docId: B, count: 0 }); // a count is from 1
    bad({ kind: "doc.edited", docId: B, count: -3 });
    bad({ kind: "board.created", boardId: "1d20" });
    // HEX-ARENA-SPEC: an attack carries its d20 and its `versus`; a heal its d4 and none; one die, one bonus; no negatives.
    const attack = { kind: "arena.roll", tableId: "7KQ2M9AB", arenaId: B, unit: 2, target: 0, faces: [14], mods: [3], outcome: "hit", amount: 2, hp: 16, versus: 15 };
    expect(systemLineOf(attack)).toEqual(attack);
    bad({ ...attack, versus: undefined });
    bad({ ...attack, faces: [21] });
    // Arena v2: a hit on a raised shield carries the shield's d20 as a second face; blocked needs it; a miss or a heal never has one.
    expect(systemLineOf({ ...attack, faces: [14, 2] })).toEqual({ ...attack, faces: [14, 2] });
    expect(systemLineOf({ ...attack, faces: [14, 12], outcome: "blocked", amount: 0, hp: 18 })).toMatchObject({ outcome: "blocked" });
    bad({ ...attack, faces: [14, 12], outcome: "blocked", amount: 0, hp: 18, damage: 2 }); // a block carries no damage
    bad({ ...attack, outcome: "blocked", amount: 0 }); // blocked without its shield roll
    bad({ ...attack, faces: [14, 21] });
    bad({ ...attack, faces: [3, 2], outcome: "miss", amount: 0 });
    bad({ ...attack, faces: [14, 2, 3] });
    bad({ ...attack, outcome: "heal" }); // a heal has no versus
    bad({ ...attack, outcome: "parry" });
    bad({ ...attack, hp: -1 });
    bad({ ...attack, mods: [11] });
    bad({ kind: "arena.roll", tableId: "7KQ2M9AB", arenaId: B, unit: 0, target: 0, faces: [7], mods: [2], outcome: "heal", amount: 4, hp: 14 }); // arena v2: a heal die is at most a d6
    // 2026-12-05: a hit's `damage` before the target's HP capped it: a hit's or a crit's only, at least 1 and what was taken.
    const overkill = { ...attack, faces: [20], outcome: "crit", amount: 2, hp: 0, damage: 8 };
    expect(systemLineOf(overkill)).toEqual(overkill);
    expect(systemLineOf({ ...attack, damage: 2 })).toEqual({ ...attack, damage: 2 });
    bad({ ...overkill, damage: 1 }); // under what was taken
    bad({ ...overkill, damage: 0 });
    bad({ ...overkill, damage: "8" });
    bad({ ...attack, faces: [2], outcome: "miss", amount: 0, damage: 2 }); // a miss carries none
    bad({ ...attack, actor: { side: "monster" } }); // review card #6: who acted is read from the arena, never stored
    bad({ kind: "arena.roll", tableId: "7KQ2M9AB", arenaId: B, unit: 0, target: 0, faces: [3], mods: [2], outcome: "heal", amount: 4, hp: 14, damage: 4 }); // nor a heal
    const start ={ kind: "arena.started", tableId: "7KQ2M9AB", arenaId: B, count: 3, faces: [1, 20, 9], mods: [0, 2, -2] };
    expect(systemLineOf(start)).toEqual(start);
    bad({ ...start, count: 2 });
    bad({ ...start, faces: [0, 20, 9] });
    bad({ kind: "arena.ended", tableId: "7KQ2M9AB", arenaId: B, result: "draw", count: 3 });
    // 2026-12-05 (the end-of-game tally): one entry a hero in each list, 1 to 4 heroes, none below 0, numbers only.
    const tally = { kind: "arena.tally", tableId: "7KQ2M9AB", arenaId: B, count: 8, felled: [6, 1, 0, 0], dealt: [26, 15, 16, 3], healed: [0, 0, 0, 24] };
    expect(systemLineOf(tally)).toEqual(tally);
    bad({ ...tally, healed: [0, 0, 24] }); // a list short
    bad({ ...tally, felled: [], dealt: [], healed: [] });
    bad({ ...tally, felled: [1, 1, 1, 1, 1, 1], dealt: [1, 1, 1, 1, 1, 1], healed: [1, 1, 1, 1, 1, 1] }); // six heroes (arena v2 plays five)
    expect(systemLineOf({ ...tally, felled: [1, 1, 1, 1, 1], dealt: [1, 1, 1, 1, 1], healed: [1, 1, 1, 1, 1] })).toMatchObject({ kind: "arena.tally" });
    // Arena v2 (2026-12-06): a roll may name its ability, one word from the classes' ability keys; nothing else rides.
    const bashed = { kind: "arena.roll", tableId: "7KQ2M9AB", arenaId: B, unit: 0, target: 4, faces: [15], mods: [4], outcome: "hit", amount: 5, hp: 1, versus: 12, ability: "volley" };
    expect(systemLineOf(bashed)).toEqual(bashed);
    bad({ ...bashed, ability: "fly" });
    // Card #24: an ability with no roll: a unit, its ability, and (optional) whom; no dice, nothing else.
    const used = { kind: "arena.ability", tableId: "7KQ2M9AB", arenaId: B, unit: 0, ability: "shield" };
    expect(systemLineOf(used)).toEqual(used);
    expect(systemLineOf({ ...used, ability: "intercept", target: 1 })).toEqual({ ...used, ability: "intercept", target: 1 });
    bad({ ...used, ability: "Raise Shield" });
    bad({ ...used, target: -1 });
    bad({ ...used, unit: -1 });
    bad({ ...used, faces: [3] });
    bad({ kind: "arena.ability", tableId: "7KQ2M9AB", arenaId: B, ability: "shield" }); // whose?
    bad({ ...bashed, ability: "Shield Bash" });
    bad({ ...tally, dealt: [26, -1, 16, 3] });
    bad({ ...tally, dealt: [26, 15, 16, "3"] });
    bad({ ...tally, names: ["Jason"] }); // no field for a name
  });

  it("postSystemLine refuses a dice.rolled line from any other caller (rollDice is its one writer)", async () => {
    const { o, roomId } = await scene();
    const log = { error: vi.fn() };
    expect(await postSystemLine(ctx, { roomId, actor: { type: "user", id: o.id }, system: good as StoredSystemLine }, log)).toBeNull();
    expect(log.error).toHaveBeenCalledTimes(1);
    expect(await db.select().from(messages).where(eq(messages.roomId, roomId))).toEqual([]);
  });
});

// ---------------------------------------------------------------- the one writer, and the guide

const SRC = fileURLToPath(new URL("..", import.meta.url));
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === "testing" ? [] : sources(path);
    return /\.ts$/.test(name) && !/\.test\.ts$/.test(name) ? [path] : [];
  });
}

describe("the only writer of a roll (TABLETOP-SPEC T1a rule 3)", () => {
  it("only tabletop/dice.ts builds a dice.rolled line or calls randomInt; the other files that name the kind only read or refuse it", () => {
    const rel = (p: string) => p.slice(SRC.length).replace(/\\/g, "/");
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(50);
    const naming = files.filter((f) => readFileSync(f, "utf8").includes("dice.rolled")).map(rel).sort();
    // system-lines.ts checks the line (systemLineOf), refuses it from postSystemLine and from a hide; limits.ts reads
    // the room's rolls to seed the run; dice.ts writes it; routes.ts and the MCP tool only say so in words. TABLETOP-SPEC
    // T2a (2026-12-04): db/schema.ts names it in the `messages_table_rolls` index's condition (a table's roll history).
    expect(naming).toEqual(["chat/system-lines.ts", "db/schema.ts", "mcp/routes.ts", "tabletop/dice.ts", "tabletop/limits.ts", "tabletop/routes.ts"]);
    const builders = files.filter((f) => /kind:\s*["']dice\.rolled["']/.test(readFileSync(f, "utf8"))).map(rel);
    expect(builders).toEqual(["tabletop/dice.ts"]);
    const rollers = files.filter((f) => /\brandomInt\b/.test(readFileSync(f, "utf8"))).map(rel).sort();
    // SPACES-SPEC G1 (2026-12-04): play/random.ts is the shared core's server randomness (4b.3: who plays white now, the
    // dice when T2a moves them onto it). It draws numbers only; it builds no line (the builders check above).
    expect(rollers).toEqual(["play/random.ts", "tabletop/dice.ts"]);
    // And the callers of insertSystemLine outside postSystemLine are rollDice and (T2a, 2026-12-04) the table writes,
    // which build only table.* lines (tabletop/turns.test.ts holds that); no dice.rolled builder there (above).
    // 2026-12-05 (the room's brakes): chat/waiting.ts too, which builds only agents.waiting and card.waiting lines (its
    // check that the line still stands must sit under the same message-order lock as the insert).
    // POLLS (2026-12-05): polls/service.ts createPoll too, which builds only poll.created lines (the line, the poll and its
    // bells commit together in one transaction).
    const inserters = files.filter((f) => /\binsertSystemLine\(/.test(readFileSync(f, "utf8"))).map(rel).sort();
    expect(inserters).toEqual(["chat/system-lines.ts", "chat/waiting.ts", "polls/service.ts", "tabletop/dice.ts", "tabletop/service.ts"]);
  });

  it("docs/AGENTS.md's Rolling dice section matches the route, the tool and the numbers", async () => {
    const guide = readFileSync(fileURLToPath(new URL("../../../../docs/AGENTS.md", import.meta.url)), "utf8").replace(/\s+/g, " ");
    const section = guide.slice(guide.indexOf("## Rolling dice"));
    expect(section.length).toBeGreaterThan(200);
    expect(section).toContain("`roll_dice(roomId, dice)`");
    expect(section).toContain("`POST /api/v1/rooms/:id/rolls`");
    expect(section).toContain("You can't choose or change the result");
    expect(section).toContain("10 a minute in one room");
    expect(section).toContain("300 a day");
    expect(section).toContain("the 21st agent roll in a row");
    expect(section).toContain("can't be edited, deleted, reacted to or hidden");
    // The tool's own words.
    const { o, roomId } = await scene();
    const a = await agentIn(o, roomId);
    const list = await app.inject({
      method: "POST", url: "/mcp",
      headers: { authorization: `Bearer ${a.key}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      payload: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    const tool = (list.json().result.tools as { name: string; description: string }[]).find((x) => x.name === "roll_dice")!;
    expect(tool.description.startsWith(ROLL_DICE_WORDS)).toBe(true);
    expect(ROLL_DICE_WORDS).toBe("Roll dice on the server for everyone in the room to see, like 1d20+3, 2d6 or 1d20 adv. You can't choose or change the result.");
    expect(tool.description).toContain("429: Waiting for a person");
    expect(tool.description).toContain(ROLL_ONLY_AT_A_TABLE); // SPACES-SPEC TT1
    expect(tool.description).toContain(`409: ${DICE_AT_A_TABLE}`);
    expect(section).toContain("Dice live at a table");
  });
});
