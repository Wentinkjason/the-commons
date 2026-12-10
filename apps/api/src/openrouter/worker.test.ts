import { afterAll, beforeAll, expect, it } from "vitest";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp, type BuildAppOptions } from "../app.js";
import type { Db } from "../db/index.js";
import { InProcessBus, type BusEvent } from "../live/bus.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { PEOPLE_UNLIMITED } from "../testing/limits.js";

const root = "/api/v1/me/openrouter";
const model = "test/example";
const facts = { limit: 1, limit_reset: null, expires_at: new Date(Date.now() + 3_500_000).toISOString(),
  limit_remaining: 1, is_management_key: false, is_provisioning_key: false };
let db: Db, dispose: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let owner: Person, other: Person, roomId: string, secondRoom: string;
let houseId: string;
let holdReply: (() => Promise<void>) | undefined;
let samples: { text: string; model: string; persona?: string }[] = [];
const bus = new InProcessBus();
const fakeFetch: typeof fetch = async (input) =>
  new Response(JSON.stringify(String(input).endsWith("/auth/keys") ? { key: "synthetic-worker-key-0000000000" } : { data: facts }));
const opts = () => ({ db, bus, publicOrigin: "https://commons.example.test", limits: PEOPLE_UNLIMITED,
  openRouterPilot: { roomId, fetch: fakeFetch, models: [model],
    infer: async (request: { text: string; model: string; persona?: string }) => {
      samples.push({ text: request.text, model: request.model, persona: request.persona });
      if (holdReply) await holdReply();
      return "One local-only reply.";
    } } } as BuildAppOptions);
beforeAll(async () => {
  ({ db, close: dispose } = await testDb());
  const seed = buildApp({ db, limits: PEOPLE_UNLIMITED });
  await seed.ready();
  try {
    owner = await person(seed, "Worker Pilot Owner");
    other = await person(seed, "Worker Pilot Member");
    roomId = await roomWith(owner, [other], "Configured test room");
    secondRoom = await roomWith(owner, [other], "Not configured");
  } finally { await seed.close(); }
  app = buildApp(opts());
  await app.ready();
}, 60_000);
afterAll(async () => { await app?.close(); await dispose?.(); });
const req = (who: Person, method: "GET" | "POST" | "DELETE" | "PATCH", path: string, payload?: object) =>
  app.inject({ method, url: path, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: who.sid }, ...(payload ? { payload } : {}) });
const connect = async () => {
  const start = await req(owner, "POST", root + "/connect", { roomId, consent: true });
  expect(start.statusCode).toBe(200);
  const state = new URL(start.json().authorizationUrl).searchParams.get("state")!;
  const completed = await req(owner, "GET", root + "/callback?" + new URLSearchParams({ code: "synthetic_worker_auth", state }));
  expect(completed.headers.location).toBe("/agents?openrouter=connected");
};
const speak = (who: Person, room: string, body: string, agentId?: string) =>
  req(who, "POST", `/api/v1/rooms/${room}/messages`, { body, ...(agentId ? { mentions: [{ type: "agent", id: agentId }] } : {}) });
it("runs only on the owner's explicit mention, reads one message, and posts once as a keyless agent", async () => {
  await connect();
  const junk = await req(owner, "POST", root + "/agent", { name: "Worker Pilot", model, zzJunk: 1 });
  expect(junk.statusCode).toBe(400);
  expect(junk.json().error).toBe("Unknown field: zzJunk");
  const created = await req(owner, "POST", root + "/agent", { name: "Worker Pilot", model, persona: "Keep it brief" });
  expect(created.statusCode, created.body).toBe(201);
  const agentId = created.json().id as string;
  houseId = agentId;
  expect(created.json().key).toBeUndefined();
  expect((await req(owner, "POST", `/api/v1/agents/${agentId}/key`)).statusCode).toBe(403);
  expect((await req(owner, "POST", `/api/v1/rooms/${secondRoom}/agents`, { agentId })).statusCode).toBe(403);
  const sent: BusEvent[] = [];
  const stop = bus.subscribe((ev) => { if (ev.event === "message.created") sent.push(ev); });
  try {
    expect((await speak(owner, roomId, "The old private history should never leave")).statusCode).toBe(201);
    expect((await speak(other, roomId, "A different person asking", agentId)).statusCode).toBe(201);
    expect((await speak(owner, roomId, "Typed @Worker Pilot only")).statusCode).toBe(201);
    const wanted = await speak(owner, roomId, "The only message to send", agentId);
    expect(wanted.statusCode, wanted.body).toBe(201);
    const sendAgain = sent.find((x) => (x.data as { id?: string }).id === wanted.json().id)!;
    bus.publish(sendAgain); // duplicate bus delivery
    await expect.poll(() => sent.filter((x) => (x.data as { author?: { id?: string } }).author?.id === agentId).length)
      .toBe(1);
    expect(samples).toEqual([{ text: "The only message to send", model, persona: "Keep it brief" }]);
    expect((await req(owner, "DELETE", root)).statusCode).toBe(204);
    expect((await speak(owner, roomId, "No inference after disconnect", agentId)).statusCode).toBe(201);
    expect(samples).toHaveLength(1);
  } finally { stop(); }
});

