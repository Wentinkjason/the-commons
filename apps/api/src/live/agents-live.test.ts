// What: PHASE2-SPEC A4a (Live) end to end: agents open /ws with their key, and see only what their read scope shows.
// Real `ws` clients against the app on an ephemeral port (PGlite in memory), people's sockets beside them.
// Why: the hub forwarded every room event to every subscriber. An agent socket must get listed event types only
// (default deny), message and reaction events only when core/access.ts isVisible says so (the twin of the visibleSql
// every REST read joins), and must close at once when its key, status, permissions or membership change. Meta that
// decides visibility travels beside the event, never inside the JSON a browser gets; agent.access never reaches a socket.
// How to tell it works: every test here passes. Each was written before the code it tests (A4a) and failed on the hub
// at 1b1e9dc (agents could not open /ws at all: 403 "Agents can't use this route"). The A4a review's repair added the
// stale-widening grant test, the direct "no agent.access frame" case (person and agent sockets across a PATCH and a
// rotate), the post:false typing case, and moved the file-wide frame scan to the last test (no count it depends on);
// its race findings are in live/access-races.test.ts.
// What makes it stale: a new event type (add it to the hub's agent list or it stays hidden: the "unlisted" test pins
// that), a new scope (visibleSql and isVisible move together), A5a's ctx.limits taking over the socket and op limits,
// A5b's suspend publishing agent.access "status", or a second API process (PostgresNotifyBus must carry meta beside the
// event).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type CreatedAgentKey } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { InProcessBus, type AgentAccessEvent } from "./bus.js";
import {
  AGENT_ACCESS_CLOSE, AGENT_FLOOD_CLOSE, AGENT_KEY_CLOSE, AGENT_OPS_MAX, LiveHub,
} from "./hub.js";
import { AGENT_LIMITS } from "../core/limits.js"; // A4a meets A5: the socket cap is A5a's number (hub's copy deleted)
import { EventEmitter } from "node:events";

type Method = "GET" | "POST" | "PATCH" | "PUT" | "DELETE";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let bus: InProcessBus;
let port: number;
const access: AgentAccessEvent[] = [];
/** Every frame any socket in this file received, raw text: none may carry meta or agent.access. */
const allFrames: string[] = [];

