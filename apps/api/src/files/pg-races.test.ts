// What: the files races only a real PostgreSQL can show (UPLOADS-SPEC F1c): 20 parallel starts for a room's last
// megabyte (only those that fit pass; the quota lock makes the sums and the insert one step), two pieces at one offset
// (one advances `received`, the other is the 409, the bytes are right), and a cancel against a complete (whichever
// wins, the row and the store agree). Skipped unless PG_TEST_URL is set (testing/pg.ts: a fresh database per run).
// Why: PGlite runs one transaction at a time and testing/race.ts can place only one write before a service's first
// transaction, so neither can show that a lock is needed. On the box this runs in gate step 7.
// How to tell it works: `PG_TEST_URL=postgres://... npm test -w apps/api -- files/pg-races`. Not run here (no
// PG_TEST_URL on the dev machine, 2026-12-03): the run reports it skipped, never passed.
// F1d (2026-12-03): attach against cancel and attach against the sweeper's expiry: whichever wins, a file is never both
// attached and removed, and a message never carries a file that isn't its own and ready. Not run here either.
// F1e (2026-12-03): a mod's removal, then its restore against the author's deleteMessage: the file never ends ready on a
// deleted message, read right after the two requests with no sweep in between. Not run here.
// What makes it stale: a hold against a purge (not written: the purge's row lock re-reads held_at, files/sweep.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { eq, inArray, sql } from "drizzle-orm";
import { FILES_SENTENCES, roomFilesFull, SESSION_COOKIE } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { files } from "../db/schema.js";
import { hasPg, pgTestDb } from "../testing/pg.js";
import { testFiles, type TestFiles } from "../testing/files.js";
import { person, roomWith, type Person } from "../testing/people.js";
import { LoginLimiter } from "../accounts/rate-limit.js";
import { fileKeys } from "./store.js";

const KiB = 1024;
const MiB = 1024 * KiB;
const GiB = 1024 * MiB;
const PNG = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "fixtures", "chrome-canvas.png"));

