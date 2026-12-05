// What: PHASE2-SPEC A4b, GET /api/v1/messages/wait (chat/wait.ts) and the message-order lock in postMessage, through the
// app (in-memory PGlite; app.inject, plus one app on port 0 for the hung-up client).
// Why: an agent without a socket needs one call that answers when something new it may read is posted, and a cursor it
// can keep across restarts. The cursor is messages.seq, which is only safe while seq order is commit order: the lock.
// Repair (2026-12-02, verifier findings on 90d27e0): the cursor is sealed per agent (chat/cursor.ts) so two can't be
// subtracted; a hang-up or an app close that lands before the wait registers still ends it; timeout=0 holds no slot.
// How to tell it works: every test here passes; on the code before A4b the route was the unknown-route 403 for an agent.
// No test sleeps more than a few ms at a time: every wait's timeout is driven by an injected timer (MessageWaits'
// setTimer), and "until" polls the registry in 2 ms steps.
// What makes it stale: a new read scope (the three-scope comparison with GET messages must grow), edits or deletes in
// wait (Phase 3's event log), a second API process (the registry is per process), or the lock moving out of postMessage.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { fileURLToPath } from "node:url";
import { and, asc, eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import type { CreatedAgentKey, MessagePage, MessageView, WaitResult } from "@commons/shared";
import { buildApp } from "../app.js";
import { schema, type Db } from "../db/index.js";
import { auditLog, messages, rooms as roomsTable, users } from "../db/schema.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { AgentLimits } from "../core/limits.js";
import { AuditSummaries } from "../audit/summaries.js";
import { BAD_CURSOR, BAD_ROOM_IDS, BAD_TIMEOUT, MessageWaits, PEOPLE_USE_SOCKET, WAIT_ACCESS_CHANGED, waitForMessages, waitReplaced } from "./wait.js";
import { POSTS_BUSY } from "./service.js";
import { InProcessBus } from "../live/bus.js";
import { HttpError } from "../errors.js";
import type { Ctx } from "../core/common.js";

const migrationsFolder = fileURLToPath(new URL("../../drizzle", import.meta.url));
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type App = ReturnType<typeof buildApp>;

/** Timers a test fires by hand: the wait's timeout never runs on the real clock here. */
class Timers {
  private pending = new Map<number, { fn: () => void; ms: number }>();
  private n = 0;
  set = (fn: () => void, ms: number) => {
    const id = ++this.n;
    this.pending.set(id, { fn, ms });
    return () => { this.pending.delete(id); };
  };
  get count() { return this.pending.size; }
  durations() { return [...this.pending.values()].map((t) => t.ms); }
  fireAll() {
    const all = [...this.pending.values()];
    this.pending.clear();
    for (const t of all) t.fn();
  }
}

/**
 * The PGlite client under one test's app, with a switch that makes the post's message-order lock fail the way a 2 s
 * lock_timeout does on Postgres (SQLSTATE 55P03): PGlite runs one transaction at a time, so the lock is never contended.
 */
const failLock = { on: false };
const afterRead: { hook?: { match: RegExp; run: () => Promise<unknown> } } = {};
/** The wait's message read (readAfter in chat/wait.ts): the only query with `"messages"."seq" >`. */
const WAIT_READ = /"messages"\."seq" >/;
function lockFailing(client: PGlite): PGlite {
  const wrapTx = (tx: object) => new Proxy(tx, {
    get(t, prop) {
      const v = Reflect.get(t, prop);
      if ((prop === "query" || prop === "exec") && typeof v === "function") {
        return async (q: string, ...rest: unknown[]) => {
          if (failLock.on && /pg_advisory_xact_lock/.test(String(q))) {
            throw Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
          }
          return (v as (...a: unknown[]) => unknown).call(t, q, ...rest);
        };
      }
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
  return new Proxy(client, {
    get(t, prop) {
      if (prop === "query") {
        // afterRead: once, when a top-level query matching it has read its rows, run another request before handing
        // them back: the window between a wait's read and its answer (PGlite never interleaves two requests itself).
        return async (q: string, ...rest: unknown[]) => {
          const res = await (t.query as (...a: unknown[]) => Promise<unknown>).call(t, q, ...rest);
          const hook = afterRead.hook;
          if (hook && hook.match.test(String(q))) {
            afterRead.hook = undefined;
            await hook.run();
          }
          return res;
        };
      }
      if (prop === "transaction") {
        return (cb: (tx: object) => unknown) => t.transaction((tx) => cb(wrapTx(tx)) as Promise<unknown>);
      }
      const v = Reflect.get(t, prop);
      return typeof v === "function" ? v.bind(t) : v;
    },
  });
}

let client: PGlite;
let db: Db;
let app: App;
const timers = new Timers();
const waits = new MessageWaits({ setTimer: timers.set });
beforeAll(async () => {
  client = new PGlite();
  await migrate(drizzle(client, { schema }), { migrationsFolder });
  db = drizzle(lockFailing(client), { schema }) as unknown as Db;
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits });
  await app.ready();
}, 60_000);
afterAll(async () => {
  timers.fireAll();
  await app?.close();
  await client?.close();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Polls in 2 ms steps (never one long sleep) until `cond` holds, at most `ms`. */
async function until(cond: () => boolean, ms = 2000, what = "condition") {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(2)) if (cond()) return;
  throw new Error(`timed out waiting for ${what}`);
}

function bearerOn(a: App, key: string, method: Method, u: string, payload?: unknown) {
  return a.inject({
    method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
const bearer = (key: string, method: Method, u: string, payload?: unknown) => bearerOn(app, key, method, u, payload);
const waitOn = (a: App, key: string, q: string) => bearerOn(a, key, "GET", `messages/wait${q ? `?${q}` : ""}`);
const wait = (key: string, q: string) => waitOn(app, key, q);
const result = async (res: Promise<{ statusCode: number; body: string; json: () => unknown }>) => {
  const r = await res;
  expect(r.statusCode, r.body).toBe(200);
  return r.json() as WaitResult;
};
const head = async (key: string, q = "") => (await result(wait(key, q))).cursor;

/** wait.ts' myRooms read: the last query before a wait registers. */
const MY_ROOMS = /select "room_members"\."room_id" from "room_members" inner join "rooms"/;

/** A registry that counts registrations, so a test knows a wait got as far as the registry. */
class CountingWaits extends MessageWaits {
  added = 0;
  override add(...args: Parameters<MessageWaits["add"]>) {
    this.added++;
    super.add(...args);
  }
}

/** One GET over a real connection (no keep-alive), answered as status and body. */
function getJson(port: number, path: string, key: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: "127.0.0.1", port, path, agent: false, headers: { authorization: `Bearer ${key}` } }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on("error", reject);
  });
}

async function agentIn(owner: Person, roomId: string, scope?: string): Promise<CreatedAgentKey> {
  const a = (await owner.req("POST", "agents", { name: unique("Wait Bot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
  if (scope) expect((await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope })).statusCode).toBe(200);
  // Every message rings (2026-12-05): these agents hear only mentions as notifications, so the answers compared here
  // carry no `unreadNotifications` from the room's `message` notice (what the wait reads is unchanged by the setting;
  // the notice and the wait are pinned in notifications/room-messages.test.ts).
  expect((await owner.req("PUT", `rooms/${roomId}/agents/${a.agent.id}/notify`, { notify: "mentions" })).statusCode).toBe(200);
  await sleep(3); // joined_at is compared at millisecond precision: keep later posts out of the join's millisecond
  return a;
}

async function post(p: Person, roomId: string, body: string, extra: object = {}): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function scene(scope?: string) {
  const o = await person(app, unique("Owner"));
  const m = await person(app, unique("Member"));
  const roomId = await roomWith(o, [m], unique("wait room"));
  const a = await agentIn(o, roomId, scope);
  return { o, m, roomId, a };
}

describe("A4b wait: the basics", () => {
  it("no cursor returns the head at once and empty; a wait from it returns a post within 500 ms, with its room", async () => {
    const { o, m, roomId, a } = await scene();
    await post(m, roomId, "before the head");
    const first = await result(wait(a.key, ""));
    expect(first.messages).toEqual([]);
    expect(first.rooms).toEqual([]);
    expect(first.cursor).toMatch(/^[A-Za-z0-9_-]{22}$/); // sealed (chat/cursor.ts), not the raw seq
    expect(waits.open(a.agent.id)).toBe(0); // the head is no wait

    const pending = wait(a.key, `cursor=${first.cursor}`);
    await until(() => waits.open(a.agent.id) === 1, 2000, "the wait to open");
    expect(timers.durations()).toContain(20_000); // default timeout 20 s
    const t0 = Date.now();
    const sent = await post(o, roomId, "something new");
    const got = await result(pending);
    expect(Date.now() - t0).toBeLessThan(500);
    expect(got.messages.map((x) => x.id)).toEqual([sent.id]);
    expect(got.messages[0]).toMatchObject({ body: "something new", roomId, author: { id: o.id } });
    const roomName = (await o.req("GET", `rooms/${roomId}`)).json().name;
    expect(got.rooms).toEqual([{ id: roomId, name: roomName }]);
    expect(got.cursor).not.toBe(first.cursor);
    expect(await result(wait(a.key, `cursor=${got.cursor}&timeout=0`))).toEqual({ messages: [], rooms: [], cursor: got.cursor });
    expect(waits.open(a.agent.id)).toBe(0);
  });

  it("oldest first, at most 50, and the cursor pages on without repeats; a since_join agent never sees what came before it", async () => {
    const { o, m, roomId, a } = await scene();
    const zero = await result(wait(a.key, "cursor=0&timeout=0"));
    expect(zero.messages).toEqual([]); // nothing after its join yet; "before the agent" messages aren't its
    const sent: string[] = [];
    for (let i = 0; i < 55; i++) sent.push((await post(i % 2 ? o : m, roomId, `n${i}`)).id);
    const one = await result(wait(a.key, `cursor=${zero.cursor}&timeout=0`));
    expect(one.messages.map((x) => x.id)).toEqual(sent.slice(0, 50));
    const two = await result(wait(a.key, `cursor=${one.cursor}&timeout=0`));
    expect(two.messages.map((x) => x.id)).toEqual(sent.slice(50));
    const three = await result(wait(a.key, `cursor=${two.cursor}&timeout=0`));
    expect(three).toEqual({ messages: [], rooms: [], cursor: two.cursor });
  });

  it("empty on timeout: the injected timer ends it with the cursor unchanged; timeout=0 answers at once; the timeout is what was asked", async () => {
    const { a } = await scene();
    const c = await head(a.key);
    const pending = wait(a.key, `cursor=${c}&timeout=7`);
    await until(() => waits.open(a.agent.id) === 1);
    expect(timers.durations()).toContain(7_000);
    timers.fireAll();
    expect(await result(pending)).toEqual({ messages: [], rooms: [], cursor: c });
    expect(await result(wait(a.key, `cursor=${c}&timeout=0`))).toEqual({ messages: [], rooms: [], cursor: c });
    expect(waits.open(a.agent.id)).toBe(0);
  });

  it("parameters: a cursor is one a wait gave this agent (or 0), timeout 0..25, roomIds my rooms only (any letter case), at most 200; a person is 403; no key 401", async () => {
    const { o, roomId, a } = await scene();
    const good = await head(a.key);
    // A digit flipped in the sealed block (the tag no longer matches), and raw seqs: the cursor before the repair.
    const flip = (c: string, i: number) => c.slice(0, i) + (c[i] === "A" ? "B" : "A") + c.slice(i + 1);
    for (const bad of ["abc", "-1", "1.5", "12345678901234567", " 1", "5", "00", flip(good, 0), flip(good, 10), `${good}A`, good.slice(1)]) {
      const res = await wait(a.key, `cursor=${encodeURIComponent(bad)}&timeout=0`);
      expect(res.statusCode, bad).toBe(400);
      expect(Object.keys(res.json())).toEqual(["error"]);
    }
    for (const bad of ["26", "-1", "x", "1.5"]) {
      const res = await wait(a.key, `cursor=0&timeout=${bad}`);
      expect(res.statusCode, bad).toBe(400);
      expect(Object.keys(res.json())).toEqual(["error"]);
    }
    // Repair (2026-12-02, verifier): a parameter given twice is that parameter's worded 400 (it was "timeout must be
    // text", the query schema's words for the array a repeated key becomes).
    for (const [q, error] of [
      ["cursor=0&timeout=0&timeout=1", BAD_TIMEOUT],
      [`cursor=0&cursor=${good}&timeout=0`, BAD_CURSOR],
      [`cursor=0&timeout=0&roomIds=${roomId}&roomIds=${roomId}`, BAD_ROOM_IDS],
    ] as const) {
      const res = await wait(a.key, q);
      expect(res.statusCode, q).toBe(400);
      expect(res.json(), q).toEqual({ error });
    }
    const stranger = await roomWith(o, [], unique("not the agent's"));
    for (const ids of [stranger, "not-a-uuid", "00000000-0000-4000-8000-000000000000", `${roomId},${stranger}`]) {
      const res = await wait(a.key, `cursor=0&timeout=0&roomIds=${ids}`);
      expect(res.statusCode, ids).toBe(404);
      expect(res.json()).toEqual({ error: "Room not found" });
    }
    for (const ids of ["", ",", `${roomId},`]) {
      const res = await wait(a.key, `cursor=0&timeout=0&roomIds=${ids}`);
      expect(res.statusCode, JSON.stringify(ids)).toBe(400);
    }
    const many = Array.from({ length: 201 }, () => roomId).join(",");
    expect((await wait(a.key, `cursor=0&timeout=0&roomIds=${many}`)).statusCode).toBe(400);
    const upper = await wait(a.key, `cursor=0&timeout=0&roomIds=${roomId.toUpperCase()}`);
    expect(upper.statusCode, upper.body).toBe(200);
    const asPerson = await o.req("GET", "messages/wait?cursor=0&timeout=0");
    expect(asPerson.statusCode).toBe(403);
    expect(asPerson.json()).toEqual({ error: PEOPLE_USE_SOCKET });
    const nobody = await app.inject({ method: "GET", url: "/api/v1/messages/wait" });
    expect(nobody.statusCode).toBe(401);
    expect(waits.open()).toBe(0);
  });

  it("roomIds narrows the wait: a post in another of its rooms doesn't wake it", async () => {
    const { o, roomId, a } = await scene();
    const other = await roomWith(o, [], unique("second wait room"));
    expect((await o.req("POST", `rooms/${other}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    await sleep(3);
    const c = await head(a.key);
    const cRoom = await head(a.key, `roomIds=${roomId}`); // run 3, bug 4: a cursor is for the room set it came from
    const pending = wait(a.key, `cursor=${cRoom}&roomIds=${roomId}`);
    await until(() => waits.open(a.agent.id) === 1);
    const elsewhere = await post(o, other, "in the other room");
    await sleep(10);
    expect(waits.open(a.agent.id)).toBe(1);
    const here = await post(o, roomId, "in the watched room");
    expect((await result(pending)).messages.map((x) => x.id)).toEqual([here.id]);
    // Without roomIds both rooms count, oldest first.
    expect((await result(wait(a.key, `cursor=${c}&timeout=0`))).messages.map((x) => x.id)).toEqual([elsewhere.id, here.id]);
  });

  it("a cursor survives an app rebuild", async () => {
    const { o, roomId, a } = await scene();
    const first = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
    await first.ready();
    const c = (await result(waitOn(first, a.key, ""))).cursor;
    await first.close();
    const sent = await post(o, roomId, "after the restart");
    const second = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000) });
    await second.ready();
    const got = await result(waitOn(second, a.key, `cursor=${c}&timeout=0`));
    expect(got.messages.map((x) => x.id)).toEqual([sent.id]);
    await second.close();
  });

  it("cursors don't count what the agent can't read: sealed, one agent's only, so two can't be subtracted (repair)", async () => {
    // Verifier finding on 90d27e0: the cursor was the raw site-wide messages.seq, so (next - previous - 1) counted the
    // posts a `mentions` agent can't read in its own room plus every post in rooms it isn't in.
    // 2026-12-04: the agent's own posts no longer come back from a wait, so the two it reads are a person's mentions of it.
    const { o, m, roomId, a } = await scene("mentions");
    const elsewhere = await roomWith(o, [m], unique("a room the agent isn't in"));
    const toAgent = { mentions: [{ type: "agent", id: a.agent.id }] };
    const mine1 = await post(m, roomId, "for the agent 1", toAgent);
    const first = await result(wait(a.key, "cursor=0&timeout=0"));
    expect(first.messages.map((x) => x.id)).toEqual([mine1.id]);
    for (let i = 0; i < 4; i++) await post(m, roomId, `hidden from the agent ${i}`);
    for (let i = 0; i < 3; i++) await post(m, elsewhere, `in another room ${i}`);
    const mine2 = await post(m, roomId, "for the agent 2", toAgent);
    const next = await result(wait(a.key, `cursor=${first.cursor}&timeout=0`));
    expect(next.messages.map((x) => x.id)).toEqual([mine2.id]);
    for (const c of [first.cursor, next.cursor]) {
      expect(c, "a cursor is no number").not.toMatch(/^\d+$/);
      expect(c).toMatch(/^[A-Za-z0-9_-]{22}$/);
    }
    // Another agent at the same place gets a different cursor, and can't use this one.
    const b = await agentIn(o, roomId, "full");
    const bHead = await head(b.key);
    expect((await result(wait(b.key, `cursor=${bHead}&timeout=0`))).messages).toEqual([]); // mine 2 is b's newest too
    expect(bHead).not.toBe(next.cursor);
    const borrowed = await wait(b.key, `cursor=${next.cursor}&timeout=0`);
    expect(borrowed.statusCode).toBe(400);
    expect(borrowed.json()).toEqual({ error: BAD_CURSOR });
  });

  it("50 fast posts from two people all arrive, in commit order, with no duplicates", async () => {
    const { o, m, roomId, a } = await scene("full");
    let cursor = await head(a.key);
    const got: string[] = [];
    const posting = Promise.all(Array.from({ length: 50 }, (_, i) => post(i % 2 ? o : m, roomId, `fast ${i}`)));
    while (got.length < 50) {
      const r = await result(wait(a.key, `cursor=${cursor}`));
      got.push(...r.messages.map((x) => x.id));
      cursor = r.cursor;
    }
    await posting;
    expect(new Set(got).size).toBe(50);
    expect(got).toHaveLength(50);
    const inSeq = (await db.select({ id: messages.id }).from(messages).where(eq(messages.roomId, roomId)).orderBy(asc(messages.seq))).map((r) => r.id);
    expect(got).toEqual(inSeq);
  });
});

describe("A4b wait: the registry", () => {
  // Test crew run 3, UX 19: the freed wait is a 429 that says so (it was a 200 like a timeout, and loops spun).
  it("a third wait frees the first (429, worded); the cap is the limits table's waitsPerAgent", async () => {
    const { a } = await scene();
    const c = await head(a.key);
    const w1 = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    const w2 = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 2);
    const w3 = wait(a.key, `cursor=${c}`);
    const freed = await w1;
    expect(freed.statusCode).toBe(429);
    expect(freed.json()).toEqual({ error: waitReplaced(2), retryAfter: 2 });
    await until(() => waits.open(a.agent.id) === 2);
    timers.fireAll();
    expect((await result(w2)).messages).toEqual([]);
    expect((await result(w3)).messages).toEqual([]);

    // A table with one open wait per agent: the second frees the first.
    const t = new Timers();
    const w = new MessageWaits({ setTimer: t.set });
    const small = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits: w, agentLimits: new AgentLimits({ table: { waitsPerAgent: 1 } }) });
    await small.ready();
    const s1 = waitOn(small, a.key, `cursor=${c}`);
    await until(() => w.open(a.agent.id) === 1);
    const s2 = waitOn(small, a.key, `cursor=${c}`);
    expect((await s1).json()).toEqual({ error: waitReplaced(1), retryAfter: 2 });
    await until(() => w.open(a.agent.id) === 1);
    t.fireAll();
    expect((await result(s2)).messages).toEqual([]);
    await small.close();
  });

  it("one wait is one call in the 300-a-minute bucket and one agent.read summary", async () => {
    const { a } = await scene();
    const clock = { t: 1_800_000_000_000 };
    const summaries = new AuditSummaries({ now: () => clock.t });
    const limited = buildApp({
      db, badKeyLimiter: new LoginLimiter(100_000), auditSummaries: summaries,
      agentLimits: new AgentLimits({ now: () => clock.t, table: { callsPerAgentPerMin: 3 } }),
    });
    await limited.ready();
    for (let i = 0; i < 3; i++) await result(waitOn(limited, a.key, "cursor=0&timeout=0"));
    const fourth = await waitOn(limited, a.key, "cursor=0&timeout=0");
    expect(fourth.statusCode).toBe(429);
    expect(fourth.json()).toMatchObject({ error: "Slow down" });
    await summaries.flush(db, { all: true });
    const rows = await db.select().from(auditLog).where(and(eq(auditLog.actorType, "agent"), eq(auditLog.actorId, a.agent.id)));
    expect(rows.filter((r) => r.action === "agent.read").map((r) => r.count)).toEqual([3]);
    expect(rows.filter((r) => r.action === "agent.rate_limited").map((r) => r.count)).toEqual([1]);
    await limited.close();
  });

  it("app.close() ends an open wait within 1 s, empty", async () => {
    const { a } = await scene();
    const c = await head(a.key);
    const w = new MessageWaits(); // the real timer: 20 s, so only the close can end it in time
    const closing = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits: w });
    await closing.ready();
    const pending = waitOn(closing, a.key, `cursor=${c}`);
    await until(() => w.open(a.agent.id) === 1);
    const t0 = Date.now();
    await closing.close();
    const res = await pending;
    expect(Date.now() - t0).toBeLessThan(1000);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ messages: [], rooms: [], cursor: c });
    expect(w.open()).toBe(0);
  });

  it("a client that hangs up releases its wait", async () => {
    const { a } = await scene();
    const c = await head(a.key);
    const t = new Timers();
    const w = new MessageWaits({ setTimer: t.set });
    const listening = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits: w });
    await listening.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
    const port = (listening.server.address() as AddressInfo).port;
    const req = http.request({ host: "127.0.0.1", port, path: `/api/v1/messages/wait?cursor=${c}`, headers: { authorization: `Bearer ${a.key}` } });
    req.on("error", () => { /* we hang up on purpose */ });
    req.end();
    await until(() => w.open(a.agent.id) === 1, 2000, "the wait to open");
    await sleep(30);
    expect(w.open(a.agent.id), "a live connection's wait stays open").toBe(1);
    req.destroy();
    await until(() => w.open(a.agent.id) === 0, 1000, "the hung-up wait to be released");
    expect(t.count).toBe(0); // its timer went with it
    await listening.close();
  });

  it("a client that hangs up before its wait is registered releases it at once (repair)", async () => {
    // Verifier finding: the close listener was wired after the auth hook's and myRooms' reads, so a socket that closed
    // during them had already fired `close` and the wait sat in the registry with its timer until the timeout.
    const { a } = await scene();
    const c = await head(a.key);
    const t = new Timers();
    const w = new CountingWaits({ setTimer: t.set });
    const listening = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits: w });
    await listening.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
    const port = (listening.server.address() as AddressInfo).port;
    const serverSockets: Socket[] = [];
    listening.server.on("connection", (s: Socket) => serverSockets.push(s));
    const req = http.request({ host: "127.0.0.1", port, agent: false, path: `/api/v1/messages/wait?cursor=${c}`, headers: { authorization: `Bearer ${a.key}` } });
    req.on("error", () => { /* we hang up on purpose */ });
    // The hang-up lands while the wait reads my rooms, before it registers: the slow database read the finding names.
    afterRead.hook = {
      match: MY_ROOMS,
      run: async () => {
        req.destroy();
        await until(() => serverSockets.length > 0 && serverSockets.every((s) => s.destroyed), 1000, "the server to see the hang-up");
        await sleep(5);
      },
    };
    req.end();
    await until(() => w.added === 1, 2000, "the wait to register");
    await until(() => w.open(a.agent.id) === 0 && t.count === 0, 1000, "the hung-up wait to be released");
    await listening.close();
  });

  it("app.close() also ends a wait that registers after the close began (repair)", async () => {
    // Verifier finding: preClose's endAll released only waits already registered; one still in the auth hook or
    // myRooms registered afterwards and held close() for its whole timeout.
    const { a } = await scene();
    const c = await head(a.key);
    const w = new MessageWaits(); // the real timer: only the close can end it in time
    const closing = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), waits: w });
    await closing.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
    const port = (closing.server.address() as AddressInfo).port;
    let closed: Promise<void> | undefined;
    afterRead.hook = { match: MY_ROOMS, run: async () => { closed = closing.close(); await sleep(20); } };
    const t0 = Date.now();
    const res = await getJson(port, `/api/v1/messages/wait?cursor=${c}&timeout=5`, a.key);
    expect(Date.now() - t0, "answered by the close, not its 5 s timeout").toBeLessThan(1000);
    expect(res.status, res.body).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ messages: [], rooms: [], cursor: c });
    await closed;
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(w.open()).toBe(0);
  }, 20_000);

  it("timeout=0 checks once and holds no slot: the agent's two open waits stay open (repair)", async () => {
    // Verifier finding: a timeout=0 call went through the registry like a long wait and released the oldest one.
    const { o, roomId, a } = await scene();
    const c = await head(a.key);
    const w1 = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    const w2 = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 2);
    expect(await result(wait(a.key, `cursor=${c}&timeout=0`))).toEqual({ messages: [], rooms: [], cursor: c });
    await sleep(10);
    expect(waits.open(a.agent.id)).toBe(2);
    const sent = await post(o, roomId, "both waits hear this");
    expect((await result(w1)).messages.map((x) => x.id)).toEqual([sent.id]);
    expect((await result(w2)).messages.map((x) => x.id)).toEqual([sent.id]);
    // A key revoked between the auth hook and the one read still answers 401 (the key is read again after it).
    afterRead.hook = { match: WAIT_READ, run: () => o.req("DELETE", `agents/${a.agent.id}/key`) };
    const res = await wait(a.key, `cursor=${c}&timeout=0`);
    expect(afterRead.hook).toBeUndefined();
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Invalid agent key" });
  });
});

describe("A4b wait: access changes end it", () => {
  it("revoke mid-wait is 401, and so is rotate", async () => {
    const { o, a } = await scene();
    const c = await head(a.key);
    const pending = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await o.req("DELETE", `agents/${a.agent.id}/key`)).statusCode).toBe(200);
    const res = await pending;
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Invalid agent key" });
    expect(waits.open(a.agent.id)).toBe(0);

    const rotated = (await o.req("POST", `agents/${a.agent.id}/key`)).json().key as string;
    const again = wait(rotated, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await o.req("POST", `agents/${a.agent.id}/key`)).statusCode).toBe(200);
    expect((await again).statusCode).toBe(401);
  });

  it("suspend mid-wait is 403 Agent suspended", async () => {
    const { a } = await scene();
    const admin = await person(app, unique("Admin"));
    await db.update(users).set({ isSiteAdmin: true }).where(eq(users.id, admin.id)); // what make-admin does
    const c = await head(a.key);
    const pending = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await admin.req("POST", `admin/agents/${a.agent.id}/suspend`)).statusCode).toBe(200);
    const res = await pending;
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: "Agent suspended" });
    expect(waits.open(a.agent.id)).toBe(0);
  });

  it("a cut to `mentions` mid-wait ends it 403 with nothing returned; a plain post after the cut never comes from a wait", async () => {
    const { o, m, roomId, a } = await scene();
    const c = await head(a.key);
    const pending = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    const res = await pending;
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ error: WAIT_ACCESS_CHANGED, change: "permissions", roomId }); // run 3, UX 32
    const plain = await post(m, roomId, "not for the agent");
    const named = await post(m, roomId, "for the agent", { mentions: [{ type: "agent", id: a.agent.id }] });
    const got = await result(wait(a.key, `cursor=${c}&timeout=0`));
    expect(got.messages.map((x) => x.id)).toEqual([named.id]);
    expect(JSON.stringify(got)).not.toContain(plain.id);
  });

  it("rows read before a scope cut never go out after it: a cut landing between the wait's read and its answer is 403", async () => {
    const { o, m, roomId, a } = await scene();
    const c = await head(a.key);
    const plain = await post(m, roomId, "HIDDEN-SOON plain post");
    afterRead.hook = { match: WAIT_READ, run: () => o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" }) };
    const res = await wait(a.key, `cursor=${c}`);
    expect(afterRead.hook).toBeUndefined(); // the cut ran in the window
    expect(res.statusCode, res.body).toBe(403);
    expect(res.body).not.toContain(plain.id);
    expect(res.body).not.toContain("HIDDEN-SOON");
  });

  it("the key is read again once the wait is registered, so a change published before then can't be missed", async () => {
    const { a } = await scene();
    const ctx = { db, bus: new InProcessBus(), names: { ready: true }, limits: new AgentLimits() } as unknown as Ctx;
    const w = new MessageWaits({ setTimer: timers.set });
    let seenOpen = -1;
    const reauth = async () => {
      seenOpen = w.open(a.agent.id); // registered (and hearing agent.access) before the re-read
      throw new HttpError(401, "Invalid agent key"); // what a key revoked in that window reads as
    };
    await expect(waitForMessages(ctx, w, { type: "agent", id: a.agent.id }, { cursor: "0", timeout: 20 }, { reauth }))
      .rejects.toMatchObject({ status: 401 });
    expect(seenOpen).toBe(1);
    expect(w.open()).toBe(0);
    expect(timers.count).toBe(0);
  });

  it("removed from the room mid-wait is 403; its next wait naming the room is 404", async () => {
    const { o, roomId, a } = await scene();
    const c = await head(a.key, `roomIds=${roomId}`); // run 3, bug 4: a cursor is for the room set it came from
    const pending = wait(a.key, `cursor=${c}&roomIds=${roomId}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await o.req("DELETE", `rooms/${roomId}/agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await pending).statusCode).toBe(403);
    expect((await wait(a.key, `cursor=${c}&timeout=0&roomIds=${roomId}`)).statusCode).toBe(404);
  });

  it("a room delete ends a wait on that room cleanly (200, empty), and a deleted room's messages never come back from a wait", async () => {
    const { o, m, roomId, a } = await scene("full");
    const keep = await roomWith(o, [], unique("kept room"));
    expect((await o.req("POST", `rooms/${keep}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    await sleep(3);
    const c = await head(a.key);
    // Run 3, bug 4: a cursor is for the room set it came from, so each filtered wait starts from its own head.
    const cDoomed = await head(a.key, `roomIds=${roomId}`);
    const cKeep = await head(a.key, `roomIds=${keep}`);
    const doomed = await post(m, roomId, "DOOMED-1 in the room that goes");
    const pending = wait(a.key, `cursor=${(await result(wait(a.key, `cursor=${cDoomed}&timeout=0&roomIds=${roomId}`))).cursor}&roomIds=${roomId}`);
    const elsewhere = wait(a.key, `cursor=${cKeep}&roomIds=${keep}`);
    await until(() => waits.open(a.agent.id) === 2);
    const name = (await o.req("GET", `rooms/${roomId}`)).json().name as string;
    expect((await o.req("DELETE", `rooms/${roomId}`, { confirmName: name })).statusCode).toBe(204);
    const ended = await result(pending);
    expect(ended.messages).toEqual([]);
    // The agent's rooms changed (agent.access "membership", as A4a closes its sockets): a wait that didn't watch the
    // deleted room ends 403, like any membership change; only the wait on the deleted room itself ends cleanly.
    const other = await elsewhere;
    expect(other.statusCode).toBe(403);
    expect(waits.open(a.agent.id)).toBe(0);
    // From the cursor before DOOMED-1: nothing from the deleted room, while it is deleted.
    const after = await result(wait(a.key, `cursor=${c}&timeout=0`));
    expect(JSON.stringify(after)).not.toContain(doomed.id);
    expect(JSON.stringify(after)).not.toContain("DOOMED");
    expect((await wait(a.key, `cursor=${cDoomed}&timeout=0&roomIds=${roomId}`)).json()).toEqual({ error: "Room not found" });
    const kept = await post(o, keep, "still here");
    expect((await result(wait(a.key, `cursor=${c}&timeout=0`))).messages.map((x) => x.id)).toEqual([kept.id]);
  });

  it("a room deleted between the wait's read and its answer: 200 and its message isn't in it (the wait reads again)", async () => {
    const { o, m, roomId, a } = await scene();
    const c = await head(a.key);
    const doomed = await post(m, roomId, "DOOMED-2");
    const name = (await o.req("GET", `rooms/${roomId}`)).json().name as string;
    afterRead.hook = { match: WAIT_READ, run: () => o.req("DELETE", `rooms/${roomId}`, { confirmName: name }) };
    const res = await result(wait(a.key, `cursor=${c}`));
    expect(afterRead.hook).toBeUndefined();
    expect(res).toEqual({ messages: [], rooms: [], cursor: c });
    expect(JSON.stringify(res)).not.toContain(doomed.id);
  });
});

describe("A4b wait: the same rule as the pages", () => {
  it("never returns a message the agent's REST page would hide: one fixture, three scopes, compared with GET messages", async () => {
    const o = await person(app, unique("Owner"));
    const m = await person(app, unique("Member"));
    const roomId = await roomWith(o, [m], unique("three scopes"));
    const pre = await post(m, roomId, "before any agent joined");
    // Two agents per owner at most (A2's default): the member brings the third, so the policy admits members.
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    await sleep(3);
    const full = await agentIn(o, roomId, "full");
    const since = await agentIn(o, roomId);
    const ment = await agentIn(m, roomId);
    expect((await o.req("PATCH", `rooms/${roomId}/agents/${ment.agent.id}`, { scope: "mentions" })).statusCode).toBe(200); // owner or mod
    const own = (await bearer(ment.key, "POST", `rooms/${roomId}/messages`, { body: "the mentions agent speaks" })).json() as MessageView;
    await post(m, roomId, "plain, after the joins");
    await post(o, roomId, "names the mentions agent", { mentions: [{ type: "agent", id: ment.agent.id }] });
    await post(o, roomId, "names the full agent only", { mentions: [{ type: "agent", id: full.agent.id }] });
    await post(m, roomId, "a reply to the mentions agent", { replyTo: own.id });
    await post(m, roomId, "a reply to the message before the joins", { replyTo: pre.id });
    const gone = await post(o, roomId, "deleted later");
    expect((await o.req("DELETE", `messages/${gone.id}`)).statusCode).toBe(204);
    const edited = await post(o, roomId, "edited later", { mentions: [{ type: "agent", id: ment.agent.id }, { type: "agent", id: since.agent.id }] });
    expect((await o.req("PATCH", `messages/${edited.id}`, { body: "edited, now" })).statusCode).toBe(200);
    const sizes: number[] = [];
    for (const a of [full, since, ment]) {
      const w = await result(wait(a.key, `cursor=0&timeout=0&roomIds=${roomId}`));
      // 2026-12-04: the page minus the agent's own posts (a wait never hands an agent its own messages).
      const page = ((await bearer(a.key, "GET", `rooms/${roomId}/messages?limit=100`)).json() as MessagePage).messages
        .filter((x) => !(x.author.type === "agent" && x.author.id === a.agent.id));
      const byId = (list: MessageView[]) => Object.fromEntries(list.map((x) => [x.id, x]));
      expect(byId(w.messages), a.agent.name).toEqual(byId(page));
      expect(w.messages.map((x) => x.id)).toEqual(page.map((x) => x.id).reverse()); // oldest first
      sizes.push(w.messages.length);
    }
    expect(sizes[0]).toBeGreaterThan(sizes[1]); // full sees the message before the joins
    expect(sizes[1]).toBeGreaterThan(sizes[2]); // mentions sees only what names it and replies to it (its own aside)
  });
});

describe("A4b: the message-order lock in postMessage", () => {
  it("2 s on the lock is 503 with Retry-After; nothing is stored and the agent's write slot is refunded", async () => {
    const { o, roomId, a } = await scene();
    const lim = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), agentLimits: new AgentLimits({ table: { writesPerAgentRoomPerMin: 1 } }) });
    await lim.ready();
    const count = async () => (await db.select({ id: messages.id }).from(messages).where(eq(messages.roomId, roomId))).length;
    const before = await count();
    failLock.on = true;
    try {
      for (const res of [
        await bearerOn(lim, a.key, "POST", `rooms/${roomId}/messages`, { body: "busy" }),
        await o.req("POST", `rooms/${roomId}/messages`, { body: "busy too" }),
      ]) {
        expect(res.statusCode).toBe(503);
        expect(res.json()).toEqual({ error: POSTS_BUSY });
        expect(res.headers["retry-after"]).toBe("1");
      }
    } finally {
      failLock.on = false;
    }
    expect(await count()).toBe(before);
    // The one write a minute this table allows is still there: the 503 was refunded.
    expect((await bearerOn(lim, a.key, "POST", `rooms/${roomId}/messages`, { body: "now it goes" })).statusCode).toBe(201);
    expect((await bearerOn(lim, a.key, "POST", `rooms/${roomId}/messages`, { body: "one too many" })).statusCode).toBe(429);
    await lim.close();
  });
});

describe("A4b wait: verifier leftovers (repair 2026-12-02)", () => {
  it("timeout and cursor that aren't plain whole numbers (1e1, 0x5, ...) are the worded 400, not read as numbers", async () => {
    const { a } = await scene();
    for (const bad of ["1e1", "0x5", "+5", " 5", "5 ", "0b1", "1_0", "Infinity", "26", "-1", "1.5", "x", ""]) {
      const res = await wait(a.key, `cursor=0&timeout=${encodeURIComponent(bad)}`);
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
      expect(res.json(), JSON.stringify(bad)).toEqual({ error: "timeout must be a whole number of seconds from 0 to 25" });
    }
    for (const bad of ["1e1", "0x5", "0x0", "0e0", "+0", "-0", "0.0"]) {
      const res = await wait(a.key, `cursor=${encodeURIComponent(bad)}&timeout=0`);
      expect(res.statusCode, bad).toBe(400);
      expect(res.json(), bad).toEqual({ error: BAD_CURSOR });
    }
    for (const ok of ["0", "7", "25", "007"]) {
      const pending = wait(a.key, `cursor=0&timeout=${ok}`);
      if (ok !== "0") {
        await until(() => waits.open(a.agent.id) === 1, 2000, `the wait with timeout=${ok}`);
        expect(timers.durations()).toContain(Number(ok) * 1000);
        timers.fireAll();
      }
      expect((await pending).statusCode, ok).toBe(200);
    }
    expect(waits.open(a.agent.id)).toBe(0);
  });

  it("an agent deleted mid-wait is 401 Invalid agent key (its key is gone), not 403", async () => {
    const { o, a } = await scene();
    const c = await head(a.key);
    const pending = wait(a.key, `cursor=${c}`);
    await until(() => waits.open(a.agent.id) === 1);
    expect((await o.req("DELETE", `agents/${a.agent.id}`)).statusCode).toBe(204);
    const res = await pending;
    expect(res.statusCode, res.body).toBe(401);
    expect(res.json()).toEqual({ error: "Invalid agent key" });
    expect(waits.open(a.agent.id)).toBe(0);
  });

  it("the read query itself leaves out a deleted room (not only through the parked membership rows)", async () => {
    // A room row marked deleted whose member rows are still in room_members (as if a delete had committed the mark
    // before moving them): only the read's own deleted_at test keeps its messages out.
    const { m, roomId, a } = await scene();
    const c = await head(a.key);
    const hidden = await post(m, roomId, "MARKED-DELETED message");
    await db.update(roomsTable).set({ deletedAt: new Date() }).where(eq(roomsTable.id, roomId));
    try {
      const got = await result(wait(a.key, `cursor=${c}&timeout=0`));
      expect(JSON.stringify(got)).not.toContain(hidden.id);
      expect(got.messages).toEqual([]);
    } finally {
      await db.update(roomsTable).set({ deletedAt: null }).where(eq(roomsTable.id, roomId));
    }
  });

  it("a wait whose own timeout fires in the same instant as an access change answers by the access change, never with a message", async () => {
    const { o, m, roomId, a } = await scene();
    const c = await head(a.key);
    const plain = await post(m, roomId, "SAME-INSTANT plain post");
    // Between the wait's read (which found the post) and its answer: the timeout fires, and in the same moment the owner
    // cuts the agent to `mentions`. The timeout came first; the access change must still decide the answer.
    afterRead.hook = {
      match: WAIT_READ,
      run: async () => {
        timers.fireAll();
        await o.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" });
      },
    };
    const res = await wait(a.key, `cursor=${c}&timeout=5`);
    expect(afterRead.hook).toBeUndefined();
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toEqual({ error: WAIT_ACCESS_CHANGED, change: "permissions", roomId }); // run 3, UX 32
    expect(res.body).not.toContain(plain.id);
  });

  it("the same with a key revoke: 401, never the message", async () => {
    const { o, m, roomId, a } = await scene();
    const c = await head(a.key);
    const plain = await post(m, roomId, "SAME-INSTANT-2");
    afterRead.hook = {
      match: WAIT_READ,
      run: async () => {
        timers.fireAll();
        await o.req("DELETE", `agents/${a.agent.id}/key`);
      },
    };
    const res = await wait(a.key, `cursor=${c}&timeout=5`);
    expect(res.statusCode, res.body).toBe(401);
    expect(res.body).not.toContain(plain.id);
  });
});