beforeAll(async () => {
  ({ db, close } = await testDb());
  bus = new InProcessBus();
  bus.subscribeAgentAccess((ev) => access.push(ev));
  app = buildApp({ db, bus });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

interface Client {
  ws: WebSocket;
  received: any[];
  send: (o: unknown) => void;
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  closed: Promise<number>;
}

type Dialled = { client: Client; status?: undefined } | { client?: undefined; status: number; body: string };

/** Open /ws with these headers; resolves the client, or the HTTP status the upgrade got instead. */
function dial(headers: Record<string, string>, toPort = port): Promise<Dialled> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${toPort}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    const closed = new Promise<number>((r) => ws.on("close", (code) => r(code)));
    ws.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (d: Buffer) => { body += d.toString(); });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
      res.on("error", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    ws.on("message", (raw) => {
      const text = raw.toString();
      allFrames.push(text);
      const m = JSON.parse(text);
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", (e) => { if (ws.readyState !== ws.CLOSED) reject(e); });
    ws.on("open", () =>
      resolve({
        client: {
          ws,
          received,
          closed,
          send: (o) => ws.send(JSON.stringify(o)),
          next: (pred, ms = 3000) => {
            const hit = received.find(pred);
            if (hit) return Promise.resolve(hit);
            return new Promise((res, rej) => {
              const w = { pred, resolve: (m: any) => { clearTimeout(t); res(m); } };
              const t = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
              waiters.push(w);
            });
          },
        },
      }),
    );
  });
}

async function open(headers: Record<string, string>): Promise<Client> {
  const d = await dial(headers);
  if (!d.client) throw new Error(`upgrade refused: ${d.status} ${d.body}`);
  return d.client;
}
const asPerson = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const asAgent = (key: string) => open({ authorization: `Bearer ${key}` });

async function subscribe(c: Client, roomId: string) {
  c.send({ op: "subscribe", roomIds: [roomId] });
  const ack = await c.next((m) => m.op === "subscribed" && !m.auto && (m.roomIds.includes(roomId) || m.refused.includes(roomId)));
  return ack;
}

function bearer(key: string, method: Method, u: string, payload?: unknown) {
  return app.inject({
    method, url: u.startsWith("/") ? u : `/api/v1/${u}`,
    headers: { authorization: `Bearer ${key}` },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}

async function agentOf(p: Person, body: Record<string, unknown> = {}): Promise<CreatedAgentKey> {
  const res = await p.req("POST", "agents", { name: unique("Bot"), ...body });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

async function addAgent(p: Person, roomId: string, agentId: string) {
  const res = await p.req("POST", `rooms/${roomId}/agents`, { agentId });
  expect(res.statusCode, res.body).toBe(201);
  // Beta card #20 (2026-12-07): new agent members start at `mentions`; these tests hear every message ring (`all`).
  expect((await p.req("PUT", `rooms/${roomId}/agents/${agentId}/notify`, { notify: "all" })).statusCode).toBe(200);
}

async function post(p: Person | string, roomId: string, body: string, extra: Record<string, unknown> = {}): Promise<string> {
  const res = typeof p === "string"
    ? await bearer(p, "POST", `rooms/${roomId}/messages`, { body, ...extra })
    : await p.req("POST", `rooms/${roomId}/messages`, { body, ...extra });
  expect(res.statusCode, res.body).toBe(201);
  return res.json().id as string;
}

/** A room with its owner P, P's agents A (the one under test) and B (only ever mentioned), A at `scope`. */
async function scene(scope: "since_join" | "mentions" | "full") {
  const p = await person(app, unique("Owner"));
  const roomId = await roomWith(p, [], unique("live room"));
  const m0 = await post(p, roomId, "m0 before the join");
  await sleep(5); // keep m0 out of the join's millisecond (core/access.ts compares at ms precision)
  const a = await agentOf(p, { modelLabel: "Test Model" });
  const b = await agentOf(p);
  await addAgent(p, roomId, a.agent.id);
  await addAgent(p, roomId, b.agent.id);
  if (scope !== "since_join") {
    const res = await p.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope });
    expect(res.statusCode, res.body).toBe(200);
  }
  await sleep(5);
  const a1 = await post(a.key, roomId, "a1 by the agent");
  return { p, roomId, a, b, m0, a1 };
}

/** A socket the hub can attach without a network (as in live/session-end.test.ts). */
class FakeSocket extends EventEmitter {
  readonly OPEN = 1;
  readonly CLOSED = 3;
  readyState = 1;
  bufferedAmount = 0;
  sent: any[] = [];
  closedWith?: number;
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close(code?: number) { this.closedWith = code; this.readyState = 3; this.emit("close"); }
  terminate() { this.readyState = 3; this.emit("close"); }
}

const created = (c: Client) => c.received.filter((m) => m.event === "message.created").map((m) => m.data.body as string);
const LISTED = new Set(["message.created", "message.edited", "message.deleted", "reaction.added", "reaction.removed",
  "member.joined", "member.left", "member.updated", "typing", "notification.created"]);

describe("A4a: what an agent socket sees, under each scope", () => {
  for (const scope of ["since_join", "mentions", "full"] as const) {
    it(`${scope}: listed events only, message and reaction events only when visible, replyTo and agentMentions trimmed`, async () => {
      const { p, roomId, a, b, m0, a1 } = await scene(scope);
      const ag = await asAgent(a.key);
      const ack = await subscribe(ag, roomId);
      expect(ack.roomIds).toEqual([roomId]);
      const pc = await asPerson(p);
      await subscribe(pc, roomId);

      const t0 = Date.now();
      const m1 = await post(p, roomId, "m1 plain");
      if (scope !== "mentions") {
        await ag.next((m) => m.event === "message.created" && m.data.body === "m1 plain", 500);
        expect(Date.now() - t0).toBeLessThan(500);
      }
      const m2 = await post(p, roomId, "m2 names the agent", { mentions: [{ type: "agent", id: a.agent.id }] });
      await post(p, roomId, "m3 replies to the agent", { replyTo: a1 });
      await post(p, roomId, "m4 names the other agent", { mentions: [{ type: "agent", id: b.agent.id }] });
      await post(p, roomId, "m5 replies to m0", { replyTo: m0 });
      await post(p, roomId, "m6 names both agents", { mentions: [{ type: "agent", id: a.agent.id }, { type: "agent", id: b.agent.id }] });
      expect((await p.req("PATCH", `messages/${m0}`, { body: "m0 edited" })).statusCode).toBe(200);
      expect((await p.req("PATCH", `messages/${m1}`, { body: "m1 edited" })).statusCode).toBe(200);
      for (const id of [m0, m1, m2]) expect((await p.req("PUT", `messages/${id}/reactions/${encodeURIComponent("👍")}`)).statusCode).toBe(200);
      pc.send({ op: "typing", roomId });
      expect((await p.req("DELETE", `messages/${m0}`)).statusCode).toBe(204);
      // Unlisted event types, published as any future write path would. (TABLETOP-SPEC T2a, 2026-12-04: `game.state` left
      // this list: it has the hub's "game." hook now, and its cases, a hand-published one with no meta included, are
      // tabletop/table-live.test.ts.)
      for (const event of ["card.updated", "voice.speaker", "notification.created"] as const) {
        await bus.publish({ event, roomId, data: { secret: event }, at: new Date().toISOString() });
      }
      await bus.publishToMember(`agent:${a.agent.id}`, { event: "message.created", roomId, data: { body: "never" }, at: "" });
      await post(p, roomId, "end", { mentions: [{ type: "agent", id: a.agent.id }] });
      await ag.next((m) => m.event === "message.created" && m.data.body === "end");
      await pc.next((m) => m.event === "message.created" && m.data.body === "end");
      await sleep(50);

      const events = ag.received.filter((m) => m.event);
      for (const e of events) expect(LISTED.has(e.event), e.event).toBe(true);
      // The room-channel notification.created published by hand above is not addressed to it and never arrives. Since A4b
      // its own do, on its member channel: one per message that named it by id (m2, m6, end), under every scope.
      expect(events.some((e) => e.event === "notification.created" && JSON.stringify(e.data).includes("secret"))).toBe(false);
      expect(events.filter((e) => e.event === "notification.created" && e.data.kind === "mention").map((e) => e.data.excerpt))
        .toEqual(["m2 names the agent", "m6 names both agents", "end"]);
      // Every message rings (2026-12-05): each message it may read and that doesn't mention it renews its room line, one
      // frame per message with the newest text; under `mentions` only the reply to its own message.
      const lines = events.filter((e) => e.event === "notification.created" && e.data.kind === "message");
      expect(lines.map((e) => e.data.excerpt)).toEqual(scope === "mentions"
        ? ["m3 replies to the agent"]
        : ["m1 plain", "m3 replies to the agent", "m4 names the other agent", "m5 replies to m0"]);
      expect(new Set(lines.map((e) => e.data.id)).size).toBe(1); // one row, renewed
      expect(events.some((e) => JSON.stringify(e).includes("never"))).toBe(false);

      const all = ["m1 plain", "m2 names the agent", "m3 replies to the agent", "m4 names the other agent", "m5 replies to m0", "m6 names both agents", "end"];
      const want: Record<typeof scope, string[]> = {
        since_join: all,
        mentions: ["m2 names the agent", "m3 replies to the agent", "m6 names both agents", "end"],
        full: all,
      };
      expect(created(ag)).toEqual(want[scope]);
      const edits = events.filter((e) => e.event === "message.edited").map((e) => e.data.id);
      expect(edits).toEqual({ since_join: [m1], mentions: [], full: [m0, m1] }[scope]);
      const reacts = events.filter((e) => e.event === "reaction.added").map((e) => e.data.messageId);
      expect(reacts).toEqual({ since_join: [m1, m2], mentions: [m2], full: [m0, m1, m2] }[scope]);
      const deletes = events.filter((e) => e.event === "message.deleted").map((e) => e.data.id);
      expect(deletes).toEqual(scope === "full" ? [m0] : []);
      expect(events.some((e) => e.event === "typing")).toBe(scope !== "mentions");

      // A reply to a message the scope hides arrives without the hidden id; under full the reply keeps it.
      const m5 = events.find((e) => e.event === "message.created" && e.data.body === "m5 replies to m0");
      if (scope === "since_join") expect(m5.data).not.toHaveProperty("replyTo");
      if (scope === "full") expect(m5.data.replyTo).toBe(m0);
      const m3 = events.find((e) => e.event === "message.created" && e.data.body === "m3 replies to the agent");
      expect(m3.data.replyTo).toBe(a1);
      // agentMentions on an agent socket: its own id when it was mentioned, never another agent's.
      expect(events.find((e) => e.data?.body === "m2 names the agent").data.agentMentions).toEqual([a.agent.id]);
      const m4 = events.find((e) => e.data?.body === "m4 names the other agent");
      if (m4) expect(m4.data).not.toHaveProperty("agentMentions");
      expect(events.find((e) => e.data?.body === "m6 names both agents").data.agentMentions).toEqual([a.agent.id]);

      // The person's socket is unchanged: everything, ids and all.
      expect(created(pc)).toEqual(all);
      expect(pc.received.find((m) => m.data?.body === "m6 names both agents").data.agentMentions).toEqual([a.agent.id, b.agent.id].sort());
      expect(pc.received.find((m) => m.data?.body === "m4 names the other agent").data.agentMentions).toEqual([b.agent.id]);
      expect(pc.received.find((m) => m.data?.body === "m5 replies to m0").data.replyTo).toBe(m0);
      for (const event of ["card.updated", "voice.speaker"]) expect(pc.received.some((m) => m.event === event)).toBe(true);
      ag.ws.close();
      pc.ws.close();
    });
  }

  it("REST pages trim agentMentions for an agent the same way (its own id only, all of them on its own messages)", async () => {
    const { p, roomId, a, b } = await scene("full");
    await post(p, roomId, "names b", { mentions: [{ type: "agent", id: b.agent.id }] });
    await post(p, roomId, "names a", { mentions: [{ type: "agent", id: a.agent.id }] });
    await post(a.key, roomId, "a names b", { mentions: [{ type: "agent", id: b.agent.id }] });
    const page = (await bearer(a.key, "GET", `rooms/${roomId}/messages`)).json().messages as any[];
    expect(page.find((m) => m.body === "names b")).not.toHaveProperty("agentMentions");
    expect(page.find((m) => m.body === "names a").agentMentions).toEqual([a.agent.id]);
    expect(page.find((m) => m.body === "a names b").agentMentions).toEqual([b.agent.id]);
    const people = (await p.req("GET", `rooms/${roomId}/messages`)).json().messages as any[];
    expect(people.find((m) => m.body === "names b").agentMentions).toEqual([b.agent.id]);
  });

  it("notification.created addressed to the agent reaches it; nothing else on its member channel does", async () => {
    const { roomId, a } = await scene("since_join");
    const ag = await asAgent(a.key);
    await bus.publishToMember(`agent:${a.agent.id}`, { event: "typing", roomId, data: { roomId }, at: "" });
    await bus.publishToMember(`agent:${a.agent.id}`, { event: "notification.created", roomId, data: { id: "n1" }, at: "" });
    const n = await ag.next((m) => m.event === "notification.created");
    expect(n.data).toEqual({ id: "n1" });
    expect(ag.received.some((m) => m.event === "typing")).toBe(false);
    ag.ws.close();
  });

});

/** No frame may carry meta, its keys, or anything of the agent.access channel. */
function expectClean(frames: string[]) {
  for (const f of frames) {
    expect(f).not.toMatch(/"meta"/);
    expect(f).not.toMatch(/agent\.access/);
    expect(f).not.toMatch(/"authorKey"|"replyToAuthorKey"/);
  }
}

describe("A4a: agent.access closes that agent's sockets", () => {
  it("rotate closes the socket 4401 and the old key can't reconnect; the new one can", async () => {
    const { p, roomId, a } = await scene("since_join");
    const ag = await asAgent(a.key);
    await subscribe(ag, roomId);
    const rotated = await p.req("POST", `agents/${a.agent.id}/key`);
    expect(rotated.statusCode).toBe(200);
    expect(await ag.closed).toBe(AGENT_KEY_CLOSE);
    expect(access.filter((e) => e.agentId === a.agent.id).map((e) => e.reason)).toContain("key");
    const old = await dial({ authorization: `Bearer ${a.key}` });
    expect(old.status).toBe(401);
    const again = await asAgent(rotated.json().key);
    expect((await subscribe(again, roomId)).roomIds).toEqual([roomId]);
    again.ws.close();
  });

  it("revoke closes 4401; a changed address list closes 4401 and an address outside it can't reconnect", async () => {
    const { p, a } = await scene("since_join");
    const ag = await asAgent(a.key);
    expect((await p.req("PATCH", `agents/${a.agent.id}`, { allowedCidrs: ["10.0.0.0/8"] })).statusCode).toBe(200);
    expect(await ag.closed).toBe(AGENT_KEY_CLOSE);
    expect((await dial({ authorization: `Bearer ${a.key}` })).status).toBe(401);
    expect((await p.req("PATCH", `agents/${a.agent.id}`, { allowedCidrs: [] })).statusCode).toBe(200);
    const ag2 = await asAgent(a.key);
    expect((await p.req("DELETE", `agents/${a.agent.id}/key`)).statusCode).toBe(200);
    expect(await ag2.closed).toBe(AGENT_KEY_CLOSE);
  });

  it("a key leaked in a URL is revoked and its open socket closes 4401", async () => {
    const { a } = await scene("since_join");
    const ag = await asAgent(a.key);
    const res = await app.inject({ method: "GET", url: `/api/v1/rooms?key=${a.key}` });
    expect(res.statusCode).toBe(400);
    expect(await ag.closed).toBe(AGENT_KEY_CLOSE);
  });

  it("a removal closes 4403, and nothing from the room reaches the agent once the removal has committed", async () => {
    const { p, roomId, a } = await scene("full");
    const ag = await asAgent(a.key);
    await subscribe(ag, roomId);
    await post(p, roomId, "before removal");
    await ag.next((m) => m.data?.body === "before removal");
    expect((await p.req("DELETE", `rooms/${roomId}/agents/${a.agent.id}`)).statusCode).toBe(204);
    // Published the instant the removal returned, before the close handshake can have finished.
    await bus.publish(
      { event: "message.created", roomId, data: { body: "racing the close" }, at: new Date().toISOString() },
      { createdAt: new Date(), authorKey: `user:${p.id}`, mentions: [], replyToAuthorKey: null },
    );
    await post(p, roomId, "after removal");
    expect(await ag.closed).toBe(AGENT_ACCESS_CLOSE);
    const bodies = created(ag);
    expect(bodies).toEqual(["before removal"]);
    // Its own member.left did arrive (member.* under every scope), carrying the model label for the web's LEFT line.
    const left = ag.received.find((m) => m.event === "member.left");
    expect(left.data).toMatchObject({ id: a.agent.id, agent: { modelLabel: "Test Model" } });
    const evs = ag.received.filter((m) => m.event);
    expect(evs[evs.length - 1]).toBe(left); // the last event it got
    expect(ag.received[ag.received.length - 1]).toEqual({ op: "unsubscribed", roomIds: [roomId], left: true });
    expect((await dial({ authorization: `Bearer ${a.key}` })).client).toBeDefined(); // the key still works
  });

  it("a scope cut to mentions takes effect at once: no event of the old scope leaks before or after the reconnect", async () => {
    const { p, roomId, a } = await scene("since_join");
    const ag = await asAgent(a.key);
    await subscribe(ag, roomId);
    expect((await p.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    await bus.publish(
      { event: "message.created", roomId, data: { body: "old scope would show this" }, at: new Date().toISOString() },
      { createdAt: new Date(), authorKey: `user:${p.id}`, mentions: [], replyToAuthorKey: null },
    );
    expect(await ag.closed).toBe(AGENT_ACCESS_CLOSE);
    expect(created(ag)).toEqual([]);
    const updated = ag.received.find((m) => m.event === "member.updated");
    expect(updated.data.agent.scope).toBe("mentions");
    const again = await asAgent(a.key);
    await subscribe(again, roomId);
    await post(p, roomId, "plain after the cut");
    await post(p, roomId, "named after the cut", { mentions: [{ type: "agent", id: a.agent.id }] });
    await again.next((m) => m.data?.body === "named after the cut");
    await sleep(30);
    expect(created(again)).toEqual(["named after the cut"]);
    again.ws.close();
  });

  it("an agent's own member.updated narrows its grant at once, before the access change reaches the hub", async () => {
    // At the hub, with a fake socket: the two events a PATCH publishes can have other events between them.
    const { p, roomId, a } = await scene("since_join");
    const quiet = new InProcessBus();
    const hub = new LiveHub({ db, bus: quiet, names: { ready: true } });
    const sock = new FakeSocket();
    hub.attach(sock as never, { type: "agent", id: a.agent.id });
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    for (let i = 0; i < 50 && !sock.sent.some((m) => m.op === "subscribed"); i++) await sleep(10);
    expect(sock.sent.find((m) => m.op === "subscribed").roomIds).toEqual([roomId]);
    const plain = (body: string) => quiet.publish(
      { event: "message.created", roomId, data: { body }, at: new Date().toISOString() },
      { createdAt: new Date(), authorKey: `user:${p.id}`, mentions: [], replyToAuthorKey: null },
    );
    plain("under since_join");
    const view = (await p.req("GET", `rooms/${roomId}/members`)).json().find((m: any) => m.id === a.agent.id);
    quiet.publish({ event: "member.updated", roomId, data: { ...view, agent: { ...view.agent, scope: "mentions" } }, at: new Date().toISOString() });
    plain("after the cut, before the close");
    expect(sock.sent.filter((m) => m.event === "message.created").map((m) => m.data.body)).toEqual(["under since_join"]);
    expect(sock.closedWith).toBeUndefined(); // no access event yet: only the grant stopped it
    hub.close();
  });

  it("an agent's own member.updated never widens its grant: a stale one can't undo a cut", async () => {
    // A rename's member.updated is built from member rows read before a scope cut, and can arrive after the agent has
    // reconnected under the cut. A real widening always closes the socket (4403) and is read afresh on subscribe.
    const { p, roomId, a } = await scene("mentions");
    const quiet = new InProcessBus();
    const hub = new LiveHub({ db, bus: quiet, names: { ready: true } });
    const sock = new FakeSocket();
    hub.attach(sock as never, { type: "agent", id: a.agent.id });
    sock.emit("message", Buffer.from(JSON.stringify({ op: "subscribe", roomIds: [roomId] })));
    for (let i = 0; i < 50 && !sock.sent.some((m) => m.op === "subscribed"); i++) await sleep(10);
    expect(sock.sent.find((m) => m.op === "subscribed").roomIds).toEqual([roomId]);
    const plain = (body: string) => quiet.publish(
      { event: "message.created", roomId, data: { body }, at: new Date().toISOString() },
      { createdAt: new Date(), authorKey: `user:${p.id}`, mentions: [], replyToAuthorKey: null },
    );
    plain("plain under mentions");
    const view = (await p.req("GET", `rooms/${roomId}/members`)).json().find((m: any) => m.id === a.agent.id);
    expect(view.agent.scope).toBe("mentions");
    quiet.publish({ event: "member.updated", roomId, data: { ...view, agent: { ...view.agent, scope: "full" } }, at: new Date().toISOString() });
    plain("after a stale member.updated that says full");
    expect(sock.sent.filter((m) => m.event === "message.created")).toEqual([]);
    expect(sock.sent.some((m) => m.event === "member.updated")).toBe(true); // the event itself still goes out
    hub.close();
  });

  it("no socket, a person's or the agent's own, receives agent.access across a scope PATCH and a rotate", async () => {
    const { p, roomId, a } = await scene("since_join");
    const pc = await asPerson(p);
    await subscribe(pc, roomId);
    const ag = await asAgent(a.key);
    await subscribe(ag, roomId);
    expect((await p.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
    expect(await ag.closed).toBe(AGENT_ACCESS_CLOSE);
    const ag2 = await asAgent(a.key);
    await subscribe(ag2, roomId);
    const rotated = await p.req("POST", `agents/${a.agent.id}/key`);
    expect(rotated.statusCode).toBe(200);
    expect(await ag2.closed).toBe(AGENT_KEY_CLOSE);
    await post(p, roomId, "after both changes");
    await pc.next((m) => m.data?.body === "after both changes");
    // Both access events were published (the hub heard them: both sockets closed) and the person's socket was live
    // throughout (it got the member.updated in between); none of it reached a client as a frame.
    expect(access.filter((e) => e.agentId === a.agent.id).map((e) => e.reason)).toEqual(expect.arrayContaining(["permissions", "key"]));
    expect(pc.received.some((m) => m.event === "member.updated" && m.data.id === a.agent.id)).toBe(true);
    for (const c of [pc, ag, ag2]) expectClean(c.received.map((m) => JSON.stringify(m)));
    pc.ws.close();
  });

  it("its owner leaving and room policy off close its socket 4403, the agent's delete 4401 (run 3)", async () => {
    const o = await person(app, unique("Owner"));
    const q = await person(app, unique("Member"));
    const roomId = await roomWith(o, [q], unique("exits"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const qa = await agentOf(q);
    await addAgent(q, roomId, qa.agent.id);
    let s = await asAgent(qa.key);
    expect((await q.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect(await s.closed).toBe(AGENT_ACCESS_CLOSE);

    const oa = await agentOf(o);
    await addAgent(o, roomId, oa.agent.id);
    s = await asAgent(oa.key);
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "off" } })).statusCode).toBe(200);
    expect(await s.closed).toBe(AGENT_ACCESS_CLOSE);

    s = await asAgent(oa.key);
    expect((await o.req("DELETE", `agents/${oa.agent.id}`)).statusCode).toBe(204);
    expect(await s.closed).toBe(AGENT_KEY_CLOSE); // test crew run 3, UX 33: a delete kills the key (4401), not "reconnect"
    expect((await dial({ authorization: `Bearer ${oa.key}` })).status).toBe(401);
  });

  it("an add to another room closes 4403 too, and after the reconnect that room subscribes", async () => {
    const { p, roomId, a } = await scene("since_join");
    const other = await roomWith(p, [], unique("second room"));
    const ag = await asAgent(a.key);
    expect((await subscribe(ag, other)).refused).toEqual([other]);
    await addAgent(p, other, a.agent.id);
    expect(await ag.closed).toBe(AGENT_ACCESS_CLOSE);
    // No auto-subscribe for agents on their own member.joined: the socket was closed instead.
    expect(ag.received.some((m) => m.op === "subscribed" && m.auto)).toBe(false);
    const again = await asAgent(a.key);
    again.send({ op: "subscribe", roomIds: [roomId, other] });
    const ack = await again.next((m) => m.op === "subscribed");
    expect(ack.roomIds.sort()).toEqual([roomId, other].sort());
    again.ws.close();
  });
});

describe("A4a: upgrade rules and socket limits", () => {
  it("an agent upgrade with an Origin header is 403; a fourth socket for one agent is 429", async () => {
    const { a } = await scene("since_join");
    const withOrigin = await dial({ authorization: `Bearer ${a.key}`, origin: `http://127.0.0.1:${port}` });
    expect(withOrigin.status).toBe(403);
    const socks = [];
    for (let i = 0; i < AGENT_LIMITS.socketsPerAgent; i++) socks.push(await asAgent(a.key));
    const fourth = await dial({ authorization: `Bearer ${a.key}` });
    expect(fourth.status).toBe(429);
    socks[0].ws.close();
    await socks[0].closed;
    await sleep(20);
    const replacement = await asAgent(a.key); // one closed, one may open
    for (const s of [...socks.slice(1), replacement]) s.ws.close();
  });

  it("the REST bearer rules apply on upgrade: malformed or unknown keys 401, a person's cookie beside a key 400", async () => {
    const p = await person(app, unique("Someone"));
    expect((await dial({ authorization: "Bearer nope" })).status).toBe(401);
    expect((await dial({ authorization: `Bearer cmn_000000000000_${"A".repeat(43)}` })).status).toBe(401);
    const { a } = await scene("since_join");
    expect((await dial({ authorization: `Bearer ${a.key}`, cookie: `${SESSION_COOKIE}=${p.sid}` })).status).toBe(400);
    expect((await bearer(a.key, "GET", "/ws")).statusCode).toBe(404); // a plain GET, no upgrade: the route's 404, as for people
    // Plain HTTP through a proxy hop (X-Forwarded-For from an untrusted peer): the HTTPS rule, as on REST.
    const viaProxy = await dial({ authorization: `Bearer ${a.key}`, "x-forwarded-for": "203.0.113.9" });
    expect(viaProxy.status).toBe(400);
    expect(viaProxy.body).toContain("Use HTTPS");
  });

  it("the bad-key limiter counts upgrades like REST requests (one limiter, one code path)", async () => {
    const limited = buildApp({ db, bus: new InProcessBus(), badKeyLimiter: new LoginLimiter(2, 60_000) });
    await limited.listen({ port: 0, host: "127.0.0.1" });
    const lp = (limited.server.address() as AddressInfo).port;
    try {
      const bad = { authorization: `Bearer cmn_111111111111_${"B".repeat(43)}` };
      expect((await dial(bad, lp)).status).toBe(401);
      const rest = await limited.inject({ method: "GET", url: "/api/v1/agents/me", headers: bad });
      expect(rest.statusCode).toBe(401);
      expect((await dial(bad, lp)).status).toBe(429);
    } finally {
      await limited.close();
    }
  });

  it("more than AGENT_OPS_MAX ops in the window closes an agent socket 4429; a person's socket isn't counted", async () => {
    const { p, roomId, a } = await scene("since_join");
    const ag = await asAgent(a.key);
    for (let i = 0; i <= AGENT_OPS_MAX; i++) ag.send({ op: "unsubscribe", roomIds: [roomId] });
    expect(await ag.closed).toBe(AGENT_FLOOD_CLOSE);
    const pc = await asPerson(p);
    for (let i = 0; i <= AGENT_OPS_MAX + 5; i++) pc.send({ op: "unsubscribe", roomIds: [roomId] });
    await pc.next((m) => m.op === "unsubscribed" && pc.received.filter((x) => x.op === "unsubscribed").length === AGENT_OPS_MAX + 6);
    expect(pc.ws.readyState).toBe(WebSocket.OPEN);
    pc.ws.close();
  });

  it("a socket with more than MAX_BUFFERED_BYTES waiting is cut off; a reader that keeps up is not", async () => {
    const p = await person(app, unique("Reader"));
    const roomId = await roomWith(p, [], unique("firehose"));
    const slow = await asPerson(p);
    const fast = await asPerson(p);
    await subscribe(slow, roomId);
    await subscribe(fast, roomId);
    (slow.ws as unknown as { _socket: { pause: () => void } })._socket.pause(); // stops reading: the server's buffer grows
    const body = "x".repeat(4000);
    let sent = 0;
    for (let batch = 0; batch < 400; batch++) { // about 16 MB in all
      for (let i = 0; i < 10; i++) {
        await bus.publish({ event: "message.created", roomId, data: { body, n: sent++ }, at: new Date().toISOString() });
      }
      await sleep(2);
      if (sent > 0 && sent % 500 === 0) {
        // the fast reader drains between batches
        await fast.next((m) => m.data?.n === sent - 1, 5000);
      }
    }
    (slow.ws as unknown as { _socket: { resume: () => void } })._socket.resume();
    expect(await slow.closed).toBe(1006); // cut, not a close handshake (a close frame would wait behind the buffer)
    const got = slow.received.filter((m) => m.event === "message.created").length;
    expect(got).toBeLessThan(sent / 2); // cut long before the firehose ended
    await fast.next((m) => m.data?.n === sent - 1, 5000);
    expect(fast.ws.readyState).toBe(WebSocket.OPEN);
    fast.ws.close();
  }, 30_000);

  it("an agent's typing is relayed with post; a muted agent's, or one's without post, is refused and never relayed", async () => {
    const { p, roomId, a, b } = await scene("since_join");
    const pc = await asPerson(p);
    await subscribe(pc, roomId);
    let ag = await asAgent(a.key);
    await subscribe(ag, roomId);
    ag.send({ op: "typing", roomId });
    const t = await pc.next((m) => m.event === "typing");
    expect(t.data.actor).toMatchObject({ type: "agent", id: a.agent.id, isAgent: true });
    expect((await p.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { muted: true })).statusCode).toBe(200);
    expect(await ag.closed).toBe(AGENT_ACCESS_CLOSE);
    ag = await asAgent(a.key);
    await subscribe(ag, roomId); // muted agents still read
    await sleep(3100); // past the typing throttle, so only the mute can stop it
    const before = pc.received.filter((m) => m.event === "typing").length;
    ag.send({ op: "typing", roomId });
    const err = await ag.next((m) => m.op === "error");
    expect(err.error).toBe("You are muted in this room");
    await sleep(50);
    expect(pc.received.filter((m) => m.event === "typing").length).toBe(before);
    ag.ws.close();

    // An agent that may read but not post (post: false, unmuted) can't type either. B never typed: no throttle.
    expect((await p.req("PATCH", `rooms/${roomId}/agents/${b.agent.id}`, { post: false })).statusCode).toBe(200);
    const bg = await asAgent(b.key);
    await subscribe(bg, roomId);
    const before2 = pc.received.filter((m) => m.event === "typing").length;
    bg.send({ op: "typing", roomId });
    const err2 = await bg.next((m) => m.op === "error");
    expect(err2.error).toBe("You can't post in this room");
    await sleep(50);
    expect(pc.received.filter((m) => m.event === "typing").length).toBe(before2);
    bg.ws.close();
    pc.ws.close();
  }, 10_000);
});

describe("A4a: across every socket in this file (runs last)", () => {
  it("no frame any socket received carried meta, its keys, or agent.access", async () => {
    await sleep(20);
    expectClean(allFrames);
  });
});
