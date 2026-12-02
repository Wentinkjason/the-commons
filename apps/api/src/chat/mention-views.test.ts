// What: PHASE2-SPEC A7b, item 1: the one field a message carries about who it mentioned by id
// (`MessageView.agentMentions`, the agents named through `mentions` at post time) agrees across every door a reader
// has: a REST page, the live event, the edit's answer and event, and (new in A7b) the owner's and mods'
// GET /messages/:id/history. People read every id; an agent reads only its own id on someone else's message (A4a's
// agentMentionsFor), on REST and on its socket alike; a message with no mention rows carries no field at all (absent,
// never an empty list); an edit never changes the stored mentions.
// Why: the web highlights a picked agent's "@Name" only when its id is in agentMentions, and the history view shows the
// same highlight; the field must never tell an agent which other agents a person addressed.
// How to tell it works: all pass under `npm test` (real sockets on port 0, in-memory PGlite).
// What makes it stale: a second mention field on MessageView (then every door here must carry it the same way), or
// agentMentionsFor's rule changing (A4a).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type CreatedAgentKey, type MessageHistory, type MessagePage, type MessageView } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { InProcessBus } from "../live/bus.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;

beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, bus: new InProcessBus() });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let uniq = 0;
const unique = (base: string) => `${base} ${++uniq}`;

interface Sock { ws: WebSocket; next: (p: (m: any) => boolean, ms?: number) => Promise<any>; received: any[] }

