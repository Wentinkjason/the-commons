// What: `npm run files:check -w apps/api` (UPLOADS-SPEC F1c): the only thing that acts on orphans and missing bytes.
// Without --fix it changes nothing and lists: `ready` files without bytes (missing), objects under f/ without a row and
// without a tombstone (orphans), `ready` files that carry a gone marker (marked), and held files and whether their bytes
// exist. `--fix` prints each count and its total size first, then: a missing file becomes `purged` (tombstones for its
// keys, cause `orphan`), an orphan gets a tombstone (cause `orphan`, due now: the API's sweeper deletes it within 5
// minutes), a marked file becomes `removed` (by the admin, no undo, purge due now). It never touches a held file. It
// refuses when the store is unavailable (the folder's sentinel isn't this database's), and refuses when the orphans (or
// the missing files) are more than 20 or more than 5% of all objects (of all ready files) unless `--orphans <exact
// count>` (`--missing <exact count>`) is given. `--adopt-folder` is the way out of the sentinel's case 4 (a folder with
// files and a sentinel, a database with no claim): it prints what it found and writes the claim only with `--yes`.
// Store: DATABASE_URL or PGLITE_DIR as make-admin (cli/store.ts); the folder: FILES_DIR (required). --fix and
// --adopt-folder refuse while an API answers /api/v1/health (its sweeper and requests would race the fix); the plain
// listing does not (on PGlite the store's own lock refuses while the API holds it).
// Output names files by id, never by storage key (rule 3: keys appear in no log line).
// Why: rule 6, "Nothing automatic ever deletes bytes it merely cannot match to a row: that takes a person and a typed
// count". The caps make a wrong folder or a restored-old database stop and ask instead of tombstoning everything.
// How to tell it works: cli/files-check.test.ts (the listing changes nothing; --fix within its cap; past its cap
// refused without the exact count, a wrong count refused too; held files untouched; unavailable refused; adopt-folder).
// Broken by hand when written (2026-12-03): the cap check removed -> "--fix refuses past its cap" fails.
// What makes it stale: F1e (holds and the admin page; maybe an admin route for the same counts), the S3 store (no
// FILES_DIR; a store factory), F5's versions.
// No audit row: the CLI has no actor (the shell is the record), as make-admin.
import { pathToFileURL } from "node:url";
import { and, eq, isNull, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { files, fileTombstones, serverSecrets } from "../db/schema.js";
import { stampAt } from "../core/clock.js";
import { FILES_STORE_SECRET } from "../files/sentinel.js";
import { LocalDiskStore } from "../files/local-store.js";
import { fileKeys, thumbKeyOf, type FileStore } from "../files/store.js";
import { idOfKey, scanStore } from "../files/sweep.js";
import { apiAnswers, openStore, type Store } from "./store.js";

export const USAGE = "Usage: npm run files:check -w apps/api -- [--fix [--orphans <n>] [--missing <n>]] | --adopt-folder [--yes]   (FILES_DIR names the files folder)";
/** A fix past this many objects, or past this share of them, needs the exact count typed. */
export const CAP_COUNT = 20;
export const CAP_SHARE = 0.05;

export interface FilesCheckArgs { fix: boolean; orphans?: number; missing?: number; adoptFolder: boolean; yes: boolean }

/** The arguments, or a usage error. */
export function parseArgs(argv: string[]): FilesCheckArgs | string {
  const out: FilesCheckArgs = { fix: false, adoptFolder: false, yes: false };
  const args = argv.filter((a) => a !== "--");
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "--fix") out.fix = true;
    else if (a === "--adopt-folder") out.adoptFolder = true;
    else if (a === "--yes") out.yes = true;
    else if (a === "--orphans" || a === "--missing") {
      const v = args[++i];
      if (v === undefined || !/^\d+$/.test(v)) return `${a} needs a whole number (the exact count files:check printed)`;
      out[a === "--orphans" ? "orphans" : "missing"] = Number(v);
    } else return `Unknown argument: ${a}`;
  }
  if (out.adoptFolder && out.fix) return "--adopt-folder and --fix are separate runs";
  if (!out.fix && (out.orphans !== undefined || out.missing !== undefined)) return "--orphans and --missing go with --fix";
  if (out.yes && !out.adoptFolder) return "--yes goes with --adopt-folder";
  return out;
}

const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** Over the cap: more than CAP_COUNT, or more than CAP_SHARE of `of`. */
export function overCap(n: number, of: number): boolean {
  return n > CAP_COUNT || n > of * CAP_SHARE;
}

