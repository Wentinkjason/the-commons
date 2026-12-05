// What: docs/socket.ts DocLive's write path (POST /docs/:id/updates and the socket's doc.update both go through it) when
// two changes are in the store at once: who may write under a Yjs client id nobody owns yet, and how a new id is counted.
// The store here is the real DocStore with one switch: its next applyUpdate waits, before it touches the doc, until the
// test lets it go, so a second write can arrive while the first is still on its way.
// Why: a client id belongs to the first editor who writes with it; a second editor's change under that id is refused
// (400, another editor's id), because Yjs drops any later change under an id it has seen as already applied, so the
// owner's next change would vanish. The owner used to be written only after the store answered: two first writes in
// flight together both passed the check, and one person's text was silently dropped. The same gap let two writes each
// start new ids under the hourly cap (newClientsPerHour) without counting each other.
// How to tell it works: `npm test -w apps/api` (in-memory PGlite, app.inject, no port).
// What makes it stale: client id owners kept anywhere but this process's DocLive (a second API process), the limits in
// DOC_LIVE_LIMITS, or the REST route's shape.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import type { Doc } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { testDb } from "../testing/db.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { DocStore, type DocWrite } from "./store.js";
import { OTHER_EDITOR, SLOW_DOWN } from "./socket.js";

/** The real store, except that the next applyUpdate can be held at its door. */
class HeldStore extends DocStore {
  private nextHold: { entered: () => void; gate: Promise<void> } | null = null;

  /** The next applyUpdate waits before it starts; `entered` resolves once it is waiting, `release` lets it go on. */
  holdNext(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const inside = new Promise<void>((r) => { entered = r; });
    const gate = new Promise<void>((r) => { release = r; });
    this.nextHold = { entered, gate };
    return { entered: inside, release };
  }

  override applyUpdate(...args: Parameters<DocStore["applyUpdate"]>): Promise<DocWrite> {
    const h = this.nextHold;
    this.nextHold = null;
    if (!h) return super.applyUpdate(...args);
    h.entered();
    return h.gate.then(() => super.applyUpdate(...args));
  }
}

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
let store: HeldStore;

beforeAll(async () => {
  ({ db, close } = await testDb());
  store = new HeldStore({ db });
  // One new client id per member per doc per hour, so a test can show the cap with two writes.
  app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), docSweepMs: 0, docStore: store, docLive: { newClientsPerHour: 1 } });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

let n = 0;
const unique = (s: string) => `${s} ${++n}`;
const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");

/** An update holding `text`, typed by an editor whose Yjs client id is `client`. */
function typedBy(client: number, text: string): Uint8Array {
  const d = new Y.Doc();
  d.clientID = client;
  d.getText("content").insert(0, text);
  return Y.encodeStateAsUpdate(d);
}

async function twoEditors() {
  const o = await person(app, unique("Owner"));
  const p = await person(app, unique("Member"));
  const roomId = await roomWith(o, [p], unique("ids room"));
  const made = await o.req("POST", `rooms/${roomId}/docs`, { kind: "markdown", title: unique("ids doc"), text: "" });
  expect(made.statusCode, made.body).toBe(201);
  return { o, p, doc: made.json() as Doc };
}
const send = (who: Person, docId: string, update: Uint8Array, epoch = 1) =>
  who.req("POST", `docs/${docId}/updates`, { epoch, update: b64(update) });
const textOf = async (who: Person, docId: string) => (await who.req("GET", `docs/${docId}`)).json().text as string;

describe("doc writes in flight together", () => {
  it("two people's first changes under one new client id: the second is refused while the first is still being stored", async () => {
    const { o, p, doc } = await twoEditors();
    const held = store.holdNext();
    const first = send(o, doc.id, typedBy(4242, "the owner types"));
    await held.entered; // the owner's change is in the store, not stored yet
    const second = await send(p, doc.id, typedBy(4242, "the member types"));
    held.release();
    const firstRes = await first;
    expect(firstRes.statusCode, firstRes.body).toBe(200);
    expect(second.statusCode, second.body).toBe(400);
    expect(second.json()).toEqual({ error: OTHER_EDITOR });
    // The owner's words are the doc's, not dropped as "already seen" behind the member's.
    expect(await textOf(o, doc.id)).toBe("the owner types");
  });

  it("a write the store refuses gives its new ids back: refused to others while it is in flight, free once it failed", async () => {
    const { o, p, doc } = await twoEditors();
    const held = store.holdNext();
    const doomed = send(o, doc.id, typedBy(5151, "made in an old epoch"), 7); // the store answers 409 for epoch 7
    await held.entered;
    const meanwhile = await send(p, doc.id, typedBy(5151, "too soon"));
    expect(meanwhile.statusCode, meanwhile.body).toBe(400);
    held.release();
    expect((await doomed).statusCode).toBe(409);
    // Nothing under 5151 was stored, so the id is nobody's: the member may use it now.
    const later = await send(p, doc.id, typedBy(5151, "the member's words"));
    expect(later.statusCode, later.body).toBe(200);
    expect(await textOf(o, doc.id)).toBe("the member's words");
    // A refused write doesn't count against its sender's new ids either (the hourly cap is 1 here).
    const own = await send(o, doc.id, typedBy(5252, "the owner's own id "));
    expect(own.statusCode, own.body).toBe(200);
  });

  it("one person's two writes under the same new id both go through; the id stays theirs when the earlier one fails", async () => {
    const { o, p, doc } = await twoEditors();
    const editor = new Y.Doc();
    editor.clientID = 6161;
    const text = editor.getText("content");
    text.insert(0, "a");
    const early = Y.encodeStateAsUpdate(editor);
    text.insert(1, "b");
    const whole = Y.encodeStateAsUpdate(editor);
    const held = store.holdNext();
    const doomed = send(o, doc.id, early, 7); // in flight, and the store will refuse it (old epoch)
    await held.entered;
    const meanwhile = await send(o, doc.id, whole); // the same person, the same id: not another editor
    expect(meanwhile.statusCode, meanwhile.body).toBe(200);
    held.release();
    expect((await doomed).statusCode).toBe(409);
    // The stored change made 6161 the owner's for good: the earlier write's failure gives nothing back.
    const squat = await send(p, doc.id, typedBy(6161, "x"));
    expect(squat.statusCode, squat.body).toBe(400);
    expect(squat.json()).toEqual({ error: OTHER_EDITOR });
    expect(await textOf(o, doc.id)).toBe("ab");
  });

  it("new ids are counted when a write starts, so two writes in flight can't both slip under the hourly cap", async () => {
    const { o, doc } = await twoEditors();
    const held = store.holdNext();
    const first = send(o, doc.id, typedBy(7001, "first id "));
    await held.entered;
    const second = await send(o, doc.id, typedBy(7002, "second id ")); // a second new id within the hour: over the cap of 1
    held.release();
    expect((await first).statusCode).toBe(200);
    expect(second.statusCode, second.body).toBe(429);
    expect(second.json()).toEqual({ error: SLOW_DOWN });
    expect(await textOf(o, doc.id)).toBe("first id ");
  });
});
