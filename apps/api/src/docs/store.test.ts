// What: PHASE3-SPEC D1a's doc store (docs/store.ts), every behaviour the slice states, on PGlite: one root Y.Text named
// content; each change one doc_updates row plus docs.seq + 1; one in-memory doc per doc with one chain, a failed persist
// dropping it; the 200-loaded-docs rule with the busy refusal and the 60 s idle sweep; FOLD (at 200 rows or 256 KB, on
// drop, on close: same epoch, nothing told, doc.edit.live audit rows); COMPACT (epoch + 1, onReset; by hand, the churn
// trigger, the 2 MiB write path that retries once and is 409 only when the text itself is over); the caps (200,000 units,
// Mermaid 20,000, 200 docs a room, 64 MiB a room); every timestamp from the app clock. The concurrent-writers test also
// runs on PostgreSQL when PG_TEST_URL is set. Since the D1b review: two copies of one doc (a compact by one, two PUTs at
// one baseVersion) settled by the database's seq and epoch; a write's returned epoch when its fold compacts; the guard
// asked before the 2 MiB compact.
// Why: the store is what D1b's REST, D2's live editing and D4's agent edits all write through; a lost update or memory
// ahead of the database would show up as text that comes back wrong after a reload.
// How to tell it works: `npm test -w apps/api -- docs/store`. No test sleeps: time moves on a fake clock.
// What makes it stale: a number in DOC_STORE_LIMITS or the spec's caps, or D2 adding checks in front of applyUpdate
// (its own tests then cover hostile updates).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { and, asc, eq, sql } from "drizzle-orm";
import * as Y from "yjs";
import { DOC_TEXT_MAX, MAX_DOCS_PER_ROOM, MERMAID_TEXT_MAX, type Actor, type DocKind } from "@commons/shared";
import type { Db } from "../db/index.js";
import { auditLog, docs, docUpdates, docVersions, rooms, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { hasPg, pgTestDb } from "../testing/pg.js";
import { HttpError } from "../errors.js";
import {
  BAD_UPDATE, DOC_FULL, DOC_NOT_FOUND, DOC_RESET, DOC_ROOT, DOC_STORE_LIMITS, DocBusyError, DocStore, ROOM_DOCS_FULL,
  roomDocBytes, staleVersion, TOO_MANY_DOCS, tooLong, type DocStoreOptions,
} from "./store.js";

let db: Db;
let close: () => Promise<void>;
let t = Date.parse("2026-12-03T09:00:00Z");
const clock = () => new Date(t);
let me: Actor;
let other: Actor;

beforeAll(async () => {
  ({ db, close } = await testDb());
  const made = await db.insert(users).values([
    { email: "doc-a@example.com", passwordHash: "x", displayName: "Ann" },
    { email: "doc-b@example.com", passwordHash: "x", displayName: "Ben" },
  ]).returning({ id: users.id });
  me = { type: "user", id: made[0].id };
  other = { type: "user", id: made[1].id };
}, 60_000);
afterAll(async () => {
  await close?.();
});

let n = 0;
async function newRoom(): Promise<string> {
  const [r] = await db.insert(rooms).values({ name: `docs room ${++n}`, createdBy: me.id }).returning({ id: rooms.id });
  return r.id;
}
const store = (opts: DocStoreOptions = {}, on: Db = db) => new DocStore({ db: on, now: clock }, opts);
async function newDoc(s: DocStore, text = "", kind: DocKind = "markdown", roomId?: string) {
  return s.createDoc({ roomId: roomId ?? (await newRoom()), kind, title: "A doc", text, by: me });
}
const rowCount = async (docId: string) =>
  (await db.select({ seq: docUpdates.seq }).from(docUpdates).where(eq(docUpdates.docId, docId))).length;
const docRow = async (docId: string) => (await db.select().from(docs).where(eq(docs.id, docId)))[0];

/** What a fresh process would read: the doc rebuilt from the database alone. */
async function fromDb(docId: string): Promise<string> {
  const s = store();
  const out = (await s.read(docId)).text;
  await s.shutdown();
  return out;
}

/** An editor (a browser in D2) holding its own Y.Doc, made from the store's state. */
async function editor(s: DocStore, docId: string, clientId?: number): Promise<Y.Doc> {
  const d = new Y.Doc();
  if (clientId !== undefined) d.clientID = clientId;
  Y.applyUpdate(d, (await s.encodeState(docId)).update);
  return d;
}
/** One local change on an editor, handed back as the update it made. */
function edit(d: Y.Doc, f: (t: Y.Text) => void): Uint8Array {
  let u: Uint8Array | null = null;
  const on = (x: Uint8Array) => { u = x; };
  d.on("update", on);
  d.transact(() => f(d.getText(DOC_ROOT)));
  d.off("update", on);
  if (!u) throw new Error("edit made no change");
  return u;
}

async function refusal(p: Promise<unknown>): Promise<HttpError> {
  try {
    await p;
  } catch (err) {
    if (err instanceof HttpError) return err;
    throw err;
  }
  throw new Error("expected a refusal");
}

/**
 * The real database behind a Proxy whose next transaction first runs `before` (to fail it, or to let another writer
 * commit first): PGlite runs one transaction at a time, so this is how a test puts a write exactly there.
 */
function controlledDb(real: Db) {
  let next: (() => Promise<void>) | null = null;
  const proxied = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === "transaction") {
        return async (...args: Parameters<Db["transaction"]>) => {
          const f = next;
          next = null;
          if (f) await f();
          return target.transaction(...args);
        };
      }
      const v = Reflect.get(target, prop, receiver);
      return typeof v === "function" ? v.bind(target) : v;
    },
  });
  return { db: proxied as Db, beforeNextTransaction: (f: () => Promise<void>) => { next = f; } };
}