describe.skipIf(!hasPg)("files races on PostgreSQL (skipped without PG_TEST_URL)", () => {
  let db: Db;
  let close: () => Promise<void>;
  let tf: TestFiles;
  let app: ReturnType<typeof buildApp>;

  beforeAll(async () => {
    const pg = await pgTestDb();
    db = pg.db;
    close = pg.close;
    tf = testFiles();
    app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), files: tf.files });
    await app.ready();
  }, 60_000);
  afterAll(async () => {
    await app?.close();
    await tf?.close();
    await close?.();
  });

  const start = (p: Person, roomId: string, size: number) =>
    app.inject({ method: "POST", url: `/api/v1/rooms/${roomId}/uploads`, headers: { "x-commons": "1" }, cookies: { [SESSION_COOKIE]: p.sid }, payload: { size } });
  const piece = (p: Person, id: string, offset: number, bytes: Buffer) =>
    app.inject({
      method: "PUT", url: `/api/v1/uploads/${id}/bytes?offset=${offset}`, payload: bytes,
      headers: { "x-commons": "1", "content-type": "application/octet-stream" }, cookies: { [SESSION_COOKIE]: p.sid },
    });

  it("20 parallel starts for the room's last megabyte: exactly the 4 that fit pass, the rest are 'files are full'", async () => {
    const owner = await person(app);
    const people: Person[] = [];
    for (let i = 0; i < 20; i++) people.push(await person(app));
    const roomId = await roomWith(owner, people);
    const old = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000);
    await db.insert(files).values({
      roomId, uploaderType: "user", uploaderId: owner.id, ownerUserId: owner.id, state: "ready", declaredSize: GiB - MiB, received: GiB - MiB,
      size: GiB - MiB, createdAt: old, touchedAt: old, completedAt: old,
    });
    const answers = await Promise.all(people.map((p) => start(p, roomId, 256 * KiB)));
    // Under load some may wait past the lock's 2 s: that is the 503 with Retry-After, never a second reservation.
    for (const r of answers) expect([201, 409, 503]).toContain(r.statusCode);
    const passed = answers.filter((r) => r.statusCode === 201);
    const busy = answers.filter((r) => r.statusCode === 503);
    for (const r of answers.filter((x) => x.statusCode === 409)) expect(r.json()).toEqual({ error: roomFilesFull(GiB) });
    if (busy.length === 0) expect(passed).toHaveLength(4);
    else expect(passed.length).toBeLessThanOrEqual(4);
    const [sum] = await db.select({ n: sql<number>`sum(${files.declaredSize})::bigint`.mapWith(Number) }).from(files)
      .where(eq(files.roomId, roomId));
    expect(sum.n).toBe(GiB - MiB + passed.length * 256 * KiB);
    expect(sum.n).toBeLessThanOrEqual(GiB);
  });

  it("two pieces at one offset: one advances `received`, the other is the 409, and the bytes are right", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    const up = (await start(p, roomId, 2000)).json() as { id: string };
    const bytes = Buffer.alloc(1000, 9);
    const [a, b] = await Promise.all([piece(p, up.id, 0, bytes), piece(p, up.id, 0, bytes)]);
    expect([a.statusCode, b.statusCode].sort()).toEqual([200, 409]);
    const [row] = await db.select().from(files).where(eq(files.id, up.id));
    expect(row.received).toBe(1000);
    expect(readFileSync(join(tf.root, "tmp", up.id.replace(/-/g, ""))).equals(bytes)).toBe(true);
  });

  it("a cancel against a complete: whichever wins, the row and the store agree", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    for (let i = 0; i < 5; i++) {
      const up = (await start(p, roomId, PNG.length)).json() as { id: string };
      expect((await piece(p, up.id, 0, PNG)).statusCode).toBe(200);
      const [done, cancel] = await Promise.all([
        p.req("POST", `uploads/${up.id}/complete`, {}),
        p.req("DELETE", `uploads/${up.id}`),
      ]);
      expect([200, 404]).toContain(done.statusCode);
      expect([204, 409]).toContain(cancel.statusCode);
      if (cancel.statusCode === 409) expect(cancel.json()).toEqual({ error: FILES_SENTENCES.stillChecking });
      const [row] = await db.select().from(files).where(eq(files.id, up.id));
      expect(["ready", "removed", "gone"]).toContain(row.state);
      if (row.state === "ready") {
        expect(done.statusCode).toBe(200);
        expect(await tf.store.exists(fileKeys(up.id).original)).toBe(true);
      }
      if (row.state === "gone") expect(await tf.store.exists(fileKeys(up.id).original)).toBe(false);
    }
    const left = await db.select({ state: files.state }).from(files).where(inArray(files.state, ["checking"]));
    expect(left).toEqual([]);
  });

  /** F1d: whichever of a post's attach and `other` wins, the row agrees with the message. */
  async function attachAgainst(p: Person, roomId: string, fileId: string, other: () => Promise<unknown>) {
    const [posted] = await Promise.all([
      p.req("POST", `rooms/${roomId}/messages`, { body: "race", attachments: [fileId] }),
      other(),
    ]);
    const [row] = await db.select().from(files).where(eq(files.id, fileId));
    if (posted.statusCode === 201) {
      expect(row).toMatchObject({ state: "ready", unitType: "message", unitId: posted.json().id });
      expect(posted.json().attachments.map((a: { id: string }) => a.id)).toEqual([fileId]);
    } else {
      expect(posted.statusCode).toBe(400);
      expect(row.unitId).toBeNull();
      // A cancel leaves it removed; the sweeper's expiry removes and purges in the same run (sweep.test pass 3), so
      // against the sweeper the loser reads purged. First run on real Postgres (files gate step 7, 2026-12-06) found it.
      expect(["removed", "purged"]).toContain(row.state);
    }
  }

  it("F1d: attach against cancel: attached and ready, or discarded and the post's 400; never both", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    for (let i = 0; i < 5; i++) {
      const up = (await start(p, roomId, PNG.length)).json() as { id: string };
      expect((await piece(p, up.id, 0, PNG)).statusCode).toBe(200);
      expect((await p.req("POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
      await attachAgainst(p, roomId, up.id, () => p.req("DELETE", `uploads/${up.id}`));
    }
  });

  it("F1d: attach against the sweeper's expiry of a day-old unattached file: one of them, never both", async () => {
    const p = await person(app);
    const roomId = await roomWith(p);
    for (let i = 0; i < 3; i++) {
      const up = (await start(p, roomId, PNG.length)).json() as { id: string };
      expect((await piece(p, up.id, 0, PNG)).statusCode).toBe(200);
      expect((await p.req("POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
      const old = new Date(Date.now() - 25 * 60 * 60 * 1000);
      await db.update(files).set({ completedAt: old, touchedAt: old }).where(eq(files.id, up.id));
      await attachAgainst(p, roomId, up.id, () => app.fileSweeper!.runOnce(db));
    }
  });

  it("F1e: a mod's remove, then restore against the author's deleteMessage: never a ready file on a deleted message", async () => {
    const o = await person(app);
    const a = await person(app);
    const roomId = await roomWith(o, [a]);
    for (let i = 0; i < 5; i++) {
      const up = (await start(a, roomId, PNG.length)).json() as { id: string };
      expect((await piece(a, up.id, 0, PNG)).statusCode).toBe(200);
      expect((await a.req("POST", `uploads/${up.id}/complete`, {})).statusCode).toBe(200);
      const msg = await a.req("POST", `rooms/${roomId}/messages`, { body: "", attachments: [up.id] });
      expect(msg.statusCode).toBe(201);
      expect((await o.req("DELETE", `files/${up.id}`, { reason: "race test" })).statusCode).toBe(204);
      const [restored, deleted] = await Promise.all([
        o.req("POST", `files/${up.id}/restore`),
        a.req("DELETE", `messages/${msg.json().id}`),
      ]);
      expect([200, 404, 409]).toContain(restored.statusCode);
      expect(deleted.statusCode).toBe(204);
      // No sweep in between: the message-then-file order alone keeps it (pass 4 is only the net under it).
      const [row] = await db.select().from(files).where(eq(files.id, up.id));
      expect(row.state).not.toBe("ready");
    }
  });
});
