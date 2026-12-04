// What: PHASE3-SPEC B1's stored system lines reaching agents under `mentions` scope through every door an agent reads:
// its socket (message.created, and the hide's message.edited), its REST page, the wait (and an open wait waking only on
// a line that names it), and MCP read_messages / wait_for_messages (which, since 2026-12-04, leave each agent's own
// line out). Two agents A and B in one room, both `mentions`:
// each gets exactly the lines that name it (alone or with others) and its own lines, each line's agentMentions holds
// only its own id, a line that names A in `system.assignee` alone reaches A too, and no frame carries `meta`.
// Why: the spec's rule is that a line naming an agent is visible to it under `mentions` and reaches wait_for_messages;
// the checker ran these by hand (2026-12-02) and found them right but unpinned. A wait-only agent hears its card
// assignment only this way (B5).
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// What makes it stale: B5 posting card.assigned (its own tests then cover its caller), a new door an agent reads
// messages through (add it here), visibleSql's own-post or addressed rule changing.
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { Actor, CreatedAgentKey, MessagePage, MessageView, StoredSystemLine, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { mcpCall } from "../testing/mcp.js";
import { AgentLimits } from "../core/limits.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus } from "../live/bus.js";
import type { Ctx } from "../core/common.js";
import { postSystemLine } from "./system-lines.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let ctx: Ctx;
const bus = new InProcessBus();
const limits = new AgentLimits();

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus, agentLimits: limits, badKeyLimiter: new LoginLimiter(100_000) });
  ctx = { db, bus, names: { ready: true }, limits, now: () => new Date() };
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
const D = "33333333-3333-4333-8333-333333333333";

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

async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}