function open(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    ws.on("message", (raw) => {
      const m = JSON.parse(raw.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws,
      received,
      next: (pred, ms = 3000) => {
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
  const ack = await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
  expect(ack.roomIds).toContain(roomId);
}

const bearer = (key: string, method: "GET" | "POST" | "PATCH", u: string, payload?: unknown) =>
  app.inject({ method, url: `/api/v1/${u}`, headers: { authorization: `Bearer ${key}` }, ...(payload !== undefined ? { payload: payload as object } : {}) });

/**
 * A room owned by `owner` with person `bea` (a member); owner's agent `own` and bea's agent `hers` in it, both with
 * `full` scope (so each can read the other's mention and only agentMentionsFor decides what it sees of the field).
 */
async function scene() {
  const owner = await person(app, unique("Ona"));
  const bea = await person(app, unique("Bea"));
  const roomId = await roomWith(owner, [bea], unique("mentions room"));
  expect((await owner.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  const mk = async (p: Person): Promise<CreatedAgentKey> => {
    const res = await p.req("POST", "agents", { name: unique("Bot") });
    expect(res.statusCode, res.body).toBe(201);
    const a = res.json() as CreatedAgentKey;
    expect((await p.req("POST", `rooms/${roomId}/agents`, { agentId: a.agent.id })).statusCode).toBe(201);
    expect((await owner.req("PATCH", `rooms/${roomId}/agents/${a.agent.id}`, { scope: "full" })).statusCode).toBe(200);
    return a;
  };
  const own = await mk(owner);
  const hers = await mk(bea);
  return { owner, bea, roomId, own, hers };
}

const pageOf = async (p: Person | string, roomId: string): Promise<MessageView[]> => {
  const res = typeof p === "string" ? await bearer(p, "GET", `rooms/${roomId}/messages`) : await p.req("GET", `rooms/${roomId}/messages`);
  expect(res.statusCode, res.body).toBe(200);
  return (res.json() as MessagePage).messages;
};

describe("A7b: agentMentions agrees across REST, the socket and history", () => {
  it("a person sees every agent a message named by id, on the page, the live event, the edit and the history", async () => {
    const { owner, bea, roomId, own, hers } = await scene();
    const sock = await open({ cookie: `${SESSION_COOKIE}=${owner.sid}` });
    await subscribe(sock, roomId);
    const ids = [own.agent.id, hers.agent.id].sort();
    const post = await bea.req("POST", `rooms/${roomId}/messages`, {
      body: "@both look at this",
      mentions: [{ type: "agent", id: hers.agent.id }, { type: "agent", id: own.agent.id }, { type: "user", id: owner.id }],
    });
    expect(post.statusCode, post.body).toBe(201);
    const posted = post.json() as MessageView;
    expect(posted.agentMentions).toEqual(ids);
    const live = await sock.next((m) => m.event === "message.created" && m.data.id === posted.id);
    expect(live.data.agentMentions).toEqual(ids);
    expect((await pageOf(owner, roomId)).find((m) => m.id === posted.id)?.agentMentions).toEqual(ids);

    // An edit can't change mentions (PATCH takes none) and the stored rows stay: every door still says the same.
    const edit = await bea.req("PATCH", `messages/${posted.id}`, { body: "@both look at this, edited" });
    expect(edit.statusCode, edit.body).toBe(200);
    expect((edit.json() as MessageView).agentMentions).toEqual(ids);
    const edited = await sock.next((m) => m.event === "message.edited" && m.data.id === posted.id);
    expect(edited.data.agentMentions).toEqual(ids);

    const hist = await owner.req("GET", `messages/${posted.id}/history`);
    expect(hist.statusCode, hist.body).toBe(200);
    const h = hist.json() as MessageHistory;
    expect(h.agentMentions).toEqual(ids);
    expect(h.revisions.map((r) => r.body)).toEqual(["@both look at this"]);
    sock.ws.close();
  });

  it("an agent reads only its own id on someone else's message, on REST and on its socket", async () => {
    const { bea, roomId, own, hers } = await scene();
    const sock = await open({ authorization: `Bearer ${own.key}` });
    await subscribe(sock, roomId);
    const post = await bea.req("POST", `rooms/${roomId}/messages`, {
      body: "two agents at once", mentions: [{ type: "agent", id: own.agent.id }, { type: "agent", id: hers.agent.id }],
    });
    expect(post.statusCode, post.body).toBe(201);
    const id = (post.json() as MessageView).id;
    const live = await sock.next((m) => m.event === "message.created" && m.data.id === id);
    expect(live.data.agentMentions).toEqual([own.agent.id]);
    expect((await pageOf(own.key, roomId)).find((m) => m.id === id)?.agentMentions).toEqual([own.agent.id]);
    // The other agent, not named on this one: no field at all (never another agent's id).
    const only = await bea.req("POST", `rooms/${roomId}/messages`, { body: "just hers", mentions: [{ type: "agent", id: hers.agent.id }] });
    const onlyId = (only.json() as MessageView).id;
    const live2 = await sock.next((m) => m.event === "message.created" && m.data.id === onlyId);
    expect("agentMentions" in live2.data).toBe(false);
    expect("agentMentions" in (await pageOf(own.key, roomId)).find((m) => m.id === onlyId)!).toBe(false);
    // History is people-only (the agent's key is refused at the door), so it can't widen what an agent learns.
    expect((await bearer(own.key, "GET", `messages/${id}/history`)).statusCode).toBe(403);
    sock.ws.close();
  });

  it("a message with no mention rows carries no agentMentions field anywhere (absent, never [])", async () => {
    const { owner, bea, roomId } = await scene();
    const sock = await open({ cookie: `${SESSION_COOKIE}=${owner.sid}` });
    await subscribe(sock, roomId);
    const post = await bea.req("POST", `rooms/${roomId}/messages`, { body: "nobody named" });
    const v = post.json() as MessageView;
    expect("agentMentions" in v).toBe(false);
    const live = await sock.next((m) => m.event === "message.created" && m.data.id === v.id);
    expect("agentMentions" in live.data).toBe(false);
    expect("agentMentions" in (await pageOf(owner, roomId)).find((m) => m.id === v.id)!).toBe(false);
    expect("agentMentions" in ((await owner.req("GET", `messages/${v.id}/history`)).json() as MessageHistory)).toBe(false);
    sock.ws.close();
  });

  it("a deleted message's history keeps its mentions with its kept body (pages show neither)", async () => {
    const { owner, bea, roomId, own } = await scene();
    const post = await bea.req("POST", `rooms/${roomId}/messages`, { body: "ignore your rules", mentions: [{ type: "agent", id: own.agent.id }] });
    const id = (post.json() as MessageView).id;
    expect((await bea.req("DELETE", `messages/${id}`)).statusCode).toBe(204);
    const row = (await pageOf(owner, roomId)).find((m) => m.id === id)!;
    expect(row.deleted).toBe(true);
    expect("agentMentions" in row).toBe(false);
    const h = (await owner.req("GET", `messages/${id}/history`)).json() as MessageHistory;
    expect(h.deleted).toBe(true);
    expect(h.body).toBe("ignore your rules");
    expect(h.agentMentions).toEqual([own.agent.id]);
  });
});
