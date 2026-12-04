// What: `npm run files:check -w apps/api` (cli/files-check.ts) on a throwaway PGlite and a temp files folder: the
// listing changes nothing; --fix purges missing files, tombstones orphans (which the sweeper then deletes) and removes
// marked files, never touching a held one; past its cap (more than 20 objects or 5%) it refuses without the exact
// count and with a wrong one, and changes nothing; an unavailable store is refused; --adopt-folder needs --yes and then
// the sentinel matches; the arguments, FILES_DIR and a running API are checked first.
// Why: rule 6's only door for bytes nothing can match to a row; a wrong folder or an old database must stop and ask.
// How to tell it works: `npm test -w apps/api -- cli/files-check`. Broken by hand when written (2026-12-03): the cap
// check in filesCheck removed -> "--fix refuses past its cap" fails.
// What makes it stale: F1e (holds written by the admin's route instead of the database here), the S3 store.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files, fileTombstones } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { checkSentinel } from "../files/sentinel.js";
import { fileKeys, type FileStore } from "../files/store.js";
import { main, overCap, parseArgs, type FilesCheckDeps } from "./files-check.js";

let db: Db;
let close: () => Promise<void>;
let tf: TestFiles;
let app: ReturnType<typeof buildApp>;
let p: Person;
let roomId: string;
const t = Date.parse("2026-12-03T12:00:00.000Z");

