// What: where A4a (agents on /ws) meets A5a (rate limits) and A5b (suspend, audit summaries), with real `ws` clients
// against the app on port 0 (PGlite in memory, behind the same one-query gate as live/access-races.test.ts, idle unless
// a test arms it). The limiter's and the summaries' clocks are injected (BuildAppOptions.agentLimits, .auditSummaries).
//   Seam 1: every frame an agent socket sends is one call in the same 300-a-minute bucket as REST (the upgrade is one
//   too, in the auth hook); past it the frame is refused ("Slow down", retryAfter) and the socket stays open; the flood
//   rule still closes at 21 frames in 10 s; the socket cap is the limits table's number; people are never counted.
//   Seam 2: A5b's suspend closes the agent's open sockets 4401 before anything else is published, the next upgrade is
//   403 "Agent suspended", an upgrade in flight is closed by the attach re-check, and after unsuspend an upgrade works.
//   D: an upgrade is one request for the ten-minute summary rows (one agent.read when it opens, one agent.denied or
//   agent.rate_limited when it is refused); frames are not requests and are never counted.
// Why: each side was built and verified on its own base; these are the seams neither could test (PHASE2-SPEC A4a,
// "A4a meets A5 (2026-12-02)").
// How to tell it works: every test passes; each was run red on the merge commit before the hub and summary changes.
// What makes it stale: a new socket op (it is one call like the rest), a change to the spec's rate-limit table, a
// second API process (counters and the hub are per process), or the summary hook moving out of onResponse.
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { and, eq, inArray } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { auditLog, users } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AGENT_SUSPENDED } from "../agents/auth.js";
import { AGENT_LIMITS, AgentLimits, SLOW_DOWN } from "../core/limits.js";
import { AuditSummaries } from "../audit/summaries.js";
import { InProcessBus } from "./bus.js";
import { AGENT_FLOOD_CLOSE, AGENT_KEY_CLOSE, AGENT_OPS_MAX } from "./hub.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIN = 60_000;
const CALLS = AGENT_LIMITS.callsPerAgentPerMin; // 300

/** As in live/access-races.test.ts: holds one top-level query until released; `afterCommit` = after the next commit. */
class GatedClient {
  private wanted?: { match: (sql: string) => boolean; afterCommit: boolean; committed: boolean; reached: () => void; gate: Promise<void> };
  hold(match: (sql: string) => boolean, opts: { afterCommit?: boolean } = {}) {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { release = r; });
    this.wanted = { match, afterCommit: !!opts.afterCommit, committed: false, reached, gate };
    return { reached: reachedP, release, disarm: () => { this.wanted = undefined; release(); } };
  }
  wrap(client: PGlite): PGlite {
    return new Proxy(client, {
      get: (t, prop) => {
        if (prop === "query") {
          return async (...a: unknown[]) => {
            const w = this.wanted;
            if (w && (!w.afterCommit || w.committed) && w.match(String(a[0]))) {
              this.wanted = undefined;
              w.reached();
              await w.gate;
            }
            return (t.query as (...x: unknown[]) => unknown)(...a);
          };
        }
        if (prop === "transaction") {
          return async (...a: unknown[]) => {
            const r = await (t.transaction as (...x: unknown[]) => Promise<unknown>)(...a);
            if (this.wanted) this.wanted.committed = true;
            return r;
          };
        }
        const v = Reflect.get(t, prop);
        return typeof v === "function" ? v.bind(t) : v;
      },
    });
  }
}

const gated = new GatedClient();
const clock = { t: 1_800_000_000_000 }; // a ten-minute window's start: the summaries' window never ends by itself here
let client: PGlite;
let db: Db;
let app: ReturnType<typeof buildApp>;
let port: number;
let limits: AgentLimits;
let summaries: AuditSummaries;

beforeAll(async () => {
  client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  db = drizzle(gated.wrap(client), { schema }) as unknown as Db;
  limits = new AgentLimits({ now: () => clock.t });
  summaries = new AuditSummaries({ now: () => clock.t });
  app = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: limits, auditSummaries: summaries });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

interface Client {
  ws: WebSocket;
  received: any[];
  closed: Promise<number>;
  send: (o: unknown) => void;
  /** Resolves the first frame (already received or still to come) matching `pred` after the first `from` frames. */
  next: (pred: (m: any) => boolean, from?: number, ms?: number) => Promise<any>;
}
type Dialled = { client: Client; status?: undefined } | { client?: undefined; status: number; body: string };