describe("D1a doc store: the shape of a change", () => {
  it("a doc is one root Y.Text named content; a new doc is version 1, epoch 1, stored folded with no rows", async () => {
    const s = store();
    const d = await newDoc(s, "hello");
    expect(d).toMatchObject({ version: 1, epoch: 1, text: "hello", kind: "markdown", deleted: false });
    const row = await docRow(d.id);
    expect(row).toMatchObject({ seq: 1, stateSeq: 1, epoch: 1, text: "hello" });
    expect(row.createdAt.getTime()).toBe(t);
    expect(row.updatedAt.getTime()).toBe(t);
    expect(await rowCount(d.id)).toBe(0);
    const y = new Y.Doc();
    Y.applyUpdate(y, row.state!);
    expect([...y.share.keys()]).toEqual([DOC_ROOT]);
    expect(y.getText(DOC_ROOT).toString()).toBe("hello");
  });

  it("each change is one doc_updates row plus docs.seq + 1 in one transaction, stamped by the app clock", async () => {
    const s = store();
    const d = await newDoc(s, "one");
    t += 1_000;
    const w1 = await s.replaceText(d.id, other, "one two");
    t += 1_000;
    const w2 = await s.replaceText(d.id, me, "one two three");
    expect([w1.version, w2.version]).toEqual([2, 3]);
    const rows = await db.select().from(docUpdates).where(eq(docUpdates.docId, d.id)).orderBy(asc(docUpdates.seq));
    expect(rows.map((r) => r.seq)).toEqual([2, 3]);
    expect(rows.map((r) => r.actorId)).toEqual([other.id, me.id]);
    expect(rows.map((r) => r.at.getTime())).toEqual([t - 1_000, t]);
    const row = await docRow(d.id);
    expect(row).toMatchObject({ seq: 3, updatedById: me.id, updatedByType: "user" });
    expect(row.updatedAt.getTime()).toBe(t);
    expect((await s.read(d.id)).text).toBe("one two three");
    expect(await fromDb(d.id)).toBe("one two three");
  });

  it("the same text is a no-op: no row, no new version", async () => {
    const s = store();
    const d = await newDoc(s, "same");
    const w = await s.replaceText(d.id, me, "same");
    expect(w).toMatchObject({ changed: false, version: 1, update: null });
    expect(await rowCount(d.id)).toBe(0);
    expect((await docRow(d.id)).seq).toBe(1);
  });

  it("a stale baseVersion is 409 with the spec's words, and writes nothing", async () => {
    const s = store();
    const d = await newDoc(s, "v1");
    await s.replaceText(d.id, me, "v2", { baseVersion: 1 });
    const err = await refusal(s.replaceText(d.id, me, "v3", { baseVersion: 1 }));
    expect([err.status, err.message]).toEqual([409, staleVersion(1)]);
    expect((await s.read(d.id)).text).toBe("v2");
  });

  it("an unknown id, a non-uuid, a deleted doc and a deleted room", async () => {
    const s = store();
    for (const id of ["nope", "6b0f9d3e-0000-4000-8000-000000000000"]) {
      const err = await refusal(s.read(id));
      expect([err.status, err.message]).toEqual([404, DOC_NOT_FOUND]);
    }
    const d = await newDoc(s, "gone soon");
    await db.update(docs).set({ deletedAt: clock(), deletedByType: "user", deletedById: me.id }).where(eq(docs.id, d.id));
    const fresh = store();
    expect(await fresh.read(d.id)).toMatchObject({ deleted: true, text: "gone soon" }); // who may see it is D1b's
    expect((await refusal(fresh.replaceText(d.id, me, "x"))).status).toBe(404);
    expect((await refusal(fresh.open(d.id))).status).toBe(404);
    const roomId = await newRoom();
    const e = await newDoc(s, "room goes", "markdown", roomId);
    await s.read(e.id);
    await db.update(rooms).set({ deletedAt: clock(), deletedBy: me.id }).where(eq(rooms.id, roomId));
    expect((await refusal(s.replaceText(e.id, me, "after the room went"))).status).toBe(404);
    expect(await fromDb(e.id)).toBe("room goes");
  });
});

