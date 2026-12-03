// What: PHASE3-SPEC D2, live co-editing on the hub, with real `ws` sockets and headless Y.Docs: every test in D2's Tests
// line by name, and the build brief's own: a member removed mid-session receives nothing further and cannot write; an
// update against an old epoch is refused and the client is told to reload; two sockets converge after interleaved
// edits; closing the last socket folds the doc. (A muted member: docs/socket-mute.test.ts.)
// Why: the hub carries Yjs updates from browsers; these tests are the only check that what reaches the doc is plain
// text under its one root, that a refusal stores nothing, and that the others get each change exactly once.
// How to tell it works: `npm test -w apps/api` (real sockets on port 0, in-memory PGlite; no protected port).
// What makes it stale: D3's provider (if it sends frames these tests don't), a change to the frames in packages/shared,
// a new limit in the spec's "Hub (people)" row.
import type { AddressInfo } from "node:net";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import WebSocket from "ws";
import * as Y from "yjs";
import { and, count, eq } from "drizzle-orm";
import { DOC_SOCKETS_CLOSE, SESSION_COOKIE, type CreatedAgentKey, type Doc } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, docs, docUpdates } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { DOC_RESET, DocStore } from "./store.js";
import { AGENTS_NO_LIVE, INLINE_MAX, OPEN_FIRST, type DocLive, OTHER_EDITOR, PERSON_DOCS_FULL, SOCKET_DOCS_FULL, UPDATE_TOO_BIG } from "./socket.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let store: DocStore;
let port: number;
/** The app clock: real time moved forward by `skew` (fresh() empties every per-second window), or frozen. */
let skew = 0;
let frozen: number | null = null;
const clock = () => new Date(frozen ?? Date.now() + skew);
const fresh = () => { skew += 70_000; }; // past every one-second and one-minute window

beforeAll(async () => {
  ({ db, close } = await testDb());
  store = new DocStore({ db, now: clock });
  app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, docStore: store });
  await app.listen({ port: 0, host: "127.0.0.1" }); // ephemeral port: never a protected one
  port = (app.server.address() as AddressInfo).port;
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const unb64 = (s: string) => new Uint8Array(Buffer.from(s, "base64"));

// ---------------------------------------------------------------- a socket and a headless editor

interface Sock {
  ws: WebSocket;
  received: any[];
  raw: string[];
  closed: Promise<number>;
  next: (p: (m: any) => boolean, ms?: number) => Promise<any>;
  send: (m: object) => void;
}

function sockWith(headers: Record<string, string>): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers });
    const received: any[] = [];
    const raw: string[] = [];
    const waiters: { pred: (m: any) => boolean; resolve: (m: any) => void }[] = [];
    let closedWith: (code: number) => void = () => undefined;
    const closed = new Promise<number>((r) => { closedWith = r; });
    ws.on("close", (code) => closedWith(code));
    ws.on("message", (data) => {
      raw.push(data.toString());
      const m = JSON.parse(data.toString());
      received.push(m);
      for (const w of [...waiters]) if (w.pred(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m); }
    });
    ws.on("error", reject);
    ws.on("open", () => resolve({
      ws, received, raw, closed,
      send: (m) => ws.send(JSON.stringify(m)),
      // The first frame received so far that matches, else the next one to arrive (predicates that must skip older
      // frames say so with an index).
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
const personSock = (p: Person) => sockWith({ cookie: `${SESSION_COOKIE}=${p.sid}` });

/** A headless editor: a Y.Doc kept in step with one doc over one socket. */
class Editor {
  doc = new Y.Doc();
  text = this.doc.getText("content");
  epoch = 0;
  version = 0;
  constructor(readonly sock: Sock, readonly docId: string) {
    sock.ws.on("message", (data) => {
      const m = JSON.parse(data.toString());
      if (m.docId !== this.docId) return;
      if (m.op === "doc.update" && m.update && m.epoch === this.epoch) Y.applyUpdate(this.doc, unb64(m.update), "remote");
    });
  }
  /** doc.open with this doc's state vector; applies the gap; resolves with doc.state. */
  async open(): Promise<any> {
    const at = this.sock.received.length;
    this.sock.send({ op: "doc.open", docId: this.docId, sv: b64(Y.encodeStateVector(this.doc)) });
    const m = await this.sock.next((x) => (x.op === "doc.state" || x.op === "doc.refused") && x.docId === this.docId && this.sock.received.indexOf(x) >= at);
    if (m.op === "doc.state") {
      if (m.epoch !== this.epoch && this.epoch !== 0) { this.doc = new Y.Doc(); this.text = this.doc.getText("content"); }
      this.epoch = m.epoch;
      this.version = m.version;
      if (m.update) Y.applyUpdate(this.doc, unb64(m.update), "remote");
    }
    return m;
  }
  /** A local change, kept local (offline): the update it made. */
  local(fn: (t: Y.Text) => void): Uint8Array {
    const parts: Uint8Array[] = [];
    const on = (u: Uint8Array, origin: unknown) => { if (origin !== "remote") parts.push(u); };
    this.doc.on("update", on);
    fn(this.text);
    this.doc.off("update", on);
    return Y.mergeUpdates(parts);
  }
  sendRaw(update: Uint8Array, epoch = this.epoch) {
    this.sock.send({ op: "doc.update", docId: this.docId, epoch, update: b64(update) });
  }
  /** Make a change and send it; resolves with the answer (doc.ack or doc.rejected) to it. */
  async edit(fn: (t: Y.Text) => void): Promise<any> {
    const at = this.sock.received.length;
    this.sendRaw(this.local(fn));
    return this.answer(at);
  }
  answer(at: number): Promise<any> {
    return this.sock.next((x) => (x.op === "doc.ack" || x.op === "doc.rejected") && x.docId === this.docId && this.sock.received.indexOf(x) >= at);
  }
}

async function makeDoc(p: Person, roomId: string, text = ""): Promise<Doc> {
  const r = await p.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: unique("live doc"), text });
  expect(r.statusCode, r.body).toBe(201);
  return r.json() as Doc;
}
const getText = async (p: Person, docId: string) => (await p.req("GET", `docs/${docId}`)).json().text as string;
const rows = async (docId: string) => Number((await db.select({ n: count() }).from(docUpdates).where(eq(docUpdates.docId, docId)))[0].n);
const waitFor = async (cond: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 20));
  }
};