function dial(headers: Record<string, string>, toPort = port): Promise<Dialled> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${toPort}/ws`, { headers });
    const received: any[] = [];
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (d: Buffer) => { body += d.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ws.on("error", (e) => { if (ws.readyState !== ws.CLOSED) reject(e); });
    ws.on("open", () =>
      resolve({
        client: {
          ws, received, closed,
          send: (o) => ws.send(JSON.stringify(o)),
          next: async (pred, from = 0, ms = 3000) => {
            for (const end = Date.now() + ms; Date.now() < end; await sleep(5)) {
              const hit = received.slice(from).find(pred);
              if (hit) return hit;
            }
            throw new Error(`timed out waiting for a ws frame; got ${JSON.stringify(received.slice(from))}`);
          },
        },
      }),
    );
  });
}
async function open(headers: Record<string, string>, toPort = port): Promise<Client> {
  const d = await dial(headers, toPort);
  if (!d.client) throw new Error(`upgrade refused: ${d.status} ${d.body}`);
  return d.client;
}
const asAgent = (key: string, toPort = port) => open({ authorization: `Bearer ${key}` }, toPort);
const asPerson = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });

const bearer = (key: string, method: "GET" | "POST", u: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

async function agentOf(p: Person): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function addAgent(p: Person, roomId: string, agentId: string) {
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId });
  expect(res.statusCode, res.body).toBe(201);
}
/** A room owned by P with P's agent A in it (set up through P's routes only: A has spent no call yet). */
async function scene() {
  const p = await person(app, unique("Owner"));
  const roomId = await roomWith(p, [], unique("room"));
  const a = await agentOf(p);
  await addAgent(p, roomId, a.agent.id);
  await sleep(5); // a later post must not share the join's millisecond (core/access.ts compares at ms precision)
  return { p, roomId, a };
}
async function admin(): Promise<Person> {
  const p = await person(app, unique("Admin"));
  await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, p.id)); // what the make-admin CLI does
  return p;
}
/** `n` REST calls by the agent (GET /agents/me: flagged, cheap). Each one is one call in the hook. */
async function restCalls(key: string, n: number) {
  for (let i = 0; i < n; i++) {
    const r = await bearer(key, "GET", "agents/me");
    expect(r.statusCode, r.body).toBe(200);
  }
}
/** One frame that is one op and needs no database: answered `unsubscribed`. */
async function unsubscribeOp(c: Client, roomId: string) {
  const from = c.received.length;
  c.send({ op: "unsubscribe", roomIds: [roomId] });
  return c.next((m) => m.op === "unsubscribed" || m.op === "error", from);
}
const closedWithin = (c: Client, ms: number) => Promise.race([c.closed, sleep(ms).then(() => -1)]);

describe("seam 1: a socket frame is one call in the agent's 300-a-minute bucket, shared with REST", () => {
  it("the 301st call arriving as a frame is refused (Slow down, retryAfter) and the socket stays open; REST is refused too", async () => {
    const { roomId, a } = await scene();
    const ag = await asAgent(a.key); // call 1: the upgrade, in the auth hook
    await restCalls(a.key, CALLS - 2); // calls 2..299
    expect(await unsubscribeOp(ag, roomId)).toMatchObject({ op: "unsubscribed" }); // call 300
    const refused = await unsubscribeOp(ag, roomId); // call 301
    expect(refused).toEqual({ op: "error", error: SLOW_DOWN, retryAfter: 60 });
    expect(ag.ws.readyState).toBe(WebSocket.OPEN);
    // A subscribe frame still gets its one `subscribed` (R2), every room refused and worth asking again.
    const from = ag.received.length;
    ag.send({ op: "subscribe", roomIds: [roomId] });
    expect(await ag.next((m) => m.op === "subscribed", from)).toEqual({
      op: "subscribed", roomIds: [], refused: [roomId], retry: [roomId], error: SLOW_DOWN, retryAfter: 60,
    });
    const rest = await bearer(a.key, "GET", "agents/me");
    expect(rest.statusCode).toBe(429);
    expect(rest.json()).toEqual({ error: SLOW_DOWN, retryAfter: 60 });

    clock.t += MIN; // the minute is over
    expect(await unsubscribeOp(ag, roomId)).toMatchObject({ op: "unsubscribed" });
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200);
    expect(ag.ws.readyState).toBe(WebSocket.OPEN);
    ag.ws.close();
  });

  it("frames fill the bucket too: the 301st call arriving over REST is 429, and so is a new upgrade", async () => {
    const { roomId, a } = await scene();
    const ag = await asAgent(a.key); // call 1
    for (let i = 0; i < AGENT_OPS_MAX - 1; i++) expect(await unsubscribeOp(ag, roomId)).toMatchObject({ op: "unsubscribed" }); // 2..20
    await restCalls(a.key, CALLS - AGENT_OPS_MAX); // 21..300
    const rest = await bearer(a.key, "GET", "agents/me"); // 301
    expect(rest.statusCode).toBe(429);
    expect(rest.json()).toEqual({ error: SLOW_DOWN, retryAfter: 60 });
    const upgrade = await dial({ authorization: `Bearer ${a.key}` });
    expect(upgrade.status).toBe(429);
    expect(JSON.parse(upgrade.body ?? "{}")).toEqual({ error: SLOW_DOWN, retryAfter: 60 });
    expect(ag.ws.readyState).toBe(WebSocket.OPEN);
    clock.t += MIN;
    ag.ws.close();
  });

  it("the flood rule still closes at the 21st frame in 10 s while every frame is being refused for calls", async () => {
    const { roomId, a } = await scene();
    const ag = await asAgent(a.key);
    await restCalls(a.key, CALLS - 1); // the bucket is full
    for (let i = 0; i <= AGENT_OPS_MAX; i++) ag.send({ op: "unsubscribe", roomIds: [roomId] });
    expect(await ag.closed).toBe(AGENT_FLOOD_CLOSE);
    const errors = ag.received.filter((m) => m.op === "error");
    expect(errors.length).toBeLessThanOrEqual(AGENT_OPS_MAX);
    for (const e of errors) expect(e).toEqual({ op: "error", error: SLOW_DOWN, retryAfter: 60 });
    expect(ag.received.some((m) => m.op === "unsubscribed")).toBe(false);
    clock.t += MIN;
  });

  it("the open-socket cap is the limits table's socketsPerAgent (one number, no copy in the hub)", async () => {
    const small = new AgentLimits({ now: () => clock.t, table: { socketsPerAgent: 1 } });
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: small });
    await app2.listen({ port: 0, host: "127.0.0.1" });
    const p2 = (app2.server.address() as AddressInfo).port;
    try {
      const { a } = await scene();
      const first = await asAgent(a.key, p2);
      const second = await dial({ authorization: `Bearer ${a.key}` }, p2);
      expect(second.status).toBe(429);
      expect(JSON.parse(second.body ?? "{}")).toEqual({ error: "At most 1 open socket per agent" });
      first.ws.close();
      await first.closed;
      await sleep(20);
      (await asAgent(a.key, p2)).ws.close(); // one closed, one may open
    } finally {
      await app2.close();
    }
  });

  it("people are never counted: a person's frames add nothing to any bucket", async () => {
    const { p, roomId } = await scene();
    const pc = await asPerson(p);
    const before = limits.held();
    for (let i = 0; i < AGENT_OPS_MAX + 5; i++) expect(await unsubscribeOp(pc, roomId)).toMatchObject({ op: "unsubscribed" });
    expect(limits.held()).toBe(before);
    pc.ws.close();
  });
});

describe("seam 2: suspend reaches the socket", () => {
  it("suspend closes every open socket of the agent 4401 at once; the next upgrade is 403; after unsuspend one works", async () => {
    const { p, roomId, a } = await scene();
    const boss = await admin();
    const s1 = await asAgent(a.key);
    const s2 = await asAgent(a.key);
    for (const s of [s1, s2]) {
      s.send({ op: "subscribe", roomIds: [roomId] });
      expect((await s.next((m) => m.op === "subscribed")).roomIds).toEqual([roomId]);
    }
    const pc = await asPerson(p);
    pc.send({ op: "subscribe", roomIds: [roomId] });
    await pc.next((m) => m.op === "subscribed");
    const had = [s1.received.length, s2.received.length];

    const res = await boss.req("POST", `admin/agents/${a.agent.id}/suspend`);
    expect(res.statusCode, res.body).toBe(200);
    const said = "posted right after the suspend";
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: said })).statusCode).toBe(201);
    expect(await closedWithin(s1, 1500)).toBe(AGENT_KEY_CLOSE);
    expect(await closedWithin(s2, 1500)).toBe(AGENT_KEY_CLOSE);
    expect(s1.received.length).toBe(had[0]); // nothing at all after the suspend
    expect(s2.received.length).toBe(had[1]);
    expect((await pc.next((m) => m.event === "message.created")).data.body).toBe(said); // people's sockets unchanged

    const refused = await dial({ authorization: `Bearer ${a.key}` });
    expect(refused.status).toBe(403);
    expect(JSON.parse(refused.body ?? "{}")).toEqual({ error: AGENT_SUSPENDED });

    expect((await boss.req("POST", `admin/agents/${a.agent.id}/unsuspend`)).statusCode).toBe(200);
    const back = await asAgent(a.key);
    back.send({ op: "subscribe", roomIds: [roomId] });
    expect((await back.next((m) => m.op === "subscribed")).roomIds).toEqual([roomId]);
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "welcome back" })).statusCode).toBe(201);
    expect((await back.next((m) => m.event === "message.created")).data.body).toBe("welcome back");
    for (const c of [back, pc]) c.ws.close();
  });

  it("nothing is published to the agent between the suspend's commit and its sockets closing", async () => {
    const { p, roomId, a } = await scene();
    const boss = await admin();
    const ag = await asAgent(a.key);
    ag.send({ op: "subscribe", roomIds: [roomId] });
    expect((await ag.next((m) => m.op === "subscribed")).roomIds).toEqual([roomId]);
    const had = ag.received.length;

    // The first query after the suspend commits is held. If the suspend read anything before announcing, it would be
    // held there and the post below would commit and publish with the socket still open.
    const held = gated.hold(() => true, { afterCommit: true });
    const suspending = boss.req("POST", `admin/agents/${a.agent.id}/suspend`);
    const first = await Promise.race([held.reached.then(() => "held" as const), suspending.then(() => "answered" as const)]);
    if (first === "answered") held.disarm(); // no read between commit and announce: nothing was held
    const said = "posted in the suspend's window";
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: said })).statusCode).toBe(201);
    held.release();
    expect((await suspending).statusCode).toBe(200);
    expect(await closedWithin(ag, 1500)).toBe(AGENT_KEY_CLOSE);
    expect(ag.received.length).toBe(had);
  });

  it("a suspend committed while the upgrade was in flight closes the socket 4401 (the attach re-check)", async () => {
    const { p, roomId, a } = await scene();
    const boss = await admin();
    // C0a: the time is the app clock's stamp ($n::timestamptz) where it was SQL now(); the same statement either way.
    const KEY_USE = (sql: string) => /^update "agents" set "key_last_used_at" = (now\(\)|\$\d+::timestamptz), "key_last_used_ip" = \$\d+ where/i.test(sql);
    const held = gated.hold(KEY_USE); // the upgrade stops right after its key lookup
    const dialing = asAgent(a.key);
    await held.reached;
    expect((await boss.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    held.release();
    const ag = await dialing; // 101: the key was good when it was read
    ag.send({ op: "subscribe", roomIds: [roomId] });
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "not for a suspended agent" })).statusCode).toBe(201);
    expect(await closedWithin(ag, 1500)).toBe(AGENT_KEY_CLOSE);
    expect(ag.received.some((m) => m.event || (m.op === "subscribed" && m.roomIds.length))).toBe(false);
  });
});

describe("D: the audit summaries count an upgrade as one request; frames are not requests", () => {
  async function summaryRows(agentId: string) {
    await summaries.flush(db, { all: true });
    return db.select().from(auditLog).where(and(
      eq(auditLog.actorType, "agent"), eq(auditLog.actorId, agentId),
      inArray(auditLog.action, ["agent.read", "agent.denied", "agent.rate_limited", "agent.auth.failed"]),
    ));
  }

  it("an upgrade that opens is one agent.read (no room, its address), however many frames follow", async () => {
    const { roomId, a } = await scene();
    const ag = await asAgent(a.key);
    for (let i = 0; i < 5; i++) await unsubscribeOp(ag, roomId);
    ag.send({ op: "subscribe", roomIds: [roomId] });
    await ag.next((m) => m.op === "subscribed");
    const rows = await summaryRows(a.agent.id);
    expect(rows.map((r) => ({ action: r.action, count: r.count, roomId: r.roomId, ip: r.ip, status: r.status }))).toEqual([
      { action: "agent.read", count: 1, roomId: null, ip: "127.0.0.1", status: null },
    ]);
    ag.ws.close();
  });

  it("a refused upgrade is one agent.denied (Origin 403, suspended 403) or agent.rate_limited (a fourth socket, 429)", async () => {
    const { a } = await scene();
    const boss = await admin();
    expect((await dial({ authorization: `Bearer ${a.key}`, origin: `http://127.0.0.1:${port}` })).status).toBe(403);
    const socks = [];
    for (let i = 0; i < AGENT_LIMITS.socketsPerAgent; i++) socks.push(await asAgent(a.key));
    expect((await dial({ authorization: `Bearer ${a.key}` })).status).toBe(429);
    expect((await boss.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    for (const s of socks) await s.closed;
    expect((await dial({ authorization: `Bearer ${a.key}` })).status).toBe(403);
    const rows = (await summaryRows(a.agent.id)).map((r) => `${r.action} ${r.status ?? "-"} x${r.count}`).sort();
    expect(rows).toEqual([
      "agent.denied 403 x2", // the Origin refusal and the suspended key's
      `agent.rate_limited 429 x1`,
      `agent.read - x${AGENT_LIMITS.socketsPerAgent}`,
    ]);
  });
});
