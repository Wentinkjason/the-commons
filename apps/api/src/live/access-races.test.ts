// What: the A4a review's race findings, each pinned with a real `ws` client against the app on port 0: (1) an upgrade
// authenticated with a key that a rotate or revoke kills before the socket is attached is closed 4401, never left open;
// (2) a scope cut (and rule F's sibling it binds) reaches the hub before anything another request publishes after the
// cut committed; (3) an address-list change closes the sockets before the rename's member.updated reads run.
// Why: PGlite answers every query inside microtasks, so a whole request runs without yielding and two requests never
// interleave in tests; on a networked Postgres every query is a turn of the event loop. The database here is PGlite
// behind a gate (`GatedClient`) that can hold ONE chosen query (by its SQL, optionally only the first one after a
// commit) until the test lets it go, which puts the other request exactly in the window the finding names.
// How to tell it works: every test passes; each failed on the code before the repair (checked by putting the old
// hub.ts wsHandler / updateRoomAgent / updateAgent back one at a time, 2026-12-02).
// What makes it stale: the auth hook's key use (agents/auth.ts touchKey) no longer starting with that UPDATE, drizzle's
// PGlite driver calling something other than client.query/transaction, or a second API process (then the bus latency
// widens every window and the hub needs a re-read per event, PHASE2-SPEC A4a "UNVERIFIED").
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "./bus.js";
import { AGENT_ACCESS_CLOSE, AGENT_KEY_CLOSE } from "./hub.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Holds one top-level query (not one inside a transaction: those run on the transaction's own handle) until released.
 * `afterCommit`: only a query that starts after the next transaction commits counts.
 */
class GatedClient {
  private wanted?: { match: (sql: string) => boolean; afterCommit: boolean; committed: boolean; reached: () => void; gate: Promise<void> };
  hold(match: (sql: string) => boolean, opts: { afterCommit?: boolean } = {}) {
    let reached!: () => void;
    let release!: () => void;
    const reachedP = new Promise<void>((r) => { reached = r; });
    const gate = new Promise<void>((r) => { release = r; });
    this.wanted = { match, afterCommit: !!opts.afterCommit, committed: false, reached, gate };
    return { reached: reachedP, release };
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
let client: PGlite;
let app: ReturnType<typeof buildApp>;
let port: number;

beforeAll(async () => {
  client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  const db = drizzle(gated.wrap(client), { schema }) as unknown as Db;
  app = buildApp({ db, bus: new InProcessBus() });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await client?.close();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

interface Client { ws: WebSocket; received: any[]; closed: Promise<number>; send: (o: unknown) => void }

function dial(headers: Record<string, string>): Promise<Client> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("unexpected-response", (_req, res) => reject(new Error(`upgrade refused: ${res.statusCode}`)));
    ws.on("message", (raw) => received.push(JSON.parse(raw.toString())));
    ws.on("error", (e) => { if (ws.readyState !== ws.CLOSED) reject(e); });
    ws.on("open", () => resolve({ ws, received, closed, send: (o) => ws.send(JSON.stringify(o)) }));
  });
}
const asAgent = (key: string) => dial({ authorization: `Bearer ${key}` });

async function waitFor(pred: () => boolean, ms = 3000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) if (pred()) return true;
  return pred();
}

async function subscribe(c: Client, roomId: string) {
  c.send({ op: "subscribe", roomIds: [roomId] });
  await waitFor(() => c.received.some((m) => m.op === "subscribed"));
  return c.received.find((m) => m.op === "subscribed");
}

async function agentOf(p: Person): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}
async function addAgent(p: Person, roomId: string, agentId: string) {
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId });
  expect(res.statusCode, res.body).toBe(201);
}

/**
 * The auth hook's first write after the key lookup (agents/auth.ts touchKey: a key's first use from an address). Since
 * PHASE3-SPEC C0a the time is the app clock's stamp (a `$n::timestamptz` parameter) instead of SQL now(): the same
 * statement, so either spelling is matched.
 */
const KEY_USE = (sql: string) => /^update "agents" set "key_last_used_at" = (now\(\)|\$\d+::timestamptz), "key_last_used_ip" = \$\d+ where/i.test(sql);

/** Resolves the close code, or -1 if the socket is still open after `ms`. */
const closedWithin = (c: Client, ms: number) => Promise.race([c.closed, sleep(ms).then(() => -1)]);