describe("D1a doc store: one doc, one chain", () => {
  it("two writers on one doc serialise and neither update is lost", async () => {
    const s = store();
    const d = await newDoc(s, "middle");
    const a = await editor(s, d.id);
    const b = await editor(s, d.id);
    const ua = edit(a, (x) => x.insert(0, "A-"));
    const ub = edit(b, (x) => x.insert(x.length, "-B"));
    const [wa, wb, wc] = await Promise.all([
      s.applyUpdate(d.id, me, ua),
      s.applyUpdate(d.id, other, ub),
      s.replaceText(d.id, me, "A-middle-B and C"),
    ]);
    expect([wa.version, wb.version, wc.version]).toEqual([2, 3, 4]);
    expect((await s.read(d.id)).text).toBe("A-middle-B and C");
    expect((await db.select({ seq: docUpdates.seq }).from(docUpdates).where(eq(docUpdates.docId, d.id))).map((r) => r.seq).sort())
      .toEqual([2, 3, 4]);
    expect(await fromDb(d.id)).toBe("A-middle-B and C"); // (its store folds the rows as it shuts down)
  });

  it("two stores on one database (another process): the stale copy is dropped when its write lands past the other's, nothing lost", async () => {
    const s1 = store();
    const s2 = store();
    const d = await newDoc(s1, "base");
    await s1.read(d.id);
    await s2.read(d.id);
    const w2 = await s2.replaceText(d.id, other, "base two");
    expect(w2.version).toBe(2);
    // s1's copy doesn't know version 2; its own write still lands as version 3 (UPDATE ... RETURNING seq), and the
    // copy is dropped because the seq it got back was not the one it expected.
    const e1 = await editor(s1, d.id);
    const w1 = await s1.applyUpdate(d.id, me, edit(e1, (x) => x.insert(0, ">> ")));
    expect(w1.version).toBe(3);
    expect(s1.isLoaded(d.id)).toBe(false);
    expect((await s1.read(d.id)).text).toBe(">> base two");
    expect(await fromDb(d.id)).toBe(">> base two");
  });

  it("two copies, a compact by one: the other copy's write, live update and fold are refused by the database, not stored on the old lineage", async () => {
    // Two copies of one doc (two stores here; in one process an evicted entry still folding beside a new one, or a
    // transient one, is the same). The compact leaves seq alone, so only the epoch tells the old copy apart.
    const s1 = store();
    const s2 = store();
    const d = await newDoc(s1, "base");
    await s2.read(d.id);
    expect(await s1.compact(d.id)).toBe(2);
    // A whole-text write from the old copy: refused under the old epoch, then made again on a fresh load.
    const w = await s2.replaceText(d.id, other, "base, then more");
    expect(w).toMatchObject({ changed: true, version: 2, epoch: 2 });
    expect(await fromDb(d.id)).toBe("base, then more");
    // A live update made against the old copy's items: 409 DOC_RESET and nothing stored.
    const old = await editor(s2, d.id);
    expect(await store().compact(d.id)).toBe(3);
    const err = await refusal(s2.applyUpdate(d.id, me, edit(old, (x) => x.insert(0, "!"))));
    expect([err.status, err.message]).toEqual([409, DOC_RESET]);
    expect(await rowCount(d.id)).toBe(0);
    expect(await fromDb(d.id)).toBe("base, then more");
    // A fold from the old copy after another copy compacted: dropped, the compacted state stays.
    const s3 = store();
    const live = await editor(s3, d.id);
    await s3.applyUpdate(d.id, me, edit(live, (x) => x.insert(0, "> ")));
    const s4 = store();
    await s4.read(d.id);
    expect(await s4.compact(d.id)).toBe(4);
    const compacted = (await docRow(d.id)).state!;
    await s3.fold(d.id);
    expect(s3.isLoaded(d.id)).toBe(false);
    expect((await docRow(d.id)).state).toEqual(compacted);
    const fresh = await editor(s4, d.id);
    expect((await s4.applyUpdate(d.id, me, edit(fresh, (x) => x.insert(0, "ok ")), { epoch: 4 })).changed).toBe(true);
    expect(await fromDb(d.id)).toBe("ok > base, then more");
  });

  it("two copies at one baseVersion: one PUT is 200, the other 409, checked in the database", async () => {
    const s1 = store();
    const s2 = store();
    const d = await newDoc(s1, "base");
    await s2.read(d.id);
    expect((await s1.replaceText(d.id, me, "from one", { baseVersion: 1 })).version).toBe(2);
    const err = await refusal(s2.replaceText(d.id, other, "from two", { baseVersion: 1 }));
    expect([err.status, err.message]).toEqual([409, staleVersion(1)]);
    expect(await rowCount(d.id)).toBe(1);
    expect(await fromDb(d.id)).toBe("from one");
    // With no baseVersion, a copy that is behind loads again and makes exactly the text asked for.
    await s2.read(d.id);
    await s1.replaceText(d.id, me, "from one, again");
    expect(await s2.replaceText(d.id, other, "from two")).toMatchObject({ changed: true, version: 4 });
    expect(await fromDb(d.id)).toBe("from two");
  });

  it("a write whose fold compacts hands back the epoch its update was made in", async () => {
    const resets: number[] = [];
    // Fold after every write, and compact at every fold (no churn floor).
    const s = store({ foldRows: 1, churnFloor: 0, onReset: (r) => resets.push(r.epoch) });
    const d = await newDoc(s, "ab");
    const peer = await editor(s, d.id);
    const w = await s.replaceText(d.id, me, "abc");
    expect(resets).toEqual([2]);
    expect(w.epoch).toBe(1);
    // An editor still on epoch 1 takes the update cleanly.
    Y.applyUpdate(peer, w.update!);
    expect(peer.store.pendingStructs).toBeNull();
    expect(peer.getText(DOC_ROOT).toString()).toBe("abc");
  });

  it("a failed persist leaves memory equal to the database", async () => {
    const ctl = controlledDb(db);
    const s = store({}, ctl.db);
    const d = await newDoc(s, "kept");
    await s.read(d.id);
    ctl.beforeNextTransaction(async () => { throw new Error("the disk is full"); });
    await expect(s.replaceText(d.id, me, "lost")).rejects.toThrow("the disk is full");
    expect(s.isLoaded(d.id)).toBe(false); // dropped: memory had the change, the database did not
    const read = await s.read(d.id);
    expect(read).toMatchObject({ text: "kept", version: 1 });
    expect(read.text).toBe(await fromDb(d.id));
    // and the doc goes on from there
    expect((await s.replaceText(d.id, me, "kept, then changed")).version).toBe(2);
    expect(await fromDb(d.id)).toBe("kept, then changed");
  });

  it("a refused update (pending structs) is not stored and memory is loaded again", async () => {
    const s = store();
    const d = await newDoc(s, "abc");
    const e = await editor(s, d.id);
    edit(e, (x) => x.insert(0, "1")); // never sent
    const needsTheFirst = edit(e, (x) => x.insert(1, "2"));
    const err = await refusal(s.applyUpdate(d.id, me, needsTheFirst));
    expect([err.status, err.message]).toEqual([400, BAD_UPDATE]);
    expect(await rowCount(d.id)).toBe(0);
    expect((await s.read(d.id)).text).toBe("abc");
    const garbage = await refusal(s.applyUpdate(d.id, me, new Uint8Array([1, 2, 3, 250, 251])));
    expect(garbage.status).toBe(400);
    expect((await s.read(d.id)).text).toBe("abc");
  });

  it("rebuild on the same PGlite keeps text and version", async () => {
    const s = store({ foldRows: 5 });
    const d = await newDoc(s, "");
    let text = "";
    for (let i = 0; i < 12; i++) {
      text += `line ${i}\n`;
      await s.replaceText(d.id, i % 2 ? me : other, text);
    }
    expect(await rowCount(d.id)).toBe(2); // folded at 5 and 10, two waiting
    const again = store();
    expect(await again.read(d.id)).toMatchObject({ text, version: 13, epoch: 1 });
    const a = new Y.Doc();
    Y.applyUpdate(a, (await s.encodeState(d.id)).update);
    const b = new Y.Doc();
    Y.applyUpdate(b, (await again.encodeState(d.id)).update);
    expect(Y.encodeStateVector(a)).toEqual(Y.encodeStateVector(b)); // the same items, not just the same text
    await s.shutdown();
    await again.shutdown();
  });
});