const bearer = (key: string, u: string) => app.inject({ method: "GET", url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` } });

async function agentIn(owner: Person, roomId: string): Promise<CreatedAgentKey> {
  const res = await owner.req("POST", "agents", { name: unique("Mentions Bot") });
  expect(res.statusCode, res.body).toBe(201);
  const a = res.json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  const p = await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" });
  expect(p.statusCode, p.body).toBe(200);
  return a;
}

async function line(roomId: string, actor: Actor, system: StoredSystemLine, mentions?: Actor[]): Promise<MessageView> {
  const v = await postSystemLine(ctx, { roomId, actor, system, ...(mentions ? { mentions } : {}) });
  expect(v, JSON.stringify(system)).not.toBeNull();
  return v!;
}

const card = { boardId: B, cardId: C, cardNumber: 7 };

describe("stored system lines reach `mentions`-scoped agents through every door (PHASE3-SPEC B1)", () => {
  it("socket, page, wait and MCP give each agent exactly the lines naming it and its own; the hide reaches only who saw it", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("mentions lines"));
    const a = await agentIn(o, roomId);
    const b = await agentIn(o, roomId);
    const A: Actor = { type: "agent", id: a.agent.id };
    const Bt: Actor = { type: "agent", id: b.agent.id };
    const O: Actor = { type: "user", id: o.id };
    const sa = await open({ authorization: `Bearer ${a.key}` });
    const sb = await open({ authorization: `Bearer ${b.key}` });
    await subscribe(sa, roomId);
    await subscribe(sb, roomId);
    const head = async (key: string) => ((await bearer(key, `messages/wait?roomIds=${roomId}`)).json() as WaitResult).cursor;
    const headA = await head(a.key);
    const headB = await head(b.key);

    // An open wait for B does not wake on a line naming A only, and wakes on one naming B (with A and a person).
    let settled = false;
    const waitB = bearer(b.key, `messages/wait?cursor=${encodeURIComponent(headB)}&timeout=10&roomIds=${roomId}`).then((r) => {
      settled = true;
      return r.json() as WaitResult;
    });
    await new Promise((r) => setTimeout(r, 50));
    const l1 = await line(roomId, O, { kind: "card.assigned", ...card, assignee: A }, [A]);
    await new Promise((r) => setTimeout(r, 200));
    expect(settled, "B's wait woke on a line naming A only").toBe(false);
    const l2 = await line(roomId, O, { kind: "doc.created", docId: D }, [A, Bt, { type: "user", id: p.id }]);
    expect((await waitB).messages.map((m) => m.id)).toEqual([l2.id]);

    const l3 = await line(roomId, A, { kind: "doc.edited", docId: D, count: 2 }); // A's own
    const l4 = await line(roomId, Bt, { kind: "doc.edited", docId: D, count: 3 }); // B's own
    const l5 = await line(roomId, O, { kind: "card.assigned", ...card, assignee: Bt }, [Bt]);
    // Named only as the assignee, no `mentions`: the assignee is named all the same (checker's l6).
    const l6 = await line(roomId, O, { kind: "card.assigned", ...card, cardNumber: 8, assignee: A });
    const l7 = await line(roomId, O, { kind: "board.created", boardId: B }); // names nobody: neither agent
    const l8 = await line(roomId, O, { kind: "doc.restored", docId: D }, [A, Bt]); // the last: both
    const all = [l1, l2, l3, l4, l5, l6, l7, l8].map((l) => l.id);
    const wantA = [l1, l2, l3, l6, l8].map((l) => l.id);
    const wantB = [l2, l4, l5, l8].map((l) => l.id);
    // Each agent's agentMentions: its own id on a line that names it, nothing on its own unnamed line, never the other's.
    const named: Record<string, string[] | undefined> = {
      [`A:${l1.id}`]: [A.id], [`A:${l2.id}`]: [A.id], [`A:${l3.id}`]: undefined, [`A:${l6.id}`]: [A.id], [`A:${l8.id}`]: [A.id],
      [`B:${l2.id}`]: [Bt.id], [`B:${l4.id}`]: undefined, [`B:${l5.id}`]: [Bt.id], [`B:${l8.id}`]: [Bt.id],
    };

    // Socket: l8 reaches both last, so every earlier frame has landed.
    await sa.next((m) => m.event === "message.created" && m.data.id === l8.id);
    await sb.next((m) => m.event === "message.created" && m.data.id === l8.id);
    const created = (s: Sock) => s.received.filter((m) => m.event === "message.created" && all.includes(m.data.id)).map((m) => m.data as MessageView);
    const onA = created(sa);
    const onB = created(sb);
    expect(onA.map((m) => m.id)).toEqual(wantA);
    expect(onB.map((m) => m.id)).toEqual(wantB);
    for (const m of onA) expect(m.agentMentions, `A ${m.body}`).toEqual(named[`A:${m.id}`]);
    for (const m of onB) expect(m.agentMentions, `B ${m.body}`).toEqual(named[`B:${m.id}`]);
    for (const m of [...onA, ...onB]) if (!m.agentMentions) expect("agentMentions" in m, m.body).toBe(false);

    // REST page, the wait from the head, MCP read_messages and wait_for_messages: the same lines, the same views. Since
    // 2026-12-04 the two waits leave out the agent's own line (l3 for A, l4 for B): a wait never hands an agent its own.
    for (const [key, want, live, own] of [[a.key, wantA, onA, l3.id], [b.key, wantB, onB, l4.id]] as const) {
      const page = ((await bearer(key, `rooms/${roomId}/messages?limit=100`)).json() as MessagePage).messages.filter((m) => all.includes(m.id));
      expect(page.map((m) => m.id)).toEqual([...want].reverse());
      expect([...page].reverse()).toEqual(live);
      const others = live.filter((m) => m.id !== own);
      expect(others).toHaveLength(live.length - 1);
      const waited = (await bearer(key, `messages/wait?cursor=${encodeURIComponent(key === a.key ? headA : headB)}&timeout=0&roomIds=${roomId}`)).json() as WaitResult;
      expect(waited.messages.filter((m) => all.includes(m.id))).toEqual(others);
      const read = await mcpCall(app, key, "read_messages", { roomId, limit: 50 });
      expect(read.isError, read.text).toBe(false);
      expect([...(JSON.parse(read.text) as MessagePage).messages.filter((m) => all.includes(m.id))].reverse()).toEqual(live);
      const mw = await mcpCall(app, key, "wait_for_messages", { cursor: key === a.key ? headA : headB, timeoutSec: 0, roomIds: [roomId] });
      expect(mw.isError, mw.text).toBe(false);
      expect((JSON.parse(mw.text) as WaitResult).messages.filter((m) => all.includes(m.id))).toEqual(others);
    }

    // The hide: A (who saw l1) gets message.edited with the hidden view; B gets none for l1. Hiding l8 after is the
    // marker that both sockets have every frame up to it.
    expect((await o.req("POST", `messages/${l1.id}/hide`, { reason: "wrong card" })).statusCode).toBe(200);
    expect((await o.req("POST", `messages/${l8.id}/hide`, { reason: "not needed" })).statusCode).toBe(200);
    await sa.next((m) => m.event === "message.edited" && m.data.id === l8.id);
    await sb.next((m) => m.event === "message.edited" && m.data.id === l8.id);
    const editedL1 = (s: Sock) => s.received.filter((m) => m.event === "message.edited" && m.data.id === l1.id).map((m) => m.data);
    const { agentMentions: _named, ...l1Rest } = l1;
    expect(editedL1(sa)).toEqual([{ ...l1Rest, body: "(hidden by a mod)", system: { kind: "hidden" }, hidden: true }]);
    expect(editedL1(sb)).toEqual([]);

    // No frame on either socket carries `meta`.
    for (const f of [...sa.raw, ...sb.raw]) expect(f).not.toMatch(/"meta"/);
    sa.ws.close();
    sb.ws.close();
  });
});