// Beta card #21 (2026-12-07): the brake is each agent's own run, so another agent filling ITS run during inference no
// longer holds the house agent back (before the card it did, and this test checked the worker stood down). The worker
// still reads the house agent's own run before and after the model call (openrouter/worker.ts eligible).
it("another agent filling its own run during inference doesn't stop the house agent's one reply (each agent its own brake)", async () => {
  await connect();
  const setting = await req(owner, "PATCH", `/api/v1/rooms/${roomId}/settings`, { agents: { postsInARow: 1 } });
  expect(setting.statusCode, setting.body).toBe(200);
  const agent = await req(owner, "POST", "/api/v1/agents", { name: "Other test agent" });
  expect(agent.statusCode, agent.body).toBe(201);
  const added = await req(owner, "POST", `/api/v1/rooms/${roomId}/agents`, { agentId: agent.json().agent.id });
  expect(added.statusCode, added.body).toBe(201);
  let inModel!: () => void, release!: () => void;
  const invoked = new Promise<void>((resolve) => { inModel = resolve; });
  const blocked = new Promise<void>((resolve) => { release = resolve; });
  holdReply = async () => { inModel(); await blocked; };
  try {
    expect((await speak(owner, roomId, "A mention whose slot is taken", houseId)).statusCode).toBe(201);
    await invoked;
    const filled = await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/messages`, payload: { body: "I took the final slot" },
      headers: { authorization: `Bearer ${agent.json().key}` } });
    expect(filled.statusCode, filled.body).toBe(201);
  } finally { holdReply = undefined; release(); }
  await new Promise((resolve) => setTimeout(resolve, 200));
  const listing = await req(owner, "GET", `/api/v1/rooms/${roomId}/messages`);
  expect(listing.statusCode).toBe(200);
  // The earlier test's one reply, and this one's.
  expect(listing.json().messages.filter((m: { author: { id: string } }) => m.author.id === houseId)).toHaveLength(2);
  // The other agent is at its own limit of 1: its next post is refused.
  const again = await app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/messages`, payload: { body: "and another" },
    headers: { authorization: `Bearer ${agent.json().key}` } });
  expect(again.statusCode, again.body).toBe(429);
});

it("uses the real spend adapter only after the owner confirms an isolated account", async () => {
  let billed = 0;
  const live = buildApp({
    ...opts(), bus: new InProcessBus(),
    openRouterPilot: {
      roomId, modelPolicies: [{
        model, provider: "reviewed-provider", promptUsdPerMillion: 1, completionUsdPerMillion: 1, reviewedUntil: Date.now() + 600_000,
      }],
      fetch: async (url, init) => {
        if (String(url).endsWith("/auth/keys")) return new Response(JSON.stringify({ key: "synthetic-connect-worker-spend" }));
        if (String(url).endsWith("/key")) return new Response(JSON.stringify({ data: { ...facts, organization_id: null } }));
        expect(url).toBe("https://openrouter.ai/api/v1/chat/completions");
        const body = JSON.parse(String(init?.body));
        expect(body.messages[1].content).toBe("A single isolated message");
        expect(body.provider).toMatchObject({ only: ["reviewed-provider"], zdr: true, data_collection: "deny", allow_fallbacks: false });
        billed++;
        return new Response(JSON.stringify({ model, choices: [{ message: { content: "A billed test reply" } }], usage: { cost: 0.0004 } }));
      },
    },
  });
  await live.ready();
  const call = (method: "GET" | "POST", path: string, payload?: object) => live.inject({
    method, url: path, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: owner.sid }, ...(payload ? { payload } : {}),
  });
  try {
    expect((await call("POST", root + "/connect", { roomId, consent: true })).statusCode).toBe(400);
    const start = await call("POST", root + "/connect", { roomId, consent: true, isolatedAccount: true });
    expect(start.statusCode, start.body).toBe(200);
    const state = new URL(start.json().authorizationUrl).searchParams.get("state")!;
    expect((await call("GET", root + "/callback?" + new URLSearchParams({ code: "synthetic_spend_code", state }))).headers.location)
      .toBe("/agents?openrouter=connected");
    expect((await call("POST", `/api/v1/rooms/${roomId}/messages`, {
      body: "A single isolated message", mentions: [{ type: "agent", id: houseId }],
    })).statusCode).toBe(201);
    await expect.poll(async () => (await call("GET", root)).json().spend?.spentUsd).toBe(0.0004);
    expect(billed).toBe(1);
  } finally { await live.close(); }
});
