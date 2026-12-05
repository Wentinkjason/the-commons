// What: PHASE3-SPEC D1b's live events on real sockets. doc.created, doc.updated and doc.deleted reach every person in
// the room with metadata only {id, kind, title, version, updatedBy, updatedAt}; an agent's socket hears a doc only when
// the doc is visible to it (a doc made before the agents joined: full only; made after: full and since_join; an agent's
// own doc: that agent too); a restore is doc.created again; no frame carries `meta` or a doc's text.
// Why: the hub shows an agent nothing of a Phase 3 event without a hook (default deny), and docs/live.ts's hook is
// the only thing between a doc's title and id and an agent whose scope hides the doc.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite).
// What makes it stale: D2 (doc ops on people's sockets; doc.updated from typing coalesced), D5a's grants (a unit_mentions
// row opens a doc to a mentions agent: the meta's `addressed` carries it).
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { SESSION_COOKIE, type CreatedAgentKey, type Doc, type DocEvent } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let port: number;
let t = Date.parse("2026-12-03T15:00:00Z");
const tick = () => { t += 1000; };
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0 });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;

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
          const w = { pred, resolve: (m: any) => { clearTimeout(timer); res(m); } };
          const timer = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); rej(new Error("timed out waiting for ws message")); }, ms);
          waiters.push(w);
        });
      },
    }));
  });
}
const personSock = (p: Person) => open({ cookie: `${SESSION_COOKIE}=${p.sid}` });
const agentSock = (k: CreatedAgentKey) => open({ authorization: `Bearer ${k.key}` });
async function subscribe(s: Sock, roomId: string) {
  s.ws.send(JSON.stringify({ op: "subscribe", roomIds: [roomId] }));
  await s.next((m) => m.op === "subscribed" && !m.auto && m.roomIds.includes(roomId));
}
const bearer = (key: string, method: "GET" | "POST" | "PUT", url: string, payload?: object) =>
  app.inject({ method, url: `/api/v1/${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });

async function agentIn(owner: Person, roomId: string, scope: string, mod = owner): Promise<CreatedAgentKey> {
  const made = (await owner.req("POST", "agents", { name: unique("Doc Live Bot") })).json() as CreatedAgentKey;
  expect((await owner.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
  expect((await mod.req("PATCH", `rooms/${roomId}/agents/${made.agent.id}`, { scope })).statusCode).toBe(200);
  return made;
}
const TEXT = "DOCTEXTMARKER";
const made = async (res: Promise<{ statusCode: number; body: string; json: () => any }>) => {
  const r = await res;
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Doc;
};
const docEvents = (s: Sock, docId: string) => s.received.filter((m) => m.event?.startsWith("doc.") && m.data.id === docId).map((m) => m.event);

describe("D1b live events", () => {
  it("people get every doc event, metadata only, within 500 ms; agents only for docs they may see; no meta, no text", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("live docs"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    tick();
    const before = await made(o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "made before the agents", text: `${TEXT} before` }));
    tick();
    const ment = await agentIn(o, roomId, "mentions");
    const since = await agentIn(o, roomId, "since_join");
    const full = await agentIn(p, roomId, "full", o);
    tick();
    const socks = { ment: await agentSock(ment), since: await agentSock(since), full: await agentSock(full), person: await personSock(p) };
    for (const s of Object.values(socks)) await subscribe(s, roomId);
    /** A doc the mentions agent makes: every socket here may see it, so once it arrives every earlier frame has. */
    const marker = async () => {
      const m = await made(bearer(ment.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: unique("marker") }));
      for (const s of Object.values(socks)) await s.next((x) => x.event === "doc.created" && x.data.id === m.id);
    };

    // A person's new doc: the person's socket within 500 ms, metadata only.
    const sent = Date.now();
    const after = await made(o.req("POST", `rooms/${roomId}/docs`, { kind: "mermaid", title: "made after", text: `flowchart TD\n  A[${TEXT}] --> B\n` }));
    const ev = await socks.person.next((m) => m.event === "doc.created" && m.data.id === after.id, 500);
    expect(Date.now() - sent).toBeLessThan(500 + 200);
    expect(ev.roomId).toBe(roomId);
    expect(ev.data as DocEvent).toEqual({
      id: after.id, kind: "mermaid", title: "made after", version: 1, updatedBy: after.updatedBy, updatedAt: after.updatedAt, metaRev: 0,
    });
    // Edits: the doc made before the agents joined, and the one after.
    expect((await o.req("PUT", `docs/${before.id}/text`, { text: `${TEXT} before, edited`, baseVersion: 1 })).statusCode).toBe(200);
    expect((await o.req("PUT", `docs/${after.id}/text`, { text: `flowchart TD\n  A[${TEXT}] --> C\n`, baseVersion: 1 })).statusCode).toBe(200);
    const upd = await socks.person.next((m) => m.event === "doc.updated" && m.data.id === after.id);
    expect(upd.data).toMatchObject({ version: 2, title: "made after" });
    // The mentions agent's own doc, edited by a person: it still hears it (its own, this stay).
    const own = await made(bearer(ment.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "the agent's own", text: TEXT }));
    expect((await p.req("PUT", `docs/${own.id}/text`, { text: `${TEXT} edited by a person`, baseVersion: 1 })).statusCode).toBe(200);
    // Rename, delete and restore of the doc made before (people only).
    expect((await o.req("PATCH", `docs/${before.id}`, { title: "renamed before" })).statusCode).toBe(200);
    expect((await o.req("DELETE", `docs/${before.id}`)).statusCode).toBe(204);
    expect((await o.req("POST", `docs/${before.id}/restore`)).statusCode).toBe(200);
    await marker();

    const all = ["doc.updated", "doc.updated", "doc.deleted", "doc.created"]; // edit, rename, delete, restore
    expect(docEvents(socks.person, before.id)).toEqual(all);
    expect(docEvents(socks.full, before.id)).toEqual(all);
    expect(docEvents(socks.since, before.id)).toEqual([]);
    expect(docEvents(socks.ment, before.id)).toEqual([]);
    for (const s of [socks.person, socks.full, socks.since]) expect(docEvents(s, after.id)).toEqual(["doc.created", "doc.updated"]);
    expect(docEvents(socks.ment, after.id)).toEqual([]);
    for (const s of Object.values(socks)) expect(docEvents(s, own.id)).toEqual(["doc.created", "doc.updated"]);
    // The restore's doc.created carries the new title, never the text.
    const restored = socks.full.received.filter((m) => m.event === "doc.created" && m.data.id === before.id)[0];
    expect(restored.data).toMatchObject({ title: "renamed before", version: 2 });
    for (const s of Object.values(socks)) {
      expect(s.raw.some((r) => r.includes('"meta"'))).toBe(false);
      expect(s.raw.some((r) => r.includes(TEXT))).toBe(false);
      for (const m of s.received.filter((x) => x.event?.startsWith("doc."))) expect(Object.keys(m.data).sort()).toEqual(["id", "kind", "metaRev", "title", "updatedAt", "updatedBy", "version"]);
    }
    // The hidden doc's id never reaches the agents that can't see it, through any frame (its lines carry it: see the
    // D1b Status, decision on lines).
    for (const s of [socks.since, socks.ment]) {
      expect(s.raw.filter((r) => r.includes(before.id) && !r.includes('"system"'))).toEqual([]);
    }
    for (const s of Object.values(socks)) s.ws.close();
  });

  it("an agent's PUT reaches people and the agents that may see the doc; a same-text PUT sends nothing", async () => {
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("agent writes"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    tick();
    // Two owners: one owner's agents in a room are held to the strictest of their settings (Phase 2's rule F).
    const writer = await agentIn(o, roomId, "full");
    const watcher = await agentIn(p, roomId, "mentions", o);
    tick();
    const doc = await made(o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "shared", text: "one" }));
    const so = await personSock(o);
    const sw = await agentSock(watcher);
    await subscribe(so, roomId);
    await subscribe(sw, roomId);
    const w1 = await bearer(writer.key, "PUT", `docs/${doc.id}/text`, { text: "two", baseVersion: 1 });
    expect(w1.statusCode, w1.body).toBe(200);
    expect((await bearer(writer.key, "PUT", `docs/${doc.id}/text`, { text: "two", baseVersion: 2 })).statusCode).toBe(200);
    expect((await o.req("PUT", `docs/${doc.id}/text`, { text: "three", baseVersion: 2 })).statusCode).toBe(200);
    await so.next((m) => m.event === "doc.updated" && m.data.version === 3);
    expect(so.received.filter((m) => m.event === "doc.updated").map((m) => [m.data.version, m.data.updatedBy.id])).toEqual([
      [2, writer.agent.id], [3, o.id],
    ]);
    // The watcher (mentions) hears its own marker doc and nothing of the shared one.
    const mk = await made(bearer(watcher.key, "POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "marker" }));
    await sw.next((m) => m.event === "doc.created" && m.data.id === mk.id);
    expect(docEvents(sw, doc.id)).toEqual([]);
    so.ws.close();
    sw.ws.close();
  });

  it("metaRev: a rename, the switch, an archive and a restore each raise it by one, text never; events and the list carry it", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("revisions"));
    const doc = await made(o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: "Budget", text: "one" }));
    const so = await personSock(o);
    await subscribe(so, roomId);
    const listed = async () => ((await o.req("GET", `rooms/${roomId}/docs`)).json().docs as { id: string; metaRev: number; version: number }[]).find((d) => d.id === doc.id);
    expect(await listed()).toMatchObject({ version: 1, metaRev: 0 });
    tick();
    const put = await o.req("PUT", `docs/${doc.id}/text`, { text: "two", baseVersion: 1 });
    expect(put.statusCode).toBe(200);
    const edited = (put.json() as Doc).updatedAt;
    for (const step of [
      () => o.req("PATCH", `docs/${doc.id}`, { title: "Budget 2027" }),
      () => o.req("PATCH", `docs/${doc.id}`, { agentsWrite: false }),
      () => o.req("PATCH", `docs/${doc.id}`, { title: "Budget 2027" }), // the same title: nothing written, no event
      () => o.req("DELETE", `docs/${doc.id}`),
      () => o.req("POST", `docs/${doc.id}/restore`),
    ]) {
      tick();
      expect((await step()).statusCode).toBeLessThan(300);
    }
    await so.next((m) => m.event === "doc.created" && m.data.id === doc.id && m.data.metaRev === 4);
    // Only the text moved the version and the time; the archive and the restore change neither: only metaRev orders them.
    expect(so.received.filter((m) => m.event?.startsWith("doc.") && m.data.id === doc.id).map((m) => [m.event, m.data.version, m.data.metaRev, m.data.updatedAt === edited])).toEqual([
      ["doc.updated", 2, 0, true],
      ["doc.updated", 2, 1, true],
      ["doc.updated", 2, 2, true],
      ["doc.deleted", 2, 3, true],
      ["doc.created", 2, 4, true],
    ]);
    expect(await listed()).toMatchObject({ version: 2, metaRev: 4, title: "Budget 2027" });
    so.ws.close();
  });
});
