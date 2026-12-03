// What: the files store's sentinel (UPLOADS-SPEC F1a, files/sentinel.ts): the six cases, the everyday match, and what
// "unavailable" means through the app: every file route 503 FILES_SENTENCES.unavailable while chat still posts, an error
// line at start and then at most every 10 minutes, the sentinel re-read on every check (so a folder that goes away
// while running is caught), and nothing deleted or marked anywhere ("a fresh database on a full folder is unavailable
// and deletes nothing").
// Why: an unmounted or wrong folder must never read as "every file is gone", and an empty database must never read a
// full folder as orphans.
// How to tell it works: `npm test -w apps/api -- files/sentinel` (PGlite, a temp folder per test, app.inject).
// What makes it stale: `files:check --adopt-folder` (F1c: the way out of case 4, its own test), a second store (S3).
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { FILES_SENTENCES } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files, serverSecrets, users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { FILES_STORE_SECRET, FOREIGN_FOLDER, SENTINEL_MISMATCH, SENTINEL_MISSING, UNCLAIMED, checkSentinel } from "./sentinel.js";
import { SENTINEL_NAME } from "./local-store.js";
import { FilesRuntime } from "./runtime.js";
import { fileKeys } from "./store.js";

let db: Db;
let closeDb: () => Promise<void>;
let tf: TestFiles;
beforeEach(async () => {
  ({ db, close: closeDb } = await testDb());
  tf = testFiles();
}, 60_000);
afterEach(async () => {
  await tf.close();
  await closeDb();
});

const ID = "1a2b3c4d-1111-4222-8333-444455556666";
const secret = async () =>
  (await db.select({ value: serverSecrets.value }).from(serverSecrets).where(eq(serverSecrets.name, FILES_STORE_SECRET)))[0]?.value ?? null;
const sentinelFile = () => join(tf.root, SENTINEL_NAME);
/** Every file under the folder, as relative paths (to prove nothing was deleted). */
function snapshot(): string[] {
  const out: string[] = [];
  const walk = (dir: string, rel: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(dir, e.name), r);
      else out.push(r);
    }
  };
  walk(tf.root, "");
  return out.sort();
}
async function putObject(key: string) {
  await tf.store.put(key, Readable.from([Buffer.from("picture bytes")]), 13);
}
async function insertFileRow() {
  const [u] = await db.insert(users).values({ email: "f@example.com", passwordHash: "x", displayName: "F" }).returning();
  const userId = u.id;
  await db.insert(files).values({
    id: ID, uploaderType: "user", uploaderId: userId, ownerUserId: userId, state: "ready", declaredSize: 13, received: 13,
    createdAt: new Date(), touchedAt: new Date(),
  });
}

describe("checkSentinel: the six cases and the match", () => {
  it("1. neither exists, no files rows, nothing under f/ or h/: both are created, equal", async () => {
    const r = await checkSentinel(db, tf.store);
    expect(r).toMatchObject({ ok: true, case: "created" });
    const id = await secret();
    expect(id).toMatch(/^[A-Za-z0-9_-]{24}$/);
    expect(readFileSync(sentinelFile(), "utf8").trim()).toBe(id);
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: true, case: "matched" }); // and from then on, matched
  });

  it("1. g/ markers and tmp/ bytes don't count as files (a folder holding only those is still claimed)", async () => {
    await putObject(fileKeys(ID).gone);
    writeFileSync(join(tf.root, "tmp", "abc"), "temp");
    expect(await checkSentinel(db, tf.store)).toMatchObject({ ok: true, case: "created" });
  });

  it("2. neither exists but the folder holds files (a fresh database on a full folder): unavailable, nothing deleted or claimed", async () => {
    await putObject(fileKeys(ID).original);
    await putObject(fileKeys(ID).heldThumb);
    const before = snapshot();
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: false, case: "unclaimed", message: UNCLAIMED });
    expect(snapshot()).toEqual(before);
    expect(await secret()).toBeNull();
  });

  it("2. neither exists but the database has files rows: unavailable, nothing claimed", async () => {
    await insertFileRow();
    expect(await checkSentinel(db, tf.store)).toMatchObject({ ok: false, case: "unclaimed" });
    expect(await tf.store.readSentinel()).toBeNull();
    expect(await secret()).toBeNull();
    expect((await db.select().from(files)).map((f) => f.state)).toEqual(["ready"]);
  });

  it("3. a sentinel only, an empty folder and no files rows: adopted into server_secrets", async () => {
    await tf.store.writeSentinel("adopt-me-123");
    expect(await checkSentinel(db, tf.store)).toMatchObject({ ok: true, case: "adopted" });
    expect(await secret()).toBe("adopt-me-123");
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: true, case: "matched" });
  });

  it("4. a sentinel only, with objects under f/ (a fresh database on a full folder): unavailable, 'belongs to another database', nothing deleted", async () => {
    await tf.store.writeSentinel("someone-elses");
    await putObject(fileKeys(ID).original);
    const before = snapshot();
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: false, case: "foreign", message: FOREIGN_FOLDER });
    expect(FOREIGN_FOLDER).toBe("files folder belongs to another database");
    expect(snapshot()).toEqual(before);
    expect(await secret()).toBeNull();
  });

  it("4. a sentinel only, with objects under h/ only, or with a files row: unavailable too", async () => {
    await tf.store.writeSentinel("someone-elses");
    await putObject(fileKeys(ID).heldOriginal);
    expect(await checkSentinel(db, tf.store)).toMatchObject({ ok: false, case: "foreign" });
    await tf.store.delete(fileKeys(ID).heldOriginal);
    await insertFileRow();
    expect(await checkSentinel(db, tf.store)).toMatchObject({ ok: false, case: "foreign" });
    expect(await secret()).toBeNull();
  });

  it("5. the secret but no sentinel (an unmounted or emptied folder): unavailable, the sentinel is not re-created", async () => {
    await checkSentinel(db, tf.store);
    rmSync(sentinelFile());
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: false, case: "missing", message: SENTINEL_MISSING });
    expect(await tf.store.readSentinel()).toBeNull();
  });

  it("6. the secret and a different sentinel (the wrong folder): unavailable, neither is changed", async () => {
    await checkSentinel(db, tf.store);
    const id = await secret();
    writeFileSync(sentinelFile(), "another-folder\n");
    expect(await checkSentinel(db, tf.store)).toEqual({ ok: false, case: "mismatch", message: SENTINEL_MISMATCH });
    expect(await secret()).toBe(id);
    expect(await tf.store.readSentinel()).toBe("another-folder");
  });
});

