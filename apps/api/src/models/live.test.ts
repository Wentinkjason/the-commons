// What: MODEL-DOCS-SPEC CAD1c part 2's live side, models/live.test.ts on real sockets (port 0): model.build (ready and
// failed), model.build.updated (keep, removal), model.step and model.step.removed reach the people in the room and an
// agent only through modelVisibility (a full-scope agent hears them; one whose scope hides the doc never does; doc.*
// still goes through D1b's hook); nothing is sent for an `uploading` build; no frame carries `meta`, bytes or the source
// text. The room lines: model.built folds to one per maker per model per 10 minutes, model.kept when a build is kept
// with a label; a since_join agent's message read (REST and socket) has no line about a model made before it joined,
// while a person's has both doc.created and model.built.
// Why: the hub shows an agent nothing of a model it can't see, and a line's ids are a leak too (decision 17).
// How to tell it works: `npm test -w apps/api -- models/live` (real sockets on port 0, in-memory PGlite).
// What makes it stale: CAD2's model.claim (add it to the events walked here), CAD1d (the page reads these events).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type CreatedAgentKey, type MessagePage, type MessageView, type StepView } from "@commons/shared";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { TRI, call, fullBuild, makeModel, modelWorld, putFile, startBuild, type ModelWorld, type Who } from "../testing/models.js";
import type { Person } from "../testing/people.js";
import { DOC_LINES_ROOM } from "../docs/limits.js";