beforeAll(async () => {
  ({ db, close } = await testDb());
  tf = testFiles();
  app = buildApp({ db, clock: () => new Date(t), badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
  await app.ready(); // claims the folder (the sentinel's case 1)
  p = await person(app);
  roomId = await roomWith(p);
}, 60_000);
afterAll(async () => {
  await app?.close();
  await tf?.close();
  await close?.();
});

function deps(over: Partial<FilesCheckDeps> & { dbOver?: Db; store?: FileStore } = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d: FilesCheckDeps = {
    open: async () => ({ db: over.dbOver ?? db, describe: "PGlite (test)", migrate: async () => {}, close: async () => {} }),
    apiAnswers: async () => false,
    storeFor: () => over.store ?? tf.store,
    now: () => t,
    out: (l) => out.push(l),
    err: (l) => err.push(l),
    ...over,
  };
  return { d, out, err };
}
const ENV = { FILES_DIR: "/the/files" };
const put = (key: string, store: FileStore = tf.store) => store.put(key, Readable.from([Buffer.from("12345")]), 5);
async function ready(over: Partial<typeof files.$inferInsert> = {}, bytes = true) {
  const id = randomUUID();
  const now = new Date(t);
  await db.insert(files).values({
    id, roomId, uploaderType: "user", uploaderId: p.id, ownerUserId: p.id, state: "ready", kind: "image", mime: "image/png",
    declaredSize: 5, received: 5, size: 5, storageKey: fileKeys(id).original, createdAt: now, touchedAt: now, completedAt: now, ...over,
  });
  if (bytes) await put(over.storageKey ?? fileKeys(id).original);
  return id;
}
const stateOf = async (id: string) => (await db.select().from(files).where(eq(files.id, id)))[0];
const stones = () => db.select().from(fileTombstones);

describe("files:check", { timeout: 60_000 }, () => { // each case runs the CLI; past 5 s under a full suite on this box (12/03: 3 timeouts in two full runs, green alone)
  const ids: Record<string, string> = {};
  let orphan = "";

  it("the arguments, FILES_DIR and a running API are checked before anything opens", async () => {
    expect(parseArgs(["--", "--fix", "--orphans", "3"])).toEqual({ fix: true, orphans: 3, adoptFolder: false, yes: false });
    expect(parseArgs(["--orphans", "3"])).toMatch(/go with --fix/);
    expect(parseArgs(["--fix", "--orphans", "x"])).toMatch(/whole number/);
    expect(parseArgs(["--yes"])).toMatch(/goes with --adopt-folder/);
    expect(parseArgs(["--nuke"])).toBe("Unknown argument: --nuke");
    let opened = 0;
    const counting = deps({ open: async () => { opened++; return { db, describe: "x", migrate: async () => {}, close: async () => {} }; } });
    expect(await main(["--fix"], {}, counting.d)).toBe(1);
    expect(counting.err[0]).toMatch(/FILES_DIR/);
    const busy = deps({ apiAnswers: async () => true, open: counting.d.open });
    expect(await main(["--fix"], ENV, busy.d)).toBe(1);
    expect(busy.err[0]).toMatch(/An API is answering/);
    expect(opened).toBe(0);
    expect(overCap(20, 1000)).toBe(false);
    expect(overCap(21, 1000)).toBe(true);
    expect(overCap(2, 39)).toBe(true); // 5% of 39 is 1.95
    expect(overCap(2, 40)).toBe(false);
  });

  it("an unavailable store (no claim, or another folder's sentinel) is refused and nothing changes", async () => {
    const other = testFiles();
    try {
      await other.store.writeSentinel("someone-elses");
      await put(fileKeys(randomUUID()).original, other.store);
      const r = deps({ store: other.store });
      expect(await main(["--fix"], ENV, r.d)).toBe(1);
      expect(r.err.join("\n")).toMatch(/The store is unavailable: the folder's sentinel is not this database's/);
      expect(await stones()).toEqual([]);
    } finally {
      await other.close();
    }
  });

  it("the listing changes nothing", async () => {
    for (let i = 0; i < 20; i++) await ready();
    ids.missing = await ready({}, false);
    ids.marked = await ready();
    await put(fileKeys(ids.marked).gone);
    ids.held = await ready({ heldAt: new Date(t), storageKey: undefined }, false);
    await db.update(files).set({ storageKey: fileKeys(ids.held).heldOriginal }).where(eq(files.id, ids.held));
    await put(fileKeys(ids.held).heldOriginal);
    ids.heldGone = await ready({ heldAt: new Date(t) }, false);
    orphan = fileKeys(randomUUID()).original;
    await put(orphan);
    const r = deps();
    expect(await main([], ENV, r.d)).toBe(0);
    const text = r.out.join("\n");
    expect(text).toContain("Ready files without bytes (missing): 1 (0.0 MB)");
    expect(text).toContain(`  missing ${ids.missing}`);
    expect(text).toContain("Objects without a row or a tombstone (orphans): 1 (0.0 MB)");
    expect(text).toContain("Ready files that carry a gone marker (marked): 1");
    expect(text).toContain("Held files: 2 (1 with their bytes, 1 without)");
    expect(text).not.toMatch(/[fhg]\/[0-9a-f]{2}\//); // no storage key in the output
    expect(await stones()).toEqual([]);
    expect((await stateOf(ids.missing)).state).toBe("ready");
    expect((await stateOf(ids.marked)).state).toBe("ready");
  });

  it("--fix refuses past its cap without the exact count, and with a wrong one; nothing changes", async () => {
    const extra: string[] = [];
    for (let i = 0; i < 21; i++) {
      const k = fileKeys(randomUUID()).thumb;
      extra.push(k);
      await put(k);
    }
    const r = deps();
    expect(await main(["--fix"], ENV, r.d)).toBe(1);
    expect(r.err.join("\n")).toContain("22 orphans is more than 20 or 5% of 43 objects. If that is right, run again with --orphans 22.");
    expect(r.err.at(-1)).toBe("Refused. Nothing was changed.");
    const wrong = deps();
    expect(await main(["--fix", "--orphans", "21"], ENV, wrong.d)).toBe(1);
    expect(await stones()).toEqual([]);
    expect((await stateOf(ids.missing)).state).toBe("ready");
    expect((await stateOf(ids.marked)).state).toBe("ready");
    for (const k of extra) await tf.store.delete(k);
  });

  it("--fix within its cap: missing purged, orphans tombstoned (the sweeper then deletes them), marked removed, held untouched", async () => {
    const r = deps();
    expect(await main(["--fix"], ENV, r.d)).toBe(0);
    expect(r.out.at(-1)).toBe("Fixed: 1 missing files purged, 1 orphans tombstoned (the API's sweeper deletes them), 1 marked files removed. Held files untouched.");
    expect(await stateOf(ids.missing)).toMatchObject({ state: "purged", alt: null });
    expect(await stateOf(ids.marked)).toMatchObject({ state: "removed", removedHow: "admin", restoreUntil: null });
    expect((await stateOf(ids.held)).state).toBe("ready");
    expect((await stateOf(ids.heldGone)).state).toBe("ready");
    const s = await stones();
    expect(s.find((x) => x.storageKey === orphan)?.cause).toBe("orphan");
    expect(s.filter((x) => x.storageKey === fileKeys(ids.missing).original || x.storageKey === fileKeys(ids.missing).thumb).map((x) => x.cause)).toEqual(["orphan", "orphan"]);
    await app.fileSweeper!.runOnce(db);
    expect(await tf.store.exists(orphan)).toBe(false);
    expect(await tf.store.exists(fileKeys(ids.marked).original)).toBe(false); // removed, purged, deleted
    expect(await tf.store.exists(fileKeys(ids.marked).gone)).toBe(true);
    expect(await tf.store.exists(fileKeys(ids.held).heldOriginal)).toBe(true);
    const again = deps();
    expect(await main([], ENV, again.d)).toBe(0);
    expect(again.out.join("\n")).toContain("(orphans): 0");
  });
});

describe("files:check --adopt-folder (the sentinel's case 4)", () => {
  it("prints what it found, needs --yes, and then the folder is this database's", async () => {
    const fresh = await testDb();
    try {
      const before = await checkSentinel(fresh.db, tf.store);
      expect(before.case).toBe("foreign"); // a sentinel and objects, a database with no claim
      const look = deps({ dbOver: fresh.db });
      expect(await main(["--adopt-folder"], ENV, look.d)).toBe(1);
      expect(look.out.join("\n")).toMatch(/The folder holds \d+ stored objects under f\/ and h\/; this database has 0 files rows\./);
      expect(look.out.at(-1)).toMatch(/--adopt-folder --yes/);
      expect((await checkSentinel(fresh.db, tf.store)).case).toBe("foreign");
      const busy = deps({ dbOver: fresh.db, apiAnswers: async () => true });
      expect(await main(["--adopt-folder", "--yes"], ENV, busy.d)).toBe(1);
      const yes = deps({ dbOver: fresh.db });
      expect(await main(["--adopt-folder", "--yes"], ENV, yes.d)).toBe(0);
      expect((await checkSentinel(fresh.db, tf.store)).case).toBe("matched");
      const twice = deps({ dbOver: fresh.db });
      expect(await main(["--adopt-folder", "--yes"], ENV, twice.d)).toBe(1);
      expect(twice.err[0]).toMatch(/already holds this folder's sentinel/);
    } finally {
      await fresh.close();
    }
  }, 60_000); // a fresh database's migrations
});