describe("D1a doc store: fold", () => {
  it("after 200 writes no folded rows remain", async () => {
    const s = store();
    const d = await newDoc(s, "");
    let text = "";
    for (let i = 0; i < 200; i++) {
      text += String.fromCharCode(97 + (i % 26));
      await s.replaceText(d.id, me, text);
    }
    expect(await rowCount(d.id)).toBe(0);
    const row = await docRow(d.id);
    expect(row).toMatchObject({ seq: 201, stateSeq: 201, epoch: 1, text });
    expect(await fromDb(d.id)).toBe(text);
  });

  it("fold keeps the text identical and deletes folded rows without changing epoch; one doc.edit.live audit row per actor", async () => {
    const s = store();
    const roomId = await newRoom();
    const d = await newDoc(s, "start", "markdown", roomId);
    await s.replaceText(d.id, me, "start 1");
    await s.replaceText(d.id, other, "start 1 2");
    await s.replaceText(d.id, me, "start 1 2 3");
    const before = (await s.read(d.id)).text;
    t += 5_000;
    await s.fold(d.id);
    expect(await rowCount(d.id)).toBe(0);
    expect(await docRow(d.id)).toMatchObject({ text: before, epoch: 1, stateSeq: 4, seq: 4 });
    expect((await s.read(d.id)).text).toBe(before);
    expect(await fromDb(d.id)).toBe(before);
    const audits = await db.select().from(auditLog).where(and(eq(auditLog.action, "doc.edit.live"), eq(auditLog.target, `doc:${d.id}`)));
    expect(audits.map((a) => [a.actorId, a.count, a.roomId, a.at.getTime()]).sort()).toEqual(
      [[me.id, 2, roomId, t], [other.id, 1, roomId, t]].sort(),
    );
    await s.fold(d.id); // nothing to fold: no second set of audit rows
    expect((await db.select().from(auditLog).where(eq(auditLog.target, `doc:${d.id}`))).length).toBe(2);
  });

  it("a fold at 256 KB of waiting rows", async () => {
    const s = store();
    const d = await newDoc(s, "");
    let text = "";
    let writes = 0;
    while (await rowCount(d.id) > 0 || writes === 0) {
      text += "😀".repeat(10_000); // 20,000 UTF-16 units, 40,000 bytes of UTF-8 in the update
      await s.replaceText(d.id, me, text);
      writes++;
      if (writes > 10) break;
    }
    // 7 x 40,000 bytes of inserts passes 256 KiB (262,144), well before 200 rows, at 140,000 units of text
    expect(writes).toBe(7);
    expect(await rowCount(d.id)).toBe(0);
    expect(await fromDb(d.id)).toBe(text);
  });

  it("a fold sends nothing to a second attached client over 250 updates", async () => {
    const resets: unknown[] = [];
    const s = store({ onReset: (r) => resets.push(r) });
    const d = await newDoc(s, "");
    await s.open(d.id);
    const a = await editor(s, d.id);
    const b = await editor(s, d.id); // attached: it hears every update and keeps editing on its own Y.Doc
    for (let i = 0; i < 250; i++) {
      const [from, to] = i % 2 ? [b, a] : [a, b];
      const u = edit(from, (x) => x.insert(x.length, String(i % 10)));
      const w = await s.applyUpdate(d.id, i % 2 ? other : me, u, { epoch: 1 });
      expect(w.epoch).toBe(1);
      Y.applyUpdate(to, u);
    }
    expect(resets).toEqual([]); // a fold at 200 happened, and nobody was told
    expect(await rowCount(d.id)).toBe(50);
    expect((await docRow(d.id)).epoch).toBe(1);
    const text = (await s.read(d.id)).text;
    expect(a.getText(DOC_ROOT).toString()).toBe(text);
    expect(b.getText(DOC_ROOT).toString()).toBe(text);
    await s.close(d.id); // close folds
    expect(await rowCount(d.id)).toBe(0);
    expect(resets).toEqual([]);
  });

  it("a write racing a fold is not lost (forced interleave)", async () => {
    // In this process: a fold and two writes queued at once run one after another on the doc's chain.
    const s = store();
    const d = await newDoc(s, "x");
    await s.replaceText(d.id, me, "x1");
    await Promise.all([s.replaceText(d.id, me, "x1 2"), s.fold(d.id), s.replaceText(d.id, other, "x1 2 3"), s.fold(d.id)]);
    expect((await s.read(d.id)).text).toBe("x1 2 3");
    expect(await fromDb(d.id)).toBe("x1 2 3");
    // Another process's write committing just before this store's fold takes its lock: the fold finds the doc moved,
    // writes nothing and drops its copy, so the other write's row stays and the next read has both.
    const ctl = controlledDb(db);
    const mine = store({}, ctl.db);
    const theirs = store();
    const e = await newDoc(mine, "base");
    await mine.replaceText(e.id, me, "base, mine");
    await theirs.read(e.id);
    ctl.beforeNextTransaction(async () => {
      await theirs.replaceText(e.id, other, "base, mine, theirs");
    });
    await mine.fold(e.id);
    expect(await rowCount(e.id)).toBe(2); // neither row was folded away
    expect((await docRow(e.id)).stateSeq).toBe(1);
    expect((await mine.read(e.id)).text).toBe("base, mine, theirs");
    await mine.fold(e.id);
    expect(await rowCount(e.id)).toBe(0);
    expect(await fromDb(e.id)).toBe("base, mine, theirs");
  });
});