describe("FilesRuntime and the app while unavailable", () => {
  it("every file route answers 503 while chat still posts; an error line at start, then at most every 10 minutes; the sentinel is re-read each check", async () => {
    let t = Date.parse("2026-12-03T12:00:00.000Z");
    const now = () => new Date(t);
    const lines: { level: number; msg: string }[] = [];
    const stream = { write: (s: string) => { const o = JSON.parse(s); lines.push({ level: o.level, msg: o.msg }); } };
    await tf.store.writeSentinel("someone-elses");
    await putObject(fileKeys(ID).original);
    const local = testFiles({ now, root: tf.root });
    const app = buildApp({ db, files: local.files, badKeyLimiter: new LoginLimiter(100_000), logger: { level: "info", stream } });
    try {
      await app.ready();
      const errors = () => lines.filter((l) => l.level >= 50 && l.msg === FOREIGN_FOLDER).length;
      expect(errors()).toBe(1);

      const o = await person(app, "Sentinel Owner");
      const roomId = await roomWith(o);
      for (const [method, url] of [["GET", "files/config"], ["POST", `rooms/${roomId}/uploads`], ["GET", `files/${ID}`], ["GET", "uploads/x"]] as const) {
        const res = await o.req(method, url, method === "POST" ? { size: 10 } : undefined);
        expect(res.statusCode, `${method} ${url}`).toBe(503);
        expect(res.json()).toEqual({ error: FILES_SENTENCES.unavailable });
      }
      expect((await o.req("POST", `rooms/${roomId}/messages`, { body: "chat still works" })).statusCode).toBe(201);

      // The runtime the app holds isn't reachable from here: drive a second one on the same folder and clock.
      const rt = new FilesRuntime(local.files, now);
      const log = { error: (m: unknown) => lines.push({ level: 50, msg: String(typeof m === "string" ? m : "") }), info: () => undefined };
      await rt.check(db, log as never);
      t += 5 * 60_000;
      await rt.check(db, log as never); // 5 minutes later: no new line
      expect(errors()).toBe(2);
      t += 5 * 60_000;
      await rt.check(db, log as never); // 10 minutes after its first: one more
      expect(errors()).toBe(3);
      expect(rt.available()).toBe(false);

      // Nothing was deleted; the folder is as it was.
      expect(await tf.store.exists(fileKeys(ID).original)).toBe(true);
    } finally {
      await app.close();
    }
  }, 60_000);

  it("available after a fresh claim; becomes unavailable when the sentinel goes, and available again when it is back", async () => {
    const rt = new FilesRuntime(tf.files);
    await rt.check(db);
    expect(rt.available()).toBe(true);
    expect(rt.sentinel).toMatchObject({ case: "created" });
    expect(rt.disk).toEqual({ usedPercent: 50, freeBytes: 100 * 1024 ** 3 });
    const id = readFileSync(sentinelFile(), "utf8");
    rmSync(sentinelFile());
    await rt.check(db);
    expect(rt.available()).toBe(false);
    expect(rt.sentinel).toMatchObject({ case: "missing" });
    writeFileSync(sentinelFile(), id);
    await rt.check(db);
    expect(rt.available()).toBe(true);
  });

  it("a sentinel check that throws makes files unavailable and doesn't throw itself", async () => {
    const broken = { ...tf.store, readSentinel: async () => { throw new Error("disk gone"); }, list: tf.store.list.bind(tf.store) };
    const rt = new FilesRuntime({ store: broken as never, limits: { checkEveryMs: 0 } });
    const errs: unknown[] = [];
    await rt.check(db, { error: (...a: unknown[]) => errs.push(a), info: () => undefined } as never);
    expect(rt.available()).toBe(false);
    expect(errs.length).toBe(2); // the failure with its error, then the unavailable line itself
  });
});