async function objectSize(store: FileStore, key: string): Promise<number> {
  const got = await store.get(key);
  if (!got) return 0;
  got.stream.destroy();
  return got.size;
}

async function readSecret(db: Db): Promise<string | null> {
  const [row] = await db.select({ value: serverSecrets.value }).from(serverSecrets).where(eq(serverSecrets.name, FILES_STORE_SECRET));
  return row?.value ?? null;
}

/** --adopt-folder: claim a folder whose sentinel this database doesn't hold yet (the sentinel's case 4), with --yes. */
export async function adoptFolder(db: Db, store: FileStore, yes: boolean, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  const secret = await readSecret(db);
  const sentinel = await store.readSentinel();
  if (secret !== null) {
    err(sentinel === secret ? "This database already holds this folder's sentinel. Nothing to adopt." : "This database already claims a files folder (another sentinel). Nothing was changed.");
    return 1;
  }
  if (sentinel === null) {
    err("The folder has no sentinel (is it mounted? is FILES_DIR right?). Nothing was changed.");
    return 1;
  }
  let objects = 0;
  for (const prefix of ["f/", "h/"]) for await (const _ of store.list(prefix)) objects += 1;
  const [rows] = await db.select({ n: sqlCount() }).from(files);
  out(`The folder holds ${objects} stored objects under f/ and h/; this database has ${rows?.n ?? 0} files rows.`);
  if (!yes) {
    out("Run again with --adopt-folder --yes to make this database the folder's owner. Nothing was changed.");
    return 1;
  }
  await db.insert(serverSecrets).values({ name: FILES_STORE_SECRET, value: sentinel }).onConflictDoNothing();
  if ((await readSecret(db)) !== sentinel) {
    err("Another claim was written meanwhile. Nothing was changed.");
    return 1;
  }
  out("Adopted: this database now owns the folder. Run files:check to compare its rows and its objects.");
  return 0;
}

function sqlCount() {
  return sql<number>`count(*)::int`.mapWith(Number);
}

