// What: every PATCH /me save that goes through counts against PROFILE_SAVES_PER_HOUR (outside review 2026-12-02, M9):
// renames, bios and avatars too, not only links, signature and visibility. A save refused for what it holds (a bad
// name, a taken one) costs nothing; past the limit the save is 429 with the profile saves' own words and nothing changes.
// Why: name and bio saves were never counted, and each wrote an audit row (a same-value save too) while a rename sent
// member.updated to every room the person is in: an unthrottled broadcast and audit-log storm.
// How to tell it works: `npm test -w apps/api`; on the code before, the fourth rename and the fourth bio save are 200.
// The limit is shrunk to 3 here (BuildAppOptions.profileLimiter); the real one is 30 an hour.
// What makes it stale: PROFILE_SAVES_PER_HOUR's shape (a per-person window) or PATCH /me's fields changing.
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { buildApp } from "../app.js";
import type { Db } from "../db/index.js";
import { users } from "../db/schema.js";
import { testDb } from "../testing/db.js";
import { person } from "../testing/people.js";
import { LoginLimiter } from "./rate-limit.js";

const HOUR = 60 * 60 * 1000;
const TOO_MANY = "Too many profile changes, try again later";
let db: Db;
let close: () => Promise<void>;
beforeAll(async () => { ({ db, close } = await testDb()); }, 60_000);
afterAll(async () => { await close?.(); });

let n = 0;
async function withLimit(limit: number) {
  const app = buildApp({ db, badKeyLimiter: new LoginLimiter(100_000), profileLimiter: new LoginLimiter(limit, HOUR) });
  await app.ready();
  return app;
}
const nameOf = async (id: string) => (await db.select({ n: users.displayName, b: users.bio }).from(users).where(eq(users.id, id)))[0];

describe("M9: PATCH /me counts every save that goes through", () => {
  it("renames: three go through, the fourth is 429 and the name stays", async () => {
    const app = await withLimit(3);
    try {
      const p = await person(app, `Renamer ${++n}`);
      for (let i = 0; i < 3; i++) expect((await p.req("PATCH", "me", { displayName: `Renamer ${n} v${i}` })).statusCode).toBe(200);
      const fourth = await p.req("PATCH", "me", { displayName: `Renamer ${n} v9` });
      expect(fourth.statusCode).toBe(429);
      expect(fourth.json()).toMatchObject({ error: TOO_MANY });
      expect(Number(fourth.headers["retry-after"])).toBeGreaterThan(0);
      expect((await nameOf(p.id)).n).toBe(`Renamer ${n} v2`);
    } finally {
      await app.close();
    }
  });

  it("bio saves, same-value ones included, count too", async () => {
    const app = await withLimit(3);
    try {
      const p = await person(app, `Bio Writer ${++n}`);
      for (const bio of ["one", "one", "two"]) expect((await p.req("PATCH", "me", { bio })).statusCode).toBe(200);
      expect((await p.req("PATCH", "me", { bio: "three" })).statusCode).toBe(429);
      expect((await nameOf(p.id)).b).toBe("two");
    } finally {
      await app.close();
    }
  });

  it("a save refused for what it holds costs nothing: bad and taken names, then three good saves still go through", async () => {
    const app = await withLimit(3);
    try {
      const other = await person(app, `Taken ${++n}`);
      const p = await person(app, `Careful ${n}`);
      for (const displayName of ["bad @ name", other.name, "", "‮flip"]) {
        const res = await p.req("PATCH", "me", { displayName });
        expect([400, 409], `${displayName}: ${res.body}`).toContain(res.statusCode);
      }
      for (let i = 0; i < 3; i++) expect((await p.req("PATCH", "me", { bio: `b${i}` })).statusCode).toBe(200);
      expect((await p.req("PATCH", "me", { bio: "b9" })).statusCode).toBe(429);
    } finally {
      await app.close();
    }
  });
});
