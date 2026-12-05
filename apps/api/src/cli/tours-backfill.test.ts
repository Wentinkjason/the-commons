// What: the tours backfill (`npm run tours-backfill -w apps/api [-- --undo]`, cli/tours-backfill.ts): it marks only the
// accounts with no tour ended (all three skipped, at BACKFILL_AT), a second run changes nothing, and --undo takes back
// exactly what it wrote, keeping a tour a person ended themselves; bad arguments are refused before anything opens; the
// store it opens is printed first; a PGlite store the running API holds is refused.
// Why: the owner's decision (PLAN.md "Decided 2026-12-03" item 4): the tour is not pushed on existing accounts.
// How to tell it works: `npm test -w apps/api -- tours-backfill`.
// What makes it stale: a fourth tour, or the stored shape's version moving past 1.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inArray } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { readTours, type Me } from "@commons/shared";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { lockPgliteDir } from "../db/pglite-lock.js";
import { openStore } from "./store.js";
import { BACKFILL_AT, main, USAGE, type BackfillDeps } from "./tours-backfill.js";

let db: Db;
let close: () => Promise<void>;
let app: ReturnType<typeof buildApp>;
beforeAll(async () => {
  ({ db, close } = await testDb());
  app = buildApp({ db });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app?.close();
  await close?.();
});

function deps() {
  const out: string[] = [];
  const err: string[] = [];
  let opened = 0;
  const d: BackfillDeps = {
    open: async () => { opened++; return { db, describe: "PGlite (test)", close: async () => {}, migrate: async () => {} }; },
    out: (l) => out.push(l),
    err: (l) => err.push(l),
  };
  return { d, out, err, opened: () => opened };
}
const stored = async (ids: string[]) => {
  const rows = await db.select({ id: users.id, tours: users.tours }).from(users).where(inArray(users.id, ids));
  return Object.fromEntries(rows.map((r) => [r.id, r.tours]));
};

describe("npm run tours-backfill", () => {
  it("marks only accounts with no tour ended; a second run changes nothing; --undo takes back exactly what it wrote", async () => {
    const fresh = await person(app);
    const ended = await person(app);
    const later = await person(app);
    expect((await ended.req("PATCH", "me/tours", { home: "done" })).statusCode).toBe(200);
    const endedBefore = (await stored([ended.id]))[ended.id];

    const t = deps();
    expect(await main([], {}, t.d)).toBe(0);
    expect(t.out[0]).toBe("Store: PGlite (test)");
    expect(t.out[1]).toMatch(/^Marked the tours as skipped for \d+ accounts? that had none ended/);
    const after = await stored([fresh.id, ended.id, later.id]);
    for (const id of [fresh.id, later.id]) {
      expect(after[id]).toEqual({
        home: { how: "skipped", at: BACKFILL_AT, v: 1 }, room: { how: "skipped", at: BACKFILL_AT, v: 1 }, agents: { how: "skipped", at: BACKFILL_AT, v: 1 },
      });
    }
    expect(after[ended.id], "a person who ended a tour is left alone").toEqual(endedBefore);
    expect(((await fresh.req("GET", "me")).json() as Me).tours.home?.how).toBe("skipped");

    const again = deps();
    expect(await main(["--"], {}, again.d)).toBe(0);
    expect(again.out[1]).toMatch(/^Marked the tours as skipped for 0 accounts/);
    expect(await stored([fresh.id, ended.id, later.id])).toEqual(after);

    // `later` presses SHOW ME AROUND AGAIN and ends the home tour themselves; the undo keeps that ending.
    expect((await later.req("DELETE", "me/tours")).statusCode).toBe(200);
    expect((await later.req("PATCH", "me/tours", { home: "done" })).statusCode).toBe(200);
    const undo = deps();
    expect(await main(["--", "--undo"], {}, undo.d)).toBe(0);
    expect(undo.out[1]).toMatch(/^Took the backfill back from \d+ accounts?/);
    const undone = await stored([fresh.id, ended.id, later.id]);
    expect(undone[fresh.id]).toEqual({});
    expect(undone[ended.id]).toEqual(endedBefore);
    expect(readTours(undone[later.id])).toEqual({ home: { how: "done", at: expect.any(String) } });
    expect(readTours(undone[later.id]).home?.at).not.toBe(BACKFILL_AT);
  });

  it("refuses an unknown argument before opening anything", async () => {
    const t = deps();
    expect(await main(["--all"], {}, t.d)).toBe(1);
    expect(t.err).toEqual(["Unknown argument: --all", USAGE]);
    expect(t.opened()).toBe(0);
  });

  it("refuses a PGlite store the running API holds", async () => {
    const dir = mkdtempSync(join(tmpdir(), "commons-tours-cli-"));
    try {
      const pg = new PGlite(dir);
      await pg.query("select 1");
      await pg.close();
      const release = lockPgliteDir(dir, "dev-server");
      try {
        const t = deps();
        t.d.open = openStore;
        expect(await main([], { PGLITE_DIR: dir }, t.d)).toBe(1);
        expect(t.err.join("\n")).toMatch(/Couldn't open the store: .*in use by dev-server/);
        expect(t.err.join("\n")).toMatch(/stop it, run this, then start it again/);
      } finally {
        release();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