let db: Db;
let close: () => Promise<void>;
let w: ModelWorld;
let port: number;
let hidden: CreatedAgentKey; // the member's agent under `mentions`: no model is visible to it
beforeAll(async () => {
  ({ db, close } = await testDb());
  // D1b's 10 lines a minute per room is raised: this file posts more than that on purpose (the fold is what's tested).
  w = await modelWorld(db, { app: { limits: { [DOC_LINES_ROOM]: 1000 } } });
  await w.app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (w.app.server.address() as AddressInfo).port;
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
  hidden = (await w.m.req("POST", "agents", { name: "Hidden Watcher" })).json() as CreatedAgentKey;
  expect((await w.m.req("POST", `rooms/${w.roomId}/agents`, { agentId: hidden.agent.id })).statusCode).toBe(201);
  expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${hidden.agent.id}`, { scope: "mentions" })).statusCode).toBe(200);
}, 60_000);
afterAll(async () => {
  await w?.app.close();
  await close?.();
});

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
      for (const x of [...waiters]) if (x.pred(m)) { waiters.splice(waiters.indexOf(x), 1); x.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received, raw,
      next: (pred, ms = 5000) => {
        const hit = received.find(pred);
        if (hit) return Promise.resolve(hit);
        return new Promise((res, rej) => {
          const x = { pred, resolve: (m: any) => { clearTimeout(timer); res(m); } };
          const timer = setTimeout(() => { waiters.splice(waiters.indexOf(x), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(x);
        });
      },
    }));
  });
}
const personSock = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const agentSock = (key: string) => open({ authorization: `Bearer ${key}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
const isEv = (name: string, pred: (d: any) => boolean = () => true) => (m: any) => m.event === name && pred(m.data);
/** A round trip through the room, so every event published before it has reached each socket. */
async function flush(socks: Sock[]) {
  const res = await w.o.req("POST", `rooms/${w.roomId}/messages`, { body: `flush ${Math.random()}` });
  const id = res.json().id as string;
  for (const s of socks) await s.next((m) => m.event === "message.created" && m.data.id === id);
}

describe("model events on the sockets", () => {
  it("the room hears model.* for a visible model; a hidden agent never does; nothing for an uploading build; no meta, no bytes", async () => {
    const person = await personSock(w.m);
    const full = await agentSock(w.key);
    const hid = await agentSock(hidden.key);
    for (const s of [person, full, hid]) await subscribe(s, w.roomId);
    try {
      const doc = await makeModel(w, w.o, { text: "SECRET_SOURCE_MARKER = 1\n" });
      await full.next(isEv("doc.created", (d) => d.id === doc.id)); // D1b's hook still decides doc.*

      // Uploading: nothing yet.
      const started = await startBuild(w, w.o, doc, TRI);
      await flush([person, full]); // (the hidden agent's `mentions` scope never hears the flush message itself)
      expect([...person.received, ...full.received].some((m) => m.event?.startsWith("model.") && m.data?.build?.id === started.build.id)).toBe(false);
      // Ready: model.build to the person and the full agent.
      expect((await putFile(w.app, w.o, started.build.id, TRI)).statusCode).toBe(200);
      for (const s of [person, full]) {
        const ev = await s.next(isEv("model.build", (d) => d.build.id === started.build.id));
        expect(ev.data).toMatchObject({ docId: doc.id, build: { state: "ready", number: 1, by: { type: "user", id: w.o.id } } });
      }
      // A failed build, a step, a keep, a step removed, a build removed.
      const failed = (await call(w.app, { key: w.key }, "POST", `docs/${doc.id}/builds`, { source: null, error: "boom" })).json().build.id as string;
      for (const s of [person, full]) await s.next(isEv("model.build", (d) => d.build.id === failed && d.build.state === "failed"));
      const step = (await call(w.app, { key: w.key }, "POST", `docs/${doc.id}/steps`, { text: "added the holes" })).json() as StepView;
      for (const s of [person, full]) expect((await s.next(isEv("model.step", (d) => d.step.id === step.id))).data).toEqual({ docId: doc.id, step });
      expect((await call(w.app, w.o, "PATCH", `model-builds/${started.build.id}`, { kept: true, label: "v1" })).statusCode).toBe(200);
      for (const s of [person, full]) {
        const ev = await s.next(isEv("model.build.updated", (d) => d.build.id === started.build.id));
        expect(ev.data.build.kept).toMatchObject({ label: "v1" });
      }
      expect((await call(w.app, { key: w.key }, "DELETE", `model-steps/${step.id}`)).statusCode).toBe(204);
      for (const s of [person, full]) expect((await s.next(isEv("model.step.removed"))).data).toEqual({ docId: doc.id, stepId: step.id });
      expect((await call(w.app, { key: w.key }, "DELETE", `model-builds/${failed}`)).statusCode).toBe(204);
      for (const s of [person, full]) {
        const ev = await s.next(isEv("model.build.updated", (d) => d.build.id === failed));
        expect(ev.data.build).toMatchObject({ state: "removed", removed: { by: "maker" } });
      }
      await flush([person, full]);
      // The hidden agent heard nothing of the model, and no frame anywhere carried meta, bytes or the source text.
      expect(hid.received.filter((m) => m.event?.startsWith("model.") || m.event?.startsWith("doc."))).toEqual([]);
      for (const s of [person, full, hid]) {
        for (const r of s.raw) {
          expect(r).not.toContain("creatorKey");
          expect(r).not.toContain("SECRET_SOURCE_MARKER");
        }
      }
    } finally {
      for (const s of [person, full, hid]) s.ws.close();
    }
  }, 30_000);
});

const lines = async (who: Who, kind?: string): Promise<MessageView[]> => {
  const page = (await call(w.app, who, "GET", `rooms/${w.roomId}/messages?limit=100`)).json() as MessagePage;
  return page.messages.filter((m) => m.system && "kind" in m.system && (!kind || m.system.kind === kind));
};
const about = (docId: string) => (m: MessageView) => (m.system as { docId?: string }).docId === docId;

describe("the room lines", () => {
  it("model.built: one per maker per model per 10 minutes (a second maker gets its own); model.kept with a label only", async () => {
    const doc = await makeModel(w);
    await fullBuild(w, w.o, doc);
    await fullBuild(w, w.o, doc);
    await call(w.app, w.o, "POST", `docs/${doc.id}/builds`, { source: null, error: "x" });
    const agentBuild = await fullBuild(w, { key: w.key }, doc);
    const built = (await lines(w.m, "model.built")).filter(about(doc.id));
    // Newest first: the agent's line, then the owner's first (its second build and its failed one folded into it).
    expect(built.map((m) => [m.author.type, (m.system as { number: number }).number])).toEqual([["agent", agentBuild.started.build.number], ["user", 1]]);
    expect(built[1].body).toBe("model build #1");
    // A keep without a label posts nothing; with one, model.kept.
    const id = agentBuild.started.build.id;
    expect((await call(w.app, w.o, "PATCH", `model-builds/${id}`, { kept: true })).statusCode).toBe(200);
    expect((await lines(w.m, "model.kept")).filter(about(doc.id))).toEqual([]);
    expect((await call(w.app, w.o, "PATCH", `model-builds/${id}`, { label: "final" })).statusCode).toBe(200);
    const kept = (await lines(w.m, "model.kept")).filter(about(doc.id));
    expect(kept.map((m) => [m.body, (m.system as { number: number }).number])).toEqual([[`model build #${agentBuild.started.build.number} kept`, agentBuild.started.build.number]]);
  });

  it("a since_join agent's read has no line about a model made before it joined; a person's has doc.created and model.built", async () => {
    const before = await makeModel(w);
    const late = (await w.o.req("POST", "agents", { name: "Late Joiner" })).json() as CreatedAgentKey;
    expect((await w.o.req("POST", `rooms/${w.roomId}/agents`, { agentId: late.agent.id })).statusCode).toBe(201);
    expect((await w.o.req("PATCH", `rooms/${w.roomId}/agents/${late.agent.id}`, { scope: "since_join" })).statusCode).toBe(200);
    const sock = await agentSock(late.key);
    await subscribe(sock, w.roomId);
    try {
      await fullBuild(w, w.o, before); // its model.built line is posted after the agent joined
      const after = await makeModel(w); // made after: visible to it
      await fullBuild(w, w.o, after);
      await flush([sock]);
      const mine = await lines({ key: late.key });
      expect(mine.filter(about(before.id))).toEqual([]);
      expect(mine.filter(about(after.id)).map((m) => (m.system as { kind: string }).kind).sort()).toEqual(["doc.created", "model.built"]);
      const persons = await lines(w.m);
      expect(persons.filter(about(before.id)).map((m) => (m.system as { kind: string }).kind).sort()).toEqual(["doc.created", "model.built"]);
      // The socket agrees with the read: the after-model's line arrived, the before-model's never did.
      const got = sock.received.filter((m) => m.event === "message.created" && m.data.system?.docId);
      expect(got.some((m) => m.data.system.docId === after.id)).toBe(true);
      expect(got.some((m) => m.data.system.docId === before.id)).toBe(false);
      // The full-scope agent sees both (it may see every doc).
      expect((await lines({ key: w.key })).filter(about(before.id)).length).toBe(2);
    } finally {
      sock.ws.close();
    }
  });
});