// ---------------------------------------------------------------- hostile updates, built by hand where Yjs won't

/** A V1 update holding one hand-made item at (client, clock), and optionally a delete set naming (client, clock, len). */
function craft(item: { client: number; clock: number; make: (id: Y.ID) => Y.Item } | null, ds?: { client: number; clock: number; len: number }): Uint8Array {
  const e = new Y.UpdateEncoderV1();
  if (item) {
    e.writeLen(1); // one client
    e.writeLen(1); // one struct
    e.writeClient(item.client);
    e.writeLen(item.clock);
    item.make(Y.createID(item.client, item.clock)).write(e, 0);
  } else {
    e.writeLen(0);
  }
  if (ds) {
    e.writeLen(1);
    e.resetDsCurVal();
    e.writeLen(ds.client);
    e.writeLen(1);
    e.writeDsClock(ds.clock);
    e.writeDsLen(ds.len);
  } else {
    e.writeLen(0);
  }
  return e.toUint8Array();
}
const stringItem = (id: Y.ID, opts: { origin?: Y.ID; parent?: unknown; parentSub?: string; str?: string }) =>
  new Y.Item(id, null, opts.origin ?? null, null, null, (opts.parent ?? null) as never, opts.parentSub ?? null, new Y.ContentString(opts.str ?? "x"));
const fromDoc = (fn: (d: Y.Doc) => void) => {
  const d = new Y.Doc();
  fn(d);
  return Y.encodeStateAsUpdate(d);
};

const HOSTILE: [string, () => Uint8Array][] = [
  ["random bytes", () => new Uint8Array(randomBytes(64))],
  ["an embed", () => fromDoc((d) => d.getText("content").insertEmbed(0, { img: "x" }))],
  ["a mark", () => fromDoc((d) => d.getText("content").insert(0, "bold", { bold: true }))],
  ["a map entry", () => fromDoc((d) => d.getMap("m").set("k", "v"))],
  ["a second root", () => fromDoc((d) => d.getText("other").insert(0, "x"))],
  ["a nested type", () => fromDoc((d) => d.getArray("content").insert(0, [new Y.Map()]))],
  ["parentSub set", () => craft({ client: 7001, clock: 0, make: (id) => stringItem(id, { parent: "content", parentSub: "k" }) })],
  ["an ID parent", () => craft({ client: 7002, clock: 0, make: (id) => stringItem(id, { parent: Y.createID(7002, 99) }) })],
  ["a gap", () => craft({ client: 7003, clock: 5, make: (id) => stringItem(id, { parent: "content" }) })],
  ["an item whose origin does not exist", () => craft({ client: 7004, clock: 0, make: (id) => stringItem(id, { origin: Y.createID(424242, 7) }) })],
  ["a delete-only update naming unseen structs", () => craft(null, { client: 7005, clock: 0, len: 3 })],
  ["a ContentString holding U+0000", () => fromDoc((d) => d.getText("content").insert(0, "a\u0000b"))],
  ["five client ids in one update", () => Y.mergeUpdates([1, 2, 3, 4, 5].map((i) => fromDoc((d) => { d.clientID = 8000 + i; d.getText("content").insert(0, `p${i}`); })))],
];

// ---------------------------------------------------------------- the tests