describe("A4a repair: an upgrade whose key dies between the key read and the attach", () => {
  for (const kill of ["rotate", "revoke"] as const) {
    it(`a ${kill} committed while the upgrade was in flight closes the socket 4401; it never reads the room`, async () => {
      const p = await person(app, unique("Owner"));
      const roomId = await roomWith(p, [], unique("room"));
      const a = await agentOf(p);
      await addAgent(p, roomId, a.agent.id);

      const held = gated.hold(KEY_USE); // the upgrade stops right after its key lookup
      const dialing = asAgent(a.key);
      await held.reached;
      const res = kill === "rotate"
        ? await p.req("POST", `agents/${a.agent.id}/key`)
        : await p.req("DELETE", `agents/${a.agent.id}/key`);
      expect(res.statusCode, res.body).toBe(200); // committed, and agent.access published: no socket to close yet
      held.release();
      const ag = await dialing; // the upgrade still answers 101: its key was good when it was read

      ag.send({ op: "subscribe", roomIds: [roomId] });
      const said = `said after the key died (${kill})`;
      expect((await p.req("POST", `rooms/${roomId}/messages`, { body: said })).statusCode).toBe(201);
      expect(await closedWithin(ag, 1500)).toBe(AGENT_KEY_CLOSE);
      expect(ag.received.some((m) => m.op === "subscribed" && m.roomIds.length)).toBe(false);
      expect(ag.received.some((m) => m.event)).toBe(false);
      expect(JSON.stringify(ag.received)).not.toContain(said);
    });
  }

  it("a good key's upgrade still opens, subscribes and streams (the re-check passes)", async () => {
    const p = await person(app, unique("Owner"));
    const roomId = await roomWith(p, [], unique("room"));
    const a = await agentOf(p);
    await addAgent(p, roomId, a.agent.id);
    const ag = await asAgent(a.key);
    expect((await subscribe(ag, roomId)).roomIds).toEqual([roomId]);
    expect((await p.req("POST", `rooms/${roomId}/messages`, { body: "hello agent" })).statusCode).toBe(201);
    expect(await waitFor(() => ag.received.some((m) => m.data?.body === "hello agent"))).toBe(true);
    ag.ws.close();
  });
});

describe("A4a repair: a scope cut reaches the hub before anything committed after it", () => {
  it("the cut agent and the sibling rule F binds get no message posted while the PATCH is still finishing", async () => {
    const p = await person(app, unique("Owner"));
    const q = await person(app, unique("Poster"));
    const roomId = await roomWith(p, [q], unique("room"));
    const a = await agentOf(p);
    const b = await agentOf(p);
    await addAgent(p, roomId, a.agent.id);
    await addAgent(p, roomId, b.agent.id);
    await sleep(5); // the post below must not share the join's millisecond (core/access.ts compares at ms precision)
    const sa = await asAgent(a.key);
    const sb = await asAgent(b.key);
    expect((await subscribe(sa, roomId)).roomIds).toEqual([roomId]);
    expect((await subscribe(sb, roomId)).roomIds).toEqual([roomId]);

    // The PATCH commits, then its first read after the commit is held: the post below commits and publishes there.
    const held = gated.hold(() => true, { afterCommit: true });
    const cut = p.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" });
    await held.reached;
    const body = "plain, posted after the cut committed";
    const posted = await q.req("POST", `rooms/${roomId}/messages`, { body });
    expect(posted.statusCode, posted.body).toBe(201);
    held.release();
    expect((await cut).statusCode).toBe(200);

    expect(await closedWithin(sa, 1500)).toBe(AGENT_ACCESS_CLOSE);
    expect(await closedWithin(sb, 1500)).toBe(AGENT_ACCESS_CLOSE);
    for (const s of [sa, sb]) expect(s.received.some((m) => m.data?.body === body)).toBe(false);
    // Both agents' own member.updated still arrived, narrowed to mentions, before the close.
    expect(sa.received.find((m) => m.event === "member.updated" && m.data.id === a.agent.id)?.data.agent.scope).toBe("mentions");
    expect(sb.received.find((m) => m.event === "member.updated" && m.data.id === b.agent.id)?.data.agent.scope).toBe("mentions");
    // And REST agrees: neither lists it.
    for (const k of [a.key, b.key]) {
      const page = await app.inject({ method: "GET", url: `/api/v1/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${k}` } });
      expect(page.json().messages.some((m: any) => m.body === body)).toBe(false);
    }
  });
});

describe("A4a repair: an address-list change closes the sockets before a rename's reads", () => {
  it("PATCH {name, allowedCidrs} closes the agent's socket 4401 before member.updated is built", async () => {
    const p = await person(app, unique("Owner"));
    const roomId = await roomWith(p, [], unique("room"));
    const a = await agentOf(p);
    await addAgent(p, roomId, a.agent.id);
    const ag = await asAgent(a.key);
    expect((await subscribe(ag, roomId)).roomIds).toEqual([roomId]);

    const held = gated.hold(() => true, { afterCommit: true }); // the first read after the save commits
    const saving = p.req("PATCH", `agents/${a.agent.id}`, { name: unique("Renamed"), allowedCidrs: ["10.0.0.0/8"] });
    await held.reached;
    // Still held: the socket must already be closing.
    expect(await closedWithin(ag, 1000)).toBe(AGENT_KEY_CLOSE);
    held.release();
    expect((await saving).statusCode).toBe(200);
  });
});
