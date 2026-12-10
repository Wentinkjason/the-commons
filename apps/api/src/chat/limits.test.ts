// What: PHASE2-SPEC A5a's tests through the app (in-memory PGlite, app.inject, the limiter's clock injected through
// BuildAppOptions.agentLimits, so no test sleeps): the 11th post or edit in a minute is 429; the room cap spans agents;
// one owner's agents share a bucket (per room and across rooms); two agents alternating meet 429 "Waiting for a person",
// a person posts and the next passes; every 429 carries Retry-After and a retryAfter that agree; people's writes count
// in their own buckets (since decision 9, 2026-12-04), never agents'; calls are counted in the auth hook; reactions per agent; a refused or failed write isn't counted; the "in a
// row" count survives a restart (read from the database); a deleted agent's counters expire.
// Why: these are the numbers an outside agent meets first; they must hold on the real routes, not only in the class.
// How to tell it works: all pass under `npm test`.
// What makes it stale: A4a (socket ops count as calls: add a socket case), A6 (MCP calls the same services: add a
// post_message case), a change to the table (core/limits.ts AGENT_LIMITS).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SESSION_COOKIE, type CreatedAgentKey, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { NOT_FOR_AGENTS } from "../agents/auth.js";
import { AgentLimits, SLOW_DOWN, WAITING_FOR_A_PERSON, WAITING_LIFTS, WAITING_RETRY_SEC, waitingHint } from "../core/limits.js";

type App = ReturnType<typeof buildApp>;
type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
type Res = Awaited<ReturnType<App["inject"]>>;

const MIN = 60_000;
const clock = { t: 1_800_000_000_000 };
let db: Db;
let close: () => Promise<void>;
let app: App;
let limits: AgentLimits;

beforeAll(async () => {
  ({ db, close } = await testDb());
  limits = new AgentLimits({ now: () => clock.t });
  app = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: limits });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

/** Every test starts in a fresh minute (and a fresh day: nothing from an earlier test is still in a window). */
const nextDay = () => { clock.t += 25 * 60 * MIN; };

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

async function agentOf(p: Person): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: `/api/v1/${u}`,
    headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function addAgent(p: Person, roomId: string, a: CreatedAgentKey) {
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id });
  expect(res.statusCode, res.body).toBe(201);
}

async function openPolicy(owner: Person, roomId: string) {
  const res = await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
  expect(res.statusCode, res.body).toBe(200);
}

const agentPost = (a: CreatedAgentKey, roomId: string, body = unique("agent says")) =>
  bearer(a.key, "POST", `rooms/${roomId}/messages`, { body });