describe("D2 live co-editing", () => {
  it("A's update reaches B within 500 ms and both equal GET", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("live"));
    const d = await makeDoc(o, roomId, "start\n");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    const sa = await a.open();
    expect(sa).toMatchObject({ op: "doc.state", epoch: 1, version: 1, canEdit: true, present: [] });
    const sb = await b.open();
    expect(sb.present).toEqual([{ actor: { type: "user", id: o.id }, socket: expect.any(String), cursor: null }]);
    expect(a.text.toString()).toBe("start\n");
    const sent = Date.now();
    const ack = await a.edit((t) => t.insert(t.length, "from A"));
    expect(ack).toMatchObject({ op: "doc.ack", version: 2 });
    const got = await b.sock.next((m) => m.op === "doc.update" && m.docId === d.id, 500);
    expect(Date.now() - sent).toBeLessThan(500);
    expect(got).toMatchObject({ epoch: 1, version: 2, by: { type: "user", id: o.id } });
    await waitFor(() => b.text.toString() === "start\nfrom A");
    expect(await getText(o, d.id)).toBe("start\nfrom A");
    expect(await getText(p, d.id)).toBe(a.text.toString());
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("open with a state vector returns only the gap", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("gap"));
    const d = await makeDoc(o, roomId, "x".repeat(5000));
    const a = new Editor(await personSock(o), d.id);
    const first = await a.open();
    expect(unb64(first.update).length).toBeGreaterThan(5000);
    await a.edit((t) => t.insert(0, "new"));
    // A second socket that already holds A's doc asks with A's vector: nothing it lacks.
    const s2 = await personSock(o);
    const known = new Editor(s2, d.id);
    Y.applyUpdate(known.doc, Y.encodeStateAsUpdate(a.doc));
    const again = await known.open();
    expect(unb64(again.update).length).toBeLessThan(20);
    // One that holds the state before A's edit gets the edit only.
    const old = new Editor(await personSock(o), d.id);
    Y.applyUpdate(old.doc, unb64(first.update));
    const gap = await old.open();
    expect(unb64(gap.update).length).toBeLessThan(100);
    expect(old.text.toString()).toBe(`new${"x".repeat(5000)}`);
    for (const s of [a.sock, s2, old.sock]) s.ws.close();
  });

  it("offline edits on both sides converge", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("offline"));
    const d = await makeDoc(o, roomId, "line one\nline two\n");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    // Both edit while "offline" (nothing sent), then both send everything they made.
    const ua = a.local((t) => { t.insert(0, "A1 "); t.insert(t.length, "A2\n"); });
    const ub = b.local((t) => { t.insert(9, "B1 "); t.delete(0, 4); });
    const at = a.sock.received.length;
    const bt = b.sock.received.length;
    a.sendRaw(ua);
    b.sendRaw(ub);
    expect((await a.answer(at)).op).toBe("doc.ack");
    expect((await b.answer(bt)).op).toBe("doc.ack");
    await waitFor(() => a.text.toString() === b.text.toString() && a.text.toString().includes("A1") && a.text.toString().includes("B1"));
    expect(await getText(o, d.id)).toBe(a.text.toString());
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("ack and no echo", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("echo"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    const ack = await a.edit((t) => t.insert(0, "one"));
    expect(ack).toEqual({ op: "doc.ack", docId: d.id, version: 2 });
    await b.sock.next((m) => m.op === "doc.update" && m.version === 2);
    // B's change comes back to A; A's own never does.
    await b.edit((t) => t.insert(3, " two"));
    await a.sock.next((m) => m.op === "doc.update" && m.version === 3);
    expect(a.sock.received.filter((m) => m.op === "doc.update").map((m) => m.version)).toEqual([3]);
    expect(b.sock.received.filter((m) => m.op === "doc.update").map((m) => m.version)).toEqual([2]);
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("a REST PUT arrives as doc.update", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("put"));
    const d = await makeDoc(o, roomId, "before");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    const put = await o.req("PUT", `docs/${d.id}/text`, { text: "after, from REST", baseVersion: 1 });
    expect(put.statusCode, put.body).toBe(200);
    const m = await a.sock.next((x) => x.op === "doc.update" && x.docId === d.id);
    expect(m).toMatchObject({ version: 2, epoch: 1, by: { type: "user", id: o.id } });
    await waitFor(() => a.text.toString() === "after, from REST");
    a.sock.ws.close();
  });

  it("hostile updates are each rejected with no row, and the next valid update is accepted", async () => {
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("hostile"));
    const d = await makeDoc(o, roomId, "safe text\n");
    const a = new Editor(await personSock(o), d.id);
    // "No row": the doc's seq stays (every stored change is one row and seq + 1; the rejection's close may fold rows).
    const seq = async () => (await db.select({ seq: docs.seq }).from(docs).where(eq(docs.id, d.id)))[0].seq;
    for (const [name, make] of HOSTILE) {
      fresh();
      await a.open();
      const before = await seq();
      const version = (await o.req("GET", `docs/${d.id}`)).json().version;
      const at = a.sock.received.length;
      a.sendRaw(make());
      const no = await a.answer(at);
      expect(no.op, name).toBe("doc.rejected");
      expect(no.reason, `${name}: ${no.error}`).toBe("invalid");
      expect(await seq(), name).toBe(before);
      expect((await o.req("GET", `docs/${d.id}`)).json(), name).toMatchObject({ version, text: a.text.toString() });
      // The doc was closed on the socket: an update now is "open the doc first"; open again and a real change lands.
      const at2 = a.sock.received.length;
      a.sock.send({ op: "doc.update", docId: d.id, epoch: a.epoch, update: b64(fromDoc((x) => x.getText("content").insert(0, "q"))) });
      const closed = await a.answer(at2);
      expect(closed).toMatchObject({ op: "doc.rejected", reason: "not_open", error: OPEN_FIRST });
      await a.open();
      const ok = await a.edit((t) => t.insert(t.length, `${name}. `));
      expect(ok.op, `${name}: ${ok.error}`).toBe("doc.ack");
    }
    expect(await getText(o, d.id)).toBe(a.text.toString());
    expect(a.text.toString().startsWith("safe text\nrandom bytes. ")).toBe(true);
    a.sock.ws.close();
  }, 60_000);

  it("a doc with a 1.5 MiB state opens over stateUrl on a socket that stays open", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("big"));
    const d = await makeDoc(o, roomId);
    // 150,000 one-character items, each prepended (so none merge): about 1.5 MiB of state for 150,000 CJK characters,
    // under the churn compact (4 x 450 KB + 64 KiB) and the 2 MiB cap.
    const big = new Y.Doc();
    const t = big.getText("content");
    for (let i = 0; i < 150_000; i++) t.insert(0, String.fromCharCode(0x4e00 + (i % 2000)));
    const state = Y.encodeStateAsUpdate(big);
    expect(state.length).toBeGreaterThan(1.4 * 1024 * 1024);
    expect(state.length).toBeLessThan(2 * 1024 * 1024);
    await db.update(docs).set({ state, text: t.toString(), stateSeq: 1 }).where(eq(docs.id, d.id));
    await store.forget(d.id); // the create's answer loaded the empty doc; read the row again
    const a = new Editor(await personSock(o), d.id);
    const first = await a.open();
    expect(first.update).toBeUndefined();
    expect(first.stateUrl).toBe(`/api/v1/docs/${d.id}/state`);
    const res = await app.inject({ method: "GET", url: first.stateUrl, cookies: { [SESSION_COOKIE]: o.sid } });
    expect(res.statusCode).toBe(200);
    Y.applyUpdate(a.doc, new Uint8Array(res.rawPayload));
    const again = await a.open(); // with the vector it now holds: the gap is empty, inline
    expect(again.update).toBeDefined();
    expect(a.text.toString()).toBe(t.toString());
    expect(a.sock.ws.readyState).toBe(WebSocket.OPEN);
    expect(Math.max(...a.sock.raw.map((r) => r.length))).toBeLessThan(256 * 1024);
    expect((await a.edit((x) => x.insert(0, "still open"))).op).toBe("doc.ack");
    a.sock.ws.close();
  }, 60_000);

  it("45,001 bytes on the socket are rejected and accepted over REST", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("large"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    const sized = (len: number) => fromDoc((x) => { x.clientID = 123456; x.getText("content").insert(0, "a".repeat(len)); });
    let len = 45_001;
    len += 45_001 - sized(len).length;
    const update = sized(len);
    expect(update.length).toBe(45_001);
    const at = a.sock.received.length;
    a.sendRaw(update);
    expect(await a.answer(at)).toMatchObject({ op: "doc.rejected", reason: "too_big", error: UPDATE_TOO_BIG });
    expect(await rows(d.id)).toBe(0);
    const res = await o.req("POST", `docs/${d.id}/updates`, { epoch: 1, update: b64(update) });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toEqual({ version: 2, epoch: 1 });
    await waitFor(() => b.text.length === len);
    expect((await o.req("GET", `docs/${d.id}`)).json().text.length).toBe(len);
    // Over 512 KB is 413; an old epoch 409; not base64 400.
    expect((await o.req("POST", `docs/${d.id}/updates`, { epoch: 1, update: "A".repeat(700_000) + "==" })).statusCode).toBe(413);
    expect((await o.req("POST", `docs/${d.id}/updates`, { epoch: 2, update: b64(fromDoc((x) => x.getText("content").insert(0, "z"))) })).statusCode).toBe(409);
    expect((await o.req("POST", `docs/${d.id}/updates`, { epoch: 1, update: "not base64!" })).statusCode).toBe(400);
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("an editor whose first change went by REST keeps its client id: its next socket change is acked", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("rest first"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    // The browser sends a pasted draft over 45,000 bytes by POST, from the same Y.Doc it then types into.
    const big = a.local((t) => t.insert(0, "draft ".repeat(8_000)));
    const res = await o.req("POST", `docs/${d.id}/updates`, { epoch: a.epoch, update: b64(big) });
    expect(res.statusCode, res.body).toBe(200);
    expect(await a.edit((t) => t.insert(0, "then a keystroke "))).toMatchObject({ op: "doc.ack" });
    // And a second REST change from that id is taken too.
    const more = a.local((t) => t.insert(t.length, " more".repeat(10_000)));
    expect((await o.req("POST", `docs/${d.id}/updates`, { epoch: a.epoch, update: b64(more) })).statusCode).toBe(200);
    expect(await getText(o, d.id)).toBe(a.text.toString());
    a.sock.ws.close();
  });

  it("a non-member's open is refused like an unknown id; a guest's update is rejected", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const g = await person(app, unique("Guest"));
    const x = await person(app, unique("Stranger"));
    const roomId = await roomWith(o, [g], unique("guests"));
    expect((await o.req("PATCH", `rooms/${roomId}/members/user/${g.id}`, { role: "guest" })).statusCode).toBe(200);
    const d = await makeDoc(o, roomId, "read me");
    const sx = await personSock(x);
    sx.send({ op: "doc.open", docId: d.id });
    const stranger = await sx.next((m) => m.op === "doc.refused");
    sx.send({ op: "doc.open", docId: "00000000-0000-4000-8000-000000000000" });
    const unknown = await sx.next((m) => m.op === "doc.refused" && m.docId !== d.id);
    expect({ ...stranger, docId: "" }).toEqual({ ...unknown, docId: "" });
    expect(stranger).toEqual({ op: "doc.refused", docId: d.id, reason: "not_found", error: "Doc not found" });
    const guest = new Editor(await personSock(g), d.id);
    const st = await guest.open();
    expect(st).toMatchObject({ op: "doc.state", canEdit: false });
    expect(guest.text.toString()).toBe("read me");
    const no = await guest.edit((t) => t.insert(0, "guest "));
    expect(no).toMatchObject({ op: "doc.rejected", reason: "forbidden", error: "You can't change boards or docs in this room" });
    expect(await rows(d.id)).toBe(0);
    sx.ws.close();
    guest.sock.ws.close();
  });

  it("an agent socket's doc op is an error", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("agents"));
    expect((await o.req("PATCH", `rooms/${roomId}/settings`, { agents: { policy: "members" } })).statusCode).toBe(200);
    const made = (await o.req("POST", "agents", { name: unique("Doc Bot") })).json() as CreatedAgentKey;
    expect((await o.req("POST", `rooms/${roomId}/agents`, { agentId: made.agent.id })).statusCode).toBe(201);
    const d = await makeDoc(o, roomId);
    const s = await sockWith({ authorization: `Bearer ${made.key}` });
    for (const op of ["doc.open", "doc.update", "doc.presence", "doc.close"]) {
      const at = s.received.length;
      s.send({ op, docId: d.id });
      expect(await s.next((m) => m.op === "error" && s.received.indexOf(m) >= at)).toEqual({ op: "error", error: AGENTS_NO_LIVE });
    }
    expect(store.heldCount(d.id)).toBe(0);
    s.ws.close();
  });

  it("leave and logout close", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("leave"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    expect(store.heldCount(d.id)).toBe(2);
    expect((await p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    expect(await b.sock.next((m) => m.op === "doc.closed")).toEqual({ op: "doc.closed", docId: d.id, reason: "left" });
    await waitFor(() => store.heldCount(d.id) === 1);
    expect(await a.sock.next((m) => m.op === "doc.presence" && m.left)).toMatchObject({ actor: { type: "user", id: p.id }, cursor: null });
    expect((await o.req("POST", "auth/logout")).statusCode).toBeLessThan(300);
    expect(await a.sock.closed).toBe(4001);
    await waitFor(() => store.heldCount(d.id) === 0);
    b.sock.ws.close();
  });

  it("a member removed mid-session receives nothing further and cannot write", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("removed"));
    const d = await makeDoc(o, roomId, "shared ");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    await a.edit((t) => t.insert(t.length, "seen "));
    await b.sock.next((m) => m.op === "doc.update" && m.version === 2);
    expect((await p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    await b.sock.next((m) => m.op === "doc.closed");
    const seenBefore = b.sock.raw.length;
    await a.edit((t) => t.insert(t.length, "SECRET AFTER LEAVING"));
    await a.edit((t) => t.insert(0, "more "));
    const no = await b.edit((t) => t.insert(0, "from the gone member "));
    expect(no).toMatchObject({ op: "doc.rejected", reason: "not_open" });
    b.sock.send({ op: "doc.open", docId: d.id });
    expect(await b.sock.next((m) => m.op === "doc.refused")).toMatchObject({ reason: "not_found" });
    b.sock.send({ op: "doc.presence", docId: d.id, cursor: null });
    await new Promise((r) => setTimeout(r, 200));
    expect(b.sock.raw.slice(seenBefore).some((r) => r.includes('"doc.update"') || r.includes('"doc.state"'))).toBe(false);
    expect(await getText(o, d.id)).toBe("more shared seen SECRET AFTER LEAVING");
    a.sock.ws.close();
    b.sock.ws.close();
  });

  /** Runs `meanwhile` once, after doc.open's read check and before the open reaches the doc's chain. */
  const betweenCheckAndOpen = (meanwhile: () => Promise<void>) => {
    const orig = store.openState;
    store.openState = async function (this: DocStore, ...args: Parameters<DocStore["openState"]>) {
      store.openState = orig;
      await meanwhile();
      return orig.apply(this, args);
    } as DocStore["openState"];
  };

  it("a member who leaves while their open is on its way gets no state and nothing after", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("leave race"));
    const d = await makeDoc(o, roomId, "shared ");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    const b = new Editor(await personSock(p), d.id);
    betweenCheckAndOpen(async () => {
      expect((await p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
    });
    expect(await b.open()).toMatchObject({ op: "doc.refused", reason: "not_found" });
    await a.edit((t) => t.insert(t.length, "SECRET AFTER LEAVING"));
    await new Promise((r) => setTimeout(r, 200));
    expect(b.sock.raw.some((r) => r.includes('"doc.update"') || r.includes('"doc.state"'))).toBe(false);
    expect(store.heldCount(d.id)).toBe(1);
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("a re-open crossed by a leave registers nothing, and the others' holds stay", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("reopen race"));
    const d = await makeDoc(o, roomId, "text");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    expect(store.heldCount(d.id)).toBe(2);
    betweenCheckAndOpen(async () => {
      expect((await p.req("DELETE", `rooms/${roomId}/members/me`)).statusCode).toBe(204);
      await b.sock.next((m) => m.op === "doc.closed");
    });
    const at = b.sock.raw.length;
    expect(await b.open()).toMatchObject({ op: "doc.refused", reason: "not_found" });
    await waitFor(() => store.heldCount(d.id) === 1);
    await a.edit((t) => t.insert(0, "SECRET "));
    b.sock.ws.close();
    await new Promise((r) => setTimeout(r, 200));
    expect(b.sock.raw.slice(at).some((r) => r.includes('"doc.update"'))).toBe(false);
    expect(store.heldCount(d.id)).toBe(1); // a's hold is still there after b's socket went
    a.sock.ws.close();
  });

  it("an update against an old epoch is refused and the client is told to reload", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("epoch"));
    const d = await makeDoc(o, roomId, "text");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    await a.edit((t) => t.insert(0, "my "));
    expect(await store.compact(d.id)).toBe(2);
    expect(await a.sock.next((m) => m.op === "doc.reset")).toEqual({ op: "doc.reset", docId: d.id, epoch: 2 });
    // Still at epoch 1 on this socket: an update made there is refused "reset", with no row.
    const before = await rows(d.id);
    const no = await a.edit((t) => t.insert(0, "stale "));
    expect(no).toEqual({ op: "doc.rejected", docId: d.id, reason: "reset", error: DOC_RESET });
    expect(await rows(d.id)).toBe(before);
    // Claiming the new epoch without opening again is refused the same way.
    await a.open().then(() => undefined); // opens at epoch 2 (a fresh Y.Doc)
    const b = new Editor(await personSock(o), d.id);
    await b.open();
    b.epoch = 1;
    expect(await b.edit((t) => t.insert(0, "old "))).toMatchObject({ reason: "reset", error: DOC_RESET });
    // After opening again, the client's change lands.
    expect((await a.edit((t) => t.insert(0, "fresh "))).op).toBe("doc.ack");
    expect(await getText(o, d.id)).toBe("fresh my text");
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("two sockets converge to the same text after interleaved edits", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("converge"));
    const d = await makeDoc(o, roomId, "0123456789\n");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    // Twenty rounds, each side sending without waiting for the other: inserts and deletes at overlapping places.
    const answers: Promise<any>[] = [];
    for (let i = 0; i < 20; i++) {
      const at = a.sock.received.length;
      const bt = b.sock.received.length;
      a.sendRaw(a.local((t) => t.insert(i % t.length, `a${i}`)));
      b.sendRaw(b.local((t) => { if (t.length > 3) t.delete((i * 3) % (t.length - 2), 1); t.insert(t.length, `b${i}`); }));
      answers.push(a.answer(at), b.answer(bt));
      await Promise.all(answers.slice(-2));
    }
    for (const r of await Promise.all(answers)) expect(r.op).toBe("doc.ack");
    const final = await getText(o, d.id);
    await waitFor(() => a.text.toString() === final && b.text.toString() === final);
    expect(final).toContain("a19");
    expect(final).toContain("b19");
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("closing the last socket folds the doc", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("fold"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(o), d.id);
    await a.open();
    await b.open();
    for (let i = 0; i < 5; i++) await a.edit((t) => t.insert(t.length, `${i}`));
    expect(await rows(d.id)).toBe(5);
    b.sock.send({ op: "doc.close", docId: d.id });
    expect(await b.sock.next((m) => m.op === "doc.closed")).toEqual({ op: "doc.closed", docId: d.id, reason: "closed" });
    a.sock.send({ op: "doc.close", docId: d.id });
    await a.sock.next((m) => m.op === "doc.closed");
    expect(store.heldCount(d.id)).toBe(0);
    expect(await rows(d.id)).toBe(0);
    const [row] = await db.select({ text: docs.text, seq: docs.seq, stateSeq: docs.stateSeq }).from(docs).where(eq(docs.id, d.id));
    expect(row).toEqual({ text: "01234", seq: 6, stateSeq: 6 });
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("presence carries the sender's real actor whatever it sends; a malformed cursor is dropped; the 11th in a second is dropped", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("cursors"));
    const d = await makeDoc(o, roomId, "hello world");
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    const pos = (i: number) => Y.relativePositionToJSON(Y.createRelativePositionFromTypeIndex(a.text, i));
    a.sock.send({ op: "doc.presence", docId: d.id, cursor: { anchor: pos(1), head: pos(3) }, actor: { type: "user", id: p.id }, socket: "forged" });
    const m = await b.sock.next((x) => x.op === "doc.presence" && x.cursor);
    expect(m.actor).toEqual({ type: "user", id: o.id });
    expect(m.socket).not.toBe("forged");
    expect(m.cursor).toEqual({ anchor: pos(1), head: pos(3) });
    // Malformed: a string, an extra key, a position over 256 bytes, a missing head. None reaches B; a good one after does.
    const at = b.sock.received.length;
    for (const cursor of [
      "x", { anchor: pos(1), head: pos(2), extra: 1 }, { anchor: { ...pos(1), tname: "t".repeat(300) }, head: pos(2) }, { anchor: pos(1) },
      { anchor: { item: { client: -1, clock: 0 } }, head: pos(1) },
    ]) a.sock.send({ op: "doc.presence", docId: d.id, cursor });
    a.sock.send({ op: "doc.presence", docId: d.id, cursor: { anchor: pos(4), head: pos(4) } });
    const good = await b.sock.next((x) => x.op === "doc.presence" && b.sock.received.indexOf(x) >= at);
    expect(good.cursor).toEqual({ anchor: pos(4), head: pos(4) });
    expect(b.sock.received.slice(at).filter((x) => x.op === "doc.presence")).toHaveLength(1);
    // Eleven in one second (the clock held still): ten arrive.
    fresh();
    frozen = Date.now() + skew;
    try {
      const at2 = b.sock.received.length;
      for (let i = 0; i < 11; i++) a.sock.send({ op: "doc.presence", docId: d.id, cursor: { anchor: pos(i % 11), head: pos(i % 11) } });
      a.sock.send({ op: "doc.close", docId: "00000000-0000-4000-8000-000000000001" }); // a marker: answered after the eleven
      await a.sock.next((x) => x.op === "doc.closed");
      await new Promise((r) => setTimeout(r, 100));
      expect(b.sock.received.slice(at2).filter((x) => x.op === "doc.presence")).toHaveLength(10);
    } finally {
      frozen = null;
    }
    a.sock.ws.close();
    b.sock.ws.close();
  });

  it("a 9th socket closes the first; an 11th open doc is refused", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("limits"));
    const ds: Doc[] = [];
    for (let i = 0; i < 11; i++) ds.push(await makeDoc(o, roomId));
    const socks: Sock[] = [];
    for (let i = 0; i < 9; i++) {
      const s = await personSock(o);
      socks.push(s);
      s.send({ op: "doc.open", docId: ds[0].id });
      await s.next((m) => m.op === "doc.state");
    }
    expect(await socks[0].closed).toBe(DOC_SOCKETS_CLOSE);
    for (const s of socks.slice(1)) expect(s.ws.readyState).toBe(WebSocket.OPEN);
    for (const s of socks) s.ws.close();
    await waitFor(() => store.heldCount(ds[0].id) === 0);

    fresh();
    const s1 = await personSock(o);
    const s2 = await personSock(o);
    const s3 = await personSock(o);
    const openOn = async (s: Sock, d: Doc) => {
      const at = s.received.length;
      s.send({ op: "doc.open", docId: d.id });
      return s.next((m) => (m.op === "doc.state" || m.op === "doc.refused") && m.docId === d.id && s.received.indexOf(m) >= at);
    };
    for (let i = 0; i < 5; i++) expect((await openOn(s1, ds[i])).op).toBe("doc.state");
    expect(await openOn(s1, ds[5])).toMatchObject({ op: "doc.refused", reason: "limit", error: SOCKET_DOCS_FULL });
    for (let i = 5; i < 10; i++) expect((await openOn(s2, ds[i])).op).toBe("doc.state");
    expect(await openOn(s3, ds[10])).toMatchObject({ op: "doc.refused", reason: "limit", error: PERSON_DOCS_FULL });
    // Opening one again on the socket that holds it is not one more.
    expect((await openOn(s1, ds[0])).op).toBe("doc.state");
    for (const s of [s1, s2, s3]) s.ws.close();
  });

  it("mixed op bursts answer in send order", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("order"));
    const d1 = await makeDoc(o, roomId);
    const d2 = await makeDoc(o, roomId);
    const s = await personSock(o);
    const at = s.received.length;
    const ins = fromDoc((x) => x.getText("content").insert(0, "burst"));
    s.send({ op: "doc.open", docId: d1.id });
    s.send({ op: "doc.update", docId: d1.id, epoch: 1, update: b64(ins) });
    s.send({ op: "doc.presence", docId: d1.id, cursor: null });
    s.send({ op: "doc.open", docId: d2.id });
    s.send({ op: "doc.close", docId: d1.id });
    s.send({ op: "doc.update", docId: d1.id, epoch: 1, update: b64(ins) });
    s.send({ op: "doc.nonsense", docId: d1.id });
    s.send({ op: "doc.close", docId: d2.id });
    await s.next((m) => m.op === "doc.closed" && m.docId === d2.id);
    expect(s.received.slice(at).map((m) => [m.op, m.docId === d1.id ? 1 : m.docId === d2.id ? 2 : 0])).toEqual([
      ["doc.state", 1], ["doc.ack", 1], ["doc.state", 2], ["doc.closed", 1], ["doc.rejected", 1], ["error", 0], ["doc.closed", 2],
    ]);
    s.ws.close();
  });

  it("another editor's client id is refused; over 30 doc ops a second is Slow down", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("ids"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    const b = new Editor(await personSock(p), d.id);
    await a.open();
    await b.open();
    expect((await a.edit((t) => t.insert(0, "mine"))).op).toBe("doc.ack");
    await b.sock.next((m) => m.op === "doc.update");
    await waitFor(() => b.text.toString() === "mine");
    // B writes with A's client id (as a squatter would): refused, so A's next change is never dropped as already seen.
    b.doc.clientID = a.doc.clientID;
    expect(await b.edit((t) => t.insert(0, "x"))).toMatchObject({ op: "doc.rejected", reason: "invalid", error: OTHER_EDITOR });
    expect((await a.edit((t) => t.insert(4, "!"))).op).toBe("doc.ack");
    expect(await getText(o, d.id)).toBe("mine!");
    // Thirty-one updates at one instant: the 31st is Slow down.
    fresh();
    frozen = Date.now() + skew;
    try {
      const c = new Editor(await personSock(o), d.id);
      await c.open();
      const at = c.sock.received.length;
      for (let i = 0; i < 31; i++) c.sendRaw(c.local((t) => t.insert(0, ".")));
      await c.sock.next((m) => m.op === "doc.rejected" && c.sock.received.indexOf(m) >= at, 15_000);
      const answers = c.sock.received.slice(at).filter((m) => m.op === "doc.ack" || m.op === "doc.rejected");
      expect(answers.slice(0, 29).every((m) => m.op === "doc.ack")).toBe(true); // the open was op 1 of the 30
      expect(answers[29]).toMatchObject({ op: "doc.rejected", reason: "slow", error: "Slow down" });
      c.sock.ws.close();
    } finally {
      frozen = null;
    }
    a.sock.ws.close();
    b.sock.ws.close();
  }, 30_000);

  it("a delete closes the doc on open sockets; doc.updated from typing goes out once per 10 s", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("delete"));
    const d = await makeDoc(o, roomId);
    const watcher = await personSock(o);
    watcher.send({ op: "subscribe", roomIds: [roomId] });
    await watcher.next((m) => m.op === "subscribed");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    for (let i = 0; i < 5; i++) await a.edit((t) => t.insert(0, "k"));
    await watcher.next((m) => m.event === "doc.updated");
    await new Promise((r) => setTimeout(r, 100));
    expect(watcher.received.filter((m) => m.event === "doc.updated")).toHaveLength(1); // the first edit's, at once
    // Within the 10 s a sweep sends nothing; past it, the one owed goes out at the version typed last.
    const live = (app as unknown as { docLive: DocLive }).docLive;
    await live.sweep();
    expect(watcher.received.filter((m) => m.event === "doc.updated")).toHaveLength(1);
    skew += 10_001;
    await live.sweep();
    await watcher.next((m) => m.event === "doc.updated" && m.data.version === 6 && watcher.received.filter((x) => x.event === "doc.updated").indexOf(m) === 1);
    await live.sweep();
    expect(watcher.received.filter((m) => m.event === "doc.updated")).toHaveLength(2);
    expect(watcher.raw.some((r) => r.includes("kkkkk"))).toBe(false);
    expect((await o.req("DELETE", `docs/${d.id}`)).statusCode).toBe(204);
    expect(await a.sock.next((m) => m.op === "doc.closed")).toEqual({ op: "doc.closed", docId: d.id, reason: "deleted" });
    await waitFor(() => store.heldCount(d.id) === 0);
    a.sock.ws.close();
    watcher.ws.close();
  });

  it("no frame of an edit's text reaches a socket that didn't open the doc", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const p = await person(app, unique("Member"));
    const roomId = await roomWith(o, [p], unique("quiet"));
    const d = await makeDoc(o, roomId);
    const bystander = await personSock(p);
    bystander.send({ op: "subscribe", roomIds: [roomId] });
    await bystander.next((m) => m.op === "subscribed");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    await a.edit((t) => t.insert(0, "TYPEDSECRET"));
    await bystander.next((m) => m.event === "doc.updated");
    expect(bystander.received.filter((m) => typeof m.op === "string" && m.op.startsWith("doc."))).toEqual([]);
    expect(bystander.raw.some((r) => r.includes("TYPEDSECRET"))).toBe(false);
    // Every doc frame stays under 256 KiB: base64 of INLINE_MAX bytes plus the frame's own fields.
    expect(Math.ceil(INLINE_MAX / 3) * 4 + 1024).toBeLessThan(256 * 1024);
    a.sock.ws.close();
    bystander.ws.close();
  });

  it("a fold of typed changes writes one doc.edit.live row per actor and no audit row per keystroke", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("audit"));
    const d = await makeDoc(o, roomId);
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    for (let i = 0; i < 4; i++) await a.edit((t) => t.insert(0, "z"));
    expect(await db.select().from(auditLog).where(eq(auditLog.target, `doc:${d.id}`)).then((r) => r.map((x) => x.action))).toEqual(["doc.create"]);
    a.sock.send({ op: "doc.close", docId: d.id });
    await a.sock.next((m) => m.op === "doc.closed");
    const entries = await db.select().from(auditLog).where(eq(auditLog.target, `doc:${d.id}`));
    expect(entries.map((e) => [e.action, e.actorId, e.count ?? null])).toEqual([["doc.create", o.id, null], ["doc.edit.live", o.id, 4]]);
    expect(JSON.stringify(entries)).not.toContain("zzzz");
    a.sock.ws.close();
  });

  it("a delete of text that several editors wrote is one editor's change", async () => {
    fresh();
    const o = await person(app, unique("Owner"));
    const roomId = await roomWith(o, [], unique("authors"));
    const d = await makeDoc(o, roomId, "abc");
    const a = new Editor(await personSock(o), d.id);
    await a.open();
    // A delete of text three earlier clients wrote is one editor's change (deletions don't count as authors).
    const many = Y.mergeUpdates([1, 2, 3].map((i) => fromDoc((x) => { x.clientID = 9100 + i; x.getText("content").insert(0, `w${i}`); })));
    const at = a.sock.received.length;
    a.sendRaw(many);
    expect((await a.answer(at)).op).toBe("doc.ack");
    Y.applyUpdate(a.doc, many, "remote");
    expect((await a.edit((t) => t.delete(0, t.length))).op).toBe("doc.ack");
    const [r] = await db.select({ n: count() }).from(docUpdates).where(and(eq(docUpdates.docId, d.id), eq(docUpdates.actorId, o.id)));
    expect(Number(r.n)).toBe(2);
    a.sock.ws.close();
  });
});