describe("D1a doc store: compact", () => {
  it("compact bumps epoch and the text is identical; open sockets are told; an update from the old epoch is refused", async () => {
    const resets: { docId: string; roomId: string; epoch: number }[] = [];
    const s = store({ onReset: (r) => resets.push(r) });
    const d = await newDoc(s, "keep me 😀");
    const old = await editor(s, d.id);
    await s.replaceText(d.id, me, "keep me 😀 exactly");
    t += 1_000;
    expect(await s.compact(d.id)).toBe(2);
    expect(resets).toEqual([{ docId: d.id, roomId: d.roomId, epoch: 2 }]);
    expect(await s.read(d.id)).toMatchObject({ text: "keep me 😀 exactly", epoch: 2, version: 2 });
    expect(await docRow(d.id)).toMatchObject({ epoch: 2, text: "keep me 😀 exactly", stateSeq: 2 });
    expect(await rowCount(d.id)).toBe(0);
    expect(await fromDb(d.id)).toBe("keep me 😀 exactly");
    const err = await refusal(s.applyUpdate(d.id, me, edit(old, (x) => x.insert(0, "!")), { epoch: 1 }));
    expect([err.status, err.message]).toEqual([409, DOC_RESET]);
    const fresh = await editor(s, d.id);
    expect((await s.applyUpdate(d.id, me, edit(fresh, (x) => x.insert(0, "!")), { epoch: 2 })).version).toBe(3);
  });

  it("the churn trigger: one-character churn from fresh client ids compacts at a fold once the state passes 4 x the text + 64 KiB, and leaves it under", async () => {
    const resets: number[] = [];
    const s = store({ onReset: (r) => resets.push(r.epoch) });
    const d = await newDoc(s, "");
    const mirror = await editor(s, d.id);
    let rounds = 0;
    let stateAt2000 = 0;
    // Each round is one write from a new client id: insert one character and delete it again.
    while (!resets.length && rounds < 5_000) {
      mirror.clientID = 1_000_000 + rounds;
      await s.applyUpdate(d.id, me, edit(mirror, (x) => { x.insert(0, "x"); x.delete(0, 1); }));
      rounds++;
      if (rounds === 2_000) stateAt2000 = Y.encodeStateAsUpdate(await editor(s, d.id)).length;
    }
    // Measured here (recorded in the spec's D1a Status): 2,000 rounds leave about 34 KB of state for an empty text,
    // under the 64 KiB floor, so no compact yet; the first fold past the floor (rounds are folded 200 at a time)
    // compacts.
    expect(stateAt2000).toBeGreaterThan(30_000);
    expect(stateAt2000).toBeLessThan(DOC_STORE_LIMITS.churnFloor);
    expect(resets).toEqual([2]);
    expect(rounds % DOC_STORE_LIMITS.foldRows).toBe(0);
    expect(rounds).toBeGreaterThan(2_000);
    const state = (await docRow(d.id)).state!;
    expect(state.length).toBeLessThan(4 * 0 + DOC_STORE_LIMITS.churnFloor);
    expect(state.length).toBeLessThan(100);
    expect(await s.read(d.id)).toMatchObject({ text: "", epoch: 2 });
    console.info(`D1a churn: ${rounds} rounds to the compact; ${stateAt2000} bytes of state after 2,000; ${state.length} after`);
  }, 180_000);

  it("the 2 MiB write path retries once after a compact and is 409 only when the text itself is over", async () => {
    expect(DOC_STORE_LIMITS.stateMax).toBe(2 * 1024 * 1024); // the spec's number; the test lowers it to stay quick
    const resets: number[] = [];
    const cap = 8 * 1024;
    const s = store({ stateMax: cap, churnFloor: 1024 * 1024, onReset: (r) => resets.push(r.epoch) });
    const d = await newDoc(s, "");
    const mirror = await editor(s, d.id);
    // History with little text: churn from fresh client ids until the state is near the cap.
    let i = 0;
    while (Y.encodeStateAsUpdate(mirror).length < cap - 200) {
      mirror.clientID = 2_000_000 + i++;
      await s.applyUpdate(d.id, me, edit(mirror, (x) => { x.insert(0, "y"); x.delete(0, 1); }));
    }
    expect(resets).toEqual([]);
    const v = (await s.read(d.id)).version;
    // A whole text of 1,000 characters would push the state past the cap: compact, then the same write once more.
    const w = await s.replaceText(d.id, other, "z".repeat(1_000));
    expect(resets).toEqual([2]);
    expect(w).toMatchObject({ changed: true, version: v + 1, epoch: 2 });
    expect(await s.read(d.id)).toMatchObject({ text: "z".repeat(1_000), epoch: 2 });
    expect(await fromDb(d.id)).toBe("z".repeat(1_000));
    // A text whose own UTF-8 is over the cap: 409, nothing written, no compact.
    const err = await refusal(s.replaceText(d.id, other, "é".repeat(cap / 2 + 1)));
    expect([err.status, err.message]).toEqual([409, DOC_FULL]);
    expect(resets).toEqual([2]);
    expect(await s.read(d.id)).toMatchObject({ text: "z".repeat(1_000), version: v + 1 });
    // A raw update over the cap can't be made again on the compacted doc: compact, then 409 DOC_RESET.
    const live = await editor(s, d.id);
    let k = 0;
    while (Y.encodeStateAsUpdate(live).length < cap - 200) {
      live.clientID = 3_000_000 + k++;
      await s.applyUpdate(d.id, me, edit(live, (x) => { x.insert(0, "w"); x.delete(0, 1); }));
    }
    const big = await refusal(s.applyUpdate(d.id, me, edit(live, (x) => x.insert(0, "q".repeat(400)))));
    expect([big.status, big.message]).toEqual([409, DOC_RESET]);
    expect(resets).toEqual([2, 3]);
    expect(await s.read(d.id)).toMatchObject({ text: "z".repeat(1_000), epoch: 3 });
  }, 120_000);

  it("the 2 MiB write path asks the caller's guard before it compacts: a refused caller resets nobody", async () => {
    const resets: number[] = [];
    const cap = 8 * 1024;
    const s = store({ stateMax: cap, churnFloor: 1024 * 1024, onReset: (r) => resets.push(r.epoch) });
    const d = await newDoc(s, "");
    const mirror = await editor(s, d.id);
    let i = 0;
    while (Y.encodeStateAsUpdate(mirror).length < cap - 200) {
      mirror.clientID = 4_000_000 + i++;
      await s.applyUpdate(d.id, me, edit(mirror, (x) => { x.insert(0, "y"); x.delete(0, 1); }));
    }
    const before = await docRow(d.id);
    // Rights taken away between the route's first check and the write: the guard refuses.
    const guard = async () => { throw new HttpError(403, "not any more"); };
    const err = await refusal(s.replaceText(d.id, other, "z".repeat(1_000), { hooks: { guard } }));
    expect([err.status, err.message]).toEqual([403, "not any more"]);
    expect(resets).toEqual([]);
    expect(await docRow(d.id)).toMatchObject({ epoch: 1, seq: before.seq });
    expect(await fromDb(d.id)).toBe("");
  }, 120_000);
});

