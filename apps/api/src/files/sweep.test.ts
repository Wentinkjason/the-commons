// What: the FileSweeper (files/sweep.ts) pass by pass on an injected clock, through a real app (PGlite, files on in a
// temp folder): each of the eleven passes at its edge (one second before: nothing; at it: done), a store delete that
// fails keeps its tombstone for the next pass, a tombstone naming a live file deletes nothing, an open report or a hold
// keeps a removed file, orphans are counted and still there after 30 days of passes, a fresh database on a full folder
// deletes nothing, level 2 of the disk sweeps now.
// Why: UPLOADS-SPEC F1c's test list for files/sweep.test.ts; the sweeper is the only thing that deletes stored bytes
// (rule 6), so every way it could delete the wrong thing gets a case.
// How to tell it works: `npm test -w apps/api -- files/sweep`. Broken by hand when written (2026-12-03): pass 5's
// "no open report" condition removed -> "pass 5: an open report ... keeps" fails.
// What makes it stale: F1d (attach through the route instead of the database here), F1e (removal, holds and reports
// through their routes; the admin page reading `health`), F4 (other unit types in pass 4).
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import { SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { auditLog, files, fileTombstones, messages, reports } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { fileKeys } from "./store.js";
import { FileSweeper, idOfKey } from "./sweep.js";

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

interface Env { db: Db; close: () => Promise<void>; tf: TestFiles; app: ReturnType<typeof buildApp> }
let t = Date.parse("2026-12-03T12:00:00.000Z");
const clock = () => new Date(t);

async function makeEnv(): Promise<Env> {
  const { db, close } = await testDb();
  const tf = testFiles();
  const app = buildApp({ db, clock, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready();
  return { db, close, tf, app };
}
async function endEnv(e?: Env) {
  await e?.app.close();
  await e?.tf.close();
  await e?.close();
}

let e: Env;
let o: Person;
let roomId: string;
beforeAll(async () => {
  e = await makeEnv();
  o = await person(e.app);
  roomId = await roomWith(o);
}, 60_000);
afterAll(async () => endEnv(e));

/** What the sweeper logged as errors (each a message), for the cases that expect one. */
const logged: string[] = [];
const log = { error: (_o: unknown, msg?: string) => void logged.push(msg ?? String(_o)), warn: () => {}, info: () => {} } as never;
const sweep = (env: Env = e) => env.app.fileSweeper!.runOnce(env.db, log);
const rowOf = async (id: string, env: Env = e) => (await env.db.select().from(files).where(eq(files.id, id)))[0];
const stonesFor = async (id: string, env: Env = e) =>
  (await env.db.select().from(fileTombstones)).filter((s) => idOfKey(s.storageKey) === id);
const obj = (key: string, env: Env = e) => env.tf.store.put(key, Readable.from([Buffer.from("bytes")]), 5);
const has = (key: string, env: Env = e) => env.tf.store.exists(key);
const tempOf = (id: string, env: Env = e) => join(env.tf.root, "tmp", id.replace(/-/g, ""));

/** A files row straight into the database (the states the routes of F1d and F1e will write), at the clock's now. */
async function seed(over: Partial<typeof files.$inferInsert> = {}, env: Env = e, who: Person = o, room: string | null = roomId) {
  const id = over.id ?? randomUUID();
  const now = new Date(t);
  await env.db.insert(files).values({
    id, roomId: room, uploaderType: "user", uploaderId: who.id, ownerUserId: who.id, state: "ready", kind: "image", mime: "image/png",
    declaredSize: 5, received: 5, size: 5, storageKey: fileKeys(id).original, createdAt: now, touchedAt: now, completedAt: now, ...over,
  });
  return id;
}
/** A ready file with its bytes in the store. */
async function readyFile(over: Partial<typeof files.$inferInsert> = {}, env: Env = e, who: Person = o, room: string | null = roomId) {
  const id = await seed(over, env, who, room);
  await obj(fileKeys(id).original, env);
  await obj(fileKeys(id).thumb, env);
  return id;
}

describe("FileSweeper passes 1 and 2: unfinished uploads", () => {
  it("pass 1: no byte 10 minutes after the start, or none for an hour -> gone, temp bytes deleted, tombstones for its keys", async () => {
    const start = (await o.req("POST", `rooms/${roomId}/uploads`, { size: 100 })).json() as { id: string };
    const fed = (await o.req("POST", `rooms/${roomId}/uploads`, { size: 100 })).json() as { id: string };
    const res = await e.app.inject({
      method: "PUT", url: `/api/v1/uploads/${fed.id}/bytes?offset=0`, payload: Buffer.alloc(10, 1),
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: { [SESSION_COOKIE]: o.sid },
    });
    expect(res.statusCode, res.body).toBe(200);
    for (const name of [".w", ".t", ".t.in", ".tw"]) writeFileSync(tempOf(fed.id) + name, "x");
    await obj(fileKeys(start.id).original); // what a completion that crashed after its put would leave
    t += 10 * MIN - 1000;
    await sweep();
    expect((await rowOf(start.id)).state).toBe("uploading");
    expect(await has(fileKeys(start.id).original)).toBe(true);
    t += 1000;
    const run = await sweep();
    expect(run!.expiredUploads).toBe(1);
    expect((await rowOf(start.id)).state).toBe("gone");
    // Its tombstones (cause `upload`, due now) were made and spent in the same run: the object is deleted, then them.
    expect(run!.deleted).toBe(2);
    expect(await has(fileKeys(start.id).original)).toBe(false);
    expect(await stonesFor(start.id)).toEqual([]);
    // The one with a byte has an hour from its last byte.
    expect((await rowOf(fed.id)).state).toBe("uploading");
    t += 50 * MIN - 1000;
    await sweep();
    expect((await rowOf(fed.id)).state).toBe("uploading");
    t += 1000;
    await sweep();
    expect((await rowOf(fed.id)).state).toBe("gone");
    for (const name of ["", ".w", ".t", ".t.in", ".tw"]) expect(existsSync(tempOf(fed.id) + name), name).toBe(false);
    // A gone upload gives its reservation back (the room's total), though the day's count stands.
    const usage = (await o.req("GET", `rooms/${roomId}/files/usage`)).json() as { usedBytes: number; day: { files: number } };
    const live = (await e.db.select().from(files).where(eq(files.roomId, roomId))).filter((r) => r.id === start.id || r.id === fed.id);
    expect(live.every((r) => r.state === "gone")).toBe(true);
    expect(usage.day.files).toBeGreaterThanOrEqual(2);
  });

  it("pass 2: `checking` for more than 10 minutes goes back to `uploading`, touched now", async () => {
    const id = await seed({ state: "checking", size: null, completedAt: null, storageKey: null, touchedAt: new Date(t - 10 * MIN + 1000) });
    await sweep();
    expect((await rowOf(id)).state).toBe("checking");
    t += 1000;
    await sweep();
    const row = await rowOf(id);
    expect(row.state).toBe("uploading");
    expect(row.touchedAt.getTime()).toBe(t);
  });
});

describe("FileSweeper passes 3 to 7: removal, purge, the tombstones", () => {
  it("pass 3: ready and unattached 24 hours after completion -> removed (expired), purged in the same run, bytes deleted, marker kept, audited as the uploader", async () => {
    const id = await readyFile();
    t += DAY - 1000;
    await sweep();
    expect((await rowOf(id)).state).toBe("ready");
    t += 1000;
    await sweep();
    const row = await rowOf(id);
    expect(row).toMatchObject({ state: "purged", removedHow: "expired", alt: null, restoreUntil: null });
    expect(row.purgedAt?.getTime()).toBe(t);
    expect(await has(fileKeys(id).original)).toBe(false);
    expect(await has(fileKeys(id).thumb)).toBe(false);
    expect(await has(fileKeys(id).gone)).toBe(true); // the sweeper never deletes a marker
    expect(await stonesFor(id)).toEqual([]); // deleted after the store confirmed
    const audits = await e.db.select().from(auditLog).where(and(eq(auditLog.target, `file:${id}`), eq(auditLog.action, "file.purge")));
    expect(audits.map((a) => [a.actorType, a.actorId, a.roomId])).toEqual([["user", o.id, roomId]]);
  });

  it("pass 4: a file whose message is deleted, or missing, is removed (message) and purged", async () => {
    const posted = (await o.req("POST", `rooms/${roomId}/messages`, { body: "with a picture" })).json() as { id: string };
    const kept = await readyFile({ unitType: "message", unitId: posted.id, position: 0, attachedAt: new Date(t) });
    await sweep();
    expect((await rowOf(kept)).state).toBe("ready");
    await e.db.update(messages).set({ deletedAt: new Date(t) }).where(eq(messages.id, posted.id));
    const orphanUnit = await readyFile({ unitType: "message", unitId: randomUUID(), position: 0, attachedAt: new Date(t) });
    await sweep();
    for (const id of [kept, orphanUnit]) {
      expect(await rowOf(id), id).toMatchObject({ state: "purged", removedHow: "message" });
      expect(await has(fileKeys(id).original)).toBe(false);
    }
  });

  it("pass 5: purge waits for its time; an open report or a hold keeps the file; closing the report lets it go; the actor is whoever removed it", async () => {
    const mod = await person(e.app);
    const later = await readyFile({ state: "removed", removedHow: "uploader", removedByType: "user", removedById: o.id, removedAt: new Date(t), purgeAt: new Date(t + HOUR) });
    const reported = await readyFile({ state: "removed", removedHow: "mod", removedByType: "user", removedById: mod.id, removedAt: new Date(t), purgeAt: new Date(t), alt: "a cat" });
    const held = await readyFile({ state: "removed", removedHow: "uploader", removedByType: "user", removedById: o.id, removedAt: new Date(t), purgeAt: new Date(t), heldAt: new Date(t) });
    const [report] = await e.db.insert(reports).values({ userId: mod.id, body: "this one", fileId: reported, roomId }).returning();
    await e.db.insert(reports).values({ userId: mod.id, body: "an old one, closed", fileId: later, roomId, closedAt: new Date(t) });
    await sweep();
    expect((await rowOf(later)).state).toBe("removed");
    expect(await rowOf(reported)).toMatchObject({ state: "removed", alt: "a cat" });
    expect(await has(fileKeys(reported).original)).toBe(true);
    expect((await rowOf(held)).state).toBe("removed");
    t += HOUR;
    await sweep();
    expect((await rowOf(later)).state).toBe("purged"); // a closed report keeps nothing
    expect((await rowOf(reported)).state).toBe("removed");
    await e.db.update(reports).set({ closedAt: new Date(t) }).where(eq(reports.id, report.id));
    await sweep();
    expect(await rowOf(reported)).toMatchObject({ state: "purged", alt: null });
    expect(await has(fileKeys(reported).original)).toBe(false);
    const actor = await e.db.select().from(auditLog).where(and(eq(auditLog.target, `file:${reported}`), eq(auditLog.action, "file.purge")));
    expect(actor.map((a) => a.actorId)).toEqual([mod.id]);
    expect((await rowOf(held)).state).toBe("removed");
    expect(await has(fileKeys(held).heldOriginal)).toBe(true); // kept (pass 9 moved it under h/)
  });

  it("pass 6: a file whose room was purged: tombstones (room), the row deleted; held or reported ones stay", async () => {
    const gone = await readyFile({ roomId: null });
    const held = await readyFile({ roomId: null, heldAt: new Date(t) });
    const reported = await readyFile({ roomId: null });
    await e.db.insert(reports).values({ userId: o.id, body: "kept", fileId: reported });
    await sweep();
    expect(await rowOf(gone)).toBeUndefined();
    expect(await has(fileKeys(gone).original)).toBe(false);
    expect(await e.db.select().from(auditLog).where(eq(auditLog.target, `file:${gone}`))).toEqual([]); // room.purge covers it
    expect(await rowOf(held)).toBeDefined();
    expect(await rowOf(reported)).toBeDefined();
    expect(await has(fileKeys(reported).original)).toBe(true);
  });

  it("pass 7: a store delete that fails leaves the tombstone for the next pass; a tombstone naming a live file deletes nothing", async () => {
    const id = await readyFile({ state: "removed", removedHow: "uploader", removedByType: "user", removedById: o.id, removedAt: new Date(t), purgeAt: new Date(t) });
    const spy = vi.spyOn(e.tf.store, "delete").mockRejectedValueOnce(new Error("EBUSY"));
    const run = await sweep();
    spy.mockRestore();
    expect(run!.deleteFailed).toBeGreaterThanOrEqual(1);
    expect((await rowOf(id)).state).toBe("purged");
    const left = await stonesFor(id);
    expect(left.length).toBe(1); // one of its two deletes failed; that tombstone stays
    expect(await has(left[0].storageKey)).toBe(true);
    await sweep();
    expect(await stonesFor(id)).toEqual([]);
    expect(await has(fileKeys(id).original)).toBe(false);
    expect(await has(fileKeys(id).thumb)).toBe(false);

    const live = await readyFile();
    await e.db.insert(fileTombstones).values({ storageKey: fileKeys(live).original, dueAt: new Date(t), cause: "orphan", createdAt: new Date(t) });
    logged.length = 0;
    await sweep();
    expect(logged).toContain("files sweep: a tombstone names a file that still holds its bytes; kept, not deleted");
    expect(await has(fileKeys(live).original)).toBe(true);
    expect((await stonesFor(live)).length).toBe(1);
    await e.db.delete(fileTombstones).where(eq(fileTombstones.storageKey, fileKeys(live).original));
  });
});

describe("FileSweeper passes 8 and 9: forgetting rows, markers", () => {
  it("pass 8: gone rows and purged rows with no unit are deleted 24 hours after they were made and last touched", async () => {
    const gone = await seed({ state: "gone", size: null, storageKey: null, completedAt: null });
    const purged = await seed({ state: "purged", purgedAt: new Date(t), markerCheckedAt: new Date(t) });
    const attached = await seed({ state: "purged", purgedAt: new Date(t), unitType: "message", unitId: randomUUID(), position: 0, markerCheckedAt: new Date(t) });
    t += DAY - 1000;
    await sweep();
    for (const id of [gone, purged, attached]) expect(await rowOf(id), id).toBeDefined();
    t += 1000;
    await sweep();
    expect(await rowOf(gone)).toBeUndefined();
    expect(await rowOf(purged)).toBeUndefined();
    expect(await rowOf(attached)).toBeDefined(); // its message still lists it as removed
  });

  it("pass 9: a missing marker is put and stamped, checked again only after a day; a held file's bytes move to h/", async () => {
    const removed = await readyFile({ state: "removed", removedHow: "uploader", removedByType: "user", removedById: o.id, removedAt: new Date(t), purgeAt: new Date(t + 30 * DAY) });
    const held = await readyFile({ heldAt: new Date(t) });
    await sweep();
    expect(await has(fileKeys(removed).gone)).toBe(true);
    expect((await rowOf(removed)).markerCheckedAt?.getTime()).toBe(t);
    const h = await rowOf(held);
    expect(h.storageKey).toBe(fileKeys(held).heldOriginal);
    expect(await has(fileKeys(held).original)).toBe(false);
    expect(await has(fileKeys(held).heldOriginal)).toBe(true);
    expect(await has(fileKeys(held).heldThumb)).toBe(true);
    expect(await has(fileKeys(held).gone)).toBe(true);
    // A marker deleted by hand: not looked at again within the day, put back after it.
    await e.tf.store.delete(fileKeys(removed).gone);
    t += DAY - 1000;
    await sweep();
    expect(await has(fileKeys(removed).gone)).toBe(false);
    t += 1000;
    await sweep();
    expect(await has(fileKeys(removed).gone)).toBe(true);
  });
});

describe("FileSweeper passes 10 and 11 (daily), the disk, a fresh database", () => {
  let d: Env;
  let p: Person;
  let r: string;
  beforeAll(async () => {
    d = await makeEnv();
    p = await person(d.app);
    r = await roomWith(p);
  }, 60_000);
  afterAll(async () => endEnv(d));

  it("pass 10: orphans are counted and still there after 30 days of passes; missing and marked ready rows are counted", async () => {
    const orphan = fileKeys(randomUUID()).original;
    await obj(orphan, d);
    // Both attached to a live message, so passes 3 and 4 leave them ready for the 30 days.
    const msg = (await p.req("POST", `rooms/${r}/messages`, { body: "two pictures" })).json() as { id: string };
    const unit = (position: number) => ({ unitType: "message", unitId: msg.id, position, attachedAt: new Date(t) });
    const missing = await seed(unit(0), d, p, r); // a ready row, no bytes
    const marked = await readyFile(unit(1), d, p, r);
    await obj(fileKeys(marked).gone, d);
    const sweeper = new FileSweeper(d.app.filesRuntime!, { everyMs: 0 });
    // The day's first run is the daily one; then every 5 minutes for 30 days would be 8,640 runs: one per 6 hours here.
    for (let i = 0; i < 30 * 4; i++) {
      const run = await sweeper.runOnce(d.db);
      expect(run).not.toBeNull();
      t += 6 * HOUR;
    }
    expect(sweeper.health).toMatchObject({ orphans: 1, missing: 1, marked: 1 });
    expect(await has(orphan, d)).toBe(true);
    expect(await d.db.select().from(fileTombstones)).toEqual([]);
    expect((await rowOf(missing, d)).state).toBe("ready"); // counted, never changed by the sweeper
    expect((await rowOf(marked, d)).state).toBe("ready");
    await d.db.delete(files).where(eq(files.id, missing));
    await d.db.delete(files).where(eq(files.id, marked));
    await d.tf.store.delete(orphan);
  }, 60_000); // 120 runs: past 5 s under a full suite's load, and a timed-out loop keeps moving `t` under the next test

  it("pass 11: tmp/ entries older than 48 hours with no live upload go; a live upload's, a young one and a stranger stay", async () => {
    const live = await seed({ state: "uploading", size: null, storageKey: null, completedAt: null, received: 0, declaredSize: 100 }, d, p, r);
    const dead = randomUUID().replace(/-/g, "");
    const tmp = join(d.tf.root, "tmp");
    mkdirSync(tmp, { recursive: true });
    const old = new Date(t - 48 * HOUR - 1000);
    const young = new Date(t - 48 * HOUR + 60_000);
    const make = (name: string, at: Date) => {
      writeFileSync(join(tmp, name), "x");
      utimesSync(join(tmp, name), at, at);
    };
    make(dead, old);
    make(`${dead}.w`, old);
    make(`${dead}.tw`, old);
    make(`${dead}.t.in`, old);
    make("put-0123abcd", old);
    make(live.replace(/-/g, ""), old);
    make(`${live.replace(/-/g, "")}.w`, old);
    const youngId = randomUUID().replace(/-/g, "");
    make(youngId, young);
    make("NOTES.txt", old);
    const run = await new FileSweeper(d.app.filesRuntime!, { everyMs: 0 }).runOnce(d.db);
    expect(run!.tmpDeleted).toBe(5);
    for (const n of [dead, `${dead}.w`, `${dead}.tw`, `${dead}.t.in`, "put-0123abcd"]) expect(existsSync(join(tmp, n)), n).toBe(false);
    for (const n of [live.replace(/-/g, ""), `${live.replace(/-/g, "")}.w`, youngId, "NOTES.txt"]) expect(existsSync(join(tmp, n)), n).toBe(true);
    await d.db.delete(files).where(eq(files.id, live));
  });

  it("disk level 2: the check sweeps now", async () => {
    const id = await seed({ state: "checking", size: null, storageKey: null, completedAt: null, touchedAt: new Date(t - HOUR) }, d, p, r);
    const sweeper = d.app.fileSweeper!;
    d.tf.setDisk({ usedPercent: 91, freeBytes: 4 * 1024 ** 3 });
    await d.app.filesRuntime!.check(d.db);
    await sweeper.runOnce(d.db); // joins the run the check started (one at a time)
    expect((await rowOf(id, d)).state).toBe("uploading");
    // Level 1 alone does not sweep: no run starts from the check.
    await d.db.update(files).set({ state: "checking", touchedAt: new Date(t - HOUR) }).where(eq(files.id, id));
    const before = sweeper.last;
    d.tf.setDisk({ usedPercent: 86, freeBytes: 7 * 1024 ** 3 });
    await d.app.filesRuntime!.check(d.db);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(sweeper.last).toBe(before);
    expect((await rowOf(id, d)).state).toBe("checking");
    d.tf.setDisk({ usedPercent: 50, freeBytes: 100 * 1024 ** 3 });
    await d.db.delete(files).where(eq(files.id, id));
  });

  it("a fresh database on a full folder deletes nothing (files are unavailable; the sweeper skips)", async () => {
    const { db: fresh, close } = await testDb();
    const app = buildApp({ db: fresh, clock, badKeyLimiter: new LoginLimiter(100_000), files: { ...d.tf.files, limits: { ...d.tf.files.limits, sweepEveryMs: 5 * MIN } } });
    try {
      const key = fileKeys(randomUUID()).original;
      await obj(key, d);
      const stale = new Date(t - 3 * DAY);
      mkdirSync(join(d.tf.root, "tmp"), { recursive: true });
      writeFileSync(join(d.tf.root, "tmp", "put-feed"), "x");
      utimesSync(join(d.tf.root, "tmp", "put-feed"), stale, stale);
      await fresh.insert(fileTombstones).values({ storageKey: key, dueAt: new Date(t - DAY), cause: "orphan", createdAt: new Date(t - DAY) });
      await app.ready(); // the sweeper's first run at start
      expect(app.filesRuntime!.available()).toBe(false);
      expect(await app.fileSweeper!.runOnce(fresh)).toBeNull();
      expect(await has(key, d)).toBe(true);
      expect(existsSync(join(d.tf.root, "tmp", "put-feed"))).toBe(true);
      expect((await fresh.select().from(fileTombstones)).length).toBe(1);
      await d.tf.store.delete(key);
    } finally {
      await app.close();
      await close();
    }
  }, 60_000); // a fresh database's migrations and a second app
});