async function agentPosted(a: CreatedAgentKey, roomId: string): Promise<MessageView> {
  const res = await agentPost(a, roomId);
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function personPosted(p: Person, roomId: string): Promise<MessageView> {
  const res = await p.req("POST", `rooms/${roomId}/messages`, { body: unique("person says") });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

/** `n` agent posts, a person's post after each (so "in a row" never binds; people are never counted). */
async function postsWithPerson(a: CreatedAgentKey, p: Person, roomId: string, n: number) {
  for (let i = 0; i < n; i++) {
    await agentPosted(a, roomId);
    await personPosted(p, roomId);
  }
}

/**
 * A 429 as the spec states it: exactly { error, retryAfter }, and a Retry-After header holding the same seconds.
 * "Waiting for a person" also carries `lifts` and `hint` since 2026-12-04 (outside agents' findings): what lifts it.
 */
function expect429(res: Res, error = SLOW_DOWN, inARow = limits.table.postsInARow): number {
  expect(res.statusCode, res.body).toBe(429);
  const body = res.json() as { error: string; retryAfter: number };
  const words = error === WAITING_FOR_A_PERSON ? { lifts: WAITING_LIFTS.room, hint: waitingHint("room", inARow) } : {};
  expect(body).toEqual({ error, ...words, retryAfter: expect.any(Number) });
  expect(Number.isInteger(body.retryAfter) && body.retryAfter >= 1).toBe(true);
  expect(res.headers["retry-after"]).toBe(String(body.retryAfter));
  return body.retryAfter;
}

describe("A5a: agents' rate limits on the real routes", () => {
  it("the 11th post or edit by one agent in one room in a minute is 429, with Retry-After; a minute later it passes", async () => {
    nextDay();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    await addAgent(owner, roomId, a);
    const mine: MessageView[] = [];
    for (let i = 0; i < 5; i++) {
      mine.push(await agentPosted(a, roomId));
      clock.t += 1000;
    }
    for (let i = 0; i < 5; i++) {
      const res = await bearer(a.key, "PATCH", `messages/${mine[i].id}`, { body: `edited ${i}` });
      expect(res.statusCode, res.body).toBe(200);
      clock.t += 1000;
    }
    // Ten in the last ten seconds; the first leaves the window 60 s after it was counted, 50 s from now.
    expect(expect429(await agentPost(a, roomId))).toBe(50);
    const edit = await bearer(a.key, "PATCH", `messages/${mine[0].id}`, { body: "one edit too many" });
    expect(expect429(edit)).toBe(50);
    // Nothing was written by the refusals.
    const page = await owner.req("GET", `rooms/${roomId}/messages?limit=100`);
    expect(page.json().messages.map((m: MessageView) => m.body)).not.toContain("one edit too many");
    expect(page.json().messages).toHaveLength(5);
    // An edit that changes nothing writes nothing and isn't counted: still 429 for real writes, 200 for the no-op.
    expect((await bearer(a.key, "PATCH", `messages/${mine[4].id}`, { body: "edited 4" })).statusCode).toBe(200);
    clock.t += 50_000; // the first post's minute is over: exactly one more fits
    await agentPosted(a, roomId);
    expect429(await agentPost(a, roomId));
  });

  it("all agents in one room share 30 a minute: across owners, the fourth agent's first post is 429, and it posts elsewhere", async () => {
    nextDay();
    // With the table's numbers two agents can write at most 20 a minute in one room (10 each), so the room cap binds
    // from three agents up: here three agents of three owners fill it, and a fourth (the third owner's second) is refused.
    const [p, q, r] = [await person(app), await person(app), await person(app)];
    const roomId = await roomWith(p, [q, r]);
    await openPolicy(p, roomId);
    const [ap, aq, ar, ar2] = [await agentOf(p), await agentOf(q), await agentOf(r), await agentOf(r)];
    await addAgent(p, roomId, ap);
    await addAgent(q, roomId, aq);
    await addAgent(r, roomId, ar);
    await addAgent(r, roomId, ar2);
    for (const a of [ap, aq, ar]) await postsWithPerson(a, p, roomId, 10);
    expect429(await agentPost(ar2, roomId));
    const elsewhere = await roomWith(r);
    await addAgent(r, elsewhere, ar2);
    await agentPosted(ar2, elsewhere);
  });

  it("the room cap spans two agents (the room's number lowered to 12 for this app, so two agents can reach it)", async () => {
    const t = { now: clock.t };
    const small = new AgentLimits({ now: () => t.now, table: { writesPerRoomPerMin: 12 } });
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: small });
    await app2.ready();
    try {
      const owner = await person(app2);
      const other = await person(app2);
      const roomId = await roomWith(owner, [other]);
      const policy = await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } });
      expect(policy.statusCode).toBe(200);
      const mk = async (who: Person) => (await who.req("POST", "agents", { name: unique("Bot") })).json() as CreatedAgentKey;
      const [a, b] = [await mk(owner), await mk(other)];
      for (const [who, ag] of [[owner, a], [other, b]] as const) {
        expect((await who.req("POST", `rooms/${roomId}/agents`, { agentId: ag.agent.id })).statusCode).toBe(201);
      }
      const post = (ag: CreatedAgentKey) => app2.inject({
        method: "POST", url: `/api/v1/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${ag.key}` },
        payload: { body: unique("x") },
      });
      for (let i = 0; i < 6; i++) {
        for (const ag of [a, b]) expect((await post(ag)).statusCode).toBe(201);
        expect((await owner.req("POST", `rooms/${roomId}/messages`, { body: unique("p") })).statusCode).toBe(201);
      }
      expect429(await post(a)); // each agent has 6 of its own 10: only the room's 12 is full
      expect429(await post(b));
    } finally {
      await app2.close();
    }
  });

  it("one owner's agents share a bucket: 15 a minute in one room, 45 across rooms; one agent 30 across rooms", async () => {
    nextDay();
    const owner = await person(app);
    const [r1, r2, r3, r4] = [await roomWith(owner), await roomWith(owner), await roomWith(owner), await roomWith(owner)];
    const [a1, a2] = [await agentOf(owner), await agentOf(owner)];
    for (const room of [r1, r2, r3, r4]) {
      await addAgent(owner, room, a1);
      await addAgent(owner, room, a2);
    }
    // Per room: a1's 10 and a2's 5 make the owner's 15 in r1; a2's 6th there is 429 though a2 has only 5 of its own 10.
    await postsWithPerson(a1, owner, r1, 10);
    await postsWithPerson(a2, owner, r1, 5);
    expect429(await agentPost(a2, r1));
    // Across rooms: a1 fills its own 30 (10 in r2 and r3 too); its first post in r4 is 429 (only its all-rooms bucket).
    await postsWithPerson(a1, owner, r2, 10);
    await postsWithPerson(a1, owner, r3, 10);
    expect429(await agentPost(a1, r4));
    // a2's 5 in r2 and r3 bring the owner to 45 (15 per room); a2's first in r4 is 429 (only the owner's all-rooms bucket).
    await postsWithPerson(a2, owner, r2, 5);
    await postsWithPerson(a2, owner, r3, 5);
    expect429(await agentPost(a2, r4));
    // Someone else's agent in r4 is unaffected.
    const other = await person(app);
    const theirs = await agentOf(other);
    const inv = await owner.req("POST", `rooms/${r4}/invites`, {});
    expect((await other.req("POST", `invites/${inv.json().code}/accept`)).statusCode).toBe(200);
    await openPolicy(owner, r4);
    await addAgent(other, r4, theirs);
    await agentPosted(theirs, r4);
  });

  // 2026-12-05: the default is 15 (was 8: "the ninth post"); chat/room-brake.test.ts has a room's own number and the line.
  // Beta card #21 (2026-12-07): the run is each agent's own; one agent at its limit never stops another.
  it("one agent's 16th post is 429 'Waiting for a person' while another agent still posts; a person posts and the next passes", async () => {
    nextDay();
    const owner = await person(app);
    const friend = await person(app);
    const roomId = await roomWith(owner, [friend]);
    await openPolicy(owner, roomId);
    const [a, b] = [await agentOf(owner), await agentOf(friend)];
    await addAgent(owner, roomId, a);
    await addAgent(friend, roomId, b);
    await personPosted(owner, roomId);
    for (let i = 0; i < 15; i++) {
      if (i && i % 8 === 0) clock.t += MIN; // one agent's 10 a minute in a room is a window, not this test's subject
      await agentPosted(a, roomId);
    }
    expect(expect429(await agentPost(a, roomId), WAITING_FOR_A_PERSON)).toBe(WAITING_RETRY_SEC);
    await agentPosted(b, roomId); // b's own count: a's 15 used none of it
    // Edits and reactions are not posts: they still work while the room waits.
    // The newest chat message (2026-12-05: the newest row is now the room's "Agents are waiting" line, which is fixed).
    const page = (await owner.req("GET", `rooms/${roomId}/messages?limit=5`)).json().messages as MessageView[];
    expect(page[1].system).toEqual({ kind: "agents.waiting", count: 15 }); // under b's post
    const last = page.find((m) => !m.system)!;
    const lastAuthor = last.author.id === a.agent.id ? a : b;
    expect((await bearer(lastAuthor.key, "PATCH", `messages/${last.id}`, { body: "fixed a typo" })).statusCode).toBe(200);
    expect((await bearer(a.key, "PUT", `messages/${last.id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
    clock.t += 30 * MIN; // time alone doesn't lift it
    expect429(await agentPost(a, roomId), WAITING_FOR_A_PERSON);
    await personPosted(friend, roomId);
    await agentPosted(b, roomId);
    await agentPosted(a, roomId);
    // Another room never waited.
    const other = await roomWith(owner);
    await addAgent(owner, other, a);
    await agentPosted(a, other);
  });

  it("the 'in a row' count survives a restart: a new process reads the room's trailing agent posts", async () => {
    nextDay();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const [a, b] = [await agentOf(owner), await agentOf(owner)];
    await addAgent(owner, roomId, a);
    await addAgent(owner, roomId, b);
    for (let i = 0; i < 15; i++) {
      if (i && i % 8 === 0) clock.t += MIN; // one agent's 10 a minute in a room is a window, not this test's subject
      await agentPosted(a, roomId); // beta card #21: a's own run
    }
    clock.t += MIN;
    await agentPosted(b, roomId); // another agent's post between neither counts toward a's run nor breaks it
    // A second app on the same database with its own, empty limiter: as after a restart.
    const fresh = new AgentLimits({ now: () => clock.t });
    const app2 = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(100_000), agentLimits: fresh });
    await app2.ready();
    try {
      const post = (ag: CreatedAgentKey) => app2.inject({
        method: "POST", url: `/api/v1/rooms/${roomId}/messages`, headers: { authorization: `Bearer ${ag.key}` },
        payload: { body: unique("after restart") },
      });
      expect429(await post(a), WAITING_FOR_A_PERSON);
      expect((await post(b)).statusCode).toBe(201); // b seeds its own run (1)
      const p = await app2.inject({
        method: "POST", url: `/api/v1/rooms/${roomId}/messages`, headers: { "x-commons": "1" },
        cookies: { [SESSION_COOKIE]: owner.sid }, payload: { body: "I'm here" },
      });
      expect(p.statusCode, p.body).toBe(201);
      expect((await post(a)).statusCode).toBe(201);
    } finally {
      await app2.close();
    }
  });

  // Changed 2026-12-05 (owner decision 2026-12-04 item 9, TG 37223): people have limits of their own now (30 posts and
  // edits a minute in one room, 60 reactions a minute: core/person-limits.test.ts has each), counted apart from agents'.
  // Before, this case was "people are never limited: 40 posts, 12 edits and 35 reactions in a minute".
  it("people's writes count in their own buckets (decision 9), never in agents': 20 posts and 10 edits fill the room's 30; 35 reactions pass", async () => {
    nextDay();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    await addAgent(owner, roomId, a);
    const mine: MessageView[] = [];
    for (let i = 0; i < 20; i++) mine.push(await personPosted(owner, roomId));
    for (let i = 0; i < 10; i++) {
      expect((await owner.req("PATCH", `messages/${mine[i].id}`, { body: `edit ${i}` })).statusCode).toBe(200);
    }
    expect(expect429(await owner.req("POST", `rooms/${roomId}/messages`, { body: "the 31st" }))).toBe(60);
    for (let i = 0; i < 35; i++) {
      const emoji = encodeURIComponent(i % 2 ? "👍" : "🎉");
      expect((await owner.req("PUT", `messages/${mine[i % 20].id}/reactions/${emoji}`)).statusCode).toBeLessThan(300);
    }
    // The room's 30 and the owner's 15 are agents' buckets: the person's 65 writes left them empty.
    for (let i = 0; i < 8; i++) await agentPosted(a, roomId);
  });

  it("calls are counted in the auth hook: 300 a minute per agent, denied routes included; 429 + Retry-After; a person's calls never", async () => {
    nextDay();
    const owner = await person(app);
    const a = await agentOf(owner);
    for (let i = 0; i < 298; i++) {
      const res = await bearer(a.key, "GET", "agents/me");
      if (res.statusCode !== 200) throw new Error(`call ${i}: ${res.statusCode} ${res.body}`);
    }
    expect((await bearer(a.key, "POST", "rooms", { name: "nope", visibility: "private" })).json()).toEqual({ error: NOT_FOR_AGENTS }); // 299
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200); // 300
    expect(expect429(await bearer(a.key, "GET", "agents/me"))).toBe(60);
    expect429(await bearer(a.key, "GET", "rooms"));
    // Another agent of the same owner has its own 300.
    const b = await agentOf(owner);
    expect((await bearer(b.key, "GET", "agents/me")).statusCode).toBe(200);
    // People: 320 requests in the same minute, all answered.
    for (let i = 0; i < 320; i++) {
      const res = await owner.req("GET", "me");
      if (res.statusCode !== 200) throw new Error(`person call ${i}: ${res.statusCode}`);
    }
    clock.t += MIN;
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(200);
  });

  it("reactions per agent: 30 a minute, adds and removes alike", async () => {
    nextDay();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    await addAgent(owner, roomId, a);
    const msg = await personPosted(owner, roomId);
    const url = `messages/${msg.id}/reactions/${encodeURIComponent("👍")}`;
    for (let i = 0; i < 30; i++) {
      const res = await bearer(a.key, i % 2 ? "DELETE" : "PUT", url);
      expect(res.statusCode, res.body).toBe(200);
    }
    expect429(await bearer(a.key, "PUT", url));
    expect429(await bearer(a.key, "DELETE", url));
    await agentPosted(a, roomId); // posts are another bucket
    clock.t += MIN;
    expect((await bearer(a.key, "PUT", url)).statusCode).toBe(200);
  });

  it("a write that fails isn't counted: ten posts refused inside the transaction leave all ten slots", async () => {
    nextDay();
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    await addAgent(owner, roomId, a);
    // 2026-12-05: the room's own number set to 8 (the old default), so the run binds before this agent's 10 a minute.
    expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { postsInARow: 8 } })).statusCode).toBe(200);
    const stranger = await person(app);
    for (let i = 0; i < 12; i++) {
      // "Not in this room" is decided inside postMessage's transaction, after the slot was taken: it is refunded.
      const res = await bearer(a.key, "POST", `rooms/${roomId}/messages`, { body: "hi", mentions: [{ type: "user", id: stranger.id }] });
      expect(res.statusCode, res.body).toBe(400);
    }
    for (let i = 0; i < 8; i++) await agentPosted(a, roomId); // the in-a-row count wasn't touched either
    expect429(await agentPost(a, roomId), WAITING_FOR_A_PERSON, 8);
    await personPosted(owner, roomId);
    await agentPosted(a, roomId); // 9 of 10
    await agentPosted(a, roomId); // 10 of 10
    expect429(await agentPost(a, roomId));
  });

  it("a deleted agent's counters expire with their windows: nothing it left is held a day later", async () => {
    nextDay();
    clock.t += 1; // and past the sweep's minute
    expect(limits.held()).toBe(0); // every earlier test's counters are gone after a day
    const owner = await person(app);
    const roomId = await roomWith(owner);
    const a = await agentOf(owner);
    await addAgent(owner, roomId, a);
    for (let i = 0; i < 3; i++) await agentPosted(a, roomId);
    expect(limits.held()).toBeGreaterThan(0);
    expect((await owner.req("DELETE", `agents/${a.agent.id}`)).statusCode).toBe(204);
    expect((await bearer(a.key, "GET", "agents/me")).statusCode).toBe(401); // gone: it can't add to them
    nextDay();
    expect(limits.held()).toBe(0);
  });
});
