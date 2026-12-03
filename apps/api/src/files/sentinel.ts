// What: the files store's sentinel (UPLOADS-SPEC F1a): a random id written beside the objects (LocalDiskStore:
// root/.commons-files) that is also the server_secrets row `files_store_id`. checkSentinel() reads both and says whether
// the folder belongs to this database. Cases (files/sentinel.test.ts has one test each):
//   1. Neither exists, the files table is empty and nothing is under f/ or h/: create both (a fresh install).
//   2. Neither exists, but there are files rows or objects: unavailable (a database or a folder with files and no claim).
//   3. Sentinel only, the files table empty AND nothing under f/ or h/: adopt it into server_secrets (logged).
//   4. Sentinel only, with anything under f/ or h/ or any files row: unavailable, "files folder belongs to another
//      database". The only way out is `files:check --adopt-folder` (F1c), which prints what it found and needs --yes.
//   5. The secret but no sentinel (an unmounted or emptied folder): unavailable.
//   6. The secret and a different sentinel (the wrong folder): unavailable.
//   And the everyday case: both, equal: available.
// Why: an unmounted or wrong folder must never read as "every file is gone" (the sweeper would mark rows purged), and a
// fresh or older database must never read a full folder as orphans to delete. Unavailable stops uploads, file reads and
// the sweeper (503 FILES_SENTENCES.unavailable); nothing is marked purged or deleted because a folder is missing or strange.
// How to tell it works: files/sentinel.test.ts (the six cases and the match; a fresh database on a full folder deletes
// nothing). Re-read at start and with every 30 s check (files/runtime.ts).
// What makes it stale: a second store (S3, F5: its sentinel is an object), files:check --adopt-folder (F1c) writing
// the secret by hand, a restore that brings the database back without its server_secrets row (then case 3 or 4).
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Db } from "../db/index.js";
import { files, serverSecrets } from "../db/schema.js";
import { stamp, type Clocked } from "../core/clock.js";
import type { FileStore } from "./store.js";

/** The server_secrets row that holds the store's id. */
export const FILES_STORE_SECRET = "files_store_id";

/** Log lines (never a key or a path). */
export const FOREIGN_FOLDER = "files folder belongs to another database";
export const UNCLAIMED = "files folder has no sentinel, but this database or the folder already holds files";
export const SENTINEL_MISSING = "files folder has no sentinel (is it mounted?); files are unavailable";
export const SENTINEL_MISMATCH = "files folder's sentinel is not this database's (the wrong folder?); files are unavailable";
export const ADOPTED = "files folder's sentinel adopted into this database";
export const CREATED = "files folder and database claimed with a new sentinel";

export type SentinelCase = "matched" | "created" | "adopted" | "unclaimed" | "foreign" | "missing" | "mismatch";
export interface SentinelResult { ok: boolean; case: SentinelCase; message?: string }

async function readSecret(db: Db): Promise<string | null> {
  const [row] = await db.select({ value: serverSecrets.value }).from(serverSecrets).where(eq(serverSecrets.name, FILES_STORE_SECRET));
  return row?.value ?? null;
}

/** Any files row at all (any state, a held one or a purged one included). */
async function hasFileRows(db: Db): Promise<boolean> {
  const [row] = await db.select({ one: sql<number>`1` }).from(files).limit(1);
  return row !== undefined;
}

/** Any object under f/ or h/ (g/ markers and tmp/ don't count: they are not stored files). */
async function hasObjects(store: FileStore): Promise<boolean> {
  for (const prefix of ["f/", "h/"]) {
    for await (const _ of store.list(prefix)) return true;
  }
  return false;
}

/** Read the sentinel and the secret and decide (creating or adopting where the cases allow). Never deletes anything. */
export async function checkSentinel(db: Db, store: FileStore, clock?: Clocked): Promise<SentinelResult> {
  const secret = await readSecret(db);
  const sentinel = await store.readSentinel();
  if (secret !== null) {
    if (sentinel === secret) return { ok: true, case: "matched" };
    if (sentinel === null) return { ok: false, case: "missing", message: SENTINEL_MISSING };
    return { ok: false, case: "mismatch", message: SENTINEL_MISMATCH };
  }
  const occupied = (await hasFileRows(db)) || (await hasObjects(store));
  if (sentinel === null) {
    if (occupied) return { ok: false, case: "unclaimed", message: UNCLAIMED };
    // Case 1: claim both. The secret first (on conflict nothing: two processes starting at once agree on one value),
    // then the sentinel from whatever the secret now is; a sentinel someone else wrote meanwhile is compared, not replaced.
    await db.insert(serverSecrets)
      .values({ name: FILES_STORE_SECRET, value: randomBytes(18).toString("base64url"), createdAt: stamp(clock) })
      .onConflictDoNothing();
    const id = (await readSecret(db))!;
    const wrote = await store.writeSentinel(id);
    if (!wrote && (await store.readSentinel()) !== id) return { ok: false, case: "mismatch", message: SENTINEL_MISMATCH };
    return { ok: true, case: "created", message: CREATED };
  }
  if (occupied) return { ok: false, case: "foreign", message: FOREIGN_FOLDER };
  // Case 3: an empty folder with a sentinel (a re-created database on the same mount): adopt it.
  await db.insert(serverSecrets).values({ name: FILES_STORE_SECRET, value: sentinel, createdAt: stamp(clock) }).onConflictDoNothing();
  if ((await readSecret(db)) !== sentinel) return { ok: false, case: "mismatch", message: SENTINEL_MISMATCH };
  return { ok: true, case: "adopted", message: ADOPTED };
}