/** The check (and with fix, the fix) on an open database and store. The exit code: 0 done, 1 refused. */
export async function filesCheck(db: Db, store: FileStore, args: FilesCheckArgs, nowMs: number, out: (l: string) => void, err: (l: string) => void): Promise<number> {
  const secret = await readSecret(db);
  const sentinel = await store.readSentinel();
  if (secret === null || sentinel !== secret) {
    err(secret === null
      ? "The store is unavailable: this database holds no files folder claim (start the API once with files on, or use --adopt-folder). Nothing was changed."
      : "The store is unavailable: the folder's sentinel is not this database's (is it mounted? is FILES_DIR right?). Nothing was changed.");
    return 1;
  }
  const s = await scanStore(db, store, nowMs);
  let orphanBytes = 0;
  for (const o of s.orphans) orphanBytes += await objectSize(store, o.key);
  const missingBytes = s.missing.reduce((n, r) => n + (r.size ?? 0) + (r.thumbSize ?? 0), 0);
  const heldWithout = s.held.filter((h) => !h.bytes).length;
  out(`Objects under f/: ${s.objects}. Ready files: ${s.readyRows}.`);
  out(`Ready files without bytes (missing): ${s.missing.length} (${mb(missingBytes)})`);
  for (const r of s.missing) out(`  missing ${r.id}`);
  out(`Objects without a row or a tombstone (orphans): ${s.orphans.length} (${mb(orphanBytes)})`);
  for (const o of s.orphans) {
    const id = idOfKey(o.key);
    out(`  orphan ${id ?? "(not a file id)"} ${o.key.endsWith("/t") ? "thumbnail" : "original"}`);
  }
  out(`Ready files that carry a gone marker (marked): ${s.marked.length}`);
  for (const r of s.marked) out(`  marked ${r.id}`);
  out(`Held files: ${s.held.length} (${s.held.length - heldWithout} with their bytes, ${heldWithout} without)`);
  for (const h of s.held) out(`  held ${h.id} ${h.bytes ? "bytes present" : "BYTES MISSING"}`);
  if (!args.fix) return 0;

  // --fix: every cap first, so a refusal changes nothing.
  const refusals: string[] = [];
  if (overCap(s.orphans.length, s.objects) && args.orphans !== s.orphans.length) {
    refusals.push(`${s.orphans.length} orphans is more than ${CAP_COUNT} or ${CAP_SHARE * 100}% of ${s.objects} objects. If that is right, run again with --orphans ${s.orphans.length}.`);
  }
  if (overCap(s.missing.length, s.readyRows) && args.missing !== s.missing.length) {
    refusals.push(`${s.missing.length} missing is more than ${CAP_COUNT} or ${CAP_SHARE * 100}% of ${s.readyRows} ready files. If that is right, run again with --missing ${s.missing.length}.`);
  }
  if (refusals.length) {
    for (const r of refusals) err(r);
    err("Refused. Nothing was changed.");
    return 1;
  }
  const now = () => stampAt(nowMs);
  let purged = 0;
  for (const r of s.missing) {
    const done = await db.transaction(async (tx) => {
      const [row] = await tx.update(files).set({ state: "purged", purgedAt: now(), alt: null, touchedAt: now() })
        .where(and(eq(files.id, r.id), eq(files.state, "ready"), isNull(files.heldAt))).returning({ storageKey: files.storageKey });
      if (!row) return false;
      const key = row.storageKey ?? fileKeys(r.id).original;
      for (const k of [key, thumbKeyOf(key)]) {
        await tx.insert(fileTombstones).values({ storageKey: k, dueAt: now(), cause: "orphan", createdAt: now() }).onConflictDoNothing();
      }
      return true;
    });
    if (done) purged += 1;
  }
  let stoned = 0;
  for (const o of s.orphans) {
    const id = idOfKey(o.key);
    if (id) {
      const [row] = await db.select({ id: files.id }).from(files).where(eq(files.id, id)).limit(1);
      if (row) continue; // a row appeared since the listing: not an orphan any more
    }
    const [t] = await db.insert(fileTombstones).values({ storageKey: o.key, dueAt: now(), cause: "orphan", createdAt: now() })
      .onConflictDoNothing().returning({ k: fileTombstones.storageKey });
    if (t) stoned += 1;
  }
  let removed = 0;
  for (const r of s.marked) {
    const [row] = await db.update(files).set({
      state: "removed", removedAt: now(), removedHow: "admin", restoreUntil: null, purgeAt: now(), touchedAt: now(), markerCheckedAt: now(),
    }).where(and(eq(files.id, r.id), eq(files.state, "ready"), isNull(files.heldAt))).returning({ id: files.id });
    if (row) removed += 1;
  }
  out(`Fixed: ${purged} missing files purged, ${stoned} orphans tombstoned (the API's sweeper deletes them), ${removed} marked files removed. Held files untouched.`);
  return 0;
}

export interface FilesCheckDeps {
  open: (env: NodeJS.ProcessEnv) => Promise<Store>;
  apiAnswers: (env: NodeJS.ProcessEnv) => Promise<boolean>;
  /** The files folder's store (default a LocalDiskStore on FILES_DIR). */
  storeFor?: (dir: string) => FileStore;
  now?: () => number;
  out: (line: string) => void;
  err: (line: string) => void;
}

export async function main(argv: string[], env: NodeJS.ProcessEnv, deps: FilesCheckDeps): Promise<number> {
  const args = parseArgs(argv);
  if (typeof args === "string") {
    deps.err(args);
    deps.err(USAGE);
    return 1;
  }
  const dir = env.FILES_DIR?.trim();
  if (!dir) {
    deps.err("FILES_DIR must name the files folder.");
    deps.err(USAGE);
    return 1;
  }
  if ((args.fix || args.adoptFolder) && (await deps.apiAnswers(env))) {
    deps.err("An API is answering /api/v1/health on the configured port. Stop it first, then run this again.");
    return 1;
  }
  let store: Store;
  try {
    store = await deps.open(env);
  } catch (e) {
    deps.err(`Couldn't open the store: ${(e as Error).message}`);
    return 1;
  }
  try {
    deps.out(`Store: ${store.describe}`);
    deps.out(`Files folder: ${dir}`);
    const files = (deps.storeFor ?? ((d) => new LocalDiskStore(d)))(dir);
    if (args.adoptFolder) return await adoptFolder(store.db, files, args.yes, deps.out, deps.err);
    return await filesCheck(store.db, files, args, (deps.now ?? Date.now)(), deps.out, deps.err);
  } finally {
    await store.close();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exitCode = await main(process.argv.slice(2), process.env, {
    open: openStore,
    apiAnswers: (env) => apiAnswers(env),
    out: (l) => console.log(l),
    err: (l) => console.error(l),
  });
}