describe("D1a doc store: caps", () => {
  it("the 200,000 unit cap, counted in UTF-16 units", async () => {
    const s = store();
    const d = await newDoc(s, "");
    expect((await s.replaceText(d.id, me, "a".repeat(DOC_TEXT_MAX))).changed).toBe(true);
    const over = await refusal(s.replaceText(d.id, me, "a".repeat(DOC_TEXT_MAX + 1)));
    expect([over.status, over.message]).toEqual([400, tooLong("markdown")]);
    const emoji = await refusal(s.replaceText(d.id, me, `${"a".repeat(DOC_TEXT_MAX - 1)}😀`)); // 200,001 units
    expect(emoji.status).toBe(400);
    // A live update that would pass the cap: refused, not stored, memory loaded again.
    const e = await editor(s, d.id);
    const err = await refusal(s.applyUpdate(d.id, me, edit(e, (x) => x.insert(0, "b"))));
    expect([err.status, err.message]).toEqual([400, tooLong("markdown")]);
    expect((await s.read(d.id)).text.length).toBe(DOC_TEXT_MAX);
    const fresh = store();
    await expect(fresh.createDoc({ roomId: await newRoom(), kind: "chart", title: "t", text: "c".repeat(DOC_TEXT_MAX + 1), by: me }))
      .rejects.toMatchObject({ status: 400 });
  });

  it("Mermaid's 20,000", async () => {
    const s = store();
    const d = await newDoc(s, "flowchart TD", "mermaid");
    expect((await s.replaceText(d.id, me, "m".repeat(MERMAID_TEXT_MAX))).changed).toBe(true);
    const over = await refusal(s.replaceText(d.id, me, "m".repeat(MERMAID_TEXT_MAX + 1)));
    expect([over.status, over.message]).toEqual([400, tooLong("mermaid")]);
    expect(over.message).toBe("A Mermaid diagram holds at most 20,000 characters");
    await expect(newDoc(s, "m".repeat(MERMAID_TEXT_MAX + 1), "mermaid")).rejects.toMatchObject({ status: 400 });
  });

  it("text that can't be stored, or that carries an agent key, is 400 and writes nothing", async () => {
    const s = store();
    const d = await newDoc(s, "clean");
    for (const bad of ["a\u0000b", `half ${String.fromCharCode(0xd83d)} pair`]) {
      expect((await refusal(s.replaceText(d.id, me, bad))).status).toBe(400);
    }
    const e = await editor(s, d.id);
    expect((await refusal(s.applyUpdate(d.id, me, edit(e, (x) => x.insert(0, "\u0000"))))).status).toBe(400);
    expect(await s.read(d.id)).toMatchObject({ text: "clean", version: 1 });
    expect((await refusal(newDoc(s, "canvas", "canvas"))).status).toBe(400);
  });

  it("200 docs a room; a deleted doc does not count", async () => {
    const s = store();
    const roomId = await newRoom();
    const made = [];
    for (let i = 0; i < MAX_DOCS_PER_ROOM; i++) made.push(await newDoc(s, "", "markdown", roomId));
    const err = await refusal(newDoc(s, "", "markdown", roomId));
    expect([err.status, err.message]).toEqual([409, TOO_MANY_DOCS]);
    await db.update(docs).set({ deletedAt: clock(), deletedByType: "user", deletedById: me.id }).where(eq(docs.id, made[0].id));
    expect((await newDoc(s, "", "markdown", roomId)).version).toBe(1);
  }, 60_000);

  it("64 MiB a room across docs.state, doc_updates and doc_versions: 409, nothing written, memory unchanged", async () => {
    const s = store();
    const roomId = await newRoom();
    const d = await newDoc(s, "small", "markdown", roomId);
    await s.replaceText(d.id, me, "small, then more");
    const used = await roomDocBytes(db, roomId);
    expect(used).toBeGreaterThan(0);
    // A saved version that fills the room to 100 bytes short of 64 MiB (repeat() makes it in the database; it is stored
    // compressed, but octet_length counts the text's own bytes, as the budget does).
    const fill = DOC_STORE_LIMITS.roomBytesMax - used - 100;
    await db.insert(docVersions).values({
      docId: d.id, seq: 2, text: sql`repeat('x', ${fill}::int)`, reason: "manual", byType: "user", byId: me.id, at: clock(),
    });
    expect(await roomDocBytes(db, roomId)).toBe(DOC_STORE_LIMITS.roomBytesMax - 100);
    const err = await refusal(s.replaceText(d.id, me, `small, then more${"!".repeat(200)}`));
    expect([err.status, err.message]).toEqual([409, ROOM_DOCS_FULL]);
    expect(err.message).toBe("This room's documents are full (64 MiB)");
    expect(await s.read(d.id)).toMatchObject({ text: "small, then more", version: 2 });
    expect(await rowCount(d.id)).toBe(1);
    expect((await refusal(newDoc(s, "x".repeat(200), "markdown", roomId))).status).toBe(409);
    // a small write still fits
    expect((await s.replaceText(d.id, me, "small, then more.")).version).toBe(3);
  }, 60_000);
});

describe("D1a doc store: memory", () => {
  it("201 loaded docs evict the idle one (least recently used, held by no socket); its rows are folded first", async () => {
    const s = store();
    const rooms2 = [await newRoom(), await newRoom()];
    const ids: string[] = [];
    for (let i = 0; i <= DOC_STORE_LIMITS.maxLoaded; i++) ids.push((await newDoc(s, `doc ${i}`, "markdown", rooms2[i % 2])).id);
    await s.open(ids[0]); // held: never evicted, though it is the oldest
    for (let i = 1; i < DOC_STORE_LIMITS.maxLoaded; i++) {
      t += 10;
      await s.read(ids[i]);
    }
    await s.replaceText(ids[1], me, "doc 1, edited"); // the least recently used unheld doc is now ids[2]
    t += 10;
    await s.read(ids[1]);
    expect(s.loadedCount).toBe(DOC_STORE_LIMITS.maxLoaded);
    t += 10;
    await s.read(ids[DOC_STORE_LIMITS.maxLoaded]);
    expect(s.loadedCount).toBe(DOC_STORE_LIMITS.maxLoaded);
    expect(s.isLoaded(ids[2])).toBe(false);
    expect(s.isLoaded(ids[0])).toBe(true);
    expect(s.isLoaded(ids[1])).toBe(true);
    // evict ids[1] (the doc with a waiting row): its row is folded on the way out
    for (let i = 3; i <= DOC_STORE_LIMITS.maxLoaded; i++) await s.read(ids[i]);
    t += 10;
    await s.read(ids[2]);
    await s.shutdown();
    expect(await rowCount(ids[1])).toBe(0);
    expect((await docRow(ids[1])).text).toBe("doc 1, edited");
  }, 120_000);

  it("the busy refusal: every loaded doc held open, open() is refused busy and a read or write loads the doc for that call only", async () => {
    const s = store();
    const rooms2 = [await newRoom(), await newRoom()];
    const ids: string[] = [];
    for (let i = 0; i <= DOC_STORE_LIMITS.maxLoaded; i++) ids.push((await newDoc(s, `held ${i}`, "markdown", rooms2[i % 2])).id);
    for (let i = 0; i < DOC_STORE_LIMITS.maxLoaded; i++) await s.open(ids[i]);
    const extra = ids[DOC_STORE_LIMITS.maxLoaded];
    const err = await refusal(s.open(extra));
    expect(err).toBeInstanceOf(DocBusyError);
    expect((err as DocBusyError).reason).toBe("busy");
    expect(s.heldCount(extra)).toBe(0);
    expect((await s.read(extra)).text).toBe(`held ${DOC_STORE_LIMITS.maxLoaded}`);
    expect((await s.replaceText(extra, me, "written while busy")).version).toBe(2);
    expect(s.isLoaded(extra)).toBe(false);
    expect(s.loadedCount).toBe(DOC_STORE_LIMITS.maxLoaded);
    expect(await fromDb(extra)).toBe("written while busy");
    await s.close(ids[5]); // one socket closes: room for one more
    expect((await s.open(extra)).text).toBe("written while busy");
    expect(s.isLoaded(ids[5])).toBe(false);
    await s.shutdown();
  }, 120_000);

  it("the idle sweep: 60 s unused and held by no socket is folded and dropped; a held doc and a younger one stay", async () => {
    const s = store();
    const idle = await newDoc(s, "idle");
    const held = await newDoc(s, "held");
    const young = await newDoc(s, "young");
    await s.replaceText(idle.id, me, "idle, edited");
    await s.open(held.id);
    t += DOC_STORE_LIMITS.idleMs - 1_000;
    await s.read(young.id);
    t += 1_000;
    await s.sweep();
    expect(s.isLoaded(idle.id)).toBe(false);
    expect(s.isLoaded(held.id)).toBe(true);
    expect(s.isLoaded(young.id)).toBe(true);
    expect(await rowCount(idle.id)).toBe(0);
    expect((await docRow(idle.id)).text).toBe("idle, edited");
    t += DOC_STORE_LIMITS.idleMs;
    await s.sweep();
    expect(s.isLoaded(young.id)).toBe(false);
    expect(s.isLoaded(held.id)).toBe(true);
    await s.close(held.id);
    t += DOC_STORE_LIMITS.idleMs;
    await s.sweep();
    expect(s.loadedCount).toBe(0);
  });
});

describe.skipIf(!hasPg)("D1a doc store on PostgreSQL (PG_TEST_URL)", () => {
  it("concurrent writers on one doc get distinct consecutive seqs, and nothing is lost", async () => {
    const pg = await pgTestDb();
    try {
      const [u] = await pg.db.insert(users).values({ email: "pg-doc@example.com", passwordHash: "x", displayName: "Pg" }).returning({ id: users.id });
      const [r] = await pg.db.insert(rooms).values({ name: "pg docs", createdBy: u.id }).returning({ id: rooms.id });
      const by: Actor = { type: "user", id: u.id };
      const s1 = new DocStore({ db: pg.db, now: clock });
      const s2 = new DocStore({ db: pg.db, now: clock });
      const d = await s1.createDoc({ roomId: r.id, kind: "markdown", title: "pg", text: "", by });
      const writes: Promise<{ version: number }>[] = [];
      for (let i = 0; i < 20; i++) {
        const s = i % 2 ? s1 : s2;
        const e = new Y.Doc();
        Y.applyUpdate(e, (await s.encodeState(d.id)).update);
        writes.push(s.applyUpdate(d.id, by, edit(e, (x) => x.insert(0, `[${i}]`))));
      }
      const versions = (await Promise.all(writes)).map((w) => w.version).sort((a, b) => a - b);
      expect(versions).toEqual(Array.from({ length: 20 }, (_, i) => i + 2));
      const check = new DocStore({ db: pg.db, now: clock });
      const text = (await check.read(d.id)).text;
      for (let i = 0; i < 20; i++) expect(text).toContain(`[${i}]`);
      await Promise.all([s1.shutdown(), s2.shutdown(), check.shutdown()]);
    } finally {
      await pg.close();
    }
  }, 60_000);
});
